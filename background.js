/* Tab-Bereiche – Hintergrund (Chrome: Service Worker, Firefox: Event-Page) */
'use strict';
if (typeof importScripts === 'function' && !globalThis.TB) importScripts('common.js');
const { api } = TB;

/* ───────────────────────── Zustand & Speicherung ─────────────────────────
 * Alles liegt in storage.local (auf der Festplatte). Jede Änderung wird SOFORT
 * geschrieben – nach einem Absturz ist der letzte Stand also noch da.
 * Zusätzlich: regelmäßige Sicherungskopien in „backups“.                     */

const DEFAULT_SETTINGS = {
  autoAssignNew: false,  // jeden neuen Tab → Ziel-Bereich (★), auch in anderen Fenstern
  rulesForNew: false,    // Regeln auch auf neue Tabs anwenden
  useNativeGroups: true, // Browser-Tabgruppen (Name + Farbe in der Tableiste)
  lazyLoad: true         // Firefox: Tabs beim Einschalten erst bei Klick laden
};
const BACKUP_EVERY_MIN = 10;
const BACKUP_KEEP = 30;

function newGroup(name, color, rules) {
  // openLimit 0 = beim Einschalten alle öffnen, sonst nur N (neueste/älteste) + angepinnte
  // rolling: bei „die neuesten N“ immer nur N offen halten (Standard: an)
  return { id: TB.uid(), name, color, rules: rules || [], active: false, entries: [], openLimit: 0, openOrder: 'newest', rolling: true, sortDir: 'newest' };
}

/* Welche gespeicherten Einträge öffnet der Schalter?
   Angepinnte immer, dazu die neuesten bzw. ältesten N (nach Zeitpunkt des Hinzufügens). */
function byAge(g) {
  const list = g.entries.filter(e => !e.pin);
  list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)); // neueste zuerst
  return g.openOrder === 'oldest' ? list.reverse() : list;
}
/* Rollendes Fenster: Bei „die neuesten N“ + rolling bleiben höchstens N (nicht angepinnte) Tabs offen.
   Kommt einer dazu, wird der älteste offene gespeichert und geschlossen (nicht gelöscht).
   „Neu“ = in den Bereich gekommen (addedAt) oder von Hand aus der Karte geöffnet (openedAt).
   Nie geschlossen: angepinnte Tabs und der gerade angezeigte Tab. */
const recency = e => Math.max(e.addedAt || 0, e.openedAt || 0);
const isRolling = g => !!(g && g.active && g.rolling && g.openLimit && g.openOrder !== 'oldest');

// Rollendes Fenster in Balance halten: zu viele offen → älteste schließen, zu wenige → neueste nachrücken
async function trimRolling(g) {
  if (!isRolling(g)) return;
  const live = g.entries.filter(e => e.tabId != null && !e.pin).sort((a, b) => recency(b) - recency(a));
  if (live.length <= g.openLimit) { await refillRolling(g); return; }
  const close = [];
  let excess = live.length - g.openLimit;
  for (const e of [...live].reverse()) {               // älteste zuerst
    if (excess <= 0) break;
    const t = await api.tabs.get(e.tabId).catch(() => null);
    if (t && t.active) continue;                       // angezeigten Tab nicht wegnehmen → nächstältester
    if (t) { refreshEntry(e, t); close.push(t.id); }
    e.tabId = null;
    excess--;
  }
  await save(); // erst speichern, dann schließen
  await closeTabs(close);
}

/* Nachrücken: Wurde ein offener Tab geschlossen oder aus dem Bereich genommen, öffnet der
   nächstneueste gespeicherte Tab, bis wieder N offen sind. Nicht beim Schließen ganzer
   Fenster (dort werden die Einträge nur gespeichert, ohne refill aufzurufen). */
async function refillRolling(g) {
  if (!isRolling(g)) return;
  const live = g.entries.filter(e => e.tabId != null && !e.pin).length;
  const missing = g.openLimit - live;
  if (missing <= 0) return;
  await openEntries(g, byAge(g).filter(e => e.tabId == null && e.url).slice(0, missing));
}

function entriesToOpen(g) {
  const sleeping = g.entries.filter(e => e.tabId == null && e.url);
  if (!g.openLimit) return sleeping;
  const want = new Set([...g.entries.filter(e => e.pin), ...byAge(g).slice(0, g.openLimit)]);
  return sleeping.filter(e => want.has(e));
}
function defaultState() {
  return {
    version: 1,
    groups: [
      newGroup('Privat', 'blue'),
      newGroup('Arbeit', 'green'),
      newGroup('YouTube', 'red', ['youtube.com', 'youtu.be']),
      newGroup('Später lesen', 'yellow')
    ],
    focusGroupId: null,
    settings: { ...DEFAULT_SETTINGS }
  };
}

