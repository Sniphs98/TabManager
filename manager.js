/* Tab-Bereiche – Verwaltungsseite */
'use strict';
const { api, COLORS } = TB;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let state = null;          // Bereiche (aus storage.local, geschrieben nur vom Hintergrund)
let tabs = [];             // alle offenen Browser-Tabs
let selection = new Set(); // "t:<tabId>" (unsortiert) oder "e:<entryId>" (Eintrag)
let query = '';             // Suche oben (alle Spalten)
const filters = new Map();  // Suche je Karte: 'inbox' bzw. Bereichs-ID → Text
let anchorKey = null;       // Ausgangspunkt für Shift-Klick
let dragKeys = [];
let dragging = false;
let renderPending = false;
let editingId = null;

// Icons direkt als SVG-Elemente erzeugen (kein HTML-String)
const SVG_NS = 'http://www.w3.org/2000/svg';
function svg(viewBox, shapes) {
  const el = document.createElementNS(SVG_NS, 'svg');
  el.setAttribute('viewBox', viewBox);
  el.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of shapes) {
    const s = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    el.append(s);
  }
  return el;
}
const iconX = () => svg('0 0 12 12', [['path', { d: 'M2.5 2.5l7 7M9.5 2.5l-7 7' }]]);
// Sortier-Icons: Pfeil plus „Zeitachse“ (neueste oben = Pfeil nach unten zu den älteren)
const iconSortDown = () => svg('0 0 20 20', [['path', { d: 'M6 4v12M3 13l3 3 3-3M12 5h5M12 10h4M12 15h2' }]]);
const iconSortUp = () => svg('0 0 20 20', [['path', { d: 'M6 16V4M3 7l3-3 3 3M12 5h2M12 10h4M12 15h5' }]]);

// Anzeige-Reihenfolge einer Karte: neueste oben (Standard) oder älteste oben – nach Zeitpunkt des Hinzufügens
function sortedEntries(g) {
  const list = [...g.entries].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  return g.sortDir === 'oldest' ? list.reverse() : list;
}

const iconPin = () => svg('0 0 20 20', [['path', { d: 'M7 3h6l-1 5 3 3H5l3-3-1-5zM10 11v6' }]]);
const iconMore = () => svg('0 0 20 20', [4.5, 10, 15.5].map(cx => ['circle', { cx, cy: 10, r: 1.1 }]));

/* ───────── Hilfen ───────── */

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}

async function send(type, payload = {}) {
  const r = await api.runtime.sendMessage({ type, ...payload });
  if (!r || !r.ok) throw new Error((r && r.error) || 'Unbekannter Fehler');
  return r.result;
}

let toastTimer;
function toast(msg, isError) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 5000 : 2600);
}
const fail = e => toast(e.message || String(e), true);

function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
const urlOf = t => t.url || t.pendingUrl || '';

function favicon(url, iconUrl) {
  let src = '';
  if (iconUrl && /^(https?:|data:image)/.test(iconUrl)) src = iconUrl;
  else if (!TB.IS_FIREFOX && /^https?:/.test(url)) src = `${api.runtime.getURL('/_favicon/')}?pageUrl=${encodeURIComponent(url)}&size=32`;
  const letter = () => h('span', { class: 'fav letter' }, (TB.hostOf(url)[0] || '•').toUpperCase());
  if (!src) return letter();
  const img = h('img', { class: 'fav', src, alt: '', loading: 'lazy' });
  img.addEventListener('error', () => img.replaceWith(letter()), { once: true });
  return img;
}

function matchesQuery(title, url, scope) {
  const text = (title + ' ' + url).toLowerCase();
  const local = filters.get(scope) || '';
  return (!query || text.includes(query)) && (!local || text.includes(local));
}

// Suchfeld in einer Karte: filtert sofort, ohne die Seite neu zu zeichnen
function searchField(scope, label) {
  const input = h('input', {
    type: 'search', class: 'card-search', placeholder: 'Suchen', 'aria-label': label,
    autocomplete: 'off', dataset: { search: scope }, value: filters.get(scope) || ''
  });
  input.addEventListener('input', () => {
    filters.set(scope, input.value.trim().toLowerCase());
    const zone = input.closest('.card, .inbox');
    for (const el of $$('.item', zone)) {
      el.classList.toggle('hidden', !matchesQuery(el.dataset.title, el.dataset.url, scope));
    }
    updateNoHits(zone);
  });
  input.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && input.value) {
      ev.stopPropagation();
      input.value = '';
      input.dispatchEvent(new Event('input'));
    }
  });
  return h('label', { class: 'search-field' },
    svg('0 0 20 20', [['circle', { cx: 8.5, cy: 8.5, r: 5.5 }], ['path', { d: 'M13 13l4 4' }]]), input);
}

