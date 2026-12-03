/**
 * Bausteine, die Zustand und Browser verbinden: Tabs öffnen/schließen, Tabgruppen,
 * rollendes Fenster, Sicherungen, Abgleich.
 *
 * Konvention: Fehler, die im Alltag normal sind (Tab inzwischen geschlossen, Tabgruppen nicht
 * unterstützt …), werden hier AUSDRÜCKLICH abgefangen und als Warnung protokolliert.
 * Alles andere (z. B. Speichern schlägt fehl) läuft als typisierter Fehler nach oben.
 */
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as L from "../domain/logic.js"
import type { AppState, Entry, Group } from "../domain/model.js"
import type { BrowserTab } from "../domain/types.js"
import { Browser } from "../services/Browser.js"
import { Ids, Store } from "../services/Store.js"

export const BACKUP_KEEP = 30

/** Fehler eines optionalen Schritts protokollieren und weitermachen. */
const soft = <A, E, R>(label: string, self: Effect.Effect<A, E, R>, fallback: A) =>
  self.pipe(Effect.catch((e) => Effect.as(Effect.logWarning(label, e), fallback)))

export const now = Clock.currentTimeMillis
export const uid = Effect.flatMap(Ids, (ids) => ids.next)

export const getState = Effect.flatMap(Store, (s) => s.state)
export const save = Effect.flatMap(Store, (s) => s.save)

/** Tab holen – `None`, wenn er nicht (mehr) existiert. */
export const tabOption = (id: number) => Effect.flatMap(Browser, (b) => Effect.option(b.tabs.get(id)))

export const isManagerUrl = (url: string | undefined) =>
  Effect.map(Browser, (b) => !!url && url.startsWith(b.managerUrl))

export const nativeOn = Effect.gen(function*() {
  const b = yield* Browser
  const s = yield* getState
  return b.supportsTabGroups && s.settings.useNativeGroups
})

/* ───────── Fenster ───────── */

export const targetWindowId = Effect.gen(function*() {
  const b = yield* Browser
  const last = yield* Effect.option(b.windows.getLastFocused())
  if (Option.isSome(last) && last.value.type === "normal" && !last.value.incognito) return last.value.id
  const all = yield* soft("windows.getAll", b.windows.getAll(), [])
  const w = all.find((x) => !x.incognito)
  if (w) return w.id
  return (yield* b.windows.create()).id
})

/** Fenster, in dem der Bereich schon Tabs hat (sonst das zuletzt benutzte). */
export const groupWindowId = (g: Group) => Effect.gen(function*() {
  for (const tabId of L.liveTabIds(g)) {
    const t = yield* tabOption(tabId)
    if (Option.isSome(t)) return t.value.windowId
  }
  return yield* targetWindowId
})

/* ───────── Tabs öffnen / schließen ───────── */

/** Eintrag als Tab öffnen. Firefox: im Hintergrund ungeladen („discarded“), wenn eingestellt. */
export const openTab = (entry: Entry, windowId: number, active = false) => Effect.gen(function*() {
  const b = yield* Browser
  const s = yield* getState
  const props = { url: entry.url || undefined, active, windowId }
  if (!active && b.isFirefox && s.settings.lazyLoad && /^https?:/.test(entry.url)) {
    const lazy = yield* Effect.option(b.tabs.create({ ...props, discarded: true, title: entry.title || undefined }))
    if (Option.isSome(lazy)) return lazy
  }
  return yield* b.tabs.create(props).pipe(
    Effect.map(Option.some),
    Effect.catch((e) => Effect.as(Effect.logWarning(`Tab konnte nicht geöffnet werden: ${entry.url}`, e), Option.none<BrowserTab>()))
  )
})

/** Schließt Tabs, ohne dabei versehentlich den Browser zu beenden. */
export const closeTabs = (ids: ReadonlyArray<number>) => Effect.gen(function*() {
  if (!ids.length) return
  const b = yield* Browser
  const all = yield* soft("tabs.query", b.tabs.query({}), [])
  if (all.length && all.every((t) => ids.includes(t.id))) {
    yield* soft("Ersatz-Tab", b.tabs.create({ url: b.managerUrl, active: true }), undefined)
  }
  yield* soft("tabs.remove", b.tabs.remove(ids), undefined)
})

