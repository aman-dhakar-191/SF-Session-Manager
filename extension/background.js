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
    const orgResult = await query(apiOrigin, sid, 'SELECT Id, Name FROM Organization LIMIT 1');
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

async function queryUsers(apiOrigin) {
  const sid = await getSid(apiOrigin);
  const soql = 'SELECT Id, Name, Username, Profile.Name, IsActive, UserType FROM User WHERE IsActive = true ORDER BY Name LIMIT 200';
  const result = await query(apiOrigin, sid, soql);
  return {
    ok: true,
    users: (result.records || []).map(user => ({
      Id: user.Id,
      Name: user.Name,
      Username: user.Username,
      Profile: user.Profile ? { Name: user.Profile.Name } : null,
      IsActive: user.IsActive,
      UserType: user.UserType
    }))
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
// in the main profile. In profiles flagged by launch.js, redirect logout to a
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
// flagged, which arms the logout guard above.
const SIGNIN_PAGE = /^file:\/\/\/.*\/launch-[a-f0-9]{32}\.html(?:[?#].*)?$/i;
async function armLogoutGuardIfSignInTab(tab) {
  try {
    if (!SIGNIN_PAGE.test(tab.url || tab.pendingUrl || '')) return;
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

// Isolated profile start: the native host opens https://<org>/sfsm-launch#token=...
// and this hands that tab to launch.html as soon as the extension is running.
function redirectLaunchTab(tab) {
  try {
    const u = new URL(tab.url || '');
    if (u.protocol !== 'https:' || u.pathname !== '/sfsm-launch' || !/\.my\.salesforce\.com$/i.test(u.hostname)) return;
    const h = new URLSearchParams(u.hash.slice(1));
    const query = new URLSearchParams({ token: h.get('token') || '', label: h.get('label') || '', target: h.get('target') || '' });
    chrome.tabs.update(tab.id, { url: `${chrome.runtime.getURL('launch.html')}?${query}` })
      .catch(error => console.error('SFSM launch redirect failed:', error.message));
  } catch (error) { console.error('SFSM launch redirect error:', error.message); }
}
async function scanLaunchTabs() {
  try {
    for (const tab of await chrome.tabs.query({ url: 'https://*.my.salesforce.com/sfsm-launch*' })) redirectLaunchTab(tab);
  } catch (error) { console.error('SFSM scanLaunchTabs error:', error.message); }
}
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.url || info.status) { redirectLaunchTab(tab); armLogoutGuardIfSignInTab(tab); }
});
console.log('SFSM background started', chrome.runtime.getManifest().version);
scanLaunchTabs();

chrome.runtime.onInstalled.addListener(() => {
  scanLaunchTabs();
  scanSignInTabs();
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  scanLaunchTabs();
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

  if (message.type === 'SFSM_QUERY_USERS') {
    queryUsers(String(message.apiOrigin || ''))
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

  if (message.type === 'SFSM_LOG' || message.type === 'SFSM_ACTIVITY' || message.type === 'SFSM_ACTIVITY_CLEAR') {
    const payload = message.type === 'SFSM_LOG' ? { action: 'log', entry: message.entry }
      : message.type === 'SFSM_ACTIVITY' ? { action: 'activity', limit: message.limit }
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
