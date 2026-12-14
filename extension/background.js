'use strict';

const NATIVE_HOST = 'com.sf_session_manager';
const API_VERSION = 'v60.0';

function parseUrl(value) {
  try { return new URL(value); } catch (_) { return null; }
}

function apiOriginForTab(tab) {
  const u = parseUrl(tab.url || '');
  if (!u || u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();

  // Lightning domain -> corresponding API/session domain.
  if (host.endsWith('.lightning.force.com')) {
    return `https://${host.replace(/\.lightning\.force\.com$/i, '.my.salesforce.com')}`;
  }

  // Salesforce Classic/API domain.
  if (host.endsWith('.my.salesforce.com')) return u.origin;

  // Salesforce Setup host -> corresponding org API/session domain.
  if (host.endsWith('.my.salesforce-setup.com')) {
    return `https://${host.replace(/\.my\.salesforce-setup\.com$/i, '.my.salesforce.com')}`;
  }

  // Other Salesforce domains are not assumed to map safely to an org API host.
  return null;
}

function isSalesforceApiOrigin(value) {
  const u = parseUrl(value);
  if (!u || u.protocol !== 'https:') return false;
  return /\.my\.salesforce\.com$/i.test(u.hostname);
}

async function getSid(apiOrigin) {
  if (!isSalesforceApiOrigin(apiOrigin)) {
    throw new Error('Unsupported Salesforce API domain.');
  }
  const cookie = await chrome.cookies.get({
    url: `${apiOrigin}/`,
    name: 'sid'
  });
  if (!cookie?.value) {
    throw new Error(`No Salesforce sid cookie found for ${new URL(apiOrigin).hostname}.`);
  }
  return cookie.value;
}

async function apiRequest(apiOrigin, sid, path) {
  const response = await fetch(`${apiOrigin}/services/data/${API_VERSION}/${path}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${sid}`
    },
    cache: 'no-store',
    credentials: 'omit'
  });

  const bodyText = await response.text();
  let body;
  try { body = bodyText ? JSON.parse(bodyText) : null; } catch (_) { body = null; }

  if (!response.ok) {
    const message = Array.isArray(body)
      ? (body[0]?.message || body[0]?.errorCode)
      : (body?.message || body?.error || null);
    if (response.status === 401) {
      throw new Error(message || 'Salesforce rejected this session (401).');
    }
    throw new Error(message || `Salesforce API returned HTTP ${response.status}.`);
  }
  if (!body) throw new Error('Salesforce returned an invalid JSON response.');
  return body;
}

async function query(apiOrigin, sid, soql) {
  return apiRequest(apiOrigin, sid, `query/?q=${encodeURIComponent(soql)}`);
}

async function inspectOrg(tab, apiOrigin) {
  try {
    const sid = await getSid(apiOrigin);
    const orgResult = await query(apiOrigin, sid, 'SELECT Id, Name, IsSandbox, OrganizationType FROM Organization LIMIT 1');
    const org = orgResult.records?.[0];
    if (!org?.Id) throw new Error('Organization query returned no organization record.');

    let identity = null;
    let identityWarning = null;
    try {
      const me = await apiRequest(apiOrigin, sid, 'chatter/users/me');
      identity = me.user || me;
    } catch (error) {
      identityWarning = `Current-user details unavailable: ${error.message}`;
    }

    const host = new URL(apiOrigin).hostname;
    const lightningHost = (() => {
      const tabHost = parseUrl(tab.url || '')?.hostname || '';
      return tabHost.toLowerCase().endsWith('.lightning.force.com') ? tabHost : null;
    })();

    return {
      ok: true,
      status: 'authenticated',
      sessionType: 'cookie-api',
      orgId: org.Id,
      orgName: org.Name || host,
      isSandbox: org.IsSandbox === true,
      orgType: org.OrganizationType || null,
      userId: identity?.id || identity?.Id || null,
      userName: identity?.name || identity?.Name || null,
      username: identity?.username || identity?.Username || null,
      apiOrigin,
      origin: apiOrigin,
      orgHost: host,
      tabId: tab.id,
      windowId: tab.windowId,
      title: tab.title || '',
      url: tab.url || '',
      lightningHost,
      identityWarning
    };
  } catch (error) {
    return {
      ok: true,
      status: 'session-error',
      orgHost: new URL(apiOrigin).hostname,
      apiOrigin,
      origin: apiOrigin,
      tabId: tab.id,
      windowId: tab.windowId,
      title: tab.title || '',
      url: tab.url || '',
      error: error.message || 'Could not authenticate with this Salesforce org.'
    };
  }
}

