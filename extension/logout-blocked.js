'use strict';
document.getElementById('close').addEventListener('click', async () => {
  try {
    const win = await chrome.windows.getCurrent();
    await chrome.windows.remove(win.id);
  } catch (_) { window.close(); }
});

// Record the blocked logout in the shared activity log.
try {
  chrome.runtime.sendNativeMessage('com.sf_session_manager', {
    action: 'log',
    entry: { type: 'logout-blocked', level: 'warn', message: 'Logout blocked in an isolated window', detail: 'Protects the shared admin session' }
  }, () => { void chrome.runtime.lastError; });
} catch (_) {}