let state = null;
// Kurzlebige Merklisten. Der Service Worker kann jederzeit beendet werden,
// daher zusätzlich in storage.session (überlebt den Neustart des Workers, nicht des Browsers).
class SessionSet {
  constructor(key) { this.key = key; this.set = new Set(); }
  async restore() {
    try { this.set = new Set((await api.storage.session.get(this.key))[this.key] || []); } catch {}
  }
  persist() { api.storage.session?.set({ [this.key]: [...this.set] }).catch(() => {}); }
  has(x) { return this.set.has(x); }
  add(x) { this.set.add(x); this.persist(); }
  delete(x) { const had = this.set.delete(x); if (had) this.persist(); return had; }
}
const noAutoAssign = new SessionSet('noAutoAssign'); // Tabs, die wir selbst bewusst „unsortiert“ öffnen
const freshTabs = new SessionSet('freshTabs');       // neue Tabs ohne Adresse – Regel greift beim ersten Laden

async function load() {
  if (state) return state;
  await Promise.all([noAutoAssign.restore(), freshTabs.restore()]);
  const r = await api.storage.local.get('state');
  state = r.state || defaultState();
  state.settings = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
  // v2: neue Tabs kommen standardmäßig nur noch über ihre Tabgruppe in einen Bereich
  if ((state.settingsRev || 1) < 2) {
    state.settings.autoAssignNew = false;
    state.settings.rulesForNew = false;
    state.settingsRev = 2;
    await save();
  }
  state.groups = (state.groups || []).map(g => ({ rules: [], entries: [], active: false, color: 'grey', openLimit: 0, openOrder: 'newest', rolling: true, sortDir: 'newest', ...g }));
  // Einträge ohne Zeitstempel (ältere Versionen): Reihenfolge in der Liste = Reihenfolge des Hinzufügens
  const base = Date.now();
  for (const g of state.groups) g.entries.forEach((e, i) => { if (!e.addedAt) e.addedAt = base - (g.entries.length - i) * 1000; });
  if (!r.state) await save();
  return state;
}
async function save() {
  await api.storage.local.set({ state });
}

// Alle Änderungen laufen nacheinander durch eine Warteschlange (keine Race-Conditions)
let chain = Promise.resolve();
function enqueue(fn) {
  const p = chain.then(load).then(fn);
  chain = p.catch(e => console.error('[Tab-Bereiche]', e));
  return p;
}

/* ───────────────────────── Hilfsfunktionen ───────────────────────── */

const getGroup = id => state.groups.find(g => g.id === id) || null;

function findByTab(tabId) {
  for (const group of state.groups) {
    const index = group.entries.findIndex(e => e.tabId === tabId);
    if (index >= 0) return { group, entry: group.entries[index], index };
  }
  return null;
}
function findEntry(id) {
  for (const group of state.groups) {
    const index = group.entries.findIndex(e => e.id === id);
    if (index >= 0) return { group, entry: group.entries[index], index };
  }
  return null;
}
function cleanIcon(u) {
  if (!u || u.length > 60000) return '';
  return /^(https?:|data:image)/.test(u) ? u : '';
}
function tabUrl(tab) { return tab.url || tab.pendingUrl || ''; }

function entryFromTab(tab) {
  return { id: TB.uid(), url: tabUrl(tab), title: tab.title || '', favIconUrl: cleanIcon(tab.favIconUrl), tabId: tab.id, addedAt: Date.now() };
}
function refreshEntry(entry, tab) {
  const url = tabUrl(tab);
  if (url && url !== 'about:blank') entry.url = url;
  if (tab.title && !(tab.discarded && tab.title === url)) entry.title = tab.title;
  const icon = cleanIcon(tab.favIconUrl);
  if (icon) entry.favIconUrl = icon;
}
// Fenster, in dem der Bereich schon Tabs hat (sonst das zuletzt benutzte)
async function groupWindowId(g) {
  for (const e of g.entries) {
    if (e.tabId == null) continue;
    const t = await api.tabs.get(e.tabId).catch(() => null);
    if (t) return t.windowId;
  }
  return targetWindowId();
}

async function openEntries(g, list) {
  if (!list.length) return;
  const win = await groupWindowId(g);
  const opened = [];
  for (const e of list) {
    const t = await openTab(e, win, false);
    if (t) { e.tabId = t.id; opened.push(t.id); await save(); }
  }
  await addToNative(g, opened);
}

