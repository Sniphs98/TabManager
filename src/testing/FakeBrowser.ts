/**
 * FakeBrowser – ein Browser im Speicher für Tests.
 *
 * Wichtig: Wie im echten Browser lösen Aktionen EREIGNISSE aus (Tab angelegt/entfernt/geändert) –
 * auch die Aktionen der Erweiterung selbst. Die Ereignisse werden gesammelt und vom Test-Harness
 * nacheinander an die Ereignis-Handler der Erweiterung geliefert. Dadurch lassen sich genau die
 * Wechselwirkungen testen, die in der Praxis Fehler verursacht haben (veraltete Gruppen-Ereignisse,
 * Aufwachen des Hintergrunds, Schließen ganzer Fenster …).
 *
 * Nachgebildetes Chrome-Verhalten:
 *  - Tabs einer Tabgruppe liegen nebeneinander; `tabs.group` schiebt Tabs an die Gruppe heran.
 *  - Anheften nimmt einen Tab aus seiner Gruppe; leere Gruppen verschwinden.
 *  - Ein Tab, der aus einem Tab in einer Gruppe per Link geöffnet wird, landet in derselben Gruppe.
 */
import * as Effect from "effect/Effect"
import type { BrowserTab, BrowserTabGroup, BrowserWindow, CreateTabProps, RemoveInfo, TabChangeInfo } from "../domain/types.js"
import { type BrowserApi, BrowserError } from "../services/Browser.js"

export type BrowserEvent =
  | { readonly type: "created"; readonly tab: BrowserTab }
  | { readonly type: "updated"; readonly tabId: number; readonly change: TabChangeInfo; readonly tab: BrowserTab }
  | { readonly type: "removed"; readonly tabId: number; readonly info: RemoveInfo }

export interface FakeOptions {
  readonly isFirefox?: boolean
  readonly supportsTabGroups?: boolean
}

export const MANAGER_URL = "chrome-extension://test/manager.html"
export const NEW_TAB_URL = "chrome://newtab/"

export class FakeBrowserState {
  tabs: Array<BrowserTab> = []
  windows = new Map<number, BrowserWindow>()
  groups = new Map<number, BrowserTabGroup>()
  local = new Map<string, unknown>()
  session = new Map<string, unknown>()
  events: Array<BrowserEvent> = []
  focusedWindow: number | null = null
  private nextTab = 100
  private nextGroup = 1000
  private nextWindow = 1

  constructor(readonly options: FakeOptions = {}) {}

  /* ───── Hilfen ───── */

  private copy(t: BrowserTab): BrowserTab { return { ...t } }
  private emit(e: BrowserEvent) { this.events.push(e) }
  private reindex() {
    const perWin = new Map<number, number>()
    for (const t of this.tabs) {
      const i = perWin.get(t.windowId) ?? 0
      t.index = i
      perWin.set(t.windowId, i + 1)
    }
  }
  private dropEmptyGroups() {
    for (const id of [...this.groups.keys()]) if (!this.tabs.some((t) => t.groupId === id)) this.groups.delete(id)
  }
  private setGroup(t: BrowserTab, groupId: number) {
    if (t.groupId === groupId) return
    t.groupId = groupId
    this.emit({ type: "updated", tabId: t.id, change: { groupId }, tab: this.copy(t) })
  }
  /** Tab hinter den letzten Tab seiner Gruppe schieben (Tabs einer Gruppe liegen nebeneinander). */
  private moveNextToGroup(t: BrowserTab) {
    const others = this.tabs.filter((x) => x !== t && x.windowId === t.windowId && x.groupId === t.groupId)
    if (!others.length) return
    this.tabs.splice(this.tabs.indexOf(t), 1)
    this.tabs.splice(this.tabs.indexOf(others[others.length - 1]) + 1, 0, t)
    this.reindex()
  }
  private activate(t: BrowserTab) {
    for (const x of this.tabs) if (x.windowId === t.windowId) x.active = x === t
  }

  find(id: number) { return this.tabs.find((t) => t.id === id) }
  tabByUrl(part: string) { return this.tabs.find((t) => (t.url ?? "").includes(part)) }

  /* ───── Fenster ───── */

  openWindow(): number {
    const id = this.nextWindow++
    this.windows.set(id, { id, type: "normal", incognito: false })
    this.focusedWindow = id
    return id
  }