// Suchfeld erst ab 7 Tabs (oder solange darin etwas gesucht wird) – kleine Karten bleiben ruhig
const SEARCH_MIN = 7;
function showSearch(scope, count) {
  return count >= SEARCH_MIN || !!filters.get(scope);
}

// „Keine Treffer“, wenn die Suche alles ausblendet
function updateNoHits(zone) {
  const list = $('.list', zone);
  if (!list) return;
  const items = $$('.item', list);
  const none = items.length > 0 && items.every(el => el.classList.contains('hidden'));
  const hint = $('.no-hits', list);
  if (none && !hint) list.append(h('div', { class: 'empty no-hits' }, 'Keine Treffer'));
  if (!none && hint) hint.replaceWith();
}

/* ───────── Rendern ───────── */

function scheduleRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    if (dragging) return; // nach dem Ziehen
    renderPending = false;
    render();
  });
}

function unsortedTabs() {
  const assigned = new Set();
  for (const g of state.groups) for (const e of g.entries) if (e.tabId != null) assigned.add(e.tabId);
  return tabs.filter(t => !assigned.has(t.id) && !t.incognito && !TB.isManagerUrl(urlOf(t)));
}

function render() {
  if (!state) return;
  const scroll = new Map($$('[data-scroll]').map(el => [el.dataset.scroll, el.scrollTop]));
  const refocus = focusSelector();
  const tabById = new Map(tabs.map(t => [t.id, t]));

  // ungültige Auswahl entfernen
  const valid = new Set([...tabs.map(t => 't:' + t.id), ...state.groups.flatMap(g => g.entries.map(e => 'e:' + e.id))]);
  for (const k of selection) if (!valid.has(k)) selection.delete(k);

  renderInbox();
  renderBoard(tabById);
  renderSelbar();
  renderAutosortBtn();

  for (const [k, top] of scroll) { const el = $(`[data-scroll="${k}"]`); if (el) el.scrollTop = top; }
  document.body.classList.toggle('has-selection', selection.size > 0);
  if (refocus) {
    const el = $(refocus.sel);
    if (el) {
      el.focus({ preventScroll: true });
      if (refocus.caret != null) el.setSelectionRange(refocus.caret, refocus.caret);
    }
  }
}

// Fokus über das Neuzeichnen hinweg behalten (Tastaturbedienung)
function focusSelector() {
  const el = document.activeElement;
  if (!el || el === document.body || el.closest('dialog, .topbar')) return null;
  if (el.matches('.card-search')) {
    return { sel: `.card-search[data-search="${CSS.escape(el.dataset.search)}"]`, caret: el.selectionStart };
  }
  const cls = [...el.classList].find(c => ['txt', 'sel', 'x', 'pin-btn', 'toggle', 'star', 'ghost-btn', 'btn'].includes(c));
  if (!cls) return null;
  const item = el.closest('[data-key]');
  if (item) return { sel: `[data-key="${CSS.escape(item.dataset.key)}"] .${cls}` };
  const card = el.closest('[data-group]');
  if (card) return { sel: `.card[data-group="${CSS.escape(card.dataset.group)}"] .${cls}` };
  return null;
}

function itemEl({ key, title, url, fav, sleeping, pinned, scope, pin }) {
  const isEntry = key.startsWith('e:');
  const el = h('div', {
    class: 'item' + (sleeping ? ' sleeping' : '') + (pin ? ' pinned' : '') + (selection.has(key) ? ' selected' : '') + (matchesQuery(title, url, scope) ? '' : ' hidden'),
    draggable: 'true', dataset: { key, title: title || '', url: url || '' }, title: title + '\n' + url
  },
    h('input', { type: 'checkbox', class: 'sel', checked: selection.has(key), 'aria-label': `„${title || url}“ auswählen` }),
    favicon(url, fav),
    h('div', { class: 'txt', role: 'button', tabindex: '0', 'aria-label': `${title || url || 'Neuer Tab'}, ${sleeping ? 'gespeichert' : 'geöffnet'}. Enter öffnet, Leertaste wählt aus` },
      h('div', { class: 't' }, title || url || 'Neuer Tab'),
      h('div', { class: 'u' }, pinned ? '📌 ' : '', TB.hostOf(url))),
    h('span', { class: 'state', title: sleeping ? 'Gespeichert (nicht geöffnet)' : 'Geöffnet' }),
    isEntry ? h('button', {
      class: 'pin-btn', type: 'button', 'aria-pressed': String(!!pin),
      title: pin ? 'Angepinnt: öffnet immer beim Einschalten' : 'Anpinnen: immer beim Einschalten öffnen',
      'aria-label': `${title || url} anpinnen`
    }, iconPin()) : null,
    h('button', { class: 'x', type: 'button', title: key.startsWith('t:') ? 'Tab schließen' : 'Aus Bereich entfernen', 'aria-label': `${key.startsWith('t:') ? 'Tab schließen' : 'Aus Bereich entfernen'}: ${title || url}` }, iconX())
  );
  return el;
}