function insertBefore(group, list, beforeId) {
  let i = beforeId ? group.entries.findIndex(e => e.id === beforeId) : -1;
  if (i < 0) i = group.entries.length;
  group.entries.splice(i, 0, ...list);
}
function nativeOn() { return TB.NATIVE_GROUPS && state.settings.useNativeGroups; }

async function targetWindowId() {
  try {
    const w = await api.windows.getLastFocused({ windowTypes: ['normal'] });
    if (w && w.type === 'normal' && !w.incognito) return w.id;
  } catch {}
  const all = await api.windows.getAll({ windowTypes: ['normal'] });
  const w = all.find(x => !x.incognito);
  if (w) return w.id;
  return (await api.windows.create({})).id;
}

async function openTab(entry, windowId, active = false) {
  const props = { url: entry.url || undefined, active, windowId };
  if (!active && TB.IS_FIREFOX && state.settings.lazyLoad && /^https?:/.test(entry.url)) {
    try { return await api.tabs.create({ ...props, discarded: true, title: entry.title || undefined }); } catch {}
  }
  try { return await api.tabs.create(props); }
  catch (e) { console.warn('Tab konnte nicht geöffnet werden:', entry.url, e); return null; }
}

// Schließt Tabs, ohne dabei versehentlich den Browser zu beenden
async function closeTabs(ids) {
  if (!ids.length) return;
  const all = await api.tabs.query({});
  if (all.every(t => ids.includes(t.id))) await api.tabs.create({ url: TB.MANAGER_URL, active: true });
  await api.tabs.remove(ids).catch(() => {});
}

/* ───── Browser-Tabgruppen (Chrome; Firefox ab 138) ───── */

async function addToNative(group, tabIds) {
  if (!nativeOn() || !tabIds.length) return;
  const tabs = (await Promise.all(tabIds.map(id => api.tabs.get(id).catch(() => null))))
    .filter(t => t && !t.pinned && !t.incognito);
  const others = new Set(group.entries.filter(e => e.tabId != null && !tabIds.includes(e.tabId)).map(e => e.tabId));
  const byWin = new Map();
  for (const t of tabs) byWin.set(t.windowId, [...(byWin.get(t.windowId) || []), t.id]);

  for (const [windowId, ids] of byWin) {
    let nid = null;
    try {
      const inWin = await api.tabs.query({ windowId });
      const sib = inWin.find(t => others.has(t.id) && t.groupId >= 0);
      if (sib) nid = sib.groupId;
      if (nid == null) {
        const named = (await api.tabGroups.query({ windowId }))
          .find(n => (n.title || '').trim().toLowerCase() === group.name.trim().toLowerCase());
        if (named) nid = named.id;
      }
      if (nid != null) {
        await api.tabs.group({ tabIds: ids, groupId: nid });
      } else {
        nid = await api.tabs.group({ tabIds: ids, createProperties: { windowId } });
        await api.tabGroups.update(nid, { title: group.name, color: group.color });
      }
    } catch (e) { console.warn('Tabgruppe:', e); }
  }
}
async function ungroup(ids) {
  if (TB.NATIVE_GROUPS && ids.length) await api.tabs.ungroup(ids).catch(() => {});
}
async function syncNativeMeta(group) {
  if (!nativeOn()) return;
  const nids = new Set();
  for (const e of group.entries) {
    if (e.tabId == null) continue;
    const t = await api.tabs.get(e.tabId).catch(() => null);
    if (t && t.groupId >= 0) nids.add(t.groupId);
  }
  for (const nid of nids) await api.tabGroups.update(nid, { title: group.name, color: group.color }).catch(() => {});
}
// Zu welchem Bereich gehört eine Browser-Tabgruppe?
async function nativeOwner(nid, exceptTabId) {
  const tabs = await api.tabs.query({ groupId: nid }).catch(() => []);
  for (const t of tabs) {
    if (t.id === exceptTabId) continue;
    const f = findByTab(t.id);
    if (f) return f.group;
  }
  try {
    const n = await api.tabGroups.get(nid);
    const title = (n.title || '').trim().toLowerCase();
    if (title) return state.groups.find(g => g.name.trim().toLowerCase() === title) || null;
  } catch {}
  return null;
}

/* ───────────────────────── Sicherungen ───────────────────────── */

