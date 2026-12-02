/**
 * Reine Logik auf dem Datenmodell: keine Browser-Aufrufe, keine Zeit, kein Zufall.
 * Zeit (`now`) und IDs (`uid`) werden hereingereicht → deterministisch testbar.
 */
import { isColorName } from "../shared/colors.js"
import { isRealUrl } from "../shared/rules.js"
import type { AppState, Backup, Entry, Group, Settings, UnsortedItem } from "./model.js"
import { defaultSettings } from "./model.js"
import type { BrowserTab } from "./types.js"

export type Uid = () => string

/* ───────── Erzeugen ───────── */

export const newGroup = (id: string, name: string, color: string, rules: Array<string> = []): Group => ({
  id, name, color, rules, active: false, entries: [],
  openLimit: 0, openOrder: "newest", rolling: true, sortDir: "newest"
})

export const defaultState = (uid: Uid): AppState => ({
  version: 1,
  groups: [
    newGroup(uid(), "Privat", "blue"),
    newGroup(uid(), "Arbeit", "green"),
    newGroup(uid(), "YouTube", "red", ["youtube.com", "youtu.be"]),
    newGroup(uid(), "Später lesen", "yellow")
  ],
  focusGroupId: null,
  settings: defaultSettings(),
  settingsRev: 2
})

/* ───────── Migration älterer Stände ───────── */

/** Bringt einen geladenen Zustand auf den aktuellen Stand. Gibt zurück, ob gespeichert werden muss. */
export const migrate = (state: AppState, now: number): boolean => {
  let changed = false
  // v0.2: neue Tabs kommen standardmäßig nur noch über ihre Tabgruppe in einen Bereich
  if (state.settingsRev < 2) {
    state.settings.autoAssignNew = false
    state.settings.rulesForNew = false
    state.settingsRev = 2
    changed = true
  }
  // v0.4: Einträge ohne Zeitstempel → Reihenfolge in der Liste = Reihenfolge des Hinzufügens
  for (const g of state.groups) {
    g.entries.forEach((e, i) => {
      if (!e.addedAt) {
        e.addedAt = now - (g.entries.length - i) * 1000
        changed = true
      }
    })
  }
  return changed
}

/* ───────── Suchen ───────── */

export interface Found {
  group: Group
  entry: Entry
  index: number
}

export const getGroup = (state: AppState, id: string | null | undefined): Group | null =>
  (id && state.groups.find((g) => g.id === id)) || null

export const findByTab = (state: AppState, tabId: number): Found | null => {
  for (const group of state.groups) {
    const index = group.entries.findIndex((e) => e.tabId === tabId)
    if (index >= 0) return { group, entry: group.entries[index], index }
  }
  return null
}

export const findEntry = (state: AppState, id: string): Found | null => {
  for (const group of state.groups) {
    const index = group.entries.findIndex((e) => e.id === id)
    if (index >= 0) return { group, entry: group.entries[index], index }
  }
  return null
}

/** Eintrag aus seinem Bereich herausnehmen (per Identität, nicht per Index – Indizes veralten). */
export const detach = (group: Group, entry: Entry): void => {
  const i = group.entries.indexOf(entry)
  if (i >= 0) group.entries.splice(i, 1)
}

export const liveTabIds = (g: Group): Array<number> =>
  g.entries.flatMap((e) => (e.tabId != null ? [e.tabId] : []))

export const allLiveTabIds = (state: AppState): Set<number> =>
  new Set(state.groups.flatMap(liveTabIds))

/* ───────── Tabs ↔ Einträge ───────── */

export const tabUrl = (tab: Pick<BrowserTab, "url" | "pendingUrl">): string => tab.url || tab.pendingUrl || ""

export const cleanIcon = (u: string | undefined): string => {
  if (!u || u.length > 60000) return ""
  return /^(https?:|data:image)/.test(u) ? u : ""
}

