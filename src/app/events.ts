/**
 * Reaktionen auf Browser-Ereignisse (Tab angelegt / geändert / geschlossen / ersetzt).
 * Laufen – wie die Aktionen – nacheinander unter der Sperre (siehe main.ts).
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as L from "../domain/logic.js"
import type { BrowserTab, RemoveInfo, TabChangeInfo } from "../domain/types.js"
import { findRuleGroup, isRealUrl } from "../shared/rules.js"
import { Browser } from "../services/Browser.js"
import { Store } from "../services/Store.js"
import {
  addToNative, getState, isManagerUrl, nativeOn, nativeOwner, now, refillRolling, save, tabOption,
  trimRolling, uid, ungroup
} from "./tabs.js"

const isNormalWindow = (windowId: number) => Effect.gen(function*() {
  const b = yield* Browser
  const w = yield* Effect.option(b.windows.get(windowId))
  return Option.isNone(w) || w.value.type === "normal"
})

/** Neuer Tab: kommt nur in einen Bereich, wenn er in dessen Tabgruppe entsteht (oder per Einstellung). */
export const onTabCreated = (tab: BrowserTab) => Effect.gen(function*() {
  const store = yield* Store
  const state = yield* getState
  const url = L.tabUrl(tab)
  if (tab.incognito || (yield* isManagerUrl(url)) || L.findByTab(state, tab.id)) return
  if (yield* store.noAutoAssign.take(tab.id)) return
  if (!(yield* isNormalWindow(tab.windowId))) return

  let target = null as ReturnType<typeof L.getGroup>
  let tentative = false
  // in einer Browser-Tabgruppe geöffnet
  if (tab.groupId >= 0) target = yield* nativeOwner(tab.groupId, tab.id)
  // Link aus einem Tab des Bereichs: gleiches Fenster, kein leerer neuer Tab, und (mit Browser-Tabgruppen)
  // der öffnende Tab muss wirklich in einer Tabgruppe stecken. Link aus einem freien Tab → bleibt unsortiert.
  if (!target && tab.openerTabId != null && isRealUrl(url)) {
    const opener = L.findByTab(state, tab.openerTabId)
    if (opener) {
      const o = yield* tabOption(tab.openerTabId)
      if (Option.isSome(o) && o.value.windowId === tab.windowId && (!(yield* nativeOn) || o.value.groupId >= 0)) target = opener.group
    }
  }
  if (!target && state.settings.rulesForNew && isRealUrl(url)) target = findRuleGroup(state.groups, url, true)
  if (!target && state.settings.autoAssignNew) {
    const focus = L.getGroup(state, state.focusGroupId)
    if (focus && focus.active) {
      target = focus
      tentative = !isRealUrl(url)
    }
  }
  if (!target) {
    if (!isRealUrl(url)) yield* store.freshTabs.add(tab.id)
    return
  }

  const entry = L.entryFromTab(tab, yield* uid, yield* now)
  entry.tentative = tentative
  target.entries.push(entry)
  yield* save
  yield* addToNative(target, [tab.id])
  yield* trimRolling(target)
})