async function snapshot(reason) {
  const tabs = await api.tabs.query({}).catch(() => []);
  const assigned = new Set(state.groups.flatMap(g => g.entries.map(e => e.tabId)).filter(x => x != null));
  const snap = {
    time: Date.now(),
    reason,
    groups: state.groups.map(g => ({
      id: g.id, name: g.name, color: g.color, rules: g.rules, active: g.active,
      openLimit: g.openLimit, openOrder: g.openOrder, rolling: g.rolling, sortDir: g.sortDir,
      entries: g.entries.map(e => ({ id: e.id, url: e.url, title: e.title, favIconUrl: e.favIconUrl, addedAt: e.addedAt, pin: e.pin }))
    })),
    unsorted: tabs.filter(t => !assigned.has(t.id) && !t.incognito && TB.isRealUrl(tabUrl(t)))
      .map(t => ({ url: tabUrl(t), title: t.title || '', favIconUrl: cleanIcon(t.favIconUrl) }))
  };
  const sig = JSON.stringify([snap.groups, snap.unsorted.map(u => u.url)]);
  const { backups = [] } = await api.storage.local.get('backups');
  if (backups.length && backups[0].sig === sig) return; // nichts geändert
  snap.sig = sig;
  backups.unshift(snap);
  await api.storage.local.set({ backups: backups.slice(0, BACKUP_KEEP) });
}

/* ───────────────────────── Abgleich beim Start ─────────────────────────
 * Nach Neustart/Absturz haben Tabs neue IDs → per Adresse wieder zuordnen.
 * Was nicht mehr offen ist, wird „gespeichert“ (nicht gelöscht).          */
async function reconcile() {
  const tabs = await api.tabs.query({});
  const open = new Set(tabs.map(t => t.id));
  const taken = new Set();
  const stale = [];
  for (const g of state.groups) for (const e of g.entries) {
    if (e.tabId == null) continue;
    if (open.has(e.tabId) && !taken.has(e.tabId)) taken.add(e.tabId);
    else stale.push(e);
  }
  for (const e of stale) {
    const t = tabs.find(t => !taken.has(t.id) && tabUrl(t) === e.url);
    if (t) { e.tabId = t.id; taken.add(t.id); } else e.tabId = null;
  }
  if (stale.length) await save();
}

/* ───────────────────────── Aktionen (von der Verwaltungsseite) ───────────────────────── */

