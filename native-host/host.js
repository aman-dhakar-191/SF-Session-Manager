'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const CONFIG_PATH = path.resolve(__dirname, '..', 'config.json');

function log(message) {
  try {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
    fs.mkdirSync(config.logsPath, { recursive: true });
    fs.appendFileSync(path.join(config.logsPath, 'host.log'),
      `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch (_) {}
}

function readConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
}

// ---- Activity log (one JSON object per line). Written by the extension in the
// main profile AND in isolated profiles, so both end up in one place. Anything
// that looks like a Salesforce session id is redacted before it is stored.
const ACTIVITY_TYPES = new Set(['launch', 'scan', 'users', 'logout-blocked', 'error', 'info']);
const SID_LIKE = /00D[A-Za-z0-9]{12}![A-Za-z0-9._]+/g;
const clip = (value, max) => String(value == null ? '' : value).replace(SID_LIKE, '[redacted]').slice(0, max);

function appendActivity(entry) {
  try {
    const config = readConfig();
    fs.mkdirSync(config.logsPath, { recursive: true });
    const file = path.join(config.logsPath, 'activity.jsonl');
    const e = entry || {};
    const clean = {
      t: new Date().toISOString(),
      type: ACTIVITY_TYPES.has(e.type) ? e.type : 'info',
      level: ['info', 'warn', 'error'].includes(e.level) ? e.level : 'info',
      message: clip(e.message, 300),
      org: clip(e.org, 120),
      user: clip(e.user, 120),
      username: clip(e.username, 254),
      detail: clip(e.detail, 500)
    };
    fs.appendFileSync(file, JSON.stringify(clean) + '\n', 'utf8');
    if (fs.statSync(file).size > 1000000) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      fs.writeFileSync(file, lines.slice(-1500).join('\n') + '\n', 'utf8');
    }
  } catch (_) {}
}

function readActivity(limit) {
  const config = readConfig();
  const file = path.join(config.logsPath, 'activity.jsonl');
  if (!fs.existsSync(file)) return [];
  const max = Math.min(Math.max(parseInt(limit, 10) || 300, 1), 500);
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-max)) {
    try { out.push(JSON.parse(line)); } catch (_) {}
  }
  return out.reverse();
}

function handle(request) {
  switch (request && request.action) {
    case 'log': appendActivity(request.entry); return { ok: true };
    case 'activity': return { ok: true, entries: readActivity(request.limit) };
    case 'reconnect_request': return reconnectRequest(request);
    case 'reconnect_list': return reconnectList();
    case 'reconnect_clear': return reconnectClear(request);
    case 'clear_activity': {
      try { fs.rmSync(path.join(readConfig().logsPath, 'activity.jsonl'), { force: true }); } catch (_) {}
      return { ok: true };
    }
    default: return launch(request);
  }
}

// ---- Reconnect requests. An isolated window whose session ended asks to be
// signed in again; the side panel in the main profile (which holds the admin
// session) lists the requests and relaunches the same profile. Only profile
// keys and timestamps are stored here; user details come from the profile's own
// sf-session-manager.json.
const RECONNECT_TTL_MS = 30 * 60 * 1000;
const PROFILE_KEY = /^[a-f0-9]{24}$/;

function reconnectFile(config) { return path.join(config.profilesPath, 'reconnect-requests.json'); }

function readReconnects(config) {
  try {
    const data = JSON.parse(fs.readFileSync(reconnectFile(config), 'utf8'));
    const now = Date.now();
    return Object.fromEntries(Object.entries(data || {})
      .filter(([key, at]) => PROFILE_KEY.test(key) && typeof at === 'number' && now - at < RECONNECT_TTL_MS));
  } catch (_) { return {}; }
}

function writeReconnects(config, data) {
  fs.mkdirSync(config.profilesPath, { recursive: true });
  fs.writeFileSync(reconnectFile(config), JSON.stringify(data), 'utf8');
}

function profileInfo(config, key) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(config.profilesPath, key, 'sf-session-manager.json'), 'utf8'));
    return {
      profileKey: key, orgId: info.orgId, userId: info.userId, username: info.username,
      userName: info.userName, orgLabel: info.orgLabel, orgOrigin: info.orgOrigin, env: info.env || '', network: info.network || null
    };
  } catch (_) { return null; }
}

function reconnectRequest(message) {
  const config = readConfig();
  const key = String(message.profileKey || '');
  if (!PROFILE_KEY.test(key) || !profileInfo(config, key)) throw new Error('Unknown isolated profile.');
  const data = readReconnects(config);
  data[key] = Date.now();
  writeReconnects(config, data);
  return { ok: true };
}

function reconnectList() {
  const config = readConfig();
  const data = readReconnects(config);
  const entries = Object.entries(data)
    .map(([key, at]) => ({ ...profileInfo(config, key), requestedAt: new Date(at).toISOString() }))
    .filter(e => e.orgId && e.userId);
  return { ok: true, entries };
}

function reconnectClear(message) {
  const config = readConfig();
  const data = readReconnects(config);
  delete data[String(message.profileKey || '')];
  writeReconnects(config, data);
  return { ok: true };
}

function writeMessage(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

function cleanLabel(value, fallback) {
  return String(value || fallback)
    // eslint-disable-next-line no-control-regex -- strips control characters from labels
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 90) || fallback;
}

function validateSalesforceOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid Salesforce org URL.'); }
  const host = url.hostname.toLowerCase();
  const allowed = url.protocol === 'https:' &&
    (host === 'salesforce.com' || host.endsWith('.salesforce.com') ||
     host === 'force.com' || host.endsWith('.force.com'));
  if (!allowed) throw new Error('Only HTTPS Salesforce domains are allowed.');
  return url.origin;
}

// Sweeps leftover sign-in pages (and handoff files from versions before 3.5.1).
function cleanupStaleHandoffs(config) {
  try {
    for (const name of fs.readdirSync(config.profilesPath)) {
      if (!/^(handoff|launch)-[a-f0-9]{32}\.(json|html)$/.test(name)) continue;
      const file = path.join(config.profilesPath, name);
      if (Date.now() - fs.statSync(file).mtimeMs > 60 * 1000) fs.rmSync(file, { force: true });
    }
  } catch (_) {}
}

function launch(message) {
  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
  if (!message || message.action !== 'launch') throw new Error('Unsupported action.');
  cleanupStaleHandoffs(config);

  const userId = String(message.userId || '');
  const orgId = String(message.orgId || '');
  if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(userId)) throw new Error('Invalid Salesforce User ID.');
  if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(orgId)) throw new Error('Invalid Salesforce Organization ID.');

  const orgOrigin = validateSalesforceOrigin(message.orgOrigin);
  const username = String(message.username || '').slice(0, 254);
  const userName = cleanLabel(message.userName, username || 'Salesforce User');
  const orgLabel = cleanLabel(message.orgLabel, new URL(orgOrigin).hostname);
  const env = ['production', 'sandbox', 'developer', 'scratch'].includes(message.env) ? message.env : '';
  // Optional Experience Cloud site: log in to the site as the user instead of
  // the internal app. Needs the site (Network) ID and the user's Contact ID.
  const net = message.network || null;
  const network = net && /^0DB[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(String(net.id || '')) &&
    /^003[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(String(net.contactId || ''))
    ? { id: String(net.id), contactId: String(net.contactId), name: cleanLabel(net.name, 'Experience site') } : null;
  // Optional window placement, used to tile several users side by side.
  const place = message.window || null;
  const inRange = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const windowArgs = place && inRange(place.x, -20000, 20000) && inRange(place.y, -20000, 20000) &&
    inRange(place.w, 300, 10000) && inRange(place.h, 200, 10000)
    ? [`--window-position=${place.x},${place.y}`, `--window-size=${place.w},${place.h}`] : [];

  // The key includes a fingerprint of the extension's permissions: Edge disables
  // an unpacked extension in an existing profile when its permissions grow, and
  // nobody can approve that inside an isolated window.
  const permKey = /^[a-f0-9]{12}$/.test(String(message.permissionsKey || '')) ? String(message.permissionsKey) : '';
  const key = crypto.createHash('sha256')
    .update(`${orgId.toLowerCase()}|${userId.toLowerCase()}${permKey ? '|p' + permKey : ''}${network ? '|n' + network.id.slice(0, 15).toLowerCase() : ''}`)
    .digest('hex').slice(0, 24);
  const profileDir = path.join(config.profilesPath, key);
  const existed = fs.existsSync(path.join(profileDir, 'Default'));
  fs.mkdirSync(profileDir, { recursive: true });

  fs.writeFileSync(path.join(profileDir, 'sf-session-manager.json'), JSON.stringify({
    profileKey: key, orgId, userId, username, userName, orgLabel, orgOrigin, env, network,
    updatedAt: new Date().toISOString()
  }, null, 2), 'utf8');

  const label = `SF | ${orgLabel} · ${userName}${network ? ` · ${network.name}` : ''}`;
  // Salesforce serves Lightning Setup on the org's my.salesforce-setup.com
  // host. Use that same host for the Setup user record; sending this URL to
  // my.salesforce.com can bounce to a separate login flow and lose the admin
  // Setup session.
  const setupOrigin = orgOrigin.replace(/\.my\.salesforce\.com$/i, '.my.salesforce-setup.com');
  const loginAsUrl = `${setupOrigin}/lightning/setup/ManageUsers/page?address=${encodeURIComponent('/' + userId)}`;
  // Admin session handoff (never on the command line, never logged): see the
  // sign-in page below, which signs in via frontdoor and then runs Salesforce's
  // own Login As.
  const sid = String(message.sid || '');
  const extensionId = /^[a-p]{32}$/.test(String(message.extensionId || '')) ? String(message.extensionId) : '';
  let startUrl = loginAsUrl;
  let handoffUsed = false;
  let landingUsed = null;
  if (/^[A-Za-z0-9!._-]{20,512}$/.test(sid)) {
    // Optional landing page (same page the admin was on). Must be a plain
    // relative path on this org; anything else falls back to the home page.
    let landing = '/lightning/page/home';
    const requested = String(message.landingPath || '');
    if (requested) {
      try {
        const probe = new URL(requested, 'https://landing.invalid');
        if (requested.startsWith('/') && !requested.startsWith('//') && !requested.includes('\\') &&
            probe.origin === 'https://landing.invalid' && requested.length <= 1500 &&
            !/^\/(secur|servlet)\//i.test(requested)) landing = requested;
      } catch (_) {}
    }
    const suUrl = network
      ? `${orgOrigin}/servlet/servlet.su?oid=${encodeURIComponent(orgId)}` +
        `&retURL=${encodeURIComponent('/' + network.contactId)}` +
        `&sunetworkid=${encodeURIComponent(network.id)}` +
        `&sunetworkuserid=${encodeURIComponent(userId)}`
      : `${orgOrigin}/servlet/servlet.su?oid=${encodeURIComponent(orgId)}` +
        `&suorgadminid=${encodeURIComponent(userId)}` +
        `&retURL=${encodeURIComponent('/' + userId)}` +
        `&targetURL=${encodeURIComponent(landing)}`;
    // Sign-in page written by the host and opened straight from disk. It does
    // not depend on the extension being loaded in the new profile (first-run
    // profiles can open their first tab before it is, and a stopped extension
    // would otherwise strand the window). It POSTs the admin session to
    // frontdoor and is deleted again ~20 s later. Never logged, never on the
    // command line.
    const signInFile = path.join(config.profilesPath, `launch-${crypto.randomBytes(16).toString('hex')}.html`);
    const retUrl = new URL(suUrl);
    const esc = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    fs.writeFileSync(signInFile, `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(label)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#101923;color:#f5f7fa;font:16px Segoe UI,Arial,sans-serif}</style></head>
<body><p>Preparing ${esc(userName)}…</p>
<form id="f" method="POST" action="${esc(orgOrigin)}/secur/frontdoor.jsp">
<input type="hidden" name="sid" value="${esc(sid)}">
<input type="hidden" name="retURL" value="${esc(retUrl.pathname + retUrl.search)}">
<noscript><button type="submit">Continue</button></noscript>
</form>
<script>
// Wait (up to ~6 s) until the SF Session Manager extension answers in this new
// profile, so its logout guard can arm itself before we leave this page; then
// sign in regardless.
(function () {
  var ext = ${JSON.stringify(extensionId)}, form = document.getElementById('f'), sent = false, tries = 0;
  function go() { if (!sent) { sent = true; form.submit(); } }
  function probe() {
    if (sent) return;
    if (!ext || tries++ > 15) return go();
    var s = document.createElement('script');
    s.src = 'chrome-extension://' + ext + '/ping.js?' + tries;
    s.onload = function () { setTimeout(go, 700); };
    s.onerror = function () { s.remove(); setTimeout(probe, 400); };
    document.head.appendChild(s);
  }
  probe();
})();
</script>
</body></html>`, { encoding: 'utf8', mode: 0o600 });
    // The fragment never leaves the browser; the extension in the new profile
    // reads it for the window banner.
    startUrl = pathToFileURL(signInFile).href + '#' +
      new URLSearchParams({
        org: orgLabel, user: userName, username, env, key,
        // Lets the window retry Salesforce's Login As if it fails or loops.
        host: orgOrigin, su: retUrl.pathname + retUrl.search
      }).toString();
    landingUsed = landing;
    const cleaner = spawn(process.execPath,
      ['-e', "setTimeout(()=>{try{require('fs').rmSync(process.argv[1],{force:true})}catch(e){}},20000)", signInFile],
      { detached: true, stdio: 'ignore', windowsHide: true });
    cleaner.unref();
    handoffUsed = true;
  }
  // Load only SF Session Manager so unrelated extensions cannot inject tabs/windows.
  const args = [
    `--user-data-dir=${profileDir}`,
    `--disable-extensions-except=${config.extensionPath}`,
    `--load-extension=${config.extensionPath}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    ...windowArgs,
    startUrl
  ];

  const child = spawn(config.chromePath, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();

  log(`launch profile=${key} org=${orgId} user=${userId} existed=${existed} handoff=${handoffUsed}`);
  appendActivity({
    type: 'launch', level: 'info', message: `Login As ${userName}`, org: orgLabel, user: userName, username,
    detail: `${existed ? 'Existing' : 'New'} isolated profile` +
      (handoffUsed ? ', admin session handed over' : ', manual sign-in (no session available)') +
      (landingUsed && landingUsed !== '/lightning/page/home' ? `, page ${landingUsed}` : '')
  });
  return { ok: true, profileKey: key, reusedProfile: existed, message: (existed ? 'Existing isolated profile opened' : 'New isolated profile created') + (handoffUsed ? ' and signing in as the selected user.' : '.') };
}

let buffer = Buffer.alloc(0);
let handled = false;
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  if (handled || buffer.length < 4) return;
  const length = buffer.readUInt32LE(0);
  if (length > 1024 * 1024) {
    handled = true; writeMessage({ ok: false, error: 'Request too large.' }); process.exit(1); return;
  }
  if (buffer.length < length + 4) return;
  handled = true;
  try {
    const request = JSON.parse(buffer.subarray(4, 4 + length).toString('utf8'));
    writeMessage(handle(request));
  } catch (error) {
    log(`ERROR ${error.stack || error.message}`);
    appendActivity({ type: 'error', level: 'error', message: error.message || 'Native host error', detail: 'while handling a request' });
    writeMessage({ ok: false, error: error.message || 'Unknown native host error.' });
  }
});
process.stdin.on('end', () => { if (!handled) process.exit(0); });
process.stdin.on('error', error => { log(`STDIN ERROR ${error.message}`); process.exit(1); });