// „Unsortiert“ ist die erste Karte im Mauerwerk (oben links), kein eigener Spaltenstreifen mehr
const inboxEl = h('section', { id: 'unsorted', class: 'inbox', 'aria-label': 'Unsortierte Tabs' });

function renderInbox() {
  const box = inboxEl;
  const list = unsortedTabs();
  const windows = [...new Set(list.map(t => t.windowId))];
  const allSel = list.length > 0 && list.every(t => selection.has('t:' + t.id));

  const listEl = h('div', { class: 'list', dataset: { scroll: 'inbox' } });
  if (!list.length) listEl.append(h('div', { class: 'empty' }, 'Alles sortiert ✓'));
  windows.forEach((w, i) => {
    if (windows.length > 1) listEl.append(h('div', { class: 'win-label' }, 'Fenster ' + (i + 1)));
    for (const t of list.filter(t => t.windowId === w)) {
      listEl.append(itemEl({ key: 't:' + t.id, title: t.title, url: urlOf(t), fav: t.favIconUrl, pinned: t.pinned, scope: 'inbox' }));
    }
  });

  box.replaceChildren(
    h('div', { class: 'inbox-head' },
      h('h2', {}, 'Unsortiert', h('span', { class: 'n' }, list.length)),
      h('p', {}, 'Klick wählt aus, ⇧-Klick wählt einen Bereich, Doppelklick zeigt den Tab. Dann ziehen oder unten verschieben.'),
      list.length ? h('div', { class: 'inbox-tools' },
        showSearch('inbox', list.length) ? searchField('inbox', 'Unsortierte Tabs durchsuchen') : h('span', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: () => {
          // nur die sichtbaren (gefilterten) Tabs
          const keys = $$('#unsorted .item:not(.hidden)').map(el => el.dataset.key);
          const all = keys.length > 0 && keys.every(k => selection.has(k));
          for (const k of keys) all ? selection.delete(k) : selection.add(k);
          render();
        } }, allSel ? 'Keine' : 'Alle')
      ) : null
    ),
    listEl
  );
  updateNoHits(box);
}

