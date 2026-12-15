'use strict';
const $ = id => document.getElementById(id);
const state = { orgs: [], selected: null, users: [], truncated: false, remote: null, recentIds: [], launching: null, tab: 'orgs', usersOpen: false, facets: null, hideIntegration: true };
const activity = { entries: [], filter: 'all' };
const RELEASES_API = 'https://api.github.com/repos/aman-dhakar-191/SF-Session-Manager/releases/latest';
const RELEASES_PAGE = 'https://github.com/aman-dhakar-191/SF-Session-Manager/releases';
let latestRelease = null;

function logEvent(entry) {
  try { chrome.runtime.sendMessage({ type: 'SFSM_LOG', entry }).catch(() => {}); } catch (_) {}
}

function make(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function status(el, message, error = false) { el.textContent = message; el.classList.toggle('error', error); }

let toastTimer;
// Plain-language versions of errors the browser reports about the local helper.
function friendlyError(message) {
  const m = String(message || '');
  if (/native messaging host not found/i.test(m)) return 'The local helper isn\'t set up for this extension. Run setup.ps1 again with the extension ID shown in edge://extensions, then restart Edge.';
  if (/forbidden/i.test(m) && /native/i.test(m)) return 'The local helper doesn\'t allow this extension ID. Run setup.ps1 again with the ID shown in edge://extensions, then restart Edge.';
  if (/native host has exited|error when communicating with the native messaging host/i.test(m)) return 'The local helper stopped unexpectedly. Check that Node.js is installed (node --version in PowerShell), then try again. Details are in host.log.';
  if (/session (has )?expired|invalid_session_id/i.test(m)) return 'Your Salesforce session for this org has ended. Sign in again in your admin tab, then click Reload tab & rescan.';
  return m;
}

function toast(message, error = false) {
  const t = $('toast');
  t.textContent = error ? friendlyError(message) : message; t.hidden = false; t.classList.toggle('error', error);
  clearTimeout(toastTimer);
  if (!error) toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}

function envLabel(host) {
  const h = String(host || '').toLowerCase();
  if (h.includes('.sandbox.')) return 'Sandbox';
  if (h.includes('.scratch.')) return 'Scratch org';
  if (h.includes('.develop.') || h.includes('.trailblaze.')) return 'Developer';
  return null;
}
// Environment shown on the Login As window banner.
function orgEnv(org) {
  const label = envLabel(org.orgHost);
  if (label === 'Scratch org') return 'scratch';
  if (org.isSandbox || label === 'Sandbox') return 'sandbox';
  if (label === 'Developer' || /developer/i.test(org.orgType || '')) return 'developer';
  return org.isSandbox === false ? 'production' : '';
}
const shortHost = host => String(host || '').replace(/\.my\.salesforce\.com$/i, '');
function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
function hue(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/* The page the admin tab is on, as a relative path, so the target user can
   land on the same record/page. Only Salesforce app pages qualify. */
function landingPathFor(org) {
  try {
    const u = new URL(org.url || '');
    const host = u.hostname.toLowerCase();
    const ok = host.endsWith('.lightning.force.com') || host.endsWith('.my.salesforce.com') || host.endsWith('.my.salesforce-setup.com');
    if (u.protocol !== 'https:' || !ok) return null;
    const path = u.pathname + u.search;
    if (path === '/' || path.startsWith('//') || /^\/(secur|servlet)\//i.test(path) || path.length > 1500) return null;
    return path;
  } catch (_) { return null; }
}

/* Reads the admin's CURRENT tab (not the one captured at scan time), so the page
   link follows whatever record or list the admin has open now. */
async function liveLandingPath(org) {
  const apiHost = host => host.endsWith('.lightning.force.com') ? host.replace(/\.lightning\.force\.com$/, '.my.salesforce.com')
    : host.endsWith('.my.salesforce-setup.com') ? host.replace(/\.my\.salesforce-setup\.com$/, '.my.salesforce.com') : host;
  let orgHost = '';
  try { orgHost = new URL(org.apiOrigin).hostname.toLowerCase(); } catch (_) {}
  let tab = null;
  try {
    const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    tab = active.find(t => { try { return apiHost(new URL(t.url).hostname.toLowerCase()) === orgHost; } catch (_) { return false; } }) || null;
    if (!tab && org.tabId != null) tab = await chrome.tabs.get(org.tabId);
  } catch (_) {}
  return landingPathFor(tab ? { url: tab.url } : org);
}

async function refreshLanding() {
  if (state.tab !== 'orgs' || !state.usersOpen || !state.selected) return;
  const landing = await liveLandingPath(state.selected);
  const rec = String(landing || '').match(/^\/lightning\/r\/([A-Za-z][A-Za-z0-9_]{0,79})\/([A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?)\/view/);
  const record = rec ? { object: rec[1], id: rec[2] } : null;
  if ((record?.id || null) !== (state.record?.id || null)) { state.record = record; renderUsers(); }
  $('same-page-row').hidden = !landing;
  $('same-path').textContent = landing ? decodeURIComponent(landing).slice(0, 120) : '';
  $('same-path').title = landing || '';
}

/* ---------- Orgs ---------- */
function activeOrgOrigin(url) {
  try {
    const parsed = new URL(url || '');
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('.lightning.force.com')) {
      return `https://${host.replace(/\.lightning\.force\.com$/, '.my.salesforce.com')}`;
    }
    if (host.endsWith('.my.salesforce-setup.com')) {
      return `https://${host.replace(/\.my\.salesforce-setup\.com$/, '.my.salesforce.com')}`;
    }
    if (host.endsWith('.my.salesforce.com')) return parsed.origin;
    return null;
  } catch (_) {
    return null;
  }
}

function compareOrgs(a, b) {
  return (b.status === 'authenticated') - (a.status === 'authenticated') ||
    String(a.orgName || a.orgHost).localeCompare(String(b.orgName || b.orgHost));
}

async function orderOrgsByActiveTab(orgs) {
  const ordered = [...orgs].sort(compareOrgs);
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const origin = activeOrgOrigin(activeTab?.url);
    const index = origin ? ordered.findIndex(org =>
      String(org.apiOrigin || '').toLowerCase() === origin.toLowerCase()) : -1;
    if (index > 0) ordered.unshift(ordered.splice(index, 1)[0]);
  } catch (error) {
    console.error('SFSM active org ordering failed:', error.message);
  }
  return ordered;
}

async function prioritizeActiveOrg() {
  if (state.tab !== 'orgs' || state.usersOpen || !state.orgs.length) return;
  const ordered = await orderOrgsByActiveTab(state.orgs);
  if (ordered.some((org, index) => org !== state.orgs[index])) {
    state.orgs = ordered;
    renderOrgs();
  }
}

async function scan() {
  const refresh = $('refresh');
  refresh.classList.add('spin');
  $('orgs').replaceChildren(); $('org-count').textContent = '';
  status($('status'), 'Checking Salesforce sessions…');
  try {
    const result = await chrome.runtime.sendMessage({ type: 'SFSM_DISCOVER_TABS' });
    if (!Array.isArray(result)) throw new Error(result?.error || 'Could not scan tabs.');
    state.orgs = await orderOrgsByActiveTab(result);
    $('org-count').textContent = `${result.filter(o => o.status === 'authenticated').length} of ${result.length} signed in`;
    if (!result.length) { status($('status'), 'No Salesforce tabs are open. Open Salesforce in this browser, then press ↻ at the top.'); return; }
    status($('status'), '');
    renderOrgs();
    loadReconnects();
    const ready = result.filter(o => o.status === 'authenticated').length;
    logEvent({ type: 'scan', level: 'info', message: `Scanned Salesforce tabs: ${ready} of ${result.length} orgs ready` });
    result.filter(o => o.status !== 'authenticated').forEach(o => logEvent({
      type: 'scan', level: 'warn', message: 'Org session problem', org: o.orgName || shortHost(o.orgHost), detail: o.error || 'Session unavailable'
    }));
  } catch (e) {
    status($('status'), e.message, true);
  } finally {
    refresh.classList.remove('spin');
  }
}

/* ---------- Reconnect requests from signed-out Login As windows ---------- */
async function loadReconnects() {
  let entries = [];
  try {
    const r = await chrome.runtime.sendMessage({ type: 'SFSM_RECONNECTS' });
    if (r?.ok && Array.isArray(r.entries)) entries = r.entries;
  } catch (_) {}
  state.reconnects = entries;
  renderReconnects();
}

function renderReconnects() {
  const box = $('reconnects');
  box.replaceChildren();
  for (const entry of state.reconnects || []) {
    const org = state.orgs.find(o => String(o.apiOrigin || '').toLowerCase() === String(entry.orgOrigin || '').toLowerCase());
    const ready = org?.status === 'authenticated';
    const card = make('article', 'org-card reconnect');
    card.append(make('div', 'org-name', `${entry.userName || entry.username || 'A user'} was signed out`));
    card.append(make('div', 'muted', ready
      ? `${entry.orgLabel || shortHost(entry.orgOrigin)}: your admin session is back, so you can reconnect.`
      : `${entry.orgLabel || shortHost(entry.orgOrigin)}: sign in to this org in a tab, then rescan.`));
    const actions = make('div', 'actions');
    const go = make('button', 'primary', 'Reconnect');
    go.type = 'button';
    go.disabled = !ready || state.launching != null;
    go.addEventListener('click', async () => {
      go.disabled = true; go.textContent = 'Opening…';
      try {
        const result = await chrome.runtime.sendMessage({
          type: 'SFSM_LAUNCH',
          payload: {
            action: 'launch', userId: entry.userId, orgId: entry.orgId,
            username: entry.username, userName: entry.userName,
            orgLabel: entry.orgLabel, orgOrigin: org.origin, env: entry.env || orgEnv(org), network: entry.network || null
          }
        });
        if (!result?.ok) throw new Error(result?.error || 'Native host launch failed.');
        await chrome.runtime.sendMessage({ type: 'SFSM_RECONNECT_CLEAR', profileKey: entry.profileKey });
        toast(`${entry.userName}: reconnected in a new window. Close the signed-out one.`);
        logEvent({ type: 'launch', level: 'info', message: `Reconnected ${entry.userName}`, org: entry.orgLabel, user: entry.userName, username: entry.username });
        loadReconnects();
      } catch (e) {
        toast(e.message, true);
        go.disabled = false; go.textContent = 'Reconnect';
      }
    });
    const dismiss = make('button', 'secondary', 'Dismiss');
    dismiss.type = 'button';
    dismiss.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'SFSM_RECONNECT_CLEAR', profileKey: entry.profileKey });
      loadReconnects();
    });
    actions.append(go, dismiss);
    card.append(actions);
    box.append(card);
  }
}

