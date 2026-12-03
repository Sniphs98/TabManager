/**
 * Aktionen der Verwaltungsseite (über runtime.sendMessage).
 * Jede Aktion ist ein Effect; die Sperre (Lock) sorgt in main.ts dafür, dass sie nacheinander laufen.
 * Hinweis: Aktionen rufen sich gegenseitig direkt auf (autoSort → assign) – ohne erneut zu sperren.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as L from "../domain/logic.js"
import { type Backup, type BackupSummary, decodeImportFile, type Group, type Settings } from "../domain/model.js"
import { findRuleGroup } from "../shared/rules.js"
import { Browser } from "../services/Browser.js"
import { BackupNotFound, CannotOpen, GroupNotFound, InvalidImport } from "./errors.js"
import {
  addToNative, closeTabs, getState, importGroups, now, openEntries, openTab, refillRolling, save,
  snapshot, syncNativeMeta, tabOption, targetWindowId, trimRolling, uid, ungroup
} from "./tabs.js"
import { type Ids, Store } from "../services/Store.js"

/** Dienste, die Aktionen und Ereignis-Handler brauchen */
export type Services = Browser | Store | Ids

const requireGroup = (groupId: string) =>
  Effect.flatMap(getState, (s) => {
    const g = L.getGroup(s, groupId)
    return g ? Effect.succeed(g) : Effect.fail(new GroupNotFound({ groupId }))
  })

export const getStateOp = getState

export const activate = (groupId: string) => Effect.gen(function*() {
  const state = yield* getState
  const g = yield* requireGroup(groupId)
  g.active = true
  state.focusGroupId = g.id
  yield* save
  yield* openEntries(g, L.entriesToOpen(g))
  yield* trimRolling(g)
})

/** „Weitere N öffnen“: nächster Schwung gespeicherter Tabs in der eingestellten Reihenfolge */
export const openMore = (groupId: string) => Effect.gen(function*() {
  const g = yield* requireGroup(groupId)
  const next = L.byAge(g).filter((e) => e.tabId == null && e.url).slice(0, g.openLimit || 10)
  yield* openEntries(g, next)
  return next.length
})

export const setPin = (entryIds: ReadonlyArray<string>, pin: boolean) => Effect.gen(function*() {
  const state = yield* getState
  const groups = new Set<Group>()
  for (const id of entryIds) {
    const f = L.findEntry(state, id)
    if (f) {
      f.entry.pin = pin
      groups.add(f.group)
    }
  }
  yield* save
  // Angepinnte zählen nicht zu den N → ggf. nachrücken bzw. ausdünnen
  for (const g of groups) yield* trimRolling(g)
})

export const deactivate = (groupId: string) => Effect.gen(function*() {
  const state = yield* getState
  const g = yield* requireGroup(groupId)
  g.active = false
  const ids: Array<number> = []
  for (const e of g.entries) {
    if (e.tabId == null) continue
    const t = yield* tabOption(e.tabId)
    if (Option.isSome(t)) {
      L.refreshEntry(e, t.value)
      ids.push(t.value.id)
    }
    e.tabId = null
  }
  if (state.focusGroupId === g.id) state.focusGroupId = state.groups.find((x) => x.active)?.id ?? null
  yield* save // erst speichern, dann schließen
  yield* closeTabs(ids)
})

/** Offene (unsortierte oder andere) Browser-Tabs einem Bereich zuordnen. */
export const assign = (tabIds: ReadonlyArray<number>, groupId: string, beforeId?: string | null) => Effect.gen(function*() {
  const browser = yield* Browser
  const state = yield* getState
  const g = yield* requireGroup(groupId)
  const list: Array<L.Found["entry"]> = []
  const toGroup: Array<number> = []
  const toClose: Array<number> = []
  const sources = new Set<Group>() // Bereiche, aus denen offene Tabs weggehen → dort ggf. nachrücken
  for (const id of tabIds) {
    const ot = yield* tabOption(id)
    if (Option.isNone(ot)) continue
    const t = ot.value
    if (t.incognito || L.tabUrl(t).startsWith(browser.managerUrl)) continue
    const f = L.findByTab(state, t.id)
    let entry
    if (f && f.group !== g) sources.add(f.group)
    if (f) {
      L.detach(f.group, f.entry)
      entry = f.entry
      L.refreshEntry(entry, t)
    } else entry = L.entryFromTab(t, yield* uid, yield* now)
    entry.tentative = false
    if (!f || f.group !== g) entry.addedAt = yield* now // „neu in diesem Bereich“
    if (g.active) {
      entry.tabId = t.id
      toGroup.push(t.id)
    } else {
      entry.tabId = null
      toClose.push(t.id)
    }
    list.push(entry)
  }
  L.insertBefore(g, list, beforeId)
  yield* save
  yield* addToNative(g, toGroup)
  yield* closeTabs(toClose)
  yield* trimRolling(g)
  for (const s of sources) yield* refillRolling(s)
  return list.length
})

