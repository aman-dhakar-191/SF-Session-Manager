'use strict';

// Runs in every frame. Lightning Setup renders the user record (and its Login
// button) inside a classic iframe, so the top frame alone cannot see it.
//  - Every frame: answers "how many Login actions do you have?" / "click it".
//  - Top frame only: shows the helper panel on the Setup user-record route.
(() => {
  if (window.__SFSM_LOGIN_AS_HELPER__) return;
  window.__SFSM_LOGIN_AS_HELPER__ = true;

  const LOGIN_LABELS = new Set(['login', 'log in', 'login as', 'log in as']);
  const normalize = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();

  function labelsOf(el) {
    return [
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.value,            // <input type="button" value="Login">
      el.innerText,
      el.textContent
    ].map(normalize).filter(Boolean);
  }

  function isUsable(el) {
    return !el.disabled &&
      el.getAttribute('aria-disabled') !== 'true' &&
      el.getClientRects().length > 0;
  }

  function findLoginActions() {
    const selector = 'button, a, [role="button"], input[type="button"], input[type="submit"]';
    const found = new Set();
    for (const el of document.querySelectorAll(selector)) {
      if (!isUsable(el)) continue;
      const byLabel = labelsOf(el).some(label => LOGIN_LABELS.has(label));
      // Salesforce's official Login As endpoint, regardless of label wording.
      const href = el.tagName === 'A' ? (el.getAttribute('href') || '') : '';
      const byHref = /\/servlet\/servlet\.su\b/i.test(href) && /suorgadminid=/i.test(href);
      if (byLabel || byHref) found.add(el);
    }
    return [...found];
  }

  // Frame-level responder (all frames).
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'SFSM_FRAME_LOGIN') return false;
    const actions = findLoginActions();
    if (message.mode === 'click') {
      if (actions.length === 1) {
        actions[0].click();
        sendResponse({ clicked: true, count: 1 });
      } else {
        sendResponse({ clicked: false, count: actions.length });
      }
    } else {
      sendResponse({ count: actions.length });
    }
    return false;
  });

  // Panel (top frame only).
  if (window !== window.top) return;

  const params = new URLSearchParams(location.search);
  let address = params.get('address') || '';
  try { address = decodeURIComponent(address); } catch (_) {}
  const match = address.match(/\/(005[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?)/);
  const targetUserId = match?.[1];
  if (!targetUserId || !location.pathname.toLowerCase().includes('/lightning/setup/manageusers')) return;

  function addHelper() {
    if (!document.body || document.getElementById('sfsm-login-as-helper')) return;
    const host = document.createElement('div');
    host.id = 'sfsm-login-as-helper';
    host.style.cssText = 'position:fixed;z-index:2147483647;right:22px;bottom:22px;width:310px;background:#102a43;color:#fff;padding:14px 16px;border-radius:12px;box-shadow:0 8px 30px #0005;font:13px/1.45 Segoe UI,Arial,sans-serif;';
    const title = document.createElement('div');
    title.textContent = 'SF Session Manager · Login As';
    title.style.cssText = 'font-weight:700;margin-bottom:5px;';
    const detail = document.createElement('div');
    detail.textContent = `Target Salesforce user: ${targetUserId}`;
    detail.style.cssText = 'opacity:.85;font-size:11px;margin-bottom:10px;overflow-wrap:anywhere;';
    const message = document.createElement('div');
    message.textContent = 'Sign in as your administrator in this isolated profile. Once the user record has loaded, use the button below to invoke Salesforce’s Login action.';
    message.style.cssText = 'margin-bottom:10px;';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Find Salesforce Login action';
    button.style.cssText = 'background:#21a0ff;color:#06243b;border:0;border-radius:7px;padding:9px 11px;font-weight:700;cursor:pointer;';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close helper');
    close.style.cssText = 'float:right;background:transparent;color:#fff;border:0;font-size:20px;cursor:pointer;line-height:18px;';
    close.addEventListener('click', () => host.remove());
    button.addEventListener('click', async () => {
      button.disabled = true;
      message.textContent = 'Searching the page and its frames for the Login action…';
      try {
        const r = await chrome.runtime.sendMessage({ type: 'SFSM_LOGIN_AS_RUN' });
        if (!r) throw new Error('No response from the extension background.');
        if (r.error) throw new Error(r.error);
        if (r.clicked) {
          message.textContent = 'Invoking Salesforce’s official Login action…';
          button.textContent = 'Login action invoked';
          return;
        }
        if (r.total > 1) {
          message.textContent = `Found ${r.total} Login actions. To avoid clicking the wrong one, use the Login action on the selected user record manually.`;
        } else {
          message.textContent = `No Login action found (scanned ${r.frames} frame(s), helper active in ${r.withHelper}). If the user record is still loading, wait a few seconds and try again. Otherwise confirm you are signed in as an administrator with the "Log in as any user" permission and that the org allows Login As.`;
        }
      } catch (error) {
        message.textContent = `Could not search for the Login action: ${error.message}`;
      }
      button.disabled = false;
    });
    host.append(close, title, detail, message, button);
    document.body.append(host);
  }

  const observer = new MutationObserver(() => {
    if (!document.getElementById('sfsm-login-as-helper')) addHelper();
  });
  const start = () => {
    addHelper();
    observer.observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