function renderOrgs() {
  $('orgs').replaceChildren();
  for (const org of state.orgs) {
    const ok = org.status === 'authenticated';
    const name = org.orgName || shortHost(org.orgHost) || 'Salesforce org';
    const card = make('article', 'org-card' + (ok ? '' : ' dim'));
    const top = make('div', 'org-top');
    const dot = make('span', 'org-status');
    dot.title = ok ? 'Signed in' : 'Not signed in';
    const main = make('div', 'org-main');
    main.append(make('div', 'org-name', name));
    const line = make('div', 'org-line');
    const env = envLabel(org.orgHost);
    if (env) line.append(make('span', 'chip env', env));
    const who = ok && org.username ? org.username : shortHost(org.orgHost);
    const sub = make('span', 'muted', who);
    sub.title = ok ? `Signed in as ${org.username || ''}\n${org.orgHost || ''}` : (org.orgHost || '');
    line.append(sub);
    main.append(line);
    if (org.identityWarning) main.append(make('div', 'muted', org.identityWarning));
    if (!ok) main.append(make('div', 'org-error', org.error || 'Not signed in. Reload this tab, then try again.'));

    const actions = make('div', 'actions');
    if (ok) {
      const users = make('button', 'primary small', 'Users');
      users.type = 'button';
      users.title = `Find a user in ${name} to log in as`;
      users.addEventListener('click', () => loadUsers(org));
      actions.append(users);
    } else {
      const reload = make('button', 'secondary small', 'Reload');
      reload.type = 'button';
      reload.title = 'Reload this Salesforce tab, then look again';
      reload.addEventListener('click', async () => {
        reload.disabled = true; reload.textContent = 'Reloading…';
        try { await chrome.tabs.reload(org.tabId); } catch (_) {}
        setTimeout(scan, 3000);
      });
      actions.append(reload);
    }
    const focus = make('button', 'icon-btn', '↗');
    focus.type = 'button';
    focus.title = 'Go to this tab';
    focus.setAttribute('aria-label', `Go to the ${name} tab`);
    focus.addEventListener('click', async () => {
      try {
        await chrome.tabs.update(org.tabId, { active: true });
        if (org.windowId != null) await chrome.windows.update(org.windowId, { focused: true });
      } catch (_) {}
    });
    actions.append(focus);
    top.append(dot, main, actions);
    card.append(top);
    $('orgs').append(card);
  }
}

/* ---------- Users ---------- */
const recentKey = org => `sfsm_recent_${org.orgId || org.orgHost}`;

async function loadRecents(org) {
  try {
    const data = await chrome.storage.local.get(recentKey(org));
    state.recentIds = Array.isArray(data[recentKey(org)]) ? data[recentKey(org)] : [];
  } catch (_) { state.recentIds = []; }
}
async function saveRecent(org, userId) {
  state.recentIds = [userId, ...state.recentIds.filter(id => id !== userId)].slice(0, 4);
  try { await chrome.storage.local.set({ [recentKey(org)]: state.recentIds }); } catch (_) {}
}