/* ───────── Browser-Tabgruppen (Chrome, Brave; Firefox ab 138) ───────── */

export const addToNative = (group: Group, tabIds: ReadonlyArray<number>) => Effect.gen(function*() {
  if (!tabIds.length || !(yield* nativeOn)) return
  const b = yield* Browser
  const tabs: Array<BrowserTab> = []
  for (const id of tabIds) {
    const t = yield* tabOption(id)
    if (Option.isSome(t) && !t.value.pinned && !t.value.incognito) tabs.push(t.value)
  }
  const others = new Set(L.liveTabIds(group).filter((id) => !tabIds.includes(id)))
  const byWin = new Map<number, Array<number>>()
  for (const t of tabs) byWin.set(t.windowId, [...(byWin.get(t.windowId) ?? []), t.id])

  for (const [windowId, ids] of byWin) {
    yield* soft("Tabgruppe", Effect.gen(function*() {
      const inWin = yield* b.tabs.query({ windowId })
      let nid: number | null = inWin.find((t) => others.has(t.id) && t.groupId >= 0)?.groupId ?? null
      if (nid == null) {
        const named = (yield* b.tabGroups.query({ windowId }))
          .find((n) => (n.title || "").trim().toLowerCase() === group.name.trim().toLowerCase())
        if (named) nid = named.id
      }
      if (nid != null) {
        yield* b.tabs.group({ tabIds: ids, groupId: nid })
      } else {
        const created = yield* b.tabs.group({ tabIds: ids, createProperties: { windowId } })
        yield* b.tabGroups.update(created, { title: group.name, color: group.color })
      }
    }), undefined)
  }
})

export const ungroup = (ids: ReadonlyArray<number>) => Effect.gen(function*() {
  const b = yield* Browser
  if (b.supportsTabGroups && ids.length) yield* soft("tabs.ungroup", b.tabs.ungroup(ids), undefined)
})

export const syncNativeMeta = (group: Group) => Effect.gen(function*() {
  if (!(yield* nativeOn)) return
  const b = yield* Browser
  const nids = new Set<number>()
  for (const id of L.liveTabIds(group)) {
    const t = yield* tabOption(id)
    if (Option.isSome(t) && t.value.groupId >= 0) nids.add(t.value.groupId)
  }
  for (const nid of nids) yield* soft("tabGroups.update", b.tabGroups.update(nid, { title: group.name, color: group.color }), undefined)
})

/** Zu welchem Bereich gehört eine Browser-Tabgruppe? (über ihre anderen Tabs, sonst über den Namen) */
export const nativeOwner = (nid: number, exceptTabId: number) => Effect.gen(function*() {
  const b = yield* Browser
  const state = yield* getState
  const tabs = yield* soft("tabs.query", b.tabs.query({ groupId: nid }), [])
  for (const t of tabs) {
    if (t.id === exceptTabId) continue
    const f = L.findByTab(state, t.id)
    if (f) return f.group
  }
  const n = yield* Effect.option(b.tabGroups.get(nid))
  const title = Option.isSome(n) ? (n.value.title || "").trim().toLowerCase() : ""
  if (title) return state.groups.find((g) => g.name.trim().toLowerCase() === title) ?? null
  return null
})

/* ───────── Öffnen mehrerer Einträge, rollendes Fenster ───────── */

export const openEntries = (g: Group, list: ReadonlyArray<Entry>) => Effect.gen(function*() {
  if (!list.length) return
  const win = yield* groupWindowId(g)
  const opened: Array<number> = []
  for (const e of list) {
    const t = yield* openTab(e, win, false)
    if (Option.isSome(t)) {
      e.tabId = t.value.id
      opened.push(t.value.id)
      yield* save
    }
  }
  yield* addToNative(g, opened)
})

/** Nachrücken: fehlen offene Tabs im rollenden Fenster, öffnen die nächstneuesten gespeicherten. */
export const refillRolling = (g: Group | null | undefined) =>
  L.isRolling(g) ? openEntries(g, L.refillCandidates(g)) : Effect.void