export const entryFromTab = (tab: BrowserTab, id: string, now: number): Entry => ({
  id,
  url: tabUrl(tab),
  title: tab.title || "",
  favIconUrl: cleanIcon(tab.favIconUrl),
  tabId: tab.id,
  addedAt: now,
  pin: false,
  tentative: false
})

/** Adresse, Titel und Symbol eines offenen Tabs in den Eintrag übernehmen. Gibt zurück, ob sich etwas geändert hat. */
export const refreshEntry = (entry: Entry, tab: BrowserTab): boolean => {
  const before = entry.url + "|" + entry.title + "|" + entry.favIconUrl
  const url = tabUrl(tab)
  if (url && url !== "about:blank") entry.url = url
  if (tab.title && !(tab.discarded && tab.title === url)) entry.title = tab.title
  const icon = cleanIcon(tab.favIconUrl)
  if (icon) entry.favIconUrl = icon
  return before !== entry.url + "|" + entry.title + "|" + entry.favIconUrl
}

export const insertBefore = (group: Group, list: Array<Entry>, beforeId: string | null | undefined): void => {
  let i = beforeId ? group.entries.findIndex((e) => e.id === beforeId) : -1
  if (i < 0) i = group.entries.length
  group.entries.splice(i, 0, ...list)
}

/* ───────── Limit, Pins, rollendes Fenster ───────── */

/** Nicht angepinnte Einträge in der eingestellten Reihenfolge (neueste bzw. älteste zuerst). */
export const byAge = (g: Group): Array<Entry> => {
  const list = g.entries.filter((e) => !e.pin)
  list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
  return g.openOrder === "oldest" ? list.reverse() : list
}

/** Welche gespeicherten Einträge öffnet der Schalter? Angepinnte immer, dazu die N neuesten/ältesten. */
export const entriesToOpen = (g: Group): Array<Entry> => {
  const sleeping = g.entries.filter((e) => e.tabId == null && e.url)
  if (!g.openLimit) return sleeping
  const want = new Set([...g.entries.filter((e) => e.pin), ...byAge(g).slice(0, g.openLimit)])
  return sleeping.filter((e) => want.has(e))
}

/** „Neu“ im rollenden Fenster = in den Bereich gekommen oder von Hand aus der Karte geöffnet. */
export const recency = (e: Entry): number => Math.max(e.addedAt || 0, e.openedAt || 0)

export const isRolling = (g: Group | null | undefined): g is Group =>
  !!(g && g.active && g.rolling && g.openLimit && g.openOrder !== "oldest")

/** Offene, nicht angepinnte Einträge – neueste zuerst. */
export const liveUnpinnedByRecency = (g: Group): Array<Entry> =>
  g.entries.filter((e) => e.tabId != null && !e.pin).sort((a, b) => recency(b) - recency(a))

/** Nächste gespeicherte Einträge, die beim Nachrücken öffnen sollen. */
export const refillCandidates = (g: Group): Array<Entry> => {
  if (!isRolling(g)) return []
  const missing = g.openLimit - g.entries.filter((e) => e.tabId != null && !e.pin).length
  if (missing <= 0) return []
  return byAge(g).filter((e) => e.tabId == null && e.url).slice(0, missing)
}

/* ───────── Sicherungen ───────── */

export const buildSnapshot = (state: AppState, tabs: ReadonlyArray<BrowserTab>, now: number, reason: string): Backup => {
  const assigned = allLiveTabIds(state)
  const snap: Backup = {
    time: now,
    reason,
    groups: state.groups.map((g) => ({
      id: g.id, name: g.name, color: g.color, rules: g.rules, active: g.active,
      openLimit: g.openLimit, openOrder: g.openOrder, rolling: g.rolling, sortDir: g.sortDir,
      entries: g.entries.map((e) => ({ id: e.id, url: e.url, title: e.title, favIconUrl: e.favIconUrl, addedAt: e.addedAt, pin: e.pin }))
    })),
    unsorted: tabs
      .filter((t) => !assigned.has(t.id) && !t.incognito && isRealUrl(tabUrl(t)))
      .map((t) => ({ url: tabUrl(t), title: t.title || "", favIconUrl: cleanIcon(t.favIconUrl) }))
  }
  snap.sig = JSON.stringify([snap.groups, snap.unsorted.map((u) => u.url)])
  return snap
}

