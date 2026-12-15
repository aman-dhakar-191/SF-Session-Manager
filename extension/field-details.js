'use strict';

// Field details on Lightning record pages. A small "Fields" button sits at the
// bottom left of a record page. Turning it on puts each field's API name next
// to its label; clicking a name opens a card with the field's details and
// whether the signed-in user (the Login As user, in an isolated window) can
// read or edit it.
//
// In isolated windows the button shows by default. In the admin's own browser
// it shows only after "Field details on record pages" is turned on in the
// side panel.
(() => {
  if (window.top !== window || window.__SFSM_FIELD_DETAILS__) return;
  window.__SFSM_FIELD_DETAILS__ = true;

  const RECORD_PATH = /^\/lightning\/r\/([A-Za-z][A-Za-z0-9_]{0,79})\/([A-Za-z0-9]{15,18})\/view/;
  const TAG_ATTR = 'data-sfsm-field';
  const UI_ID = 'sfsm-fields-ui';
  const state = { enabled: false, shown: false, object: null, info: null, loading: null, observer: null, timer: 0, href: '' };

  /* ---------- small helpers ---------- */
  function el(tag, style, text) {
    const node = document.createElement(tag);
    if (style) node.style.cssText = style;
    if (text != null) node.textContent = text;
    return node;
  }
  function send(message) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(message, response => {
          void chrome.runtime.lastError;
          resolve(response || { ok: false, error: 'The extension did not answer. Reload the page and try again.' });
        });
      } catch (error) {
        resolve({ ok: false, error: error.message || String(error) });
      }
    });
  }
  function pageObject() {
    const m = location.pathname.match(RECORD_PATH);
    return m ? m[1] : null;
  }

  // Lightning may render inside shadow roots; walk open ones too.
  function deepQuery(selector, root = document, out = [], depth = 0) {
    if (depth > 12) return out;
    root.querySelectorAll(selector).forEach(n => out.push(n));
    const all = root.querySelectorAll('*');
    for (const node of all) {
      if (node.shadowRoot) deepQuery(selector, node.shadowRoot, out, depth + 1);
    }
    return out;
  }

  function typeText(f) {
    const base = {
      string: `Text(${f.length})`, textarea: f.length > 255 ? `Long text area(${f.length})` : `Text area(${f.length})`,
      email: 'Email', phone: 'Phone', url: 'URL', boolean: 'Checkbox', date: 'Date', datetime: 'Date/Time', time: 'Time',
      picklist: 'Picklist', multipicklist: 'Multi-select picklist', id: 'Record ID', address: 'Address', location: 'Geolocation',
      encryptedstring: `Text (encrypted)(${f.length})`, combobox: 'Picklist (combo box)'
    }[f.type];
    let text = base;
    if (!text && ['double', 'currency', 'percent'].includes(f.type)) {
      const name = f.type === 'double' ? 'Number' : f.type[0].toUpperCase() + f.type.slice(1);
      text = `${name}(${Math.max(0, f.precision - f.scale)}, ${f.scale})`;
    }
    if (!text && f.type === 'int') text = `Number(${f.digits || 9}, 0)`;
    if (!text && f.type === 'reference') text = `Lookup(${f.referenceTo.join(', ') || '?'})`;
    if (!text) text = f.type;
    if (f.autoNumber) return 'Auto number';
    if (f.calculated && f.formula) return `Formula (${text})`;
    if (f.calculated) return `${text}, set by Salesforce`;
    return text;
  }

  /* ---------- floating button and card ---------- */
  let ui = null;
  function buildUi() {
    if (ui && document.getElementById(UI_ID)) return ui;
    const host = el('div', 'position:fixed;left:14px;bottom:14px;z-index:2147483645;');
    host.id = UI_ID;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      :host{all:initial}
      *{box-sizing:border-box;font-family:"Segoe UI",Arial,sans-serif}
      .btn{background:#0b5cab;color:#fff;border:0;border-radius:16px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;box-shadow:0 2px 8px #0003}
      .btn.on{background:#032d60}
      .card{position:absolute;left:0;bottom:38px;width:340px;max-height:min(70vh,560px);overflow:auto;background:#fff;color:#181818;border:1px solid #c9c9c9;border-radius:10px;box-shadow:0 8px 30px #0004;padding:12px 14px;font-size:12px;line-height:1.45}
      .card[hidden]{display:none}
      .top{display:flex;align-items:flex-start;gap:8px}
      .title{font-weight:700;font-size:14px;flex:1;overflow-wrap:anywhere}
      .x{background:none;border:0;font-size:18px;line-height:16px;cursor:pointer;color:#555}
      .api{display:flex;align-items:center;gap:6px;margin:4px 0 8px}
      code{font-family:Consolas,monospace;background:#f3f3f3;border-radius:4px;padding:1px 5px;overflow-wrap:anywhere}
      .copy{background:#fff;border:1px solid #c9c9c9;border-radius:5px;font-size:11px;padding:1px 7px;cursor:pointer}
      dl{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;margin:0}
      dt{color:#5c5c5c}
      dd{margin:0;overflow-wrap:anywhere}
      pre{white-space:pre-wrap;margin:0;font-family:Consolas,monospace;font-size:11px;background:#f7f7f7;border-radius:5px;padding:5px}
      ul{margin:0;padding-left:16px}
      .sec{margin-top:10px;padding-top:8px;border-top:1px solid #e5e5e5}
      .h{font-weight:700;margin-bottom:4px}
      .yes{color:#2e844a;font-weight:700}.no{color:#ba0517;font-weight:700}
      .muted{color:#5c5c5c}
      .link{background:none;border:0;color:#0b5cab;padding:0;cursor:pointer;font-size:12px;text-decoration:underline}
      .msg{color:#5c5c5c;margin-top:6px}
    </style>
    <div class="card" hidden></div>
    <button class="btn" type="button" title="Show or hide each field's API name. Click a name for its details.">Show API names</button>`;
    const button = root.querySelector('.btn');
    const card = root.querySelector('.card');
    button.addEventListener('click', () => setShown(!state.shown));
    (document.body || document.documentElement).append(host);
    ui = { host, root, button, card };
    return ui;
  }
  function removeUi() {
    document.getElementById(UI_ID)?.remove();
    ui = null;
  }
  function closeCard() { if (ui) ui.card.hidden = true; }

  function row(dl, label, value) {
    if (value == null || value === '') return;
    dl.append(el('dt', '', label));
    const dd = el('dd');
    if (value instanceof Node) dd.append(value); else dd.textContent = String(value);
    dl.append(dd);
  }
  function yesNo(on, extra) {
    const span = el('span');
    span.append(el('span', '', on ? 'Yes' : 'No'));
    span.firstChild.className = on ? 'yes' : 'no';
    if (extra) span.append(el('span', '', ` ${extra}`));
    return span;
  }

  function openCard(field) {
    const f = state.info?.fields.find(x => x.name === field);
    if (!f || !ui) return;
    const card = ui.card;
    card.replaceChildren();
    const top = el('div'); top.className = 'top';
    const title = el('div', '', f.label); title.className = 'title';
    const x = el('button', '', '×'); x.className = 'x'; x.type = 'button'; x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', closeCard);
    top.append(title, x);

    const api = el('div'); api.className = 'api';
    const code = el('code', '', `${state.info.object}.${f.name}`);
    const copy = el('button', '', 'Copy'); copy.className = 'copy'; copy.type = 'button';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(f.name); copy.textContent = 'Copied'; } catch (_) { copy.textContent = 'Copy failed'; }
      setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
    });
    api.append(code, copy);

    const dl = el('dl');
    row(dl, 'Type', typeText(f));
    row(dl, 'Required', f.required ? 'Yes' : 'No');
    if (f.unique || f.externalId) row(dl, 'Also', [f.unique && 'Unique', f.externalId && 'External ID'].filter(Boolean).join(', '));
    row(dl, 'Custom', f.custom ? 'Yes' : 'No, standard field');
    if (f.relationshipName) row(dl, 'Relationship', f.relationshipName);
    if (f.controllerName) row(dl, 'Depends on', f.controllerName);
    if (f.defaultValue) row(dl, 'Default', f.defaultValue);
    if (f.helpText) row(dl, 'Help text', f.helpText);
    if (f.formula) { const pre = el('pre', '', f.formula); row(dl, 'Formula', pre); }
    if (f.picklist.length) {
      const ul = el('ul');
      for (const v of f.picklist) {
        const li = el('li', '', v.label === v.value ? v.label : `${v.label} (${v.value})`);
        if (v.isDefault) li.append(el('span', 'color:#5c5c5c', ' default'));
        ul.append(li);
      }
      if (f.picklistMore) ul.append(el('li', 'color:#5c5c5c', `and ${f.picklistMore} more`));
      row(dl, 'Values', ul);
    }

    const access = el('div'); access.className = 'sec';
    const who = state.info.user?.name || 'the signed-in user';
    access.append(el('div', '', `Access for ${who}`));
    access.firstChild.className = 'h';
    const adl = el('dl');
    row(adl, 'Read', yesNo(true));
    let why = '';
    if (!f.editable) {
      if (f.formula) why = '(formula field)';
      else if (f.autoNumber) why = '(auto number)';
      else if (f.calculated) why = '(set by Salesforce)';
      else if (f.type === 'id') why = '(record ID)';
      else why = '(field permission or a read-only field)';
    }
    row(adl, 'Edit', yesNo(f.editable, why));
    access.append(adl);
    const grantsBtn = el('button', '', 'What gives this access?'); grantsBtn.className = 'link'; grantsBtn.type = 'button';
    const grantsOut = el('div'); grantsOut.className = 'msg';
    grantsBtn.addEventListener('click', async () => {
      grantsBtn.disabled = true;
      grantsOut.textContent = 'Checking…';
      const r = await send({ type: 'SFSM_FIELD_GRANTS', object: state.info.object, field: f.name });
      grantsBtn.disabled = false;
      if (!r.ok) { grantsOut.textContent = r.error || 'Could not check.'; return; }
      grantsOut.replaceChildren();
      if (!r.grants.length) {
        grantsOut.textContent = 'No profile or permission set has a field permission for this field. Salesforce shows fields like this to everyone who can see the record, for example required and system fields.';
        return;
      }
      const ul = el('ul');
      for (const g of r.grants) ul.append(el('li', '', `${g.kind} ${g.name}: ${g.edit ? 'read and edit' : 'read only'}`));
      grantsOut.append(ul);
    });
    access.append(grantsBtn, grantsOut);
    if (state.info.loginAs) access.append(el('div', 'color:#5c5c5c;margin-top:6px', 'You are seeing this as the Login As user, so it is their own access.'));

    card.append(top, api, dl, access);
    card.hidden = false;
  }

  /* ---------- tags on field labels ---------- */
  function makeTag(field) {
    const f = state.info.fields.find(x => x.name === field);
    const tag = document.createElement('button');
    tag.type = 'button';
    tag.setAttribute(TAG_ATTR, field);
    tag.textContent = field;
    tag.title = `${f ? typeText(f) : ''}${f?.helpText ? ` · ${f.helpText}` : ''} · click for details`.replace(/^ · /, '');
    tag.style.cssText = 'all:unset;display:inline-block;margin:0 0 0 6px;padding:0 5px;border-radius:4px;background:#e5f0ff;color:#0b5cab;font:600 10px/16px Consolas,monospace;cursor:pointer;vertical-align:middle;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;';
    tag.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); openCard(field); }, true);
    tag.addEventListener('mousedown', event => event.stopPropagation(), true);
    return tag;
  }

  function labelNodeIn(container) {
    return container.querySelector('.test-id__field-label, .slds-form-element__label, label, dt') || null;
  }

  function placeTag(container, field) {
    if (container.getAttribute('data-sfsm-tagged') === field) return;
    container.setAttribute('data-sfsm-tagged', field);
    const label = labelNodeIn(container);
    const tag = makeTag(field);
    if (label) label.append(tag);
    else container.prepend(tag);
  }

  function scan() {
    if (!state.shown || !state.info) return;
    const object = state.info.object;
    const names = new Set(state.info.fields.map(f => f.name));
    // 1. Lightning marks record fields with their API name.
    for (const node of deepQuery('[data-target-selection-name^="sfdc:RecordField."]')) {
      const m = node.getAttribute('data-target-selection-name').match(/^sfdc:RecordField\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/);
      if (!m || m[1].toLowerCase() !== object.toLowerCase()) continue;
      const field = [...names].find(n => n.toLowerCase() === m[2].toLowerCase());
      if (field) placeTag(node, field);
    }
    // 2. Fallback: layout items that only carry the label, matched by label
    // when exactly one field has it.
    const byLabel = new Map();
    for (const f of state.info.fields) {
      const key = f.label.trim().toLowerCase();
      byLabel.set(key, byLabel.has(key) ? null : f.name);
    }
    for (const node of deepQuery('records-record-layout-item[field-label]')) {
      if (node.closest('[data-target-selection-name^="sfdc:RecordField."]') || node.querySelector(`[${TAG_ATTR}]`)) continue;
      const field = byLabel.get(String(node.getAttribute('field-label')).trim().toLowerCase());
      if (field) placeTag(node, field);
    }
    // 3. Last resort: any Lightning field label whose text matches exactly one
    // field's label, for page layouts that carry neither of the marks above.
    for (const label of deepQuery('.test-id__field-label')) {
      if (label.querySelector(`[${TAG_ATTR}]`) || label.closest('[data-sfsm-tagged]')) continue;
      const text = (label.textContent || '').replace(/\*/g, '').trim().toLowerCase();
      const field = byLabel.get(text);
      if (!field) continue;
      const container = label.closest('.slds-form-element') || label.parentElement;
      if (container && !container.querySelector(`[${TAG_ATTR}]`)) placeTag(container, field);
    }
  }

  function clearTags() {
    for (const tag of deepQuery(`[${TAG_ATTR}]`)) tag.remove();
    for (const node of deepQuery('[data-sfsm-tagged]')) node.removeAttribute('data-sfsm-tagged');
  }

  async function loadInfo() {
    const object = pageObject();
    if (!object) return null;
    if (state.info && state.object === object) return state.info;
    if (state.loading && state.object === object) return state.loading;
    state.object = object;
    state.loading = send({ type: 'SFSM_FIELD_INFO', object }).then(r => {
      state.loading = null;
      if (state.object !== object) return null;
      if (!r.ok) { showError(r.error || 'Could not read the fields.'); return null; }
      state.info = r;
      return r;
    });
    return state.loading;
  }

  function showError(message) {
    if (!ui) return;
    ui.card.replaceChildren(el('div', '', message));
    ui.card.hidden = false;
    setTimeout(closeCard, 5000);
  }

  async function setShown(on) {
    state.shown = on;
    try { await chrome.storage.local.set({ sfsmFieldsShown: on }); } catch (_) {}
    render();
  }

  async function render() {
    const object = pageObject();
    if (!state.enabled || !object) {
      stopObserver(); clearTags(); removeUi();
      return;
    }
    const u = buildUi();
    u.button.classList.toggle('on', state.shown);
    u.button.textContent = state.shown ? 'Hide API names' : 'Show API names';
    if (!state.shown) { stopObserver(); clearTags(); closeCard(); return; }
    const info = await loadInfo();
    if (!info || !state.shown) return;
    scan();
    startObserver();
    // If nothing got a name, say so rather than leave the page looking unchanged.
    setTimeout(() => {
      if (state.shown && state.info && ui && !deepQuery(`[${TAG_ATTR}]`).length) {
        showError('No fields on this page got a name yet. Open the Details tab of the record; fields there get their API names as soon as they show.');
      }
    }, 1500);
  }

  function startObserver() {
    if (state.observer) return;
    state.observer = new MutationObserver(() => {
      clearTimeout(state.timer);
      state.timer = setTimeout(scan, 400);
    });
    state.observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
  }
  function stopObserver() {
    state.observer?.disconnect();
    state.observer = null;
    clearTimeout(state.timer);
  }

  // Lightning changes pages without reloading.
  function watchNavigation() {
    let ticks = 0;
    setInterval(() => {
      // A field rendered inside a closed-off part of the page doesn't wake the
      // observer, so look again every few seconds while names are shown.
      if (state.shown && state.info && ++ticks % 4 === 0) scan();
      if (location.href === state.href) return;
      const before = state.object;
      state.href = location.href;
      if (pageObject() !== before) { state.info = null; clearTags(); closeCard(); }
      render();
    }, 700);
  }

  async function readSettings() {
    let data = {};
    try { data = await chrome.storage.local.get(['sfsmIsolated', 'sfsmFieldsAdmin', 'sfsmFieldsShown']); } catch (_) {}
    state.enabled = !!(data.sfsmIsolated || data.sfsmFieldsAdmin);
    state.shown = !!data.sfsmFieldsShown;
  }

  async function startUp() {
    await readSettings();
    state.href = location.href;
    render();
    watchNavigation();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.sfsmIsolated || changes.sfsmFieldsAdmin || changes.sfsmFieldsShown) readSettings().then(render);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startUp, { once: true });
  else startUp();
})();