async function discoverTabs() {
  const tabs = await chrome.tabs.query({});
  const orgTabs = new Map();

  for (const tab of tabs) {
    if (tab.id == null) continue;
    const apiOrigin = apiOriginForTab(tab);
    if (!apiOrigin) continue;
    const key = apiOrigin.toLowerCase();
    const previous = orgTabs.get(key);
    // Prefer the active tab, then a Lightning tab, as the visible org representative.
    const score = (tab.active ? 2 : 0) + ((parseUrl(tab.url || '')?.hostname || '').includes('.lightning.') ? 1 : 0);
    if (!previous || score > previous.score) orgTabs.set(key, { tab, apiOrigin, score });
  }

  const results = [];
  for (const { tab, apiOrigin } of orgTabs.values()) {
    results.push(await inspectOrg(tab, apiOrigin));
  }
  return results;
}

const USER_LIMIT = 200;

// Escapes a value for a SOQL LIKE pattern inside single quotes.
function soqlLike(value) {
  return String(value).replace(/[\\'%_]/g, ch => `\\${ch}`);
}

// Without a search term: the first 200 active users by name. With one: up to
// 200 active users whose name, username or profile contains it, so users past
// the first 200 can still be found in large orgs.
// Integration and automation users: API-only profiles and Salesforce's own
// automated process user. Matched by profile name, so custom names that do not
// contain these words are not caught.
const INTEGRATION_PROFILE_WORDS = ['Integration', 'API Only'];

function soqlString(value) { return String(value).replace(/[\\']/g, ch => `\\${ch}`); }

function userFilterClause(filters = {}) {
  const parts = [];
  const profile = String(filters.profile || '').slice(0, 120);
  const role = String(filters.role || '').slice(0, 120);
  if (profile) parts.push(`Profile.Name = '${soqlString(profile)}'`);
  if (role === '(none)') parts.push('UserRoleId = null');
  else if (role) parts.push(`UserRole.Name = '${soqlString(role)}'`);
  if (filters.type === 'internal') parts.push("UserType = 'Standard'");
  if (filters.type === 'external') parts.push("UserType != 'Standard'");
  if (filters.hideIntegration) {
    parts.push("UserType != 'AutomatedProcess'");
    for (const word of INTEGRATION_PROFILE_WORDS) parts.push(`(NOT Profile.Name LIKE '%${soqlLike(word)}%')`);
  }
  return parts.map(p => ` AND ${p}`).join('');
}

// Profile and role names of all active users, for the filter menus. Best effort:
// an org where these grouped queries fail still gets the names from loaded users.
async function userFacets(apiOrigin, sid) {
  const names = async (soql) => {
    try {
      const r = await query(apiOrigin, sid, soql);
      return (r.records || []).map(rec => rec.n).filter(Boolean).sort((a, b) => a.localeCompare(b));
    } catch (_) { return null; }
  };
  const [profiles, roles] = await Promise.all([
    names('SELECT Profile.Name n FROM User WHERE IsActive = true GROUP BY Profile.Name LIMIT 500'),
    names('SELECT UserRole.Name n FROM User WHERE IsActive = true GROUP BY UserRole.Name LIMIT 500')
  ]);
  return { profiles, roles };
}

async function queryUsers(apiOrigin, search, filters, withFacets) {
  const sid = await getSid(apiOrigin);
  const term = String(search || '').trim().slice(0, 80);
  const filter = (term
    ? ` AND (Name LIKE '%${soqlLike(term)}%' OR Username LIKE '%${soqlLike(term)}%' OR Profile.Name LIKE '%${soqlLike(term)}%')`
    : '') + userFilterClause(filters || {});
  const soql = `SELECT Id, Name, Username, Profile.Name, UserRole.Name, IsActive, UserType FROM User WHERE IsActive = true${filter} ORDER BY Name LIMIT ${USER_LIMIT}`;
  const [result, facets] = await Promise.all([
    query(apiOrigin, sid, soql),
    withFacets ? userFacets(apiOrigin, sid) : null
  ]);
  const records = result.records || [];
  return {
    ok: true,
    truncated: records.length >= USER_LIMIT,
    facets,
    users: records.map(user => ({
      Id: user.Id,
      Name: user.Name,
      Username: user.Username,
      Profile: user.Profile ? { Name: user.Profile.Name } : null,
      UserRole: user.UserRole ? { Name: user.UserRole.Name } : null,
      IsActive: user.IsActive,
      UserType: user.UserType
    }))
  };
}

// ---- Access comparison (read only). Uses the admin session already used for
// the user list and reads only permission metadata: PermissionSetAssignment,
// PermissionSet (system permission checkboxes), ObjectPermissions and
// FieldPermissions. Nothing is written to Salesforce or stored.
const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const SOQL_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const OBJECT_PERMS = ['Read', 'Create', 'Edit', 'Delete', 'ViewAllRecords', 'ModifyAllRecords'];
const ACCESS_ROW_CAP = 50000;

async function queryAll(apiOrigin, sid, soql, max = ACCESS_ROW_CAP) {
  let page = await query(apiOrigin, sid, soql);
  const records = [...(page.records || [])];
  while (!page.done && page.nextRecordsUrl && records.length < max) {
    page = await apiRequest(apiOrigin, sid, page.nextRecordsUrl.replace(/^\/services\/data\/v[\d.]+\//, ''));
    records.push(...(page.records || []));
  }
  return { records, capped: !page.done };
}

const idList = ids => ids.filter(id => SOQL_ID.test(id)).map(id => `'${id}'`).join(',');
const permLabel = name => name.replace(/^Permissions/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');

// What each user can do, as the union of every permission set they have
// (their profile's own permission set and permission set groups included).
async function userAccess(apiOrigin, sid, userIds) {
  const users = await query(apiOrigin, sid,
    `SELECT Id, Name, Username, Profile.Name, UserRole.Name, UserType FROM User WHERE Id IN (${idList(userIds)})`);
  const assignments = await queryAll(apiOrigin, sid,
    `SELECT AssigneeId, PermissionSetId, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Type FROM PermissionSetAssignment WHERE AssigneeId IN (${idList(userIds)})`);
  const byUser = new Map(userIds.map(id => [id, { setIds: new Set(), sets: [], objects: new Map(), fields: new Map(), system: new Set() }]));
  const userKey = id => userIds.find(u => u.slice(0, 15) === String(id).slice(0, 15));
  for (const a of assignments.records) {
    const entry = byUser.get(userKey(a.AssigneeId));
    if (!entry) continue;
    entry.setIds.add(a.PermissionSetId);
    if (!a.PermissionSet?.IsOwnedByProfile) entry.sets.push(a.PermissionSet?.Label || a.PermissionSetId);
  }
  const allSets = [...new Set([...byUser.values()].flatMap(e => [...e.setIds]))];
  const owners = setId => [...byUser.values()].filter(e => e.setIds.has(setId));
  let capped = assignments.capped;
  if (allSets.length) {
    const inSets = idList(allSets);
    const [objects, fields, describe] = await Promise.all([
      queryAll(apiOrigin, sid, `SELECT ParentId, SobjectType, ${OBJECT_PERMS.map(p => 'Permissions' + p).join(', ')} FROM ObjectPermissions WHERE ParentId IN (${inSets})`),
      queryAll(apiOrigin, sid, `SELECT ParentId, Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId IN (${inSets})`),
      apiRequest(apiOrigin, sid, 'sobjects/PermissionSet/describe')
    ]);
    capped = capped || objects.capped || fields.capped;
    for (const row of objects.records) {
      for (const e of owners(row.ParentId)) {
        const have = e.objects.get(row.SobjectType) || new Set();
        OBJECT_PERMS.forEach(p => { if (row['Permissions' + p]) have.add(p); });
        e.objects.set(row.SobjectType, have);
      }
    }
    for (const row of fields.records) {
      const level = row.PermissionsEdit ? 2 : row.PermissionsRead ? 1 : 0;
      for (const e of owners(row.ParentId)) e.fields.set(row.Field, Math.max(e.fields.get(row.Field) || 0, level));
    }
    // System permissions: the PermissionsXxx checkboxes on PermissionSet, read
    // in chunks so the query URL stays short.
    const names = (describe.fields || []).filter(f => f.type === 'boolean' && /^Permissions/.test(f.name)).map(f => f.name);
    for (let i = 0; i < names.length; i += 80) {
      const chunk = names.slice(i, i + 80);
      const rows = await query(apiOrigin, sid, `SELECT Id, ${chunk.join(', ')} FROM PermissionSet WHERE Id IN (${inSets})`);
      for (const row of rows.records || []) {
        for (const e of owners(row.Id)) chunk.forEach(n => { if (row[n]) e.system.add(permLabel(n)); });
      }
    }
  }
  return { users: users.records || [], byUser, capped };
}

async function compareUsers(apiOrigin, aId, bId) {
  if (!USER_ID.test(aId) || !USER_ID.test(bId) || aId === bId) throw new Error('Pick two different users to compare.');
  const sid = await getSid(apiOrigin);
  const { users, byUser, capped } = await userAccess(apiOrigin, sid, [aId, bId]);
  const info = id => {
    const u = users.find(x => x.Id.slice(0, 15) === id.slice(0, 15)) || {};
    return { Id: id, Name: u.Name || id, Username: u.Username || '', profile: u.Profile?.Name || '', role: u.UserRole?.Name || '', type: u.UserType || '' };
  };
  const A = byUser.get(aId), B = byUser.get(bId);
  const onlyIn = (x, y) => [...x].filter(v => !y.has(v)).sort((p, q) => p.localeCompare(q));
  const objects = [...new Set([...A.objects.keys(), ...B.objects.keys()])].sort()
    .map(name => {
      const a = OBJECT_PERMS.filter(p => A.objects.get(name)?.has(p));
      const b = OBJECT_PERMS.filter(p => B.objects.get(name)?.has(p));
      return { name, a, b };
    }).filter(o => o.a.join() !== o.b.join());
  const LEVEL = ['None', 'Read', 'Edit'];
  const fields = [...new Set([...A.fields.keys(), ...B.fields.keys()])].sort()
    .map(name => ({ name, a: LEVEL[A.fields.get(name) || 0], b: LEVEL[B.fields.get(name) || 0] }))
    .filter(f => f.a !== f.b);
  return {
    ok: true,
    a: info(aId), b: info(bId), capped,
    permissionSets: { onlyA: onlyIn(new Set(A.sets), new Set(B.sets)), onlyB: onlyIn(new Set(B.sets), new Set(A.sets)) },
    system: { onlyA: onlyIn(A.system, B.system), onlyB: onlyIn(B.system, A.system) },
    objects, fields
  };
}

// Login As: count Login actions in every frame of the sender's tab; click only
// when exactly one exists across all frames.
async function runLoginAs(tabId) {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) || [];
  const results = await Promise.all(frames.map(f =>
    chrome.tabs.sendMessage(tabId, { type: 'SFSM_FRAME_LOGIN', mode: 'count' }, { frameId: f.frameId })
      .then(r => ({ frameId: f.frameId, count: r?.count || 0, helper: true }),
            () => ({ frameId: f.frameId, count: 0, helper: false }))
  ));
  const total = results.reduce((sum, r) => sum + r.count, 0);
  const summary = { total, frames: results.length, withHelper: results.filter(r => r.helper).length };
  if (total !== 1) return { clicked: false, ...summary };
  const target = results.find(r => r.count === 1);
  const r = await chrome.tabs.sendMessage(tabId, { type: 'SFSM_FRAME_LOGIN', mode: 'click' }, { frameId: target.frameId });
  return { clicked: !!r?.clicked, ...summary };
}

// Isolated profiles share the admin's server-side session (handed over via
// frontdoor), so a normal Salesforce logout there would also log the admin out
// in the main profile. In profiles flagged as isolated (see below), redirect logout to a
// page that offers to close the window instead.
async function applyLogoutGuard() {
  try {
    const { sfsmIsolated } = await chrome.storage.local.get('sfsmIsolated');
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1],
      addRules: sfsmIsolated ? [{
        id: 1,
        priority: 1,
        action: { type: 'redirect', redirect: { extensionPath: '/logout-blocked.html' } },
        condition: {
          regexFilter: '^https://[^/]+\\.(salesforce|force|salesforce-setup)\\.com/secur/logout\\.jsp',
          resourceTypes: ['main_frame']
        }
      }] : []
    });
  } catch (_) {}
}
applyLogoutGuard();

// An isolated profile is recognised by the host-written sign-in page it was
// started on (file:///.../launch-<hex>.html). Once seen, the profile stays
// flagged, which arms the logout guard above. The page's #fragment carries the
// org, user and environment shown in the window banner (login-as-helper.js).
const SIGNIN_PAGE = /^file:\/\/\/.*\/launch-[a-f0-9]{32}\.html(?:[?#].*)?$/i;
const WINDOW_ENVS = new Set(['production', 'sandbox', 'developer', 'scratch']);
function windowInfoFrom(url) {
  try {
    const h = new URLSearchParams(new URL(url).hash.slice(1));
    const pick = (key, max) => String(h.get(key) || '').slice(0, max);
    const env = pick('env', 20);
    const key = pick('key', 24);
    const host = pick('host', 200);
    const su = pick('su', 2200);
    const info = {
      org: pick('org', 90), user: pick('user', 90), username: pick('username', 254),
      env: WINDOW_ENVS.has(env) ? env : '', key: /^[a-f0-9]{24}$/.test(key) ? key : '',
      host: /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(salesforce|force)\.com$/i.test(host) ? host : '',
      su: /^\/servlet\/servlet\.su\?oid=[A-Za-z0-9]{15,18}&suorgadminid=005[A-Za-z0-9]{12,15}&/.test(su) ? su : ''
    };
    return info.org || info.user ? info : null;
  } catch (_) { return null; }
}
async function armLogoutGuardIfSignInTab(tab) {
  try {
    const url = tab.url || tab.pendingUrl || '';
    if (!SIGNIN_PAGE.test(url)) return;
    const info = windowInfoFrom(url);
    if (info) {
      // Start (or keep) the Login As watch for this launch: login-as-helper.js
      // counts page loads after it to spot a failed or looping Login As.
      const launch = url.split('#')[0];
      const { sfsmSu } = await chrome.storage.local.get('sfsmSu');
      const next = { sfsmWindow: info };
      if (sfsmSu?.launch !== launch) next.sfsmSu = { launch, at: Date.now(), loads: 0, retried: false };
      await chrome.storage.local.set(next);
    }
    const { sfsmIsolated } = await chrome.storage.local.get('sfsmIsolated');
    if (sfsmIsolated) return;
    await chrome.storage.local.set({ sfsmIsolated: true });
    chrome.runtime.sendNativeMessage(NATIVE_HOST, {
      action: 'log',
      entry: { type: 'info', level: 'info', message: 'Logout guard armed in an isolated window' }
    }, () => { void chrome.runtime.lastError; });
  } catch (_) {}
}
async function scanSignInTabs() {
  try { for (const tab of await chrome.tabs.query({})) await armLogoutGuardIfSignInTab(tab); } catch (_) {}
}
chrome.tabs.onCreated.addListener(armLogoutGuardIfSignInTab);
scanSignInTabs();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.sfsmIsolated) applyLogoutGuard();
});

chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.url || info.status) armLogoutGuardIfSignInTab(tab);
});
console.log('SFSM background started', chrome.runtime.getManifest().version);

