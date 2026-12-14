'use strict';

/*
 * Classic-session bridge.
 * The SID is read and used only in this Salesforce tab.
 * It is never returned to the extension, stored, logged, or sent to Native Messaging.
 */
function sfsmGetSid() {
  const match = document.cookie.match(/(?:^|;\s*)sid=([^;]+)/);
  return match ? match[1] : null; // Match the user's proven working Classic script: do not decode.
}

function sfsmApiUrl(path) {
  return `${location.origin}/services/data/v60.0/${path}`;
}

async function sfsmApi(path) {
  const sid = sfsmGetSid();
  if (!sid) {
    throw new Error('No readable sid cookie in this Salesforce Classic tab.');
  }

  const response = await fetch(sfsmApiUrl(path), {
    method: 'GET',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${sid}`
    },
    cache: 'no-store'
  });

  const bodyText = await response.text();
  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`;
    try {
      const parsed = JSON.parse(bodyText);
      detail = parsed[0]?.message || parsed.message || detail;
    } catch (_) {}
    throw new Error(detail);
  }
  try { return JSON.parse(bodyText); }
  catch (_) { throw new Error('Salesforce returned an unexpected response.'); }
}

async function sfsmDiscover() {
  if (!sfsmGetSid()) {
    return { ok: true, status: 'session-unavailable', orgHost: location.hostname, origin: location.origin, pageTitle: document.title };
  }

  try {
    const [org, identity] = await Promise.all([
      sfsmApi('query/?q=' + encodeURIComponent('SELECT Id, Name, InstanceName, IsSandbox FROM Organization LIMIT 1')),
      sfsmApi('chatter/users/me')
    ]);
    const o = org.records?.[0];
    const user = identity.user || identity;
    return {
      ok: true,
      status: 'authenticated',
      sessionType: 'classic',
      orgId: o?.Id || null,
      orgName: o?.Name || location.hostname,
      instanceName: o?.InstanceName || null,
      isSandbox: o?.IsSandbox ?? null,
      userId: user?.id || user?.Id || null,
      userName: user?.name || user?.Name || null,
      username: user?.username || user?.Username || null,
      orgHost: location.hostname,
      origin: location.origin,
      pageTitle: document.title
    };
  } catch (e) {
    return {
      ok: true, status: 'session-error', sessionType: 'classic',
      orgHost: location.hostname, origin: location.origin,
      pageTitle: document.title, error: e.message
    };
  }
}

async function sfsmQueryUsers() {
  const query = 'SELECT Id, Name, Username, Profile.Name, IsActive, UserType FROM User WHERE IsActive = true ORDER BY Name LIMIT 200';
  const result = await sfsmApi('query/?q=' + encodeURIComponent(query));
  return {
    ok: true,
    users: (result.records || []).map(u => ({
      Id: u.Id, Name: u.Name, Username: u.Username,
      Profile: u.Profile ? { Name: u.Profile.Name } : null,
      IsActive: u.IsActive, UserType: u.UserType
    }))
  };
}

if (!window.__SFSM_BRIDGE_INSTALLED__) {
window.__SFSM_BRIDGE_INSTALLED__ = true;
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;
  if (message.type === 'SFSM_PING') {
    sendResponse({ ok: true, host: location.hostname });
    return false;
  }
  if (message.type === 'SFSM_DISCOVER_ORG') {
    sfsmDiscover().then(sendResponse).catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (message.type === 'SFSM_QUERY_USERS') {
    sfsmQueryUsers().then(sendResponse).catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  return false;
});
}