  /* ───── Tabs ───── */

  createTab(p: CreateTabProps & { groupId?: number; openerTabId?: number; pinned?: boolean }): BrowserTab {
    const windowId = p.windowId ?? this.focusedWindow ?? this.openWindow()
    if (!this.windows.has(windowId)) throw new Error(`Kein Fenster ${windowId}`)
    const url = p.url ?? NEW_TAB_URL
    let groupId = p.groupId ?? -1
    // Chrome: Link aus einem Tab in einer Gruppe → neuer Tab in derselben Gruppe
    if (groupId < 0 && p.openerTabId != null) {
      const opener = this.find(p.openerTabId)
      if (opener && opener.windowId === windowId && opener.groupId >= 0 && url !== NEW_TAB_URL) groupId = opener.groupId
    }
    const tab: BrowserTab = {
      id: this.nextTab++, windowId, index: 0, url,
      title: url === NEW_TAB_URL ? "Neuer Tab" : (p.title ?? url),
      favIconUrl: "", groupId, pinned: !!p.pinned, active: false, incognito: false,
      discarded: !!p.discarded, openerTabId: p.openerTabId
    }
    this.tabs.push(tab)
    if (groupId >= 0) this.moveNextToGroup(tab)
    this.reindex()
    if (p.active !== false) this.activate(tab)
    this.emit({ type: "created", tab: this.copy(tab) })
    return this.copy(tab)
  }

  removeTabs(ids: ReadonlyArray<number>, isWindowClosing = false) {
    for (const id of ids) {
      const t = this.find(id)
      if (!t) continue
      const wasActive = t.active
      this.tabs.splice(this.tabs.indexOf(t), 1)
      if (wasActive) {
        const next = this.tabs.find((x) => x.windowId === t.windowId)
        if (next) this.activate(next)
      }
      this.emit({ type: "removed", tabId: id, info: { windowId: t.windowId, isWindowClosing } })
    }
    this.dropEmptyGroups()
    this.reindex()
  }

  closeWindow(windowId: number) {
    this.removeTabs(this.tabs.filter((t) => t.windowId === windowId).map((t) => t.id), true)
    this.windows.delete(windowId)
    if (this.focusedWindow === windowId) this.focusedWindow = [...this.windows.keys()][0] ?? null
  }

  navigate(tabId: number, url: string, title = url) {
    const t = this.find(tabId)
    if (!t) throw new Error(`Kein Tab ${tabId}`)
    t.url = url
    t.title = title
    this.emit({ type: "updated", tabId, change: { url, title }, tab: this.copy(t) })
  }

  setActive(tabId: number) {
    const t = this.find(tabId)
    if (t) this.activate(t)
  }

  pin(tabId: number) {
    const t = this.find(tabId)
    if (!t) return
    t.pinned = true
    if (t.groupId >= 0) this.setGroup(t, -1) // Chrome nimmt angeheftete Tabs aus der Gruppe
    this.dropEmptyGroups()
  }

  groupTabs(tabIds: ReadonlyArray<number>, groupId?: number, windowId?: number): number {
    let gid = groupId
    if (gid == null) {
      gid = this.nextGroup++
      const first = this.find(tabIds[0])
      this.groups.set(gid, { id: gid, windowId: windowId ?? first?.windowId ?? this.focusedWindow ?? 1, title: "", color: "grey" })
    }
    const g = this.groups.get(gid)
    if (!g) throw new Error(`Keine Tabgruppe ${gid}`)
    for (const id of tabIds) {
      const t = this.find(id)
      if (!t) throw new Error(`Kein Tab ${id}`)
      if (t.pinned) throw new Error("Angeheftete Tabs können nicht gruppiert werden")
      t.windowId = g.windowId
      this.setGroup(t, gid)
      this.moveNextToGroup(t)
    }
    this.dropEmptyGroups()
    this.reindex()
    return gid
  }

  ungroupTabs(tabIds: ReadonlyArray<number>) {
    for (const id of tabIds) {
      const t = this.find(id)
      if (t && t.groupId >= 0) this.setGroup(t, -1)
    }
    this.dropEmptyGroups()
  }

  /** Ereignisse abholen (FIFO) */
  takeEvent(): BrowserEvent | undefined { return this.events.shift() }