/** Gespeicherte/offene Einträge verschieben (groupId null = „Unsortiert“). */
export const moveEntries = (entryIds: ReadonlyArray<string>, groupId: string | null, beforeId?: string | null) =>
  Effect.gen(function*() {
    const store = yield* Store
    const state = yield* getState
    const target = groupId ? L.getGroup(state, groupId) : null
    const moving: Array<{ entry: L.Found["entry"]; from: Group }> = []
    for (const id of entryIds) {
      const f = L.findEntry(state, id)
      if (!f) continue
      L.detach(f.group, f.entry)
      moving.push({ entry: f.entry, from: f.group })
    }
    if (!moving.length) return
    let win: number | null = null
    const getWin = Effect.suspend(() => win != null ? Effect.succeed(win) : Effect.tap(targetWindowId, (w) => Effect.sync(() => { win = w })))
    const sources = new Set(moving.filter((m) => m.from !== target && m.entry.tabId != null).map((m) => m.from))

    if (!target) {
      const ung: Array<number> = []
      yield* save
      for (const { entry } of moving) {
        if (entry.tabId != null) ung.push(entry.tabId)
        else {
          const t = yield* openTab(entry, yield* getWin, false)
          if (Option.isSome(t)) yield* store.noAutoAssign.add(t.value.id)
        }
      }
      yield* ungroup(ung)
      for (const s of sources) yield* refillRolling(s)
      return
    }

    const toGroup: Array<number> = []
    const toClose: Array<number> = []
    for (const { entry, from } of moving) {
      entry.tentative = false
      if (from !== target) entry.addedAt = yield* now
      if (entry.tabId != null) {
        if (target.active || from === target) {
          if (from !== target) toGroup.push(entry.tabId)
        } else {
          const t = yield* tabOption(entry.tabId)
          if (Option.isSome(t)) {
            L.refreshEntry(entry, t.value)
            toClose.push(t.value.id)
          }
          entry.tabId = null
        }
      } else if (target.active && from !== target) {
        const t = yield* openTab(entry, yield* getWin, false)
        if (Option.isSome(t)) {
          entry.tabId = t.value.id
          toGroup.push(t.value.id)
        }
      }
    }
    L.insertBefore(target, moving.map((m) => m.entry), beforeId)
    yield* save
    yield* addToNative(target, toGroup)
    yield* closeTabs(toClose)
    yield* trimRolling(target)
    for (const s of sources) yield* refillRolling(s)
  })

export const removeEntries = (entryIds: ReadonlyArray<string>) => Effect.gen(function*() {
  const state = yield* getState
  const close: Array<number> = []
  const groups = new Set<Group>()
  for (const id of entryIds) {
    const f = L.findEntry(state, id)
    if (!f) continue
    L.detach(f.group, f.entry)
    if (f.entry.tabId != null) {
      close.push(f.entry.tabId)
      groups.add(f.group)
    }
  }
  yield* save
  yield* closeTabs(close)
  for (const g of groups) yield* refillRolling(g)
})

export const openEntry = (entryId: string) => Effect.gen(function*() {
  const browser = yield* Browser
  const state = yield* getState
  const f = L.findEntry(state, entryId)
  if (!f) return
  const e = f.entry
  if (e.tabId != null) {
    const t = yield* tabOption(e.tabId)
    if (Option.isSome(t)) {
      yield* browser.tabs.update(t.value.id, { active: true })
      yield* browser.windows.focus(t.value.windowId).pipe(Effect.catch(() => Effect.void))
      return
    }
    e.tabId = null
  }
  const t = yield* openTab(e, yield* targetWindowId, true)
  if (Option.isNone(t)) return yield* Effect.fail(new CannotOpen({ url: e.url }))
  e.tabId = t.value.id
  e.openedAt = yield* now // von Hand geöffnet → zählt im rollenden Fenster als neu
  yield* save
  yield* addToNative(f.group, [t.value.id])
  yield* trimRolling(f.group)
})

export const autoSort = Effect.gen(function*() {
  const browser = yield* Browser
  const state = yield* getState
  const tabs = yield* browser.tabs.query({})
  const buckets = new Map<string, Array<number>>()
  for (const t of tabs) {
    const url = L.tabUrl(t)
    if (t.pinned || t.incognito || L.findByTab(state, t.id) || url.startsWith(browser.managerUrl)) continue
    const g = findRuleGroup(state.groups, url, false)
    if (g) buckets.set(g.id, [...(buckets.get(g.id) ?? []), t.id])
  }
  let moved = 0
  for (const [groupId, tabIds] of buckets) moved += yield* assign(tabIds, groupId)
  return { moved }
})