function renderBoard(tabById) {
  const board = $('#board');
  const cards = state.groups.map(g => {
    const color = (COLORS[g.color] || COLORS.grey).hex;
    const live = g.entries.filter(e => e.tabId != null).length;
    const sleeping = g.entries.length - live;
    const isFocus = state.focusGroupId === g.id && g.active;

    const toggle = h('input', {
      type: 'checkbox', class: 'toggle', role: 'switch', switch: true, checked: g.active,
      'aria-label': `Bereich ${g.name} eingeschaltet`,
      title: g.active ? 'Ausschalten (Tabs schließen & speichern)' : 'Einschalten (Tabs öffnen)'
    });
    toggle.addEventListener('change', async () => {
      // Schutz: ohne Limit sehr viele Tabs auf einmal öffnen?
      if (toggle.checked && !g.openLimit && sleeping > 50 &&
          !confirm(`${g.name}: ${sleeping} Tabs auf einmal öffnen?\n\nTipp: Unter ··· → „Beim Einschalten öffnen“ kannst du einstellen, dass nur z. B. die 10 neuesten geöffnet werden.`)) {
        toggle.checked = false;
        return;
      }
      toggle.disabled = true;
      try { await send(toggle.checked ? 'activate' : 'deactivate', { groupId: g.id }); }
      catch (e) { fail(e); toggle.checked = !toggle.checked; }
      finally { toggle.disabled = false; }
    });

    const rolling = !!g.openLimit && g.openOrder !== 'oldest' && g.rolling !== false;
    const sub = [];
    sub.push(h('span', { class: 'grow' },
      g.entries.length ? `${plural(g.entries.length, 'Tab', 'Tabs')}${live ? ` · ${live} offen` : ''}` : 'Leer',
      g.openLimit ? (rolling
        ? h('span', { class: 'chip', title: 'Rollendes Fenster: Es bleiben immer nur so viele offen (plus angepinnte), ältere werden gespeichert' }, `↻ ${g.openLimit} neueste offen`)
        : h('span', { class: 'chip', title: 'Der Schalter öffnet nur diese Tabs (plus angepinnte)' }, `öffnet ${g.openLimit} ${g.openOrder === 'oldest' ? 'älteste' : 'neueste'}`)) : null,
      g.rules.length ? h('span', {}, '  ', ...g.rules.slice(0, 3).map(r => h('span', { class: 'chip' }, r)), g.rules.length > 3 ? h('span', { class: 'chip' }, '+' + (g.rules.length - 3)) : null) : null
    ));
    if (g.active && sleeping) {
      if (g.openLimit) {
        // beim rollenden Fenster kein „Weitere öffnen“ – die würden sofort wieder geschlossen
        const more = rolling ? 0 : Math.min(g.openLimit, g.entries.filter(e => e.tabId == null && !e.pin).length);
        if (more) sub.push(h('button', { class: 'btn small', onclick: () => send('openMore', { groupId: g.id }).catch(fail) }, `Weitere ${more} öffnen`));
      } else {
        sub.push(h('button', { class: 'btn small', onclick: () => send('activate', { groupId: g.id }).catch(fail) }, sleeping + ' öffnen'));
      }
    }

    const listEl = h('div', { class: 'list', dataset: { scroll: g.id } });
    if (!g.entries.length) listEl.append(h('div', { class: 'empty' }, 'Tabs hierher ziehen'));
    for (const e of sortedEntries(g)) {
      const t = e.tabId != null ? tabById.get(e.tabId) : null;
      listEl.append(itemEl({
        key: 'e:' + e.id,
        title: (t && t.title) || e.title,
        url: (t && urlOf(t) && urlOf(t) !== 'about:blank') ? urlOf(t) : e.url,
        fav: (t && t.favIconUrl) || e.favIconUrl,
        sleeping: e.tabId == null,
        scope: g.id,
        pin: e.pin
      }));
    }

    return h('section', { class: 'card' + (g.active ? '' : ' off'), style: `--c:${color}`, dataset: { group: g.id }, 'aria-labelledby': 'title-' + g.id },
      h('header', { class: 'card-head' },
        h('div', { class: 'head-row' },
          h('h2', { class: 'card-title', id: 'title-' + g.id, draggable: 'true', title: 'Ziehen zum Umsortieren' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), g.name),
          g.active && state.settings.autoAssignNew ? h('button', {
            class: 'ghost-btn star' + (isFocus ? ' on' : ''), type: 'button', 'aria-pressed': String(isFocus),
            'aria-label': `Neue Tabs in ${g.name} einsortieren`,
            title: isFocus ? 'Neue Tabs landen hier' : 'Neue Tabs hier einsortieren',
            onclick: () => send('setFocus', { groupId: g.id }).catch(fail)
          }, h('span', { 'aria-hidden': 'true' }, isFocus ? '★' : '☆')) : null,
          g.entries.length > 1 ? h('button', {
            class: 'ghost-btn sort-btn', type: 'button',
            title: g.sortDir === 'oldest' ? 'Älteste oben – klicken für neueste oben' : 'Neueste oben – klicken für älteste oben',
            'aria-label': `${g.name}: ${g.sortDir === 'oldest' ? 'älteste' : 'neueste'} oben. Reihenfolge umdrehen`,
            onclick: () => send('updateGroup', { groupId: g.id, patch: { sortDir: g.sortDir === 'oldest' ? 'newest' : 'oldest' } }).catch(fail)
          }, g.sortDir === 'oldest' ? iconSortUp() : iconSortDown()) : null,
          h('button', { class: 'ghost-btn', type: 'button', title: 'Bearbeiten', 'aria-label': `${g.name} bearbeiten`, onclick: () => openEdit(g.id) }, iconMore()),
          toggle
        ),
        h('div', { class: 'card-sub' }, sub),
        showSearch(g.id, g.entries.length) ? searchField(g.id, `${g.name} durchsuchen`) : null
      ),
      listEl
    );
  });
  layoutLanes(board, [inboxEl, ...cards]);
  for (const card of cards) updateNoHits(card);
}

/* Mauerwerk-Layout: Karten der Reihe nach jeweils in die kürzeste Spalte.
   Lesereihenfolge bleibt die Reihenfolge der Bereiche (wird nur auf Spalten verteilt). */
function laneCount(board) {
  const css = getComputedStyle(board);
  const min = parseFloat(css.getPropertyValue('--lane-min')) || 360;
  const gap = parseFloat(css.getPropertyValue('--gap')) || 24;
  return Math.max(1, Math.floor((board.clientWidth + gap) / (min + gap)));
}

function layoutLanes(board, cards) {
  const n = laneCount(board);
  const lanes = Array.from({ length: n }, () => h('div', { class: 'lane' }));
  board.replaceChildren(...lanes);
  board.dataset.lanes = n;
  for (const card of cards) {
    // Höhe direkt messen (bei ~10 Karten unkritisch)
    let target = lanes[0];
    for (const lane of lanes) if (lane.offsetHeight < target.offsetHeight) target = lane;
    target.append(card);
  }
}

// Bei Größenänderung nur neu verteilen, wenn sich die Spaltenzahl ändert
new ResizeObserver(() => {
  const board = $('#board');
  if (state && Number(board.dataset.lanes) !== laneCount(board)) scheduleRender();
}).observe($('#board'));