chrome.runtime.onInstalled.addListener(() => {
  scanSignInTabs();
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  scanSignInTabs();
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

// Fingerprint of everything that can trigger Edge's "permissions increased"
// re-approval. The isolated profile key includes it, so a permission change gets
// a fresh profile instead of an existing one that silently disables the extension.
async function permissionsKey() {
  const m = chrome.runtime.getManifest();
  const data = JSON.stringify([
    [...(m.permissions || [])].sort(),
    [...(m.host_permissions || [])].sort(),
    (m.content_scripts || []).flatMap(c => c.matches || []).sort()
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return [...new Uint8Array(digest)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'SFSM_DISCOVER_TABS') {
    discoverTabs()
      .then(sendResponse)
      .catch(error => sendResponse({ error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_COMPARE_USERS') {
    compareUsers(String(message.apiOrigin || ''), String(message.a || ''), String(message.b || ''))
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_QUERY_USERS') {
    queryUsers(String(message.apiOrigin || ''), message.search, message.filters, !!message.facets)
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_LOGIN_AS_RUN') {
    const tabId = sender.tab?.id;
    if (tabId == null) { sendResponse({ error: 'No source tab.' }); return false; }
    runLoginAs(tabId)
      .then(sendResponse)
      .catch(error => sendResponse({ error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_RECONNECT_REQUEST') {
    // From an isolated window whose session ended (login-as-helper.js).
    chrome.storage.local.get('sfsmWindow').then(({ sfsmWindow }) => {
      if (!sfsmWindow?.key) { sendResponse({ ok: false, error: 'This window was not opened by SF Session Manager.' }); return; }
      chrome.runtime.sendNativeMessage(NATIVE_HOST, { action: 'reconnect_request', profileKey: sfsmWindow.key }, response => {
        const lastError = chrome.runtime.lastError;
        sendResponse(lastError ? { ok: false, error: lastError.message } : (response || { ok: false, error: 'Native host returned no response.' }));
      });
    }).catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (['SFSM_LOG', 'SFSM_ACTIVITY', 'SFSM_ACTIVITY_CLEAR', 'SFSM_RECONNECTS', 'SFSM_RECONNECT_CLEAR'].includes(message.type)) {
    const payload = message.type === 'SFSM_LOG' ? { action: 'log', entry: message.entry }
      : message.type === 'SFSM_ACTIVITY' ? { action: 'activity', limit: message.limit }
      : message.type === 'SFSM_RECONNECTS' ? { action: 'reconnect_list' }
      : message.type === 'SFSM_RECONNECT_CLEAR' ? { action: 'reconnect_clear', profileKey: String(message.profileKey || '') }
      : { action: 'clear_activity' };
    chrome.runtime.sendNativeMessage(NATIVE_HOST, payload, response => {
      const lastError = chrome.runtime.lastError;
      sendResponse(lastError ? { ok: false, error: lastError.message } : (response || { ok: false, error: 'Native host returned no response.' }));
    });
    return true;
  }

  if (message.type === 'SFSM_LAUNCH') {
    (async () => {
      const payload = { ...message.payload, extensionId: chrome.runtime.id, permissionsKey: await permissionsKey() };
      // Hand the admin session to the new isolated profile so it skips the login page.
      try { payload.sid = await getSid(String(payload.orgOrigin || '')); } catch (_) { delete payload.sid; }
      chrome.runtime.sendNativeMessage(NATIVE_HOST, payload, response => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          sendResponse({ ok: false, error: lastError.message });
          return;
        }
        sendResponse(response || { ok: false, error: 'Native host returned no response.' });
      });
    })();
    return true;
  }
  return false;
});