export interface GroupInput {
  name?: string
  color?: string
  rules?: ReadonlyArray<string>
  openLimit?: number
  openOrder?: "newest" | "oldest"
  rolling?: boolean
  sortDir?: "newest" | "oldest"
}

export const createGroup = (input: GroupInput) => Effect.gen(function*() {
  const state = yield* getState
  const g = L.newGroup(yield* uid, input.name || "Neuer Bereich", input.color || "grey", [...(input.rules || [])])
  g.openLimit = Math.max(0, Number(input.openLimit) || 0)
  g.openOrder = input.openOrder === "oldest" ? "oldest" : "newest"
  g.rolling = input.rolling !== false
  state.groups.push(g)
  yield* save
  return g.id
})

export const updateGroup = (groupId: string, patch: GroupInput) => Effect.gen(function*() {
  const state = yield* getState
  const g = L.getGroup(state, groupId)
  if (!g) return
  const metaChanged = (patch.name != null && patch.name !== g.name) || (patch.color != null && patch.color !== g.color)
  if (patch.name != null) g.name = patch.name
  if (patch.color != null) g.color = patch.color
  if (patch.rules != null) g.rules = [...patch.rules]
  if (patch.openLimit != null) g.openLimit = patch.openLimit
  if (patch.openOrder != null) g.openOrder = patch.openOrder
  if (patch.rolling != null) g.rolling = patch.rolling
  if (patch.sortDir != null) g.sortDir = patch.sortDir
  yield* save
  if (metaChanged) yield* syncNativeMeta(g)
  yield* trimRolling(g) // neues Limit gilt sofort
})

export const deleteGroup = (groupId: string) => Effect.gen(function*() {
  const state = yield* getState
  const g = L.getGroup(state, groupId)
  if (!g) return
  yield* snapshot("Vor dem Löschen von „" + g.name + "“")
  const live = L.liveTabIds(g)
  state.groups = state.groups.filter((x) => x !== g)
  if (state.focusGroupId === g.id) state.focusGroupId = state.groups.find((x) => x.active)?.id ?? null
  yield* save
  yield* ungroup(live) // offene Tabs bleiben offen (→ Unsortiert)
})

export const reorderGroups = (order: ReadonlyArray<string>) => Effect.gen(function*() {
  const state = yield* getState
  const pos = new Map(order.map((id, i) => [id, i]))
  state.groups.sort((a, b) => (pos.get(a.id) ?? 999) - (pos.get(b.id) ?? 999))
  yield* save
})

export const setFocus = (groupId: string | null) => Effect.gen(function*() {
  const state = yield* getState
  state.focusGroupId = groupId
  yield* save
})

export const setSettings = (patch: Partial<Settings>) => Effect.gen(function*() {
  const state = yield* getState
  const before = state.settings.useNativeGroups
  state.settings = L.mergeSettings(state.settings, patch)
  yield* save
  if (!before && state.settings.useNativeGroups) {
    for (const g of state.groups) yield* addToNative(g, L.liveTabIds(g))
  }
})

const loadBackups = Effect.flatMap(Browser, (b) => b.local.get<Array<Backup>>("backups")).pipe(Effect.map((x) => x ?? []))

export const getBackups = Effect.map(loadBackups, (backups): Array<BackupSummary> =>
  backups.map((b) => ({
    time: b.time,
    reason: b.reason,
    groups: b.groups.length,
    tabs: b.groups.reduce((n, g) => n + (g.entries?.length ?? 0), 0),
    unsorted: b.unsorted.length
  }))
)

export const backupNow = snapshot("Manuell")

/** Sicherung wiederherstellen: Bereiche werden ersetzt (alle ausgeschaltet & gespeichert). */
export const restoreBackup = (time: number) => Effect.gen(function*() {
  const backups = yield* loadBackups
  const b = backups.find((x) => x.time === time)
  if (!b) return yield* Effect.fail(new BackupNotFound({ time }))
  yield* snapshot("Vor dem Wiederherstellen")
  yield* importGroups(b.groups, b.unsorted, new Date(b.time))
})

export const importState = (data: unknown) => Effect.gen(function*() {
  const decoded = decodeImportFile(data)
  if (Result.isFailure(decoded)) return yield* Effect.fail(new InvalidImport({ reason: decoded.failure }))
  const file = decoded.success
  yield* snapshot("Vor dem Import")
  yield* importGroups(file.groups, file.unsorted ?? [], null)
  const state = yield* getState
  if (file.settings) state.settings = L.mergeSettings(state.settings, file.settings as Partial<Settings>)
  yield* save
})