function applyView() {
  $('orgs-view').hidden = !(state.tab === 'orgs' && !state.usersOpen);
  $('users-section').hidden = !(state.tab === 'orgs' && state.usersOpen && !state.compareOpen);
  $('compare-section').hidden = !(state.tab === 'orgs' && state.usersOpen && state.compareOpen);
  $('activity-view').hidden = state.tab !== 'activity';
  $('releases-view').hidden = state.tab !== 'releases';
  $('settings-view').hidden = state.tab !== 'settings';
  for (const name of ['orgs', 'activity', 'releases', 'settings']) {
    const on = state.tab === name;
    $(`tab-${name}`).classList.toggle('active', on);
    $(`tab-${name}`).setAttribute('aria-selected', String(on));
  }
}
function showView(users) { state.usersOpen = users; applyView(); }
function setTab(name) {
  state.tab = name;
  applyView();
  if (name === 'activity') loadActivity();
  if (name === 'releases') loadLatestRelease();
}

async function loadUsers(org) {
  state.selected = org; state.users = []; state.truncated = false; state.remote = null; state.facets = null;
  state.compareA = null; state.compareOpen = false; renderComparePick();
  state.multi = null; renderMultiBar();
  state.personaMatches = null; await loadPersonas();
  ['filter-profile', 'filter-role', 'filter-type'].forEach(id => { $(id).value = ''; });
  renderFilterCount();
  showView(true);
  $('selected-org').textContent = org.orgName || org.orgHost;
  $('selected-user').textContent = `Signed in as ${org.username || 'unknown user'}`;
  $('users').replaceChildren(); $('search').value = '';
  refreshLanding();
  $('toast').hidden = true;
  status($('user-status'), 'Loading active users…');
  try {
    await loadRecents(org);
    const result = await chrome.runtime.sendMessage({ type: 'SFSM_QUERY_USERS', apiOrigin: org.apiOrigin, facets: true });
    if (!result?.ok) throw new Error(result?.error || 'User query failed.');
    state.users = result.users || [];
    state.truncated = !!result.truncated;
    state.facets = result.facets || null;
    fillFilterMenus();
    status($('user-status'), '');
    renderUsers();
    $('search').focus();
    logEvent({ type: 'users', level: 'info', message: `Loaded ${state.users.length} active users`, org: org.orgName || shortHost(org.orgHost) });
  } catch (e) {
    status($('user-status'), e.message, true);
  }
}

function matches(user, q) {
  return `${user.Name} ${user.Username} ${user.Profile?.Name || ''}`.toLowerCase().includes(q);
}

/* ---------- User filters ---------- */
const INTEGRATION_PROFILE = /integration|api only/i;
const isIntegrationUser = u => u.UserType === 'AutomatedProcess' || INTEGRATION_PROFILE.test(u.Profile?.Name || '');

function currentFilters() {
  return {
    profile: $('filter-profile').value,
    role: $('filter-role').value,
    type: $('filter-type').value,
    hideIntegration: $('filter-hide-int').checked
  };
}
// True when a menu narrows the list (the integration box is on by default and
// does not count, so recents still show).
const filtersActive = f => !!(f.profile || f.role || f.type);

function passesFilters(user, f) {
  if (f.profile && (user.Profile?.Name || '') !== f.profile) return false;
  if (f.role === '(none)' && user.UserRole?.Name) return false;
  if (f.role && f.role !== '(none)' && (user.UserRole?.Name || '') !== f.role) return false;
  if (f.type === 'internal' && user.UserType !== 'Standard') return false;
  if (f.type === 'external' && user.UserType === 'Standard') return false;
  if (f.hideIntegration && isIntegrationUser(user)) return false;
  return true;
}

function fillMenu(id, allLabel, names, extra) {
  const select = $(id);
  const keep = select.value;
  select.replaceChildren(new Option(allLabel, ''));
  if (extra) select.append(new Option(extra[1], extra[0]));
  names.forEach(n => select.append(new Option(n, n)));
  select.value = [...select.options].some(o => o.value === keep) ? keep : '';
}