const ops = {
  async getState() { return state; },

  async activate({ groupId }) {
    const g = getGroup(groupId);
    if (!g) throw new Error('Bereich nicht gefunden');
    g.active = true;
    state.focusGroupId = g.id;
    await save();
    await openEntries(g, entriesToOpen(g));
    await trimRolling(g);
  },

  // „Weitere N öffnen“: nächster Schwung gespeicherter Tabs in der eingestellten Reihenfolge
  async openMore({ groupId }) {
    const g = getGroup(groupId);
    if (!g) throw new Error('Bereich nicht gefunden');
    const next = byAge(g).filter(e => e.tabId == null && e.url).slice(0, g.openLimit || 10);
    await openEntries(g, next);
    return next.length;
  },

  async setPin({ entryIds, pin }) {
    const groups = new Set();
    for (const id of entryIds) {
      const f = findEntry(id);
      if (f) { f.entry.pin = !!pin; groups.add(f.group); }
    }
    await save();
    // Angepinnte zählen nicht zu den N → ggf. nachrücken bzw. ausdünnen
    for (const g of groups) await trimRolling(g);
  },

  async deactivate({ groupId }) {
    const g = getGroup(groupId);
    if (!g) throw new Error('Bereich nicht gefunden');
    g.active = false;
    const ids = [];
    for (const e of g.entries) {
      if (e.tabId == null) continue;
      const t = await api.tabs.get(e.tabId).catch(() => null);
      if (t) { refreshEntry(e, t); ids.push(t.id); }
      e.tabId = null;
    }
    if (state.focusGroupId === g.id) state.focusGroupId = state.groups.find(x => x.active)?.id ?? null;
    await save(); // erst speichern, dann schließen
    await closeTabs(ids);
  },

  // offene (unsortierte oder andere) Browser-Tabs einem Bereich zuordnen
  async assign({ tabIds, groupId, beforeId }) {
    const g = getGroup(groupId);
    if (!g) throw new Error('Bereich nicht gefunden');
    const tabs = (await Promise.all(tabIds.map(id => api.tabs.get(id).catch(() => null))))
      .filter(t => t && !TB.isManagerUrl(tabUrl(t)) && !t.incognito);
    const list = [], toGroup = [], toClose = [];
    const sources = new Set(); // Bereiche, aus denen offene Tabs weggehen → dort ggf. nachrücken
    for (const t of tabs) {
      const f = findByTab(t.id);
      let entry;
      if (f && f.group !== g) sources.add(f.group);
      if (f) { f.group.entries.splice(f.group.entries.indexOf(f.entry), 1); entry = f.entry; refreshEntry(entry, t); }
      else entry = entryFromTab(t);
      entry.tentative = false;
      if (!f || f.group !== g) entry.addedAt = Date.now(); // „neu in diesem Bereich“
      if (g.active) { entry.tabId = t.id; toGroup.push(t.id); }
      else { entry.tabId = null; toClose.push(t.id); }
      list.push(entry);
    }
    insertBefore(g, list, beforeId);
    await save();
    await addToNative(g, toGroup);
    await closeTabs(toClose);
    await trimRolling(g);
    for (const s of sources) await refillRolling(s);
    return list.length;
  },

  // gespeicherte/offene Einträge verschieben (groupId null = „Unsortiert“)
  async moveEntries({ entryIds, groupId, beforeId }) {
    const target = groupId ? getGroup(groupId) : null;
    const moving = [];
    for (const id of entryIds) {
      const f = findEntry(id);
      if (!f) continue;
      f.group.entries.splice(f.group.entries.indexOf(f.entry), 1);
      moving.push({ entry: f.entry, from: f.group });
    }
    if (!moving.length) return;
    let win = null;
    const getWin = async () => (win ??= await targetWindowId());
    // Bereiche, aus denen offene Tabs weggehen → dort ggf. nachrücken
    const sources = new Set(moving.filter(m => m.from !== target && m.entry.tabId != null).map(m => m.from));

    if (!target) {
      const ung = [];
      await save();
      for (const { entry } of moving) {
        if (entry.tabId != null) ung.push(entry.tabId);
        else {
          const t = await openTab(entry, await getWin(), false);
          if (t) noAutoAssign.add(t.id);
        }
      }
      await ungroup(ung);
      for (const s of sources) await refillRolling(s);
      return;
    }

    const toGroup = [], toClose = [];
    for (const { entry, from } of moving) {
      entry.tentative = false;
      if (from !== target) entry.addedAt = Date.now();
      if (entry.tabId != null) {
        if (target.active || from === target) { if (from !== target) toGroup.push(entry.tabId); }
        else {
          const t = await api.tabs.get(entry.tabId).catch(() => null);
          if (t) { refreshEntry(entry, t); toClose.push(t.id); }
          entry.tabId = null;
        }
      } else if (target.active && from !== target) {
        const t = await openTab(entry, await getWin(), false);
        if (t) { entry.tabId = t.id; toGroup.push(t.id); }
      }
    }
    insertBefore(target, moving.map(m => m.entry), beforeId);
    await save();
    await addToNative(target, toGroup);
    await closeTabs(toClose);
    await trimRolling(target);
    for (const s of sources) await refillRolling(s);
  },

  async removeEntries({ entryIds }) {
    const close = [];
    const groups = new Set();
    for (const id of entryIds) {
      const f = findEntry(id);
      if (!f) continue;
      f.group.entries.splice(f.group.entries.indexOf(f.entry), 1);
      if (f.entry.tabId != null) { close.push(f.entry.tabId); groups.add(f.group); }
    }
    await save();
    await closeTabs(close);
    for (const g of groups) await refillRolling(g);
  },

  async openEntry({ entryId }) {
    const f = findEntry(entryId);
    if (!f) return;
    const e = f.entry;
    if (e.tabId != null) {
      const t = await api.tabs.get(e.tabId).catch(() => null);
      if (t) {
        await api.tabs.update(t.id, { active: true });
        await api.windows.update(t.windowId, { focused: true });
        return;
      }
      e.tabId = null;
    }
    const t = await openTab(e, await targetWindowId(), true);
    if (!t) throw new Error('Diese Adresse darf von Erweiterungen nicht geöffnet werden.');
    e.tabId = t.id;
    e.openedAt = Date.now(); // von Hand geöffnet → zählt im rollenden Fenster als neu
    await save();
    await addToNative(f.group, [t.id]);
    await trimRolling(f.group);
  },

  async autoSort() {
    const tabs = await api.tabs.query({});
    const buckets = new Map();
    for (const t of tabs) {
      if (t.pinned || t.incognito || findByTab(t.id) || TB.isManagerUrl(tabUrl(t))) continue;
      const g = TB.findRuleGroup(state.groups, tabUrl(t), false);
      if (g) buckets.set(g.id, [...(buckets.get(g.id) || []), t.id]);
    }
    let moved = 0;
    for (const [groupId, tabIds] of buckets) moved += await ops.assign({ tabIds, groupId });
    return { moved };
  },

  async createGroup({ name, color, rules, openLimit, openOrder, rolling }) {
    const g = newGroup(name || 'Neuer Bereich', color || 'grey', rules || []);
    g.openLimit = Math.max(0, Number(openLimit) || 0);
    g.openOrder = openOrder === 'oldest' ? 'oldest' : 'newest';
    g.rolling = rolling !== false;
    state.groups.push(g);
    await save();
    return g.id;
  },

  async updateGroup({ groupId, patch }) {
    const g = getGroup(groupId);
    if (!g) return;
    const metaChanged = (patch.name != null && patch.name !== g.name) || (patch.color != null && patch.color !== g.color);
    for (const k of ['name', 'color', 'rules', 'openLimit', 'openOrder', 'rolling', 'sortDir']) if (patch[k] != null) g[k] = patch[k];
    await save();
    if (metaChanged) await syncNativeMeta(g);
    await trimRolling(g); // neues Limit gilt sofort
  },

  async deleteGroup({ groupId }) {
    const g = getGroup(groupId);
    if (!g) return;
    await snapshot('Vor dem Löschen von „' + g.name + '“');
    const live = g.entries.filter(e => e.tabId != null).map(e => e.tabId);
    state.groups = state.groups.filter(x => x !== g);
    if (state.focusGroupId === g.id) state.focusGroupId = state.groups.find(x => x.active)?.id ?? null;
    await save();
    await ungroup(live); // offene Tabs bleiben offen (→ Unsortiert)
  },

  async reorderGroups({ order }) {
    const pos = new Map(order.map((id, i) => [id, i]));
    state.groups.sort((a, b) => (pos.get(a.id) ?? 999) - (pos.get(b.id) ?? 999));
    await save();
  },

  async setFocus({ groupId }) {
    state.focusGroupId = groupId;
    await save();
  },

  async setSettings({ patch }) {
    const before = state.settings.useNativeGroups;
    state.settings = { ...state.settings, ...patch };
    await save();
    if (!before && state.settings.useNativeGroups) {
      for (const g of state.groups) await addToNative(g, g.entries.filter(e => e.tabId != null).map(e => e.tabId));
    }
  },

  async getBackups() {
    const { backups = [] } = await api.storage.local.get('backups');
    return backups.map(b => ({
      time: b.time, reason: b.reason,
      groups: b.groups.length,
      tabs: b.groups.reduce((n, g) => n + g.entries.length, 0),
      unsorted: b.unsorted.length
    }));
  },

  async backupNow() { await snapshot('Manuell'); },

  // Sicherung wiederherstellen: Bereiche werden ersetzt (alle ausgeschaltet & gespeichert).
  // Damals unsortierte Tabs landen in einem eigenen Bereich „Wiederhergestellt“.
  async restoreBackup({ time }) {
    const { backups = [] } = await api.storage.local.get('backups');
    const b = backups.find(x => x.time === time);
    if (!b) throw new Error('Sicherung nicht gefunden');
    await snapshot('Vor dem Wiederherstellen');
    await importGroups(b.groups, b.unsorted, new Date(b.time));
  },

  async importState({ data }) {
    if (!data || !Array.isArray(data.groups)) throw new Error('Ungültige Datei');
    await snapshot('Vor dem Import');
    await importGroups(data.groups, data.unsorted || [], null);
    if (data.settings) state.settings = { ...state.settings, ...data.settings };
    await save();
  }
};