/**
 * Rollendes Fenster in Balance halten: zu viele offen → älteste speichern und schließen
 * (nie angepinnte, nie den gerade angezeigten), zu wenige → nachrücken.
 */
export const trimRolling = (g: Group | null | undefined) => Effect.gen(function*() {
  if (!L.isRolling(g)) return
  const live = L.liveUnpinnedByRecency(g)
  if (live.length <= g.openLimit) return yield* refillRolling(g)
  const close: Array<number> = []
  let excess = live.length - g.openLimit
  for (const e of [...live].reverse()) { // älteste zuerst
    if (excess <= 0) break
    const t = yield* tabOption(e.tabId!)
    if (Option.isSome(t) && t.value.active) continue // angezeigten Tab nicht wegnehmen → nächstältester
    if (Option.isSome(t)) {
      L.refreshEntry(e, t.value)
      close.push(t.value.id)
    }
    e.tabId = null
    excess--
  }
  yield* save // erst speichern, dann schließen
  yield* closeTabs(close)
})

/* ───────── Sicherungen ───────── */

export const snapshot = (reason: string) => Effect.gen(function*() {
  const b = yield* Browser
  const state = yield* getState
  const tabs = yield* soft("tabs.query", b.tabs.query({}), [])
  const snap = L.buildSnapshot(state, tabs, yield* now, reason)
  const backups = (yield* b.local.get<Array<typeof snap>>("backups")) ?? []
  if (backups.length && backups[0].sig === snap.sig) return // nichts geändert
  backups.unshift(snap)
  yield* b.local.set({ backups: backups.slice(0, BACKUP_KEEP) })
})

/* ───────── Abgleich: einmal pro Browser-Sitzung ───────── */

/**
 * Nur EINMAL pro Browser-Sitzung (Browserstart, Installation, Update) – nicht bei jedem Aufwachen
 * des Hintergrunds. Chrome/Brave beenden ihn nach ~30 s Ruhe; wacht er wegen eines geschlossenen
 * Tabs auf, hätte der Abgleich diesen Tab sonst nur gespeichert, bevor tabs.onRemoved ihn entfernen
 * und das rollende Fenster nachrücken lassen konnte (Fehler aus v0.7.2).
 */
export const reconcileOncePerSession = Effect.gen(function*() {
  const b = yield* Browser
  const done = yield* b.session.get<boolean>("reconciled").pipe(Effect.orElseSucceed(() => false))
  if (done) return false
  yield* snapshot("Beim Start")
  const state = yield* getState
  const tabs = yield* b.tabs.query({})
  if (L.reconcile(state, tabs)) yield* save
  yield* b.session.set({ reconciled: true }).pipe(Effect.catch(() => Effect.void))
  return true
})

/* ───────── Import / Wiederherstellen ───────── */

export const importGroups = (groups: ReadonlyArray<unknown>, unsorted: ReadonlyArray<unknown>, date: Date | null) =>
  Effect.gen(function*() {
    const b = yield* Browser
    const state: AppState = yield* getState
    const t = yield* now
    const ids = yield* Ids
    const old = state.groups.flatMap(L.liveTabIds)
    // Genug IDs vorab erzeugen (Effect-Welt), dann von den reinen Funktionen verteilen lassen
    const needed = 1 + unsorted.length +
      groups.reduce<number>((n, g: any) => n + 1 + (Array.isArray(g?.entries) ? g.entries.length : 0), 0)
    const uids: Array<string> = []
    for (let i = 0; i < needed; i++) uids.push(yield* ids.next)
    const take = () => uids.shift()!

    state.groups = L.importedGroups(groups, t, take)
    const open = new Set((yield* soft("tabs.query", b.tabs.query({}), [])).map(L.tabUrl))
    const label = "Wiederhergestellt" + (date ? " " + date.toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "")
    const restored = L.restoredGroup(unsorted, open, label, t, take)
    if (restored) state.groups.push(restored)
    state.focusGroupId = null
    yield* save
    yield* ungroup(old)
  })