function fillFilterMenus() {
  const fromUsers = key => [...new Set(state.users.map(u => u[key]?.Name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const profiles = state.facets?.profiles || fromUsers('Profile');
  const roles = state.facets?.roles || fromUsers('UserRole');
  fillMenu('filter-profile', 'All profiles', profiles);
  fillMenu('filter-role', 'All roles', roles, ['(none)', 'No role']);
}

const searchKey = (q, f) => JSON.stringify([q, f.profile, f.role, f.type, f.hideIntegration]);

// Users matching the search box and filters: the loaded list, plus (when the
// org has more active users than were loaded) the results of a Salesforce-side
// search with the same search and filters.
function visibleUsers(q) {
  const f = currentFilters();
  const local = state.users.filter(u => matches(u, q) && passesFilters(u, f));
  if (state.remote?.key !== searchKey(q, f)) return local;
  const seen = new Set(local.map(u => u.Id));
  return [...local, ...state.remote.users.filter(u => !seen.has(u.Id) && passesFilters(u, f))]
    .sort((a, b) => String(a.Name).localeCompare(String(b.Name)));
}

// Whether the loaded list may be missing matches, so Salesforce should be asked.
function needsRemote(q, f) {
  return state.truncated && (q.length >= 2 || filtersActive(f));
}

let remoteTimer;
let remoteSeq = 0;
function searchOrgUsers() {
  clearTimeout(remoteTimer);
  const org = state.selected;
  const q = $('search').value.trim().toLowerCase();
  const f = currentFilters();
  const key = searchKey(q, f);
  if (!org || !needsRemote(q, f) || state.remote?.key === key) return;
  remoteTimer = setTimeout(async () => {
    const seq = ++remoteSeq;
    status($('user-status'), 'Searching all active users in this org…');
    try {
      const result = await chrome.runtime.sendMessage({ type: 'SFSM_QUERY_USERS', apiOrigin: org.apiOrigin, search: q.length >= 2 ? q : '', filters: f });
      if (seq !== remoteSeq || state.selected !== org) return;
      if (!result?.ok) throw new Error(result?.error || 'User search failed.');
      state.remote = { key, users: result.users || [], truncated: !!result.truncated };
      status($('user-status'), '');
      if (searchKey($('search').value.trim().toLowerCase(), currentFilters()) === key) renderUsers();
    } catch (e) {
      if (seq === remoteSeq) status($('user-status'), e.message, true);
    }
  }, 350);
}

// Role, email and manager on each card. A missing value says so plainly,
// so an empty line never looks like the panel failed to load it.
function userFacts(user) {
  const facts = make('dl', 'user-facts');
  const rows = [
    ['Role', user.UserRole?.Name, 'No role'],
    ['Email', user.Email, 'No email'],
    ['Manager', user.Manager?.Name, 'No manager']
  ];
  for (const [label, value, empty] of rows) {
    const dd = make('dd', value ? '' : 'empty', value || empty);
    if (value) dd.title = value;
    facts.append(make('dt', '', label), dd);
  }
  return facts;
}

function userCard(user) {
  const card = make('article', 'user-card');
  if (state.multi) {
    const box = make('input', 'multi-check');
    box.type = 'checkbox';
    box.checked = state.multi.has(user.Id);
    box.setAttribute('aria-label', `Pick ${user.Name}`);
    box.disabled = !box.checked && state.multi.size >= MULTI_MAX;
    box.addEventListener('change', () => {
      if (box.checked) state.multi.set(user.Id, user); else state.multi.delete(user.Id);
      renderMultiBar(); renderUsers();
    });
    card.append(box);
  }
  const avatar = make('div', 'avatar', initials(user.Name));
  avatar.style.background = `hsl(${hue(user.Username || user.Name)} 45% 42%)`;
  const info = make('div', 'user-info');
  const nameRow = make('div', 'user-name-row');
  nameRow.append(make('div', 'user-name', user.Name));
  const saved = (state.personas || []).some(p => p.username === user.Username);
  const star = make('button', `star${saved ? ' on' : ''}`, saved ? '★' : '☆');
  star.type = 'button';
  star.title = saved ? `${user.Name} is a saved persona` : `Save ${user.Name} as a persona you can open in any org`;
  star.setAttribute('aria-label', star.title);
  star.addEventListener('click', () => { if (!saved) savePersona(user); });
  nameRow.append(star);
  info.append(nameRow);
  const sub = make('div', 'user-sub', user.Username);
  sub.title = user.Username;
  info.append(sub);
  const chips = make('div', 'user-chips');
  if (user.Profile?.Name) {
    const id = user.Profile.Id;
    const chip = make(PROFILE_ID.test(id || '') ? 'button' : 'span', 'chip', user.Profile.Name);
    if (chip.tagName === 'BUTTON') {
      chip.type = 'button';
      chip.classList.add('chip-link');
      chip.title = `Open the ${user.Profile.Name} profile in Setup`;
      chip.addEventListener('click', () => openInSetup(state.selected, `/lightning/setup/EnhancedProfiles/page?address=${encodeURIComponent(`/${id}`)}`));
    }
    chips.append(chip);
  }
  if (user.UserType && user.UserType !== 'Standard') chips.append(make('span', 'chip', user.UserType));
  if (chips.children.length) info.append(chips);
  info.append(userFacts(user));

  const btn = make('button', 'primary', 'Login As');
  btn.type = 'button';
  btn.disabled = state.launching != null;
  btn.addEventListener('click', () => launchProfile(state.selected, user, btn));
  const picked = state.compareA?.Id === user.Id;
  const cmp = make('button', `link-btn${picked ? ' on' : ''}`, picked ? 'Picked to compare' : 'Compare');
  cmp.type = 'button';
  cmp.title = state.compareA ? `Compare ${state.compareA.Name} with ${user.Name}` : `Compare ${user.Name}'s access with another user`;
  cmp.addEventListener('click', () => pickForCompare(user));
  const details = make('button', 'link-btn', 'Details');
  details.type = 'button';
  details.hidden = !USER_ID.test(user.Id || '');
  details.title = `Open ${user.Name}'s user record in Setup`;
  details.addEventListener('click', () => openInSetup(state.selected, `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${user.Id}?noredirect=1&isUserEntityOverride=1`)}`));
  const more = make('div', 'user-more');
  more.append(details, cmp);
  if (isSiteUser(user)) {
    const site = make('button', 'link-btn', 'Site login');
    site.type = 'button';
    site.title = `Log in to an Experience Cloud site as ${user.Name}`;
    site.disabled = state.launching != null;
    site.addEventListener('click', () => openSiteLogin(state.selected, user, site, card));
    more.append(site);
  }
  if (state.record) {
    const why = make('button', 'link-btn', `Access to this ${state.record.object}`);
    why.type = 'button';
    why.title = `Why can ${user.Name} see (or not see) the ${state.record.object} open in your tab?`;
    why.addEventListener('click', () => openRecordAccess(user, state.record));
    more.append(why);
  }
  if (state.multi) card.classList.add('picking');
  card.append(avatar, info, btn, more);
  return card;
}

/* ---------- Open a Setup page in the admin's own window ---------- */
const PROFILE_ID = /^00e[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const SF_HOST = /^[a-z0-9.-]+\.(?:salesforce|force|salesforce-setup)\.com$/i;
function setupOrigin(org) {
  // Prefer the host the admin tab is on (lightning.force.com), else the API host.
  for (const u of [org?.url, org?.origin, org?.apiOrigin]) {
    try {
      const url = new URL(u);
      if (url.protocol === 'https:' && SF_HOST.test(url.hostname)) return url.origin;
    } catch (_) {}
  }
  return null;
}
async function openInSetup(org, path) {
  const origin = setupOrigin(org);
  if (!origin || !path.startsWith('/lightning/setup/')) { toast('Could not find this org\'s address.', true); return; }
  const url = origin + path;
  try {
    let tab = null;
    if (org.tabId != null) { try { tab = await chrome.tabs.get(org.tabId); } catch (_) {} }
    await chrome.tabs.create(tab ? { url, windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id } : { url });
  } catch (e) {
    toast(friendlyError(e.message || String(e)), true);
  }
}

function renderUsers() {
  const box = $('users');
  box.replaceChildren();
  const q = $('search').value.trim().toLowerCase();
  const f = currentFilters();
  const narrowed = !!q || filtersActive(f);
  const list = visibleUsers(q);
  const pending = needsRemote(q, f) && state.remote?.key !== searchKey(q, f);
  if (state.personaMatches) {
    const pm = state.personaMatches;
    const head = make('div', 'group-label');
    const clear = make('button', 'text-button', 'Show all users');
    clear.type = 'button';
    clear.addEventListener('click', () => { state.personaMatches = null; renderUsers(); });
    head.append(make('span', null, `MATCHES FOR ${pm.label.toUpperCase()}`), clear);
    box.append(head);
    if (!pm.matches.length) box.append(make('div', 'empty', 'No active user here matches this persona.'));
    pm.matches.forEach((m, i) => {
      const card = userCard(m.user);
      card.querySelector('.user-info')?.append(make('div', 'muted small-note', `${i === 0 ? 'Best match: ' : ''}${m.why}`));
      box.append(card);
    });
    return;
  }
  if (!list.length) {
    box.append(make('div', 'empty', pending ? 'Searching the whole org…' : 'No matching users.'));
    return;
  }

  if (!narrowed) {
    const recents = state.recentIds.map(id => state.users.find(u => u.Id === id)).filter(Boolean);
    if (recents.length) {
      box.append(make('div', 'group-label', 'RECENT'));
      recents.forEach(u => box.append(userCard(u)));
    }
  }
  const label = make('div', 'group-label');
  label.append(make('span', null, q ? 'RESULTS' : 'ALL USERS'),
    make('span', null, narrowed
      ? (state.truncated ? `${list.length} found` : `${list.length} of ${state.users.length}`)
      : String(list.length)));
  box.append(label);
  list.forEach(u => box.append(userCard(u)));
  if (!narrowed && state.truncated) {
    box.append(make('div', 'note', `Showing the first ${state.users.length} active users. Type 2 or more letters, or pick a filter, to search all active users in the org.`));
  } else if (narrowed && state.remote?.key === searchKey(q, f) && state.remote.truncated) {
    box.append(make('div', 'note', 'More users match. Type more of the name or add a filter to narrow it down.'));
  }
}

/* ---------- Personas (saved users that work across orgs) ---------- */
const PERSONA_MAX = 20;
async function loadPersonas() {
  try { state.personas = (await chrome.storage.local.get('sfsm_personas')).sfsm_personas || []; } catch (_) { state.personas = []; }
  renderPersonas();
}
async function storePersonas() {
  await chrome.storage.local.set({ sfsm_personas: state.personas.slice(0, PERSONA_MAX) });
  renderPersonas(); renderUsers();
}

async function savePersona(user) {
  const suggested = user.Profile?.Name ? `${user.Profile.Name}${user.UserRole?.Name ? ` (${user.UserRole.Name})` : ''}` : user.Name;
  const label = (window.prompt(`Name this persona. It will find the matching user in any org, by username first, then profile and role.`, suggested) || '').trim().slice(0, 60);
  if (!label) return;
  if ((state.personas || []).length >= PERSONA_MAX) { toast(`You can keep up to ${PERSONA_MAX} personas. Remove one first.`, true); return; }
  state.personas = [...(state.personas || []), {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    label, username: user.Username, name: user.Name,
    profile: user.Profile?.Name || '', role: user.UserRole?.Name || ''
  }];
  await storePersonas();
  toast(`Saved "${label}". It shows above the user list in every org.`);
}

function renderPersonas() {
  const box = $('personas');
  box.replaceChildren();
  const list = state.personas || [];
  box.hidden = !list.length;
  if (!list.length) return;
  box.append(make('div', 'group-label', 'PERSONAS'));
  const row = make('div', 'user-chips');
  for (const p of list) {
    const chip = make('span', 'persona-chip');
    const open = make('button', 'persona-open', p.label);
    open.type = 'button';
    open.title = `Find the user matching ${p.name} (${p.profile || 'any profile'}) in this org`;
    open.addEventListener('click', () => findPersonaInOrg(p));
    const del = make('button', 'persona-del', '×');
    del.type = 'button';
    del.title = `Remove ${p.label}`;
    del.setAttribute('aria-label', del.title);
    del.addEventListener('click', async () => { state.personas = state.personas.filter(x => x.id !== p.id); await storePersonas(); });
    chip.append(open, del);
    row.append(chip);
  }
  box.append(row);
}

async function findPersonaInOrg(persona) {
  const org = state.selected;
  status($('user-status'), `Looking for ${persona.label} in this org…`);
  try {
    const r = await chrome.runtime.sendMessage({ type: 'SFSM_FIND_PERSONA', apiOrigin: org.apiOrigin, persona });
    if (!r?.ok) throw new Error(r?.error || 'Persona search failed.');
    status($('user-status'), '');
    state.personaMatches = { label: persona.label, matches: r.matches || [] };
    renderUsers();
  } catch (e) {
    status($('user-status'), friendlyError(e.message), true);
  }
}

/* ---------- Side by side ---------- */
const MULTI_MAX = 4;
function renderMultiBar() {
  $('multi-bar').hidden = !state.multi;
  $('multi-toggle').hidden = !!state.multi;
  if (!state.multi) return;
  const n = state.multi.size;
  $('multi-count').textContent = n ? `${n} picked${n >= MULTI_MAX ? ' (the most)' : ''}.` : `Pick 2 to ${MULTI_MAX} users.`;
  $('multi-open').disabled = n < 2 || state.launching != null;
}

// Screen tiles: 2 side by side, 3 in a row, 4 in a 2 x 2 grid.
function tiles(count) {
  const s = window.screen || {};
  const left = Number.isInteger(s.availLeft) ? s.availLeft : 0;
  const top = Number.isInteger(s.availTop) ? s.availTop : 0;
  const width = Math.max(800, Math.round(s.availWidth || 1600));
  const height = Math.max(600, Math.round(s.availHeight || 900));
  const cols = count === 4 ? 2 : count;
  const rows = count === 4 ? 2 : 1;
  const w = Math.floor(width / cols), h = Math.floor(height / rows);
  return Array.from({ length: count }, (_, i) => ({ x: left + (i % cols) * w, y: top + Math.floor(i / cols) * h, w, h }));
}

async function openSideBySide() {
  const org = state.selected;
  const users = [...state.multi.values()];
  if (users.length < 2 || state.launching) return;
  state.launching = 'multi';
  renderMultiBar();
  const landing = (!$('same-page-row').hidden && $('same-page').checked) ? await liveLandingPath(org) : null;
  const places = tiles(users.length);
  const failed = [];
  for (let i = 0; i < users.length; i++) {
    const user = users[i];
    $('multi-count').textContent = `Opening ${i + 1} of ${users.length}…`;
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'SFSM_LAUNCH',
        payload: {
          action: 'launch', userId: user.Id, orgId: org.orgId,
          username: user.Username, userName: user.Name,
          orgLabel: org.orgName || org.orgHost, orgOrigin: org.origin,
          env: orgEnv(org), landingPath: landing, window: places[i]
        }
      });
      if (!result?.ok) throw new Error(result?.error || 'Native host launch failed.');
      await saveRecent(org, user.Id);
    } catch (e) {
      failed.push(`${user.Name}: ${friendlyError(e.message)}`);
    }
  }
  state.launching = null;
  state.multi = null;
  renderMultiBar(); renderUsers();
  if (failed.length) toast(failed.join(' '), true);
  else toast(`Opened ${users.length} users side by side${landing ? ' on the same page' : ''}. A user whose window was already open keeps its old size and place.`);
}

/* ---------- Compare two users ---------- */
function renderComparePick() {
  const box = $('compare-pick');
  box.replaceChildren();
  box.hidden = !state.compareA;
  if (!state.compareA) return;
  box.append(make('span', null, `Comparing ${state.compareA.Name}. Pick a second user.`));
  const cancel = make('button', 'text-button', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => { state.compareA = null; renderComparePick(); renderUsers(); });
  box.append(cancel);
}

function pickForCompare(user) {
  if (!state.compareA || state.compareA.Id === user.Id) {
    state.compareA = state.compareA?.Id === user.Id ? null : user;
    renderComparePick(); renderUsers();
    return;
  }
  const a = state.compareA;
  state.compareA = null; renderComparePick();
  openCompare(a, user);
}

const PERM_SHORT = { Read: 'Read', Create: 'Create', Edit: 'Edit', Delete: 'Delete', ViewAllRecords: 'View all', ModifyAllRecords: 'Modify all' };
const permText = list => list.length ? list.map(p => PERM_SHORT[p] || p).join(', ') : 'No access';
const firstName = name => String(name || '').split(' ')[0] || name;

async function openCompare(a, b) {
  state.compareOpen = true; applyView();
  $('compare-title').textContent = `${a.Name} vs ${b.Name}`;
  $('compare-sub').textContent = 'Read only. Shows where the two users\' access differs, from their profiles, permission sets and permission set groups.';
  $('compare-body').replaceChildren();
  status($('compare-status'), 'Reading both users\' permissions…');
  try {
    const r = await chrome.runtime.sendMessage({ type: 'SFSM_COMPARE_USERS', apiOrigin: state.selected.apiOrigin, a: a.Id, b: b.Id });
    if (!r?.ok) throw new Error(r?.error || 'Comparison failed.');
    status($('compare-status'), '');
    renderCompare(r);
    logEvent({ type: 'info', level: 'info', message: `Compared ${a.Name} with ${b.Name}`, org: state.selected.orgName || shortHost(state.selected.orgHost) });
  } catch (e) {
    status($('compare-status'), friendlyError(e.message), true);
  }
}

function compareCsv(r) {
  const q = v => `"${String(v).replace(/"/g, '""')}"`;
  const rows = [['Kind', 'Item', r.a.Name, r.b.Name]];
  rows.push(['Profile', '', r.a.profile, r.b.profile], ['Role', '', r.a.role, r.b.role]);
  r.permissionSets.onlyA.forEach(n => rows.push(['Permission set', n, 'Yes', '']));
  r.permissionSets.onlyB.forEach(n => rows.push(['Permission set', n, '', 'Yes']));
  r.system.onlyA.forEach(n => rows.push(['System permission', n, 'Yes', '']));
  r.system.onlyB.forEach(n => rows.push(['System permission', n, '', 'Yes']));
  r.objects.forEach(o => rows.push(['Object', o.name, permText(o.a), permText(o.b)]));
  r.fields.forEach(f => rows.push(['Field', f.name, f.a, f.b]));
  return rows.map(row => row.map(q).join(',')).join('\r\n');
}

function renderCompare(r) {
  const body = $('compare-body');
  const A = firstName(r.a.Name), B = firstName(r.b.Name);
  const section = (title, count) => {
    const s = make('article', 'org-card compare-part');
    s.append(make('div', 'org-name', count == null ? title : `${title} (${count})`));
    body.append(s);
    return s;
  };
  const table = (parent, rows, cols) => {
    const t = make('table', 'compare-table');
    const head = make('tr');
    cols.forEach(c => head.append(make('th', null, c)));
    t.append(head);
    rows.forEach(row => { const tr = make('tr'); row.forEach(v => tr.append(make('td', null, v))); t.append(tr); });
    parent.append(t);
  };
  const who = section('Users');
  table(who, [['Profile', r.a.profile, r.b.profile], ['Role', r.a.role || 'No role', r.b.role || 'No role'], ['Type', r.a.type, r.b.type]], ['', A, B]);

  const diffList = (title, onlyA, onlyB) => {
    const s = section(title, onlyA.length + onlyB.length);
    if (!onlyA.length && !onlyB.length) { s.append(make('div', 'muted', 'No differences.')); return; }
    if (onlyA.length) { s.append(make('div', 'group-label', `ONLY ${A.toUpperCase()}`)); const c = make('div', 'user-chips'); onlyA.forEach(n => c.append(make('span', 'chip', n))); s.append(c); }
    if (onlyB.length) { s.append(make('div', 'group-label', `ONLY ${B.toUpperCase()}`)); const c = make('div', 'user-chips'); onlyB.forEach(n => c.append(make('span', 'chip', n))); s.append(c); }
  };
  diffList('Permission sets', r.permissionSets.onlyA, r.permissionSets.onlyB);
  diffList('System permissions', r.system.onlyA, r.system.onlyB);

  const objs = section('Object access', r.objects.length);
  if (r.objects.length) table(objs, r.objects.map(o => [o.name, permText(o.a), permText(o.b)]), ['Object', A, B]);
  else objs.append(make('div', 'muted', 'No differences.'));

  const SHOW = 150;
  const flds = section('Field access', r.fields.length);
  if (r.fields.length) {
    table(flds, r.fields.slice(0, SHOW).map(f => [f.name, f.a, f.b]), ['Field', A, B]);
    if (r.fields.length > SHOW) flds.append(make('div', 'note', `Showing ${SHOW} of ${r.fields.length}. Copy as CSV to see them all.`));
  } else flds.append(make('div', 'muted', 'No differences.'));

  if (r.capped) body.append(make('div', 'note', 'These users have a very large number of permissions, so some may be missing from this comparison.'));
  const actions = make('div', 'actions');
  const copy = make('button', 'secondary', 'Copy as CSV');
  copy.type = 'button';
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(compareCsv(r)); toast('Comparison copied. Paste it into Excel.'); }
    catch (_) { toast('Could not copy to the clipboard.', true); }
  });
  actions.append(copy);
  body.append(actions);
}