function renderAutosortBtn() {
  const btn = $('#btn-autosort');
  const n = unsortedTabs().filter(t => !t.pinned && TB.findRuleGroup(state.groups, urlOf(t), false)).length;
  btn.disabled = n === 0;
  btn.replaceChildren('Automatisch sortieren', n ? h('span', { class: 'count' }, n) : '');
  btn.title = n ? `${plural(n, 'offener Tab passt', 'offene Tabs passen')} zu den Regeln deiner Bereiche` : 'Keine unsortierten Tabs passen zu den Regeln';
}

function renderSelbar() {
  const bar = $('#selbar');
  if (!selection.size) { bar.hidden = true; return; }
  const hasEntries = [...selection].some(k => k.startsWith('e:'));
  bar.hidden = false;
  bar.replaceChildren(
    h('span', { class: 'label' }, plural(selection.size, 'Tab', 'Tabs')),
    ...state.groups.map(g => h('button', { class: 'btn small', onclick: () => moveSelection(g.id) },
      h('span', { class: 'sw', style: `background:${(COLORS[g.color] || COLORS.grey).hex}` }), g.name)),
    hasEntries ? h('button', { class: 'btn small', onclick: () => moveSelection(null) }, 'Unsortiert') : null,
    h('span', { class: 'sep' }),
    h('button', { class: 'btn small', style: 'color:var(--danger)', onclick: closeSelection }, 'Schließen'),
    h('button', { class: 'btn small', onclick: () => { selection.clear(); render(); } }, 'Abbrechen')
  );
}

/* ───────── Aktionen ───────── */

function splitKeys(keys) {
  return {
    tabIds: keys.filter(k => k.startsWith('t:')).map(k => Number(k.slice(2))),
    entryIds: keys.filter(k => k.startsWith('e:')).map(k => k.slice(2))
  };
}

async function moveKeys(keys, groupId, beforeId) {
  const { tabIds, entryIds } = splitKeys(keys);
  if (groupId) {
    if (tabIds.length) await send('assign', { tabIds, groupId, beforeId });
    if (entryIds.length) await send('moveEntries', { entryIds, groupId, beforeId });
  } else if (entryIds.length) {
    await send('moveEntries', { entryIds, groupId: null });
  }
}

async function moveSelection(groupId) {
  const keys = [...selection];
  selection.clear();
  try { await moveKeys(keys, groupId, null); } catch (e) { fail(e); }
  render();
}

async function closeSelection() {
  const { tabIds, entryIds } = splitKeys([...selection]);
  const n = tabIds.length + entryIds.length;
  if (n > 5 && !confirm(`${n} Tabs schließen bzw. aus den Bereichen entfernen?`)) return;
  selection.clear();
  try {
    if (tabIds.length) await api.tabs.remove(tabIds);
    if (entryIds.length) await send('removeEntries', { entryIds });
  } catch (e) { fail(e); }
  render();
}

async function focusTab(id) {
  const t = await api.tabs.get(id).catch(() => null);
  if (!t) return;
  await api.tabs.update(id, { active: true });
  await api.windows.update(t.windowId, { focused: true });
}

/* Klicks (delegiert) */
document.addEventListener('click', async ev => {
  const item = ev.target.closest('.item');
  if (!item) return;
  const key = item.dataset.key;
  const id = key.slice(2);

  if (ev.target.closest('.pin-btn')) {
    // angepinnt in der Auswahl → alle ausgewählten mit an-/abpinnen
    const pin = !item.classList.contains('pinned');
    const keys = selection.has(key) ? [...selection].filter(k => k.startsWith('e:')) : [key];
    try { await send('setPin', { entryIds: keys.map(k => k.slice(2)), pin }); } catch (e) { fail(e); }
    return;
  }
  if (ev.target.closest('.x')) {
    try {
      if (key.startsWith('t:')) await api.tabs.remove(Number(id));
      else await send('removeEntries', { entryIds: [id] });
    } catch (e) { fail(e); }
    return;
  }
  if (ev.target.closest('.sel') || ev.metaKey || ev.ctrlKey) {
    if (!ev.target.closest('.sel')) ev.preventDefault();
    toggleSelect(key);
    return;
  }
  if (ev.shiftKey) {                       // Bereich vom letzten Klick bis hier
    ev.preventDefault();
    selectRange(item);
    return;
  }
  if (key.startsWith('t:')) {              // Unsortiert: Klick wählt aus (Doppelklick zeigt den Tab)
    if (ev.detail > 1) return;
    const only = selection.size === 1 && selection.has(key);
    selection.clear();
    if (!only) selection.add(key);
    anchorKey = key;
    render();
    return;
  }
  openKey(key);                            // Bereich: Klick öffnet bzw. zeigt den Tab
});

document.addEventListener('dblclick', ev => {
  const item = ev.target.closest('.item');
  if (!item || ev.target.closest('.x, .sel') || !item.dataset.key.startsWith('t:')) return;
  openKey(item.dataset.key);
});

function toggleSelect(key) {
  selection.has(key) ? selection.delete(key) : selection.add(key);
  anchorKey = key;
  render();
}

