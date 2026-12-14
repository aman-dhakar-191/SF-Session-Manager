'use strict';

// Opens in the NEW isolated profile. Picks up the one-time admin handoff from
// the native host, signs in through Salesforce frontdoor (POST, so nothing
// secret appears in a URL), and lands on the Setup user record.
(() => {
  const NATIVE_HOST = 'com.sf_session_manager';
  const params = new URLSearchParams(location.search);
  const target = params.get('target');
  const token = params.get('token') || '';
  const label = params.get('label') || 'Salesforce';
  const message = document.getElementById('message');

  const isAllowedHost = host =>
    ['salesforce.com', 'force.com', 'salesforce-setup.com'].some(d => host === d || host.endsWith('.' + d));

  let destination;
  try { destination = new URL(target); } catch (_) {
    message.textContent = 'The Salesforce destination URL is invalid. Close this window and retry.';
    return;
  }
  if (destination.protocol !== 'https:' || !isAllowedHost(destination.hostname.toLowerCase())) {
    message.textContent = 'The destination is not an approved Salesforce HTTPS address.';
    return;
  }
  document.title = label;

  const fallback = reason => {
    message.textContent = `${reason} Opening the normal Salesforce sign-in instead…`;
    setTimeout(() => location.replace(destination.href), 1500);
  };

  // Mark this profile as isolated so the logout guard is active in it.
  try { chrome.storage.local.set({ sfsmIsolated: true }); } catch (_) {}

  if (!/^[a-f0-9]{32}$/.test(token)) { fallback('No admin handoff was provided.'); return; }
  message.textContent = 'Signing in with your admin session…';

  chrome.runtime.sendNativeMessage(NATIVE_HOST, { action: 'handoff', token }, response => {
    if (chrome.runtime.lastError || !response?.ok || !response.sid) {
      fallback(chrome.runtime.lastError?.message || response?.error || 'Admin handoff unavailable.');
      return;
    }
    let org;
    try { org = new URL(response.orgOrigin); } catch (_) { fallback('Invalid org address.'); return; }
    if (org.protocol !== 'https:' || !/\.my\.salesforce\.com$/i.test(org.hostname)) {
      fallback('Unexpected org address.'); return;
    }
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = `${org.origin}/secur/frontdoor.jsp`;
    for (const [name, value] of [['sid', response.sid], ['retURL', destination.pathname + destination.search]]) {
      const input = document.createElement('input');
      input.type = 'hidden'; input.name = name; input.value = value;
      form.append(input);
    }
    document.body.append(form);
    form.submit();
  });
})();