async function importGroups(groups, unsorted, date) {
  const old = state.groups.flatMap(g => g.entries.map(e => e.tabId)).filter(x => x != null);
  state.groups = groups.map(g => ({
    id: g.id || TB.uid(), name: g.name || 'Bereich', color: TB.COLORS[g.color] ? g.color : 'grey',
    rules: Array.isArray(g.rules) ? g.rules : [], active: false,
    openLimit: Math.max(0, Number(g.openLimit) || 0), openOrder: g.openOrder === 'oldest' ? 'oldest' : 'newest',
    rolling: g.rolling !== false,
    sortDir: g.sortDir === 'oldest' ? 'oldest' : 'newest',
    entries: (g.entries || []).filter(e => e && e.url).map((e, i, all) => ({
      id: e.id || TB.uid(), url: e.url, title: e.title || '', favIconUrl: e.favIconUrl || '', tabId: null,
      addedAt: e.addedAt || Date.now() - (all.length - i) * 1000, pin: !!e.pin
    }))
  }));
  const open = new Set((await api.tabs.query({})).map(tabUrl));
  const missing = (unsorted || []).filter(u => u.url && !open.has(u.url));
  if (missing.length) {
    const g = newGroup('Wiederhergestellt' + (date ? ' ' + date.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : ''), 'grey');
    g.entries = missing.map(u => ({ id: TB.uid(), url: u.url, title: u.title || '', favIconUrl: u.favIconUrl || '', tabId: null }));
    state.groups.push(g);
  }
  state.focusGroupId = null;
  await save();
  await ungroup(old);
}