// Shift-Klick: alle sichtbaren Einträge zwischen Ausgangspunkt und Ziel (in derselben Liste)
function selectRange(item) {
  const keys = $$('.item:not(.hidden)', item.closest('.list')).map(el => el.dataset.key);
  const from = keys.indexOf(anchorKey);
  const to = keys.indexOf(item.dataset.key);
  if (from < 0) { toggleSelect(item.dataset.key); return; }
  for (const k of keys.slice(Math.min(from, to), Math.max(from, to) + 1)) selection.add(k);
  render();
}

async function openKey(key) {
  try {
    if (key.startsWith('t:')) await focusTab(Number(key.slice(2)));
    else await send('openEntry', { entryId: key.slice(2) });
  } catch (e) { fail(e); }
}

// Tastatur auf einem Eintrag: Enter öffnet, Leertaste wählt aus, ⇧+Leertaste wählt einen Bereich
document.addEventListener('keydown', ev => {
  if (!ev.target.matches('.txt[role=button]')) return;
  const item = ev.target.closest('.item');
  if (ev.key === 'Enter') openKey(item.dataset.key);
  if (ev.key === ' ') {
    ev.preventDefault();
    ev.shiftKey ? selectRange(item) : toggleSelect(item.dataset.key);
  }
});

document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && selection.size && !document.querySelector('dialog[open]')) { selection.clear(); render(); }
  if ((ev.key === 'f' || ev.key === 'k') && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); $('#search').focus(); }
});

/* ───────── Drag & Drop ───────── */

function clearDropUI() {
  $$('.drop-target, .drop-before, .drop-after').forEach(el => el.classList.remove('drop-target', 'drop-before', 'drop-after'));
}

document.addEventListener('dragstart', ev => {
  const title = ev.target.closest && ev.target.closest('.card-title');
  const item = ev.target.closest && ev.target.closest('.item');
  if (title) {
    dragKeys = ['g:' + title.closest('.card').dataset.group];
    title.closest('.card').classList.add('dragging-card');
  } else if (item) {
    const k = item.dataset.key;
    dragKeys = selection.has(k) ? [...selection] : [k];
  } else return;
  dragging = true;
  ev.dataTransfer.effectAllowed = 'move';
  ev.dataTransfer.setData('text/plain', dragKeys.join(','));
  requestAnimationFrame(() => {
    for (const k of dragKeys) $$(`[data-key="${CSS.escape(k)}"]`).forEach(el => el.classList.add('ghost'));
  });
});

document.addEventListener('dragover', ev => {
  if (!dragging) return;
  const isGroup = dragKeys[0] && dragKeys[0].startsWith('g:');
  if (isGroup) {
    const card = ev.target.closest('.card');
    $$('.drop-before, .drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'));
    if (!card || card.dataset.group === dragKeys[0].slice(2)) return;
    ev.preventDefault();
    const r = card.getBoundingClientRect();
    card.classList.add(ev.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    return;
  }
  const zone = ev.target.closest('.card, .inbox');
  if (!zone) { clearDropUI(); return; }
  if (zone.classList.contains('inbox') && !dragKeys.some(k => k.startsWith('e:'))) { clearDropUI(); return; }
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'move';
  $$('.drop-target').forEach(el => el !== zone && el.classList.remove('drop-target'));
  // Karten sind nach Alter sortiert → keine Einfügeposition, die ganze Karte ist das Ziel
  zone.classList.add('drop-target');
});

document.addEventListener('drop', async ev => {
  if (!dragging) return;
  ev.preventDefault();
  const keys = dragKeys;
  const isGroup = keys[0] && keys[0].startsWith('g:');
  let job = null;

  if (isGroup) {
    const card = ev.target.closest('.card');
    if (card) {
      const after = card.classList.contains('drop-after');
      const moving = keys[0].slice(2);
      const order = state.groups.map(g => g.id).filter(id => id !== moving);
      let i = order.indexOf(card.dataset.group);
      if (i >= 0) { order.splice(after ? i + 1 : i, 0, moving); job = () => send('reorderGroups', { order }); }
    }
  } else {
    const zone = ev.target.closest('.card, .inbox');
    if (zone && zone.classList.contains('card')) {
      job = () => moveKeys(keys, zone.dataset.group, null);
    } else if (zone) {
      job = () => moveKeys(keys, null);
    }
  }
  endDrag();
  if (job) {
    for (const k of keys) selection.delete(k);
    try { await job(); } catch (e) { fail(e); }
  }
});

function endDrag() {
  dragging = false;
  dragKeys = [];
  clearDropUI();
  $$('.ghost').forEach(el => el.classList.remove('ghost'));
  $$('.dragging-card').forEach(el => el.classList.remove('dragging-card'));
  renderPending = false;
  render();
}
document.addEventListener('dragend', () => { if (dragging) endDrag(); });