/* ---------- Why can this user see this record ---------- */
async function openRecordAccess(user, record) {
  state.compareOpen = true; applyView();
  $('compare-title').textContent = `Can ${user.Name} see this ${record.object}?`;
  $('compare-sub').textContent = 'Read only. Checks object permissions from their profile, permission sets and permission set groups, then the org-wide default, ownership, the role hierarchy, sharing rules, manual shares, teams and the parent record.';
  $('compare-body').replaceChildren();
  status($('compare-status'), 'Checking their access to the record…');
  try {
    const r = await chrome.runtime.sendMessage({ type: 'SFSM_RECORD_ACCESS', apiOrigin: state.selected.apiOrigin, userId: user.Id, recordId: record.id, object: record.object });
    if (!r?.ok) throw new Error(r?.error || 'Access check failed.');
    status($('compare-status'), '');
    renderRecordAccess(r);
  } catch (e) {
    status($('compare-status'), friendlyError(e.message), true);
  }
}

const CHECK_MARK = { grants: '✓', blocks: '✕', none: '–', unknown: '?' };
function accessChips(access) {
  const chips = make('div', 'user-chips');
  [['Read', access.read], ['Edit', access.edit], ['Delete', access.del]].forEach(([n, ok]) =>
    chips.append(make('span', `pill ${ok ? 'ok' : 'warn'}`, `${n}: ${ok ? 'yes' : 'no'}`)));
  return chips;
}
function checkList(checks) {
  const ul = make('ul', 'checks');
  checks.forEach(c => {
    const li = make('li', c.result);
    const mark = make('span', 'check-mark', CHECK_MARK[c.result] || '?');
    mark.setAttribute('aria-label', { grants: 'gives access', blocks: 'blocks access', none: 'gives nothing', unknown: 'not sure' }[c.result] || '');
    const text = make('div');
    text.append(make('div', 'check-title', c.title));
    if (c.detail) text.append(make('div', 'check-detail', c.detail));
    li.append(mark, text);
    ul.append(li);
  });
  return ul;
}