/* ───────────────────────── Browser-Ereignisse ───────────────────────── */

async function isNormalWindow(windowId) {
  const w = await api.windows.get(windowId).catch(() => null);
  return !w || w.type === 'normal';
}

api.tabs.onCreated.addListener(tab => enqueue(async () => {
  if (tab.incognito || TB.isManagerUrl(tabUrl(tab)) || findByTab(tab.id)) return;
  if (noAutoAssign.delete(tab.id)) return;
  if (!(await isNormalWindow(tab.windowId))) return;

  const url = tabUrl(tab);
  let target = null, tentative = false;
  if (tab.groupId >= 0) target = await nativeOwner(tab.groupId, tab.id);       // in Browser-Gruppe geöffnet
  // Link aus einem Tab des Bereichs: gleiches Fenster, kein leerer neuer Tab, und (mit Browser-Tabgruppen)
  // der öffnende Tab muss wirklich in einer Tabgruppe stecken. Link aus einem freien Tab → bleibt unsortiert.
  if (!target && tab.openerTabId != null && TB.isRealUrl(url)) {
    const opener = findByTab(tab.openerTabId);
    const o = opener && await api.tabs.get(tab.openerTabId).catch(() => null);
    if (o && o.windowId === tab.windowId && (!nativeOn() || o.groupId >= 0)) target = opener.group;
  }
  if (!target && state.settings.rulesForNew && TB.isRealUrl(url)) target = TB.findRuleGroup(state.groups, url, true);
  if (!target && state.settings.autoAssignNew) {
    const focus = getGroup(state.focusGroupId);
    if (focus && focus.active) { target = focus; tentative = !TB.isRealUrl(url); }
  }
  if (!target) { if (!TB.isRealUrl(url)) freshTabs.add(tab.id); return; }

  const entry = entryFromTab(tab);
  entry.tentative = tentative;
  target.entries.push(entry);
  await save();
  await addToNative(target, [tab.id]);
  await trimRolling(target);
}));

api.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!('url' in change || 'title' in change || 'favIconUrl' in change || 'groupId' in change)) return;
  enqueue(async () => {
    let f = findByTab(tabId);
    const url = tabUrl(tab);

    if (TB.isManagerUrl(url)) {                           // Verwaltungsseite gehört nie in einen Bereich
      if (f) {
        f.group.entries.splice(f.index, 1);
        await save();
      }
      if (tab.groupId >= 0 || change.groupId >= 0) await ungroup([tabId]);
      return;
    }

    // Tab wurde in der Tableiste in eine Browser-Gruppe gezogen
    // (nur wenn der Tab noch in dieser Gruppe ist – veraltete Ereignisse ignorieren)
    const current = 'groupId' in change ? await api.tabs.get(tabId).catch(() => null) : null;
    if (current && current.groupId === change.groupId && change.groupId >= 0 && nativeOn()) {
      const owner = await nativeOwner(change.groupId, tabId);
      if (owner && (!f || f.group !== owner)) {
        let entry;
        if (f) { f.group.entries.splice(f.index, 1); entry = f.entry; } else entry = entryFromTab(tab);
        entry.tentative = false;
        entry.addedAt = Date.now();
        entry.tabId = tabId;
        owner.entries.push(entry);
        freshTabs.delete(tabId);
        await save();
        await trimRolling(owner);
        if (f) await refillRolling(f.group); // alter Bereich: nächstneuester rückt nach
        f = findByTab(tabId);
      }
    }

    // Tab wurde in der Tableiste AUS der Gruppe gezogen → gehört auch hier keinem Bereich mehr.
    // (Nicht bei angehefteten Tabs: Chrome nimmt sie beim Anheften selbst aus der Gruppe.)
    if (f && current && change.groupId === -1 && current.groupId === -1 && !current.pinned && nativeOn()) {
      f.group.entries.splice(f.index, 1);
      await save();
      await refillRolling(f.group);
      return;
    }

    if (f) {
      const before = f.entry.url + '|' + f.entry.title + '|' + f.entry.favIconUrl;
      refreshEntry(f.entry, tab);
      let moved = false, movedFrom = null;
      if ('url' in change && TB.isRealUrl(url) && f.entry.tentative) {
        f.entry.tentative = false;
        const m = state.settings.rulesForNew && TB.findRuleGroup(state.groups, url, true);
        if (m && m !== f.group) {
          f.group.entries.splice(f.group.entries.indexOf(f.entry), 1);
          m.entries.push(f.entry);
          moved = m;
          movedFrom = f.group;
        }
        await save();
      } else if (before !== f.entry.url + '|' + f.entry.title + '|' + f.entry.favIconUrl) {
        await save();
      }
      if (moved) { await addToNative(moved, [tabId]); await trimRolling(moved); await refillRolling(movedFrom); }
      return;
    }

    // unsortierter neuer Tab bekommt seine erste Adresse → Regeln prüfen
    if ('url' in change && TB.isRealUrl(url) && freshTabs.has(tabId)) {
      freshTabs.delete(tabId);
      const m = state.settings.rulesForNew && TB.findRuleGroup(state.groups, url, true);
      if (m) {
        m.entries.push(entryFromTab(tab));
        await save();
        await addToNative(m, [tabId]);
        await trimRolling(m);
      }
    }
  });
});

