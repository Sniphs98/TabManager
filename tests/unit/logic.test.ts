import { Result } from "effect"
import { describe, expect, it } from "vitest"
import * as L from "../../src/domain/logic.js"
import { decodeImportFile, decodeState, type Entry, type Group } from "../../src/domain/model.js"
import type { BrowserTab } from "../../src/domain/types.js"

const entry = (title: string, addedAt: number, extra: Partial<Entry> = {}): Entry => ({
  id: title, url: `https://${title}.test/`, title, favIconUrl: "", tabId: null, addedAt, pin: false, tentative: false, ...extra
})
const group = (entries: Array<Entry>, extra: Partial<Group> = {}): Group => ({ ...L.newGroup("g", "G", "red"), entries, ...extra })
const tab = (id: number, url: string, extra: Partial<BrowserTab> = {}): BrowserTab => ({
  id, windowId: 1, index: 0, url, groupId: -1, pinned: false, active: false, incognito: false, ...extra
})

describe("Limit, Pins, rollendes Fenster", () => {
  const g = group([entry("a", 1), entry("b", 2), entry("c", 3, { pin: true }), entry("d", 4), entry("e", 5)], { openLimit: 2 })

  it("byAge: neueste zuerst, ohne Angepinnte", () => {
    expect(L.byAge(g).map((e) => e.title)).toEqual(["e", "d", "b", "a"])
    expect(L.byAge({ ...g, openOrder: "oldest" }).map((e) => e.title)).toEqual(["a", "b", "d", "e"])
  })

  it("entriesToOpen: N neueste + Angepinnte", () => {
    expect(L.entriesToOpen(g).map((e) => e.title).sort()).toEqual(["c", "d", "e"])
    expect(L.entriesToOpen({ ...g, openLimit: 0 }).length).toBe(5)
  })

  it("isRolling nur bei eingeschaltet + Limit + „neueste“ + rolling", () => {
    expect(L.isRolling({ ...g, active: true })).toBe(true)
    expect(L.isRolling({ ...g, active: false })).toBe(false)
    expect(L.isRolling({ ...g, active: true, openOrder: "oldest" })).toBe(false)
    expect(L.isRolling({ ...g, active: true, rolling: false })).toBe(false)
    expect(L.isRolling({ ...g, active: true, openLimit: 0 })).toBe(false)
  })

  it("refillCandidates: füllt bis N mit den neuesten gespeicherten auf", () => {
    const r = group([entry("a", 1), entry("b", 2), entry("c", 3, { tabId: 7 })], { openLimit: 2, active: true })
    expect(L.refillCandidates(r).map((e) => e.title)).toEqual(["b"])
  })

  it("recency: von Hand geöffnet zählt als neu", () => {
    expect(L.recency(entry("a", 1, { openedAt: 99 }))).toBe(99)
  })
})

describe("Migration", () => {
  it("v0.2: neue-Tab-Einstellungen aus, v0.4: Zeitstempel aus Listenreihenfolge", () => {
    const s = Result.getOrThrow(decodeState({
      settings: { autoAssignNew: true, rulesForNew: true },
      groups: [{ id: "g", entries: [{ id: "1", url: "https://a/" }, { id: "2", url: "https://b/" }] }]
    }))
    expect(L.migrate(s, 10_000)).toBe(true)
    expect(s.settings).toMatchObject({ autoAssignNew: false, rulesForNew: false })
    expect(s.settingsRev).toBe(2)
    expect(s.groups[0].entries.map((e) => e.addedAt)).toEqual([8000, 9000])
    expect(L.migrate(s, 20_000)).toBe(false) // zweites Mal: nichts zu tun
  })

  it("Standardwerte für fehlende Felder; unbekannte Felder werden entfernt (Effect 4)", () => {
    const s = Result.getOrThrow(decodeState({ groups: [{ id: "g", name: "X", zukunft: 42 }] }))
    expect(s.groups[0]).toMatchObject({ openLimit: 0, openOrder: "newest", rolling: true, sortDir: "newest", entries: [] })
    expect(s.settings).toEqual({ autoAssignNew: false, rulesForNew: false, useNativeGroups: true, lazyLoad: true })
    expect((s.groups[0] as any).zukunft).toBeUndefined()
  })

  it("kaputter Zustand → Fehlermeldung mit Pfad", () => {
    const r = decodeState({ groups: [{ id: "g", entries: [{ id: "1", url: 5 }] }] })
    expect(Result.isFailure(r)).toBe(true)
    if (Result.isFailure(r)) expect(r.failure).toContain("url")
  })
})

describe("Abgleich nach Browserstart", () => {
  it("bindet offene Einträge per Adresse neu, der Rest wird gespeichert", () => {
    const s = Result.getOrThrow(decodeState({
      groups: [{ id: "g", entries: [
        { id: "1", url: "https://a/", tabId: 1 }, // alte ID, Tab ist mit neuer ID wieder offen
        { id: "2", url: "https://b/", tabId: 2 }, // nicht mehr offen
        { id: "3", url: "https://c/", tabId: 50 } // ID passt noch
      ] }]
    }))
    expect(L.reconcile(s, [tab(41, "https://a/"), tab(50, "https://c/")])).toBe(true)
    expect(s.groups[0].entries.map((e) => e.tabId)).toEqual([41, null, 50])
  })
})

describe("Import", () => {
  it("tolerant: fehlende IDs/Farben/Einträge ohne Adresse", () => {
    let n = 0
    const gs = L.importedGroups([{ name: "A", color: "lila?", entries: [{ url: "https://a/" }, { title: "ohne url" }] }, null], 1000, () => `u${++n}`)
    expect(gs).toHaveLength(2)
    expect(gs[0]).toMatchObject({ name: "A", color: "grey", active: false })
    expect(gs[0].entries.map((e) => e.url)).toEqual(["https://a/"])
    expect(gs[1].name).toBe("Bereich")
  })

  it("Import-Datei ohne groups ist ungültig", () => {
    expect(Result.isFailure(decodeImportFile({ foo: 1 }))).toBe(true)
  })

  it("Wiederhergestellt: nur Tabs, die heute nicht offen sind", () => {
    let n = 0
    const g = L.restoredGroup([{ url: "https://a/" }, { url: "https://b/" }], new Set(["https://a/"]), "Wiederhergestellt", 1000, () => `u${++n}`)
    expect(g?.entries.map((e) => e.url)).toEqual(["https://b/"])
  })
})

describe("Sicherung", () => {
  it("enthält Bereiche und unsortierte echte Tabs, Signatur erkennt „unverändert“", () => {
    const s = Result.getOrThrow(decodeState({ groups: [{ id: "g", entries: [{ id: "1", url: "https://a/", tabId: 1 }] }] }))
    const tabs = [tab(1, "https://a/"), tab(2, "https://frei/"), tab(3, "chrome://newtab/")]
    const a = L.buildSnapshot(s, tabs, 1, "x")
    expect(a.unsorted.map((u) => u.url)).toEqual(["https://frei/"])
    expect(L.buildSnapshot(s, tabs, 2, "y").sig).toBe(a.sig)
  })
})