function renderRecordAccess(r) {
  const body = $('compare-body');
  const label = r.label || r.object;
  const verdict = make('article', 'org-card compare-part');
  const can = r.access.edit ? 'can see and edit' : r.access.read ? 'can see but not edit' : "can't see";
  verdict.append(make('div', 'org-name', `${r.user.Name} ${can} this ${label}.`));
  verdict.append(accessChips(r.access));
  verdict.append(make('div', 'muted small-note', [r.user.profile, r.user.role].filter(Boolean).join(' · ')));
  body.append(verdict);

  const checks = make('article', 'org-card compare-part');
  checks.append(make('div', 'org-name', `What I checked on this ${label}`));
  checks.append(checkList(r.checks || []));
  body.append(checks);

  for (let p = r.parent; p; p = p.parent) {
    const card = make('article', 'org-card compare-part parent-card');
    card.append(make('div', 'org-name', `Its parent ${p.label || p.object}${p.name ? `: ${p.name}` : ''}`));
    card.append(accessChips(p.access));
    card.append(checkList(p.checks || []));
    body.append(card);
  }
  body.append(make('div', 'note', 'The Read, Edit and Delete answers come from Salesforce itself. The checks explain why.'));
}

/* ---------- Experience Cloud sites ---------- */
const isSiteUser = u => u.UserType && !['Standard', 'Guest', 'AutomatedProcess', 'CsnOnly'].includes(u.UserType);