api.tabs.onRemoved.addListener((tabId, info) => enqueue(async () => {
  freshTabs.delete(tabId);
  noAutoAssign.delete(tabId);
  const f = findByTab(tabId);
  if (!f) return;
  if (info.isWindowClosing) {                         // Fenster zu → Tabs bleiben gespeichert, kein Nachrücken
    f.entry.tabId = null;
    await save();
    return;
  }
  f.group.entries.splice(f.index, 1);                 // Tab bewusst geschlossen → entfernen
  await save();
  await refillRolling(f.group);                       // rollendes Fenster: nächstneuester rückt nach
}));

api.tabs.onReplaced?.addListener((added, removed) => enqueue(async () => {
  const f = findByTab(removed);
  if (f) { f.entry.tabId = added; await save(); }
}));

/* ───────────────────────── Verwaltungsseite öffnen ───────────────────────── */

async function openManager() {
  const tabs = await api.tabs.query({});
  const t = tabs.find(t => TB.isManagerUrl(tabUrl(t)));
  if (t) {
    await api.tabs.update(t.id, { active: true });
    await api.windows.update(t.windowId, { focused: true });
  } else {
    await api.tabs.create({ url: TB.MANAGER_URL });
  }
}
api.action.onClicked.addListener(() => enqueue(openManager));

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = msg && ops[msg.type];
  if (!fn) return false;
  (async () => {
    try {
      sendResponse({ ok: true, result: await enqueue(() => fn(msg)) });
    } catch (err) {
      sendResponse({ ok: false, error: String((err && err.message) || err) });
    }
  })();
  return true; // Antwort kommt asynchron
});

/* ───────────────────────── Start ───────────────────────── */

api.runtime.onInstalled.addListener(details => {
  api.alarms.create('backup', { periodInMinutes: BACKUP_EVERY_MIN });
  if (details.reason === 'install') enqueue(openManager);
});
api.runtime.onStartup.addListener(() => {
  api.alarms.create('backup', { periodInMinutes: BACKUP_EVERY_MIN });
});
api.alarms.onAlarm.addListener(a => {
  if (a.name === 'backup') enqueue(() => snapshot('Automatisch'));
});

/* Abgleich nur EINMAL pro Browser-Sitzung (Browserstart, Installation, Update) – nicht bei jedem
   Aufwachen des Hintergrunds. Chrome/Brave beenden ihn nach ~30 s Ruhe; wacht er wegen eines
   geschlossenen Tabs auf, hätte der Abgleich diesen Tab sonst als „nicht mehr offen“ nur gespeichert,
   bevor tabs.onRemoved ihn entfernen und das rollende Fenster nachrücken lassen konnte.
   storage.session wird beim Beenden des Browsers und beim Neuladen der Erweiterung geleert. */
enqueue(async () => {
  let done = false;
  try { done = !!(await api.storage.session.get('reconciled')).reconciled; } catch {}
  if (done) return;
  await snapshot('Beim Start');
  await reconcile();
  try { await api.storage.session.set({ reconciled: true }); } catch {}
});
