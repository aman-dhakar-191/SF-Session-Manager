'use strict';

// Runs in every frame. Lightning Setup renders the user record (and its Login
// button) inside a classic iframe, so the top frame alone cannot see it.
//  - Every frame: answers "how many Login actions do you have?" / "click it".
//  - Isolated windows only: shows the helper panel on the Setup user-record route.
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

  // Window banner (isolated Login As windows only): a coloured frame and a
  // label with the org, the user and the environment, so a production window
  // is never mistaken for a sandbox. The window title gets the same prefix.
  const BANNER_COLORS = { production: '#c23934', sandbox: '#dd7a01', developer: '#0176d3', scratch: '#7f56d9' };
  const BANNER_NAMES = { production: 'PRODUCTION', sandbox: 'Sandbox', developer: 'Developer', scratch: 'Scratch org' };
  async function addBanner() {
    let data;
    try { data = await chrome.storage.local.get(['sfsmIsolated', 'sfsmWindow']); } catch (_) { return; }
    const info = data.sfsmWindow;
    if (!data.sfsmIsolated || !info || document.getElementById('sfsm-window-banner')) return;
    const color = BANNER_COLORS[info.env] || '#5c6b7a';
    const frame = document.createElement('div');
    frame.id = 'sfsm-window-frame';
    frame.style.cssText = `position:fixed;inset:0;pointer-events:none;z-index:2147483646;box-shadow:inset 0 0 0 ${info.env === 'production' ? 4 : 3}px ${color};`;
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.id = 'sfsm-window-banner';
    pill.title = 'SF Session Manager: click to shrink or expand';
    const full = [BANNER_NAMES[info.env], info.org, info.user ? `as ${info.user}` : ''].filter(Boolean).join(' · ');
    pill.textContent = full;
    pill.style.cssText = `position:fixed;left:12px;bottom:12px;z-index:2147483647;max-width:60vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:${color};color:#fff;border:0;border-radius:999px;padding:5px 12px;font:600 12px/1.3 Segoe UI,Arial,sans-serif;box-shadow:0 2px 10px #0004;cursor:pointer;opacity:.95;`;
    let small = false;
    pill.addEventListener('click', () => {
      small = !small;
      pill.textContent = small ? (info.env === 'production' ? 'PROD' : '•') : full;
    });
    (document.body || document.documentElement).append(frame, pill);

    const prefix = `${info.env === 'production' ? 'PROD · ' : ''}${info.user || info.org} — `;
    const applyTitle = () => { if (!document.title.startsWith(prefix)) document.title = prefix + document.title; };
    applyTitle();
    new MutationObserver(applyTitle).observe(document.head || document.documentElement, { subtree: true, childList: true, characterData: true });
  }
  // Signed-out card (isolated windows only): when the shared admin session has
  // ended, Salesforce shows its login page here. Offer to reconnect: the side
  // panel in the admin window then signs this same profile in again.
  function looksLikeLoginPage() {
    return !!(document.querySelector('form#login_form, form[name="login"]') ||
      (document.getElementById('username') && document.getElementById('password')));
  }
  async function addSignedOutCard() {
    let data;
    try { data = await chrome.storage.local.get(['sfsmIsolated', 'sfsmWindow']); } catch (_) { return; }
    if (!data.sfsmIsolated || !looksLikeLoginPage() || document.getElementById('sfsm-signed-out')) return;
    const who = data.sfsmWindow?.user || 'this user';
    const card = document.createElement('div');
    card.id = 'sfsm-signed-out';
    card.style.cssText = 'position:fixed;z-index:2147483647;right:22px;top:22px;width:330px;background:#102a43;color:#fff;padding:16px;border-radius:12px;box-shadow:0 8px 30px #0006;font:13px/1.45 Segoe UI,Arial,sans-serif;';
    const title = document.createElement('div');
    title.textContent = 'SF Session Manager · Signed out';
    title.style.cssText = 'font-weight:700;margin-bottom:6px;';
    const text = document.createElement('div');
    text.textContent = `Your admin session has ended, so the window for ${who} was signed out. Don't sign in here: this window would then be signed in as you, not as ${who}.`;
    text.style.cssText = 'margin-bottom:10px;';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `Reconnect as ${who}`;
    button.style.cssText = 'background:#21a0ff;color:#06243b;border:0;border-radius:7px;padding:9px 11px;font-weight:700;cursor:pointer;margin-right:6px;';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close window';
    close.style.cssText = 'background:transparent;color:#fff;border:1px solid #fff6;border-radius:7px;padding:8px 11px;cursor:pointer;';
    close.addEventListener('click', () => window.close());
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const r = await chrome.runtime.sendMessage({ type: 'SFSM_RECONNECT_REQUEST' });
        if (!r?.ok) throw new Error(r?.error || 'No response from the extension.');
        text.textContent = 'Go to your admin window and open the SF Session Manager side panel. Sign in to Salesforce there first if your admin tab is signed out too, then click Reconnect. A fresh window opens as this user, and you can close this one.';
        button.textContent = 'Reconnect requested';
      } catch (error) {
        text.textContent = `Could not request a reconnect: ${error.message}. Click Login As for ${who} again in your admin window instead.`;
        button.disabled = false;
      }
    });
    card.append(title, text, button, close);
    (document.body || document.documentElement).append(card);
  }

  // Failed Login As (isolated windows only, just after a launch). Salesforce
  // can refuse Login As with an error page, or bounce between pages without
  // settling. Spot both in the first page loads after a launch, retry a loop
  // once by itself, and otherwise explain what happened.
  const LOGIN_AS_ERRORS = [
    [/insufficient privileges/i, "Salesforce showed Insufficient Privileges. Either Login As was refused (you need the Manage Users permission, and Login Access Policies must let administrators log in as any user), or this user can't open the page you started from. Try again opens their home page instead."],
    [/(not|hasn't|has not) granted (you )?(login )?access/i, "This user hasn't granted login access, and your org doesn't let administrators log in as any user. Ask them to grant access, or turn on \"Administrators Can Log in as Any User\" in Login Access Policies."],
    [/(user|account) (is|has been) frozen/i, 'This user is frozen, so Salesforce won\'t let anyone log in as them. Unfreeze the user in Setup first.'],
    [/(can't|cannot|can not|unable to) log ?in as/i, "Salesforce wouldn't let you log in as this user. Check that your admin user can log in as them from Setup."]
  ];
  const WATCH_MS = 45000;
  const LOOP_LOADS = 8;

  function showLoginAsCard(message, info) {
    if (document.getElementById('sfsm-login-as-failed')) return;
    const card = document.createElement('div');
    card.id = 'sfsm-login-as-failed';
    card.setAttribute('role', 'alert');
    card.style.cssText = 'position:fixed;z-index:2147483647;right:22px;top:22px;width:340px;background:#3b0d0c;color:#fff;padding:16px;border-radius:12px;box-shadow:0 8px 30px #0006;font:13px/1.45 Segoe UI,Arial,sans-serif;';
    const title = document.createElement('div');
    title.textContent = `SF Session Manager · Login As ${info.user || 'this user'} didn't work`;
    title.style.cssText = 'font-weight:700;margin-bottom:6px;';
    const text = document.createElement('div');
    text.textContent = message;
    text.style.cssText = 'margin-bottom:10px;';
    const buttons = [];
    if (info.host && info.su) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = 'Try again';
      retry.style.cssText = 'background:#fff;color:#3b0d0c;border:0;border-radius:7px;padding:9px 11px;font-weight:700;cursor:pointer;margin-right:6px;';
      retry.addEventListener('click', async () => {
        try { await chrome.storage.local.set({ sfsmSu: { launch: 'retry', at: Date.now(), loads: 0, retried: true } }); } catch (_) {}
        // Retry to the user's home page, in case the starting page was the problem.
        const url = new URL(info.host + info.su);
        url.searchParams.set('targetURL', '/lightning/page/home');
        location.href = url.href;
      });
      buttons.push(retry);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close window';
    close.style.cssText = 'background:transparent;color:#fff;border:1px solid #fff6;border-radius:7px;padding:8px 11px;cursor:pointer;';
    close.addEventListener('click', () => window.close());
    buttons.push(close);
    card.append(title, text, ...buttons);
    (document.body || document.documentElement).append(card);
    try {
      chrome.runtime.sendMessage({ type: 'SFSM_LOG', entry: { type: 'error', level: 'error', message: `Login As ${info.user || ''} failed: ${message}`.slice(0, 300), org: info.org, user: info.user } });
    } catch (_) {}
  }

  async function watchLoginAs() {
    let data;
    try { data = await chrome.storage.local.get(['sfsmIsolated', 'sfsmWindow', 'sfsmSu']); } catch (_) { return; }
    const { sfsmIsolated, sfsmWindow: info, sfsmSu: watch } = data;
    if (!sfsmIsolated || !info || !watch || Date.now() - watch.at > WATCH_MS) return;
    if (looksLikeLoginPage()) return; // the signed-out card handles this
    watch.loads = (watch.loads || 0) + 1;
    try { await chrome.storage.local.set({ sfsmSu: watch }); } catch (_) {}
    // Error pages: only right after the launch, so a normal "Insufficient
    // Privileges" page met later while working as the user is left alone.
    if (watch.loads <= 3) {
      const text = (document.body?.innerText || document.body?.textContent || '').slice(0, 5000);
      const hit = LOGIN_AS_ERRORS.find(([re]) => re.test(text));
      if (hit) { showLoginAsCard(hit[1], info); return; }
    }
    if (watch.loads >= LOOP_LOADS) {
      if (!watch.retried && info.host && info.su) {
        try { await chrome.storage.local.set({ sfsmSu: { launch: 'retry', at: Date.now(), loads: 0, retried: true } }); } catch (_) {}
        window.stop();
        location.href = info.host + info.su;
        return;
      }
      window.stop();
      try { await chrome.storage.local.set({ sfsmSu: { ...watch, at: 0 } }); } catch (_) {}
      showLoginAsCard('Salesforce kept reloading instead of finishing Login As, and a retry didn\'t help. This can happen when your admin session is about to expire. Sign in to the org again in your admin tab, then click Login As there.', info);
    }
  }

  const startBanner = () => { addBanner(); addSignedOutCard(); watchLoginAs(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startBanner, { once: true });
  else startBanner();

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
  // The Login As card is only for the isolated window SF Session Manager opens
  // on a user record. In the admin's own profile (for example after the Details
  // link opens a user record in Setup) it must stay hidden.
  const start = async () => {
    let isolated = false;
    try { isolated = !!(await chrome.storage.local.get('sfsmIsolated')).sfsmIsolated; } catch (_) {}
    if (!isolated) return;
    addHelper();
    observer.observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