/* ───────── Bereich bearbeiten ───────── */

function buildSwatches() {
  $('#swatches').replaceChildren(...Object.entries(COLORS).map(([key, c]) =>
    h('label', { title: c.label },
      h('input', { type: 'radio', name: 'color', value: key, 'aria-label': c.label }),
      h('span', { style: `--sw:${c.hex}` }))));
}

// Anzahl-Feld nur zeigen, wenn nicht „Alle Tabs“
function syncOpenRow() {
  const form = $('#form-edit');
  const all = form.openMode.value === 'all';
  form.openLimit.hidden = all;
  $('.open-unit', form).hidden = all;
  $('.rolling-row', form).hidden = form.openMode.value !== 'newest'; // nur bei „die neuesten“ sinnvoll
}
$('#form-edit').openMode.addEventListener('change', syncOpenRow);

function openEdit(groupId) {
  editingId = groupId;
  const g = groupId ? state.groups.find(x => x.id === groupId) : null;
  const form = $('#form-edit');
  $('#edit-title').textContent = g ? 'Bereich bearbeiten' : 'Neuer Bereich';
  form.name.value = g ? g.name : '';
  form.rules.value = g ? g.rules.join('\n') : '';
  const used = new Set(state.groups.map(x => x.color));
  const color = g ? g.color : (Object.keys(COLORS).find(c => !used.has(c)) || 'grey');
  $$('input[name=color]', form).forEach(r => (r.checked = r.value === color));
  form.openMode.value = g && g.openLimit ? (g.openOrder || 'newest') : 'all';
  form.openLimit.value = (g && g.openLimit) || 10;
  form.rolling.checked = !g || g.rolling !== false; // Standard: an
  syncOpenRow();
  $('#btn-delete').hidden = !g;
  $('#dlg-edit').showModal();
  form.name.focus();
  form.name.select();
}

$('#dlg-edit').addEventListener('close', async () => {
  const dlg = $('#dlg-edit');
  const choice = dlg.returnValue;
  dlg.returnValue = ''; // sonst „klebt“ der alte Wert bei Esc
  if (choice !== 'save') return;
  const form = $('#form-edit');
  const data = {
    name: form.name.value.trim() || 'Bereich',
    color: (form.querySelector('input[name=color]:checked') || {}).value || 'grey',
    rules: form.rules.value.split(/\n|,/).map(s => s.trim()).filter(Boolean),
    openLimit: form.openMode.value === 'all' ? 0 : Math.min(500, Math.max(1, Math.round(Number(form.openLimit.value) || 10))),
    openOrder: form.openMode.value === 'oldest' ? 'oldest' : 'newest',
    rolling: form.rolling.checked
  };
  try {
    if (editingId) await send('updateGroup', { groupId: editingId, patch: data });
    else await send('createGroup', data);
  } catch (e) { fail(e); }
});

$('#btn-delete').addEventListener('click', async () => {
  const g = state.groups.find(x => x.id === editingId);
  if (!g) return;
  const saved = g.entries.filter(e => e.tabId == null).length;
  const live = g.entries.length - saved;
  let msg = `Bereich „${g.name}“ löschen?`;
  if (saved) msg += `\n\n${plural(saved, 'gespeicherter Tab geht', 'gespeicherte Tabs gehen')} dabei verloren (eine Sicherung wird vorher angelegt).`;
  if (live) msg += `\n${plural(live, 'offener Tab bleibt', 'offene Tabs bleiben')} geöffnet und ${live === 1 ? 'wandert' : 'wandern'} nach „Unsortiert“.`;
  if (!confirm(msg)) return;
  $('#dlg-edit').close('deleted');
  try { await send('deleteGroup', { groupId: g.id }); } catch (e) { fail(e); }
});

/* ───────── Einstellungen & Sicherungen ───────── */

async function openSettings() {
  const dlg = $('#dlg-settings');
  for (const cb of $$('[data-setting]', dlg)) cb.checked = !!state.settings[cb.dataset.setting];
  const native = $('[data-setting=useNativeGroups]', dlg);
  if (!TB.NATIVE_GROUPS) {
    native.disabled = true; native.checked = false;
    $('#row-native').classList.add('disabled');
    $('#native-note').textContent = 'Wird von diesem Browser (noch) nicht unterstützt. Firefox: ab Version 138.';
  }
  $('#row-lazy').hidden = !TB.IS_FIREFOX;
  $('#backup-status').hidden = true;
  await renderBackups();
  dlg.showModal();
}