/* ───────── Abgleich nach Browserstart ───────── */

/**
 * Nach Neustart/Absturz haben Tabs neue IDs → per Adresse wieder zuordnen.
 * Was nicht mehr offen ist, wird „gespeichert“ (nicht gelöscht). Gibt zurück, ob sich etwas geändert hat.
 */
export const reconcile = (state: AppState, tabs: ReadonlyArray<BrowserTab>): boolean => {
  const open = new Set(tabs.map((t) => t.id))
  const taken = new Set<number>()
  const stale: Array<Entry> = []
  for (const g of state.groups) {
    for (const e of g.entries) {
      if (e.tabId == null) continue
      if (open.has(e.tabId) && !taken.has(e.tabId)) taken.add(e.tabId)
      else stale.push(e)
    }
  }
  for (const e of stale) {
    const t = tabs.find((t) => !taken.has(t.id) && tabUrl(t) === e.url)
    if (t) {
      e.tabId = t.id
      taken.add(t.id)
    } else e.tabId = null
  }
  return stale.length > 0
}

/* ───────── Import / Wiederherstellen ───────── */

const asRecord = (x: unknown): Record<string, any> => (x && typeof x === "object" ? (x as Record<string, any>) : {})

/** Bereiche aus einer Sicherung oder Datei übernehmen – tolerant gegenüber fehlenden/kaputten Feldern. */
export const importedGroups = (groups: ReadonlyArray<unknown>, now: number, uid: Uid): Array<Group> =>
  groups.map((raw) => {
    const g = asRecord(raw)
    const entries = (Array.isArray(g.entries) ? g.entries : []).map(asRecord).filter((e) => typeof e.url === "string" && e.url)
    return {
      id: typeof g.id === "string" && g.id ? g.id : uid(),
      name: typeof g.name === "string" && g.name ? g.name : "Bereich",
      color: isColorName(g.color) ? g.color : "grey",
      rules: Array.isArray(g.rules) ? g.rules.filter((r: unknown) => typeof r === "string") : [],
      active: false,
      openLimit: Math.max(0, Number(g.openLimit) || 0),
      openOrder: g.openOrder === "oldest" ? "oldest" : "newest",
      rolling: g.rolling !== false,
      sortDir: g.sortDir === "oldest" ? "oldest" : "newest",
      entries: entries.map((e, i) => ({
        id: typeof e.id === "string" && e.id ? e.id : uid(),
        url: e.url as string,
        title: typeof e.title === "string" ? e.title : "",
        favIconUrl: typeof e.favIconUrl === "string" ? e.favIconUrl : "",
        tabId: null,
        addedAt: Number(e.addedAt) || now - (entries.length - i) * 1000,
        pin: !!e.pin,
        tentative: false
      }))
    } satisfies Group
  })

/** Damals unsortierte, heute nicht offene Tabs → eigener Bereich „Wiederhergestellt …“ (oder null). */
export const restoredGroup = (
  unsorted: ReadonlyArray<unknown>,
  openUrls: Set<string>,
  label: string,
  now: number,
  uid: Uid
): Group | null => {
  const missing = unsorted.map(asRecord).filter((u) => typeof u.url === "string" && u.url && !openUrls.has(u.url)) as Array<Partial<UnsortedItem>>
  if (!missing.length) return null
  const g = newGroup(uid(), label, "grey")
  g.entries = missing.map((u, i) => ({
    id: uid(), url: u.url!, title: u.title || "", favIconUrl: u.favIconUrl || "",
    tabId: null, addedAt: now - (missing.length - i) * 1000, pin: false, tentative: false
  }))
  return g
}

export const mergeSettings = (settings: Settings, patch: Partial<Settings> | undefined): Settings => ({ ...settings, ...(patch || {}) })