  /* ───── Ansicht für Tests ───── */

  /** Tableiste eines Fensters als lesbare Liste, z. B. ["[Arbeit] a.test", "b.test"] */
  strip(windowId: number): Array<string> {
    return this.tabs.filter((t) => t.windowId === windowId).map((t) => {
      const g = t.groupId >= 0 ? this.groups.get(t.groupId) : null
      return (g ? `[${g.title}] ` : "") + (t.url ?? "")
    })
  }
}

const fail = (op: string, cause: unknown) => Effect.fail(new BrowserError({ op, cause }))
const attempt = <A>(op: string, f: () => A): Effect.Effect<A, BrowserError> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(f())
    } catch (e) {
      return fail(op, e)
    }
  })

/** BrowserApi auf Basis des Fake-Zustands. */
export const makeFakeBrowser = (s: FakeBrowserState): BrowserApi => ({
  isFirefox: !!s.options.isFirefox,
  supportsTabGroups: s.options.supportsTabGroups !== false,
  managerUrl: MANAGER_URL,
  tabs: {
    get: (id) => attempt("tabs.get", () => {
      const t = s.find(id)
      if (!t) throw new Error(`No tab with id: ${id}.`)
      return { ...t }
    }),
    query: (q) => Effect.sync(() => s.tabs
      .filter((t) => (q.windowId == null || t.windowId === q.windowId) && (q.groupId == null || t.groupId === q.groupId) && (q.active == null || t.active === q.active))
      .map((t) => ({ ...t }))),
    create: (p) => attempt("tabs.create", () => {
      if (p.url && /^(about:config|chrome:\/\/settings)/.test(p.url)) throw new Error("Illegal URL")
      return s.createTab(p)
    }),
    update: (id, p) => attempt("tabs.update", () => {
      const t = s.find(id)
      if (!t) throw new Error(`No tab with id: ${id}.`)
      if (p.active) s.setActive(id)
      if (p.pinned) s.pin(id)
    }),
    remove: (ids) => Effect.sync(() => s.removeTabs(ids)),
    group: (p) => attempt("tabs.group", () => s.groupTabs(p.tabIds, p.groupId, p.createProperties?.windowId)),
    ungroup: (ids) => Effect.sync(() => s.ungroupTabs(ids))
  },
  tabGroups: {
    get: (id) => attempt("tabGroups.get", () => {
      const g = s.groups.get(id)
      if (!g) throw new Error(`No group with id: ${id}.`)
      return { ...g }
    }),
    query: (q) => Effect.sync(() => [...s.groups.values()].filter((g) => q.windowId == null || g.windowId === q.windowId).map((g) => ({ ...g }))),
    update: (id, p) => attempt("tabGroups.update", () => {
      const g = s.groups.get(id)
      if (!g) throw new Error(`No group with id: ${id}.`)
      Object.assign(g, p)
    })
  },
  windows: {
    get: (id) => attempt("windows.get", () => {
      const w = s.windows.get(id)
      if (!w) throw new Error(`No window with id: ${id}.`)
      return { ...w }
    }),
    getLastFocused: () => attempt("windows.getLastFocused", () => {
      const w = s.focusedWindow != null ? s.windows.get(s.focusedWindow) : undefined
      if (!w) throw new Error("No last-focused window")
      return { ...w }
    }),
    getAll: () => Effect.sync(() => [...s.windows.values()].map((w) => ({ ...w }))),
    create: () => Effect.sync(() => {
      const id = s.openWindow()
      s.createTab({ windowId: id })
      return { ...s.windows.get(id)! }
    }),
    focus: (id) => Effect.sync(() => { if (s.windows.has(id)) s.focusedWindow = id })
  },
  local: {
    get: <A>(key: string) => Effect.sync(() => structuredClone(s.local.get(key)) as A | undefined),
    set: (items) => Effect.sync(() => { for (const [k, v] of Object.entries(items)) s.local.set(k, structuredClone(v)) })
  },
  session: {
    get: <A>(key: string) => Effect.sync(() => structuredClone(s.session.get(key)) as A | undefined),
    set: (items) => Effect.sync(() => { for (const [k, v] of Object.entries(items)) s.session.set(k, structuredClone(v)) })
  }
})