async function renderBackups() {
  const box = $('#backups');
  let list = [];
  try { list = await send('getBackups'); } catch (e) { fail(e); }
  if (!list.length) { box.replaceChildren(h('div', { class: 'empty-b' }, 'Noch keine Sicherungen')); return; }
  box.replaceChildren(...list.map(b => h('div', { class: 'row' },
    h('span', {},
      h('b', {}, new Date(b.time).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })),
      h('small', {}, `${b.reason} · ${plural(b.groups, 'Bereich', 'Bereiche')} · ${plural(b.tabs, 'Tab', 'Tabs')}${b.unsorted ? ` · ${b.unsorted} unsortiert` : ''}`)),
    h('button', { type: 'button', class: 'btn small', onclick: async () => {
      if (!confirm('Diese Sicherung wiederherstellen?\n\nDeine Bereiche werden durch den Stand der Sicherung ersetzt (alle ausgeschaltet). Der aktuelle Stand wird vorher selbst gesichert. Offene Tabs bleiben offen.')) return;
      try { await send('restoreBackup', { time: b.time }); toast('Sicherung wiederhergestellt'); $('#dlg-settings').close(); }
      catch (e) { fail(e); }
    } }, 'Wiederherstellen')
  )));
}

$$('#dlg-settings [data-setting]').forEach(cb => cb.addEventListener('change', () =>
  send('setSettings', { patch: { [cb.dataset.setting]: cb.checked } }).catch(fail)));

$('#btn-backup-now').addEventListener('click', async () => {
  const status = $('#backup-status');
  try {
    await send('backupNow');
    await renderBackups();
    status.textContent = 'Gesichert ✓ (nur wenn sich seit der letzten Sicherung etwas geändert hat, entsteht ein neuer Eintrag)';
  } catch (e) { status.textContent = 'Fehler: ' + e.message; }
  status.hidden = false;
});

$('#btn-export').addEventListener('click', () => {
  const data = {
    app: 'tab-bereiche', exported: new Date().toISOString(),
    groups: state.groups.map(g => ({ ...g, entries: g.entries.map(({ tabId, tentative, ...e }) => e) })),
    unsorted: unsortedTabs().filter(t => TB.isRealUrl(urlOf(t))).map(t => ({ url: urlOf(t), title: t.title || '' })),
    settings: state.settings
  };
  const a = h('a', {
    href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })),
    download: `tab-bereiche-${new Date().toISOString().slice(0, 10)}.json`
  });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});

$('#btn-import').addEventListener('click', () => $('#file-import').click());
$('#file-import').addEventListener('change', async ev => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!confirm('Bereiche aus der Datei übernehmen? Der aktuelle Stand wird vorher gesichert.')) return;
    await send('importState', { data });
    toast('Importiert');
    $('#dlg-settings').close();
  } catch (e) { fail(e); }
});

/* ───────── Kopfzeile ───────── */

$('#btn-add').addEventListener('click', () => openEdit(null));
$('#btn-settings').addEventListener('click', openSettings);
$('#search').addEventListener('input', ev => { query = ev.target.value.trim().toLowerCase(); render(); });

$('#btn-autosort').addEventListener('click', async () => {
  const matches = unsortedTabs().filter(t => !t.pinned).map(t => TB.findRuleGroup(state.groups, urlOf(t), false)).filter(Boolean);
  if (!matches.length) return;
  const closing = matches.filter(g => !g.active).length;
  const per = {};
  for (const g of matches) per[g.name] = (per[g.name] || 0) + 1;
  let msg = `${plural(matches.length, 'Tab', 'Tabs')} anhand der Regeln einsortieren?\n\n` +
    Object.entries(per).map(([n, c]) => `• ${n}: ${c}`).join('\n');
  if (closing) msg += `\n\n${closing} davon ${closing === 1 ? 'kommt' : 'kommen'} in ausgeschaltete Bereiche und ${closing === 1 ? 'wird' : 'werden'} dabei geschlossen (bleiben gespeichert).`;
  if (!confirm(msg)) return;
  try {
    const r = await send('autoSort');
    toast(`${plural(r.moved, 'Tab', 'Tabs')} einsortiert`);
  } catch (e) { fail(e); }
});

/* ───────── Start ───────── */

let tabsTimer;
async function refreshTabs() {
  clearTimeout(tabsTimer);
  tabsTimer = setTimeout(async () => {
    tabs = await api.tabs.query({});
    scheduleRender();
  }, 120);
}

api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.state && changes.state.newValue) {
    state = changes.state.newValue;
    scheduleRender();
  }
});
for (const ev of ['onCreated', 'onRemoved', 'onUpdated', 'onMoved', 'onAttached', 'onDetached', 'onReplaced']) {
  if (api.tabs[ev]) api.tabs[ev].addListener(refreshTabs);
}

(async function init() {
  buildSwatches();
  // Installierte Version (aus manifest.json) neben dem Titel und in den Einstellungen
  const version = 'v' + api.runtime.getManifest().version;
  for (const el of $$('[data-version]')) el.textContent = version;
  try {
    [state, tabs] = await Promise.all([send('getState'), api.tabs.query({})]);
    render();
  } catch (e) {
    fail(e);
  }
})();
