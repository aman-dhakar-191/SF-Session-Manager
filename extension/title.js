'use strict';

(async () => {
  const applyLabel = async () => {
    try {
      const { sfsmWindowLabel } = await chrome.storage.local.get(['sfsmWindowLabel']);
      if (!sfsmWindowLabel) return;
      const prefix = `${sfsmWindowLabel} — `;
      if (!document.title.startsWith(prefix)) {
        document.title = prefix + document.title.replace(/^SF \| .*? — /, '');
      }
    } catch (_) {}
  };
  await applyLabel();
  new MutationObserver(applyLabel).observe(document, { subtree: true, childList: true, characterData: true });
})();