async function openSiteLogin(org, user, btn, card) {
  btn.disabled = true; btn.textContent = 'Finding sites…';
  try {
    const r = await chrome.runtime.sendMessage({ type: 'SFSM_USER_SITES', apiOrigin: org.apiOrigin, userId: user.Id });
    if (!r?.ok) throw new Error(r?.error || 'Could not read this user\'s sites.');
    const live = r.sites.filter(s => !s.status || s.status === 'Live');
    const sites = live.length ? live : r.sites;
    if (!sites.length) throw new Error(`${user.Name} isn't a member of any Experience Cloud site.`);
    if (sites.length === 1) {
      btn.textContent = 'Site login';
      await launchProfile(org, user, btn, { id: sites[0].id, contactId: r.contactId, name: sites[0].name });
      return;
    }
    // Several sites: let the admin pick one inside the card.
    card.querySelector('.site-picker')?.remove();
    const picker = make('div', 'site-picker');
    picker.append(make('div', 'muted small-note', 'Log in to which site?'));
    sites.forEach(s => {
      const b = make('button', 'secondary small', `${s.name}${s.status && s.status !== 'Live' ? ` (${s.status})` : ''}`);
      b.type = 'button';
      b.addEventListener('click', () => launchProfile(org, user, b, { id: s.id, contactId: r.contactId, name: s.name }));
      picker.append(b);
    });
    card.querySelector('.user-info')?.append(picker);
    btn.textContent = 'Site login'; btn.disabled = false;
  } catch (e) {
    toast(friendlyError(e.message), true);
    btn.textContent = 'Site login'; btn.disabled = false;
  }
}

async function launchProfile(org, user, btn, network = null) {
  if (state.launching) return;
  state.launching = user.Id;
  document.querySelectorAll('.user-card .primary').forEach(b => { b.disabled = true; });
  btn.textContent = 'Opening…';
  try {
    const landing = (!network && !$('same-page-row').hidden && $('same-page').checked) ? await liveLandingPath(org) : null;
    const result = await chrome.runtime.sendMessage({
      type: 'SFSM_LAUNCH',
      payload: {
        action: 'launch', userId: user.Id, orgId: org.orgId,
        username: user.Username, userName: user.Name,
        orgLabel: org.orgName || org.orgHost,
        orgOrigin: org.origin,
        env: orgEnv(org),
        landingPath: landing,
        network
      }
    });
    if (!result?.ok) throw new Error(result?.error || 'Native host launch failed.');
    toast(network
      ? `${user.Name}: opening the ${network.name} site as them. Close that window when done.`
      : `${user.Name}: ${result.message} Close that window when done.`);
    if (state.tab === 'activity') loadActivity();
    await saveRecent(org, user.Id);
  } catch (e) {
    toast(e.message, true);
  } finally {
    state.launching = null;
    renderUsers();
  }
}

