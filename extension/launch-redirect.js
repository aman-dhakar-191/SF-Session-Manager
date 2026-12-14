'use strict';
// Second, independent path to launch.html for isolated-profile starts: runs on
// https://<org>.my.salesforce.com/sfsm-launch#token=... and forwards the tab.
(() => {
  if (location.pathname !== '/sfsm-launch') return;
  const h = new URLSearchParams(location.hash.slice(1));
  const query = new URLSearchParams({ token: h.get('token') || '', label: h.get('label') || '', target: h.get('target') || '' });
  location.replace(`${chrome.runtime.getURL('launch.html')}?${query}`);
})();