export const onTabUpdated = (tabId: number, change: TabChangeInfo, tab: BrowserTab) => Effect.gen(function*() {
  if (!("url" in change || "title" in change || "favIconUrl" in change || "groupId" in change)) return
  const store = yield* Store
  const state = yield* getState
  let f = L.findByTab(state, tabId)
  const url = L.tabUrl(tab)

  // Verwaltungsseite gehört nie in einen Bereich
  if (yield* isManagerUrl(url)) {
    if (f) {
      L.detach(f.group, f.entry)
      yield* save
    }
    if (tab.groupId >= 0 || (change.groupId ?? -1) >= 0) yield* ungroup([tabId])
    return
  }

  // Gruppenwechsel nur auswerten, wenn der Tab JETZT noch so gruppiert ist (veraltete Ereignisse ignorieren)
  const current = "groupId" in change ? Option.getOrNull(yield* tabOption(tabId)) : null
  const native = yield* nativeOn

  // Tab wurde in der Tableiste in eine Browser-Gruppe gezogen
  if (current && current.groupId === change.groupId && change.groupId! >= 0 && native) {
    const owner = yield* nativeOwner(change.groupId!, tabId)
    if (owner && (!f || f.group !== owner)) {
      let entry
      if (f) {
        L.detach(f.group, f.entry)
        entry = f.entry
      } else entry = L.entryFromTab(tab, yield* uid, yield* now)
      entry.tentative = false
      entry.addedAt = yield* now
      entry.tabId = tabId
      owner.entries.push(entry)
      yield* store.freshTabs.remove(tabId)
      yield* save
      yield* trimRolling(owner)
      if (f) yield* refillRolling(f.group) // alter Bereich: nächstneuester rückt nach
      f = L.findByTab(state, tabId)
    }
  }

  // Tab wurde in der Tableiste AUS der Gruppe gezogen → gehört auch hier keinem Bereich mehr.
  // (Nicht bei angehefteten Tabs: Chrome nimmt sie beim Anheften selbst aus der Gruppe.)
  if (f && current && change.groupId === -1 && current.groupId === -1 && !current.pinned && native) {
    L.detach(f.group, f.entry)
    yield* save
    yield* refillRolling(f.group)
    return
  }

  if (f) {
    const changed = L.refreshEntry(f.entry, tab)
    let moved: ReturnType<typeof L.getGroup> = null
    let movedFrom: ReturnType<typeof L.getGroup> = null
    if ("url" in change && isRealUrl(url) && f.entry.tentative) {
      f.entry.tentative = false
      const m = state.settings.rulesForNew ? findRuleGroup(state.groups, url, true) : null
      if (m && m !== f.group) {
        L.detach(f.group, f.entry)
        m.entries.push(f.entry)
        moved = m
        movedFrom = f.group
      }
      yield* save
    } else if (changed) {
      yield* save
    }
    if (moved) {
      yield* addToNative(moved, [tabId])
      yield* trimRolling(moved)
      yield* refillRolling(movedFrom)
    }
    return
  }

  // unsortierter neuer Tab bekommt seine erste Adresse → Regeln prüfen
  if ("url" in change && isRealUrl(url) && (yield* store.freshTabs.has(tabId))) {
    yield* store.freshTabs.remove(tabId)
    const m = state.settings.rulesForNew ? findRuleGroup(state.groups, url, true) : null
    if (m) {
      m.entries.push(L.entryFromTab(tab, yield* uid, yield* now))
      yield* save
      yield* addToNative(m, [tabId])
      yield* trimRolling(m)
    }
  }
})

export const onTabRemoved = (tabId: number, info: RemoveInfo) => Effect.gen(function*() {
  const store = yield* Store
  const state = yield* getState
  yield* store.freshTabs.remove(tabId)
  yield* store.noAutoAssign.remove(tabId)
  const f = L.findByTab(state, tabId)
  if (!f) return
  if (info.isWindowClosing) {
    // Fenster zu → Tabs bleiben gespeichert, kein Nachrücken
    f.entry.tabId = null
    yield* save
    return
  }
  L.detach(f.group, f.entry) // Tab bewusst geschlossen → entfernen
  yield* save
  yield* refillRolling(f.group) // rollendes Fenster: nächstneuester rückt nach
})

export const onTabReplaced = (addedTabId: number, removedTabId: number) => Effect.gen(function*() {
  const state = yield* getState
  const f = L.findByTab(state, removedTabId)
  if (f) {
    f.entry.tabId = addedTabId
    yield* save
  }
})

/** Verwaltungsseite öffnen bzw. nach vorne holen. */
export const openManager = Effect.gen(function*() {
  const b = yield* Browser
  const tabs = yield* b.tabs.query({})
  const t = tabs.find((t) => L.tabUrl(t).startsWith(b.managerUrl))
  if (t) {
    yield* b.tabs.update(t.id, { active: true })
    yield* b.windows.focus(t.windowId).pipe(Effect.catch(() => Effect.void))
  } else {
    yield* b.tabs.create({ url: b.managerUrl })
  }
})