/* ---------- Activity ---------- */
const dayKey = d => d.toDateString();
function dayLabel(d) {
  const today = new Date(), yesterday = new Date(Date.now() - 864e5);
  if (dayKey(d) === dayKey(today)) return 'Today';
  if (dayKey(d) === dayKey(yesterday)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
const TYPE_LABEL = { launch: 'Login As', scan: 'Scan', users: 'Users', 'logout-blocked': 'Logout blocked', error: 'Error', info: 'Info' };

async function loadActivity() {
  status($('activity-status'), 'Loading activity…');
  try {
    const r = await chrome.runtime.sendMessage({ type: 'SFSM_ACTIVITY', limit: 400 });
    if (!r?.ok) throw new Error(r?.error || 'Could not read the activity log.');
    activity.entries = r.entries || [];
    status($('activity-status'), '');
    renderActivity();
  } catch (e) {
    status($('activity-status'), `${e.message} (The log is kept by the native host.)`, true);
  }
}

function visibleActivity() {
  const q = $('activity-search').value.trim().toLowerCase();
  return activity.entries.filter(e => {
    if (activity.filter === 'launch' && e.type !== 'launch') return false;
    if (activity.filter === 'problem' && e.level === 'info') return false;
    return !q || [e.message, e.org, e.user, e.username, e.detail, e.type].join(' ').toLowerCase().includes(q);
  });
}

function renderActivity() {
  const box = $('activity');
  box.replaceChildren();
  const list = visibleActivity();
  if (!list.length) {
    box.append(make('div', 'empty', activity.entries.length ? 'Nothing matches this filter.' : 'No activity yet. Logins, scans and problems will show up here.'));
    return;
  }
  let lastDay = '';
  for (const e of list) {
    const when = new Date(e.t);
    const day = dayLabel(when);
    if (day !== lastDay) { box.append(make('div', 'day', day)); lastDay = day; }
    const card = make('article', `act-card ${e.level || 'info'}`);
    card.append(make('div', 'act-dot'));
    const main = make('div', 'act-main');
    main.append(make('div', 'act-title', e.message || '(no message)'));
    const who = [e.org, e.user && e.username ? `${e.user} · ${e.username}` : (e.user || e.username)].filter(Boolean).join(' · ');
    if (who) main.append(make('div', 'act-sub', who));
    if (e.detail) main.append(make('div', 'act-detail', e.detail));
    const meta = make('div', 'act-meta');
    const time = make('div', 'act-time', when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));
    time.title = when.toLocaleString();
    meta.append(time, make('span', 'chip', TYPE_LABEL[e.type] || e.type));
    card.append(main, meta);
    box.append(card);
  }
}

function exportActivity() {
  const cols = ['t', 'type', 'level', 'message', 'org', 'user', 'username', 'detail'];
  const csv = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const rows = [cols.join(','), ...visibleActivity().map(e => cols.map(c => csv(e[c])).join(','))];
  const url = URL.createObjectURL(new Blob([rows.join('\r\n')], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url; a.download = `sf-session-activity-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------- Releases ---------- */
function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value || ''));
  if (!match) throw new Error(`Unsupported release version: ${value || '(empty)'}`);
  return match.slice(1).map(Number);
}

function isNewerVersion(candidate, current) {
  const latest = parseVersion(candidate);
  const installed = parseVersion(current);
  for (let i = 0; i < latest.length; i++) {
    if (latest[i] !== installed[i]) return latest[i] > installed[i];
  }
  return false;
}

function renderLatestRelease(release) {
  const installedVersion = chrome.runtime.getManifest().version;
  const updateAvailable = isNewerVersion(release.tag_name, installedVersion);
  latestRelease = release;
  $('release-card').hidden = false;
  $('release-version').textContent = release.tag_name;
  $('release-date').textContent = release.published_at
    ? new Date(release.published_at).toLocaleDateString()
    : '';
  $('release-update').hidden = !updateAvailable;
  $('release-update').textContent = `Update available: you have v${installedVersion}.`;
  // Plain text: drop Markdown bold marks so "**minor**" reads as "minor".
  $('release-notes').textContent = String(release.body || 'No release notes were provided.').replace(/\*\*([^*]+)\*\*/g, '$1');
  $('release-open').textContent = updateAvailable
    ? `Get ${release.tag_name} on GitHub`
    : 'View release on GitHub';
  status(
    $('release-status'),
    updateAvailable ? 'A newer version is available.' : `You are up to date (v${installedVersion}).`
  );
}

async function loadLatestRelease() {
  const checkButton = $('release-check');
  checkButton.disabled = true;
  checkButton.textContent = 'Checking…';
  status($('release-status'), 'Checking GitHub for the latest release…');
  try {
    const response = await fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store'
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
    const release = await response.json();
    if (!release || typeof release.tag_name !== 'string' ||
        (release.body != null && typeof release.body !== 'string')) {
      throw new Error('GitHub returned an invalid release response.');
    }
    renderLatestRelease(release);
  } catch (error) {
    status($('release-status'), `Could not check for updates: ${error.message}`, true);
  } finally {
    checkButton.disabled = false;
    checkButton.textContent = 'Check again';
  }
}

$('tab-orgs').addEventListener('click', () => setTab('orgs'));
$('tab-activity').addEventListener('click', () => setTab('activity'));
$('tab-releases').addEventListener('click', () => setTab('releases'));
$('tab-settings').addEventListener('click', () => setTab('settings'));
// Left and right arrows move between tabs, as in any tab list.
$('tab-orgs').parentElement.addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const names = ['orgs', 'activity', 'releases', 'settings'];
  const next = names[(names.indexOf(state.tab) + (event.key === 'ArrowRight' ? 1 : names.length - 1)) % names.length];
  setTab(next);
  $(`tab-${next}`).focus();
});

// One-time tip about the separate window, until the admin dismisses it.
chrome.storage.local.get('sfsm_tip_seen').then(({ sfsm_tip_seen: seen }) => { $('tip').hidden = !!seen; }).catch(() => {});
$('tip-close').addEventListener('click', () => {
  $('tip').hidden = true;
  chrome.storage.local.set({ sfsm_tip_seen: true }).catch(() => {});
});

// Filters fold away behind one button that shows how many are on.
function renderFilterCount() {
  const f = currentFilters();
  const n = [f.profile, f.role, f.type].filter(Boolean).length;
  $('filters-count').textContent = String(n);
  $('filters-count').hidden = !n;
}
$('filters-toggle').addEventListener('click', () => {
  const open = $('user-filters').hidden;
  $('user-filters').hidden = !open;
  $('filters-toggle').setAttribute('aria-expanded', String(open));
});
$('release-check').addEventListener('click', loadLatestRelease);
$('release-open').addEventListener('click', async () => {
  if (!latestRelease) return;
  const url = `${RELEASES_PAGE}/tag/${encodeURIComponent(latestRelease.tag_name)}`;
  try {
    await chrome.tabs.create({ url });
  } catch (error) {
    status($('release-status'), `Could not open the GitHub release: ${error.message}`, true);
  }
});
$('activity-refresh').addEventListener('click', loadActivity);
$('activity-export').addEventListener('click', exportActivity);
$('activity-clear').addEventListener('click', async () => {
  if (!confirm('Clear the whole activity log? This cannot be undone.')) return;
  const r = await chrome.runtime.sendMessage({ type: 'SFSM_ACTIVITY_CLEAR' });
  if (!r?.ok) { status($('activity-status'), r?.error || 'Could not clear the log.', true); return; }
  loadActivity();
});
$('activity-search').addEventListener('input', renderActivity);
document.querySelectorAll('.filter').forEach(btn => btn.addEventListener('click', () => {
  activity.filter = btn.dataset.filter;
  document.querySelectorAll('.filter').forEach(b => b.classList.toggle('active', b === btn));
  renderActivity();
}));

chrome.tabs.onActivated.addListener(() => {
  refreshLanding();
  prioritizeActiveOrg();
});
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url || info.status === 'complete') {
    refreshLanding();
    prioritizeActiveOrg();
  }
});
window.addEventListener('focus', () => {
  refreshLanding();
  prioritizeActiveOrg();
  loadReconnects();
});

$('refresh').addEventListener('click', scan);
$('back').addEventListener('click', () => { showView(false); $('toast').hidden = true; });
$('compare-back').addEventListener('click', () => { state.compareOpen = false; applyView(); });
$('multi-toggle').addEventListener('click', () => { state.multi = new Map(); renderMultiBar(); renderUsers(); });
$('multi-cancel').addEventListener('click', () => { state.multi = null; renderMultiBar(); renderUsers(); });
$('multi-open').addEventListener('click', openSideBySide);
$('search').addEventListener('input', () => { state.personaMatches = null; renderUsers(); searchOrgUsers(); });
['filter-profile', 'filter-role', 'filter-type', 'filter-hide-int'].forEach(id =>
  $(id).addEventListener('change', () => {
    if (id === 'filter-hide-int') chrome.storage.local.set({ sfsm_hide_integration: $(id).checked }).catch(() => {});
    renderFilterCount(); renderUsers(); searchOrgUsers();
  }));
chrome.storage.local.get('sfsm_hide_integration').then(({ sfsm_hide_integration: v }) => {
  if (typeof v === 'boolean') $('filter-hide-int').checked = v;
}).catch(() => {});
// The same switch shows on the org list and above the user list.
const fieldToggles = () => [...document.querySelectorAll('.fields-toggle')];
chrome.storage.local.get('sfsmFieldsAdmin').then(({ sfsmFieldsAdmin: v }) => { fieldToggles().forEach(b => { b.checked = !!v; }); }).catch(() => {});
fieldToggles().forEach(box => box.addEventListener('change', () => {
  const on = box.checked;
  fieldToggles().forEach(b => { b.checked = on; });
  // Turning the switch on also shows the names, so there is no second step.
  chrome.storage.local.set(on ? { sfsmFieldsAdmin: true, sfsmFieldsShown: true } : { sfsmFieldsAdmin: false }).catch(() => {});
  toast(on ? 'Record pages now show each field\'s API name next to its label. Click a name for its details. If a record page was already open, refresh it once.' : 'Field details are off in this browser.');
}));
$('search').addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  const q = $('search').value.trim().toLowerCase();
  const list = visibleUsers(q);
  // Enter launches only when the search is unambiguous.
  if (q && list.length === 1) {
    const btn = $('users').querySelector('.user-card .primary');
    if (btn) btn.click();
  }
});
scan();
