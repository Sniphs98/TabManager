/**
 * Abläufe aus dem Alltag gegen den Fake-Browser – inklusive der Fehler, die in echten Browsern
 * aufgefallen sind (als Regressionstests). Laufen in Millisekunden, ohne echten Browser.
 */
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import * as App from "../../src/app/main.js"
import type { AppState, Group } from "../../src/domain/model.js"
import { MANAGER_URL, NEW_TAB_URL } from "../../src/testing/FakeBrowser.js"
import { num, T0, type TestApp, vurl, withApp } from "../../src/testing/harness.js"

/** Bereich `name` mit n gespeicherten Einträgen v0 (alt) … v(n-1) (neu) füllen. */
const seed = (name: string, n: number, opts: Partial<Group> = {}) =>
  Effect.orDie(App.debugMutate((raw) => {
    const s = raw as AppState
    const g = s.groups.find((x) => x.name === name)!
    Object.assign(g, opts)
    g.entries = Array.from({ length: n }, (_, i) => ({
      id: `${name}-${i}`, url: vurl(i), title: vurl(i), favIconUrl: "", tabId: null,
      addedAt: T0 - (n - i) * 1000, pin: false, tentative: false
    }))
  }))

const groupId = (app: TestApp, name: string) => Effect.map(app.group(name), (g) => g.id)
const tabOf = (app: TestApp, name: string, i: number) =>
  Effect.map(app.group(name), (g) => g.entries.find((e) => num(e.url) === i)?.tabId ?? -1)

/** YouTube: 30 Videos, „die neuesten 5“, rollend, eingeschaltet → v29 … v25 offen */
const youtube5 = (app: TestApp) => Effect.gen(function*() {
  yield* seed("YouTube", 30, { openLimit: 5, openOrder: "newest", rolling: true })
  yield* app.ok({ type: "activate", groupId: yield* groupId(app, "YouTube") })
})

describe("Einschalten mit Limit", () => {
  it.effect("öffnet die N neuesten + Angepinnte, als Tabgruppe mit Name und Farbe", () =>
    withApp((app) => Effect.gen(function*() {
      yield* seed("YouTube", 30, { openLimit: 5, rolling: false })
      yield* Effect.orDie(App.debugMutate((s: any) => { s.groups[2].entries[3].pin = true }))
      yield* app.ok({ type: "activate", groupId: yield* groupId(app, "YouTube") })
      expect(yield* app.open("YouTube")).toEqual([29, 28, 27, 26, 25, 3])
      const groups = [...app.fake.groups.values()]
      expect(groups).toHaveLength(1)
      expect(groups[0]).toMatchObject({ title: "YouTube", color: "red" })
    })))

  it.effect("„Weitere N öffnen“ holt den nächsten Schwung", () =>
    withApp((app) => Effect.gen(function*() {
      yield* seed("YouTube", 30, { openLimit: 5, rolling: false })
      const id = yield* groupId(app, "YouTube")
      yield* app.ok({ type: "activate", groupId: id })
      expect(yield* app.ok({ type: "openMore", groupId: id })).toBe(5)
      expect((yield* app.open("YouTube")).length).toBe(10)
      expect(Math.min(...(yield* app.open("YouTube")))).toBe(20)
    })))
})

describe("Rollendes Fenster", () => {
  it.effect("neuer Tab in der Tabgruppe → ältester offener wird gespeichert (nicht gelöscht)", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      const nid = app.fake.find(yield* tabOf(app, "YouTube", 29))!.groupId
      yield* app.user(() => { app.fake.createTab({ url: "https://neu.test/", groupId: nid, active: false }) })
      const g = yield* app.group("YouTube")
      expect(g.entries.filter((e) => e.tabId != null).map((e) => e.url)).toContain("https://neu.test/")
      expect(yield* app.open("YouTube")).toEqual([29, 28, 27, 26, -1]) // v25 raus, neu.test (−1) rein
      expect(g.entries.some((e) => num(e.url) === 25 && e.tabId == null)).toBe(true)
    })))

  it.effect("der gerade angezeigte Tab wird nie weggerollt – stattdessen der nächstälteste", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      app.fake.setActive(yield* tabOf(app, "YouTube", 25))
      const nid = app.fake.find(yield* tabOf(app, "YouTube", 29))!.groupId
      yield* app.user(() => { app.fake.createTab({ url: "https://neu.test/", groupId: nid, active: false }) })
      expect(yield* app.open("YouTube")).toEqual([29, 28, 27, 25, -1])
    })))

  it.effect("Tab schließen → nächstneuester rückt nach, im selben Fenster", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      const victim = yield* tabOf(app, "YouTube", 27)
      yield* app.user(() => app.fake.removeTabs([victim]))
      expect(yield* app.open("YouTube")).toEqual([29, 28, 26, 25, 24])
      expect((yield* app.group("YouTube")).entries.some((e) => num(e.url) === 27)).toBe(false) // entfernt
      expect(new Set(app.fake.tabs.filter((t) => t.url?.includes("v2")).map((t) => t.windowId)).size).toBe(1)
    })))

  it.effect("Regression v0.7.2: Schließen NACH dem Einschlafen des Hintergrunds rückt trotzdem nach", () =>
    withApp((app) => Effect.gen(function*() {
      yield* App.startup // Browserstart: Abgleich + Merker in storage.session
      yield* youtube5(app)
      yield* app.sleep // Chrome/Brave beenden den Hintergrund nach ~30 s Ruhe
      const victim = yield* tabOf(app, "YouTube", 27)
      app.fake.removeTabs([victim]) // Nutzer schließt den Tab …
      yield* App.startup // … der Hintergrund wacht auf und führt seinen Startcode aus …
      yield* app.drain // … und bekommt dann das Ereignis „Tab geschlossen“
      expect(yield* app.open("YouTube")).toEqual([29, 28, 26, 25, 24])
      expect((yield* app.group("YouTube")).entries.some((e) => num(e.url) === 27)).toBe(false)
    })))

  it.effect("ganzes Fenster schließen → nichts rückt nach, alle Einträge bleiben gespeichert", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      const win = app.fake.find(yield* tabOf(app, "YouTube", 29))!.windowId
      app.fake.openWindow()
      yield* app.user(() => app.fake.closeWindow(win))
      expect(yield* app.open("YouTube")).toEqual([])
      expect((yield* app.group("YouTube")).entries).toHaveLength(30)
      expect(app.fake.tabs.filter((t) => t.url?.includes(".test"))).toHaveLength(0)
    })))

  it.effect("Limit verkleinern gilt sofort, vergrößern rückt sofort nach", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      const id = yield* groupId(app, "YouTube")
      yield* app.ok({ type: "updateGroup", groupId: id, patch: { openLimit: 3 } })
      expect(yield* app.open("YouTube")).toEqual([29, 28, 27])
      yield* app.ok({ type: "updateGroup", groupId: id, patch: { openLimit: 6 } })
      expect(yield* app.open("YouTube")).toEqual([29, 28, 27, 26, 25, 24])
    })))

  it.effect("von Hand aus der Karte geöffnet zählt als neu und bleibt offen", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      yield* app.ok({ type: "openEntry", entryId: "YouTube-3" })
      expect(yield* app.open("YouTube")).toEqual([29, 28, 27, 26, 3])
    })))
})

describe("Neue Tabs folgen der Tabgruppe", () => {
  const withArbeit = (app: TestApp) => Effect.gen(function*() {
    const work = app.fake.createTab({ url: "https://arbeit.test/" })
    const free = app.fake.createTab({ url: "https://frei.test/" })
    yield* app.drain
    yield* app.ok({ type: "activate", groupId: yield* groupId(app, "Arbeit") })
    yield* app.ok({ type: "assign", tabIds: [work.id], groupId: yield* groupId(app, "Arbeit") })
    return { work: work.id, free: free.id }
  })
  const areaOf = (app: TestApp, url: string) =>
    Effect.map(app.state, (s) => s.groups.find((g) => g.entries.some((e) => e.url === url && e.tabId != null))?.name ?? null)

  it.effect("Link aus Tab in der Gruppe → Bereich; aus freiem Tab → unsortiert", () =>
    withApp((app) => Effect.gen(function*() {
      const { free, work } = yield* withArbeit(app)
      yield* app.user(() => { app.fake.createTab({ url: "https://kind1.test/", openerTabId: work }) })
      yield* app.user(() => { app.fake.createTab({ url: "https://kind2.test/", openerTabId: free }) })
      expect(yield* areaOf(app, "https://kind1.test/")).toBe("Arbeit")
      expect(yield* areaOf(app, "https://kind2.test/")).toBeNull()
    })))

  it.effect("neuer leerer Tab (Strg+T / +) bleibt unsortiert – mit „★-Bereich“-Einstellung nicht", () =>
    withApp((app) => Effect.gen(function*() {
      yield* withArbeit(app)
      const a = app.fake.createTab({ url: NEW_TAB_URL })
      yield* app.drain
      expect(yield* App.debugState.pipe(Effect.orDie, Effect.map((s) => s.groups.some((g) => g.entries.some((e) => e.tabId === a.id))))).toBe(false)
      yield* app.ok({ type: "setSettings", patch: { autoAssignNew: true } })
      const b = app.fake.createTab({ url: NEW_TAB_URL })
      yield* app.drain
      expect((yield* app.group("Arbeit")).entries.some((e) => e.tabId === b.id)).toBe(true)
    })))

  it.effect("aus der Tabgruppe gezogen → unsortiert; Link daraus → unsortiert; zurück → wieder im Bereich", () =>
    withApp((app) => Effect.gen(function*() {
      const { work } = yield* withArbeit(app)
      const nid = app.fake.find(work)!.groupId
      yield* app.user(() => app.fake.ungroupTabs([work]))
      expect(yield* areaOf(app, "https://arbeit.test/")).toBeNull()
      yield* app.user(() => { app.fake.createTab({ url: "https://kind.test/", openerTabId: work }) })
      expect(yield* areaOf(app, "https://kind.test/")).toBeNull()
      // zurückziehen: Gruppe existiert noch nicht mehr (leer) → neue Gruppe mit dem Bereichsnamen
      void nid
      const g2 = app.fake.groupTabs([work])
      app.fake.groups.get(g2)!.title = "Arbeit"
      yield* app.drain
      expect(yield* areaOf(app, "https://arbeit.test/")).toBe("Arbeit")
    })))

  it.effect("Anheften nimmt den Tab aus der Gruppe – er bleibt trotzdem im Bereich", () =>
    withApp((app) => Effect.gen(function*() {
      const { work } = yield* withArbeit(app)
      yield* app.user(() => app.fake.pin(work))
      expect(yield* areaOf(app, "https://arbeit.test/")).toBe("Arbeit")
    })))

  it.effect("Regression v0.1: veraltetes Gruppen-Ereignis zieht einen Tab nicht in den alten Bereich zurück", () =>
    withApp((app) => Effect.gen(function*() {
      yield* withArbeit(app)
      yield* app.ok({ type: "setSettings", patch: { autoAssignNew: true, rulesForNew: true } })
      yield* app.ok({ type: "activate", groupId: yield* groupId(app, "YouTube") })
      yield* app.ok({ type: "updateGroup", groupId: yield* groupId(app, "YouTube"), patch: { rules: ["v7.test"] } })
      yield* app.ok({ type: "setFocus", groupId: yield* groupId(app, "Arbeit") })
      // Nutzer öffnet neuen Tab und tippt sofort eine Adresse – beide Ereignisse liegen an, bevor wir reagieren
      yield* app.user(() => {
        const t = app.fake.createTab({ url: NEW_TAB_URL })
        app.fake.navigate(t.id, vurl(7))
      })
      expect(yield* areaOf(app, vurl(7))).toBe("YouTube")
    })))

  it.effect("veraltetes Gruppen-Ereignis (Tab ist inzwischen woanders) wird ignoriert", () =>
    withApp((app) => Effect.gen(function*() {
      const { work } = yield* withArbeit(app)
      const oldGroup = app.fake.find(work)!.groupId
      yield* youtube5(app)
      // Tab liegt jetzt in der YouTube-Gruppe …
      const ytGroup = app.fake.find(yield* tabOf(app, "YouTube", 29))!.groupId
      const t = app.fake.createTab({ url: "https://wandert.test/", groupId: ytGroup })
      yield* app.drain
      expect(yield* areaOf(app, "https://wandert.test/")).toBe("YouTube")
      // … und erst jetzt kommt ein altes Ereignis „Tab ist in der Arbeit-Gruppe“ an
      app.fake.events.push({ type: "updated", tabId: t.id, change: { groupId: oldGroup }, tab: { ...app.fake.find(t.id)!, groupId: oldGroup } })
      yield* app.drain
      expect(yield* areaOf(app, "https://wandert.test/")).toBe("YouTube")
    })))

  it.effect("die Verwaltungsseite landet nie in einem Bereich", () =>
    withApp((app) => Effect.gen(function*() {
      yield* withArbeit(app)
      yield* app.ok({ type: "setSettings", patch: { autoAssignNew: true } })
      yield* app.user(() => {
        const t = app.fake.createTab({ url: NEW_TAB_URL })
        app.fake.navigate(t.id, MANAGER_URL, "Tab-Bereiche")
      })
      expect(yield* areaOf(app, MANAGER_URL)).toBeNull()
      expect(app.fake.tabs.find((t) => t.url === MANAGER_URL)!.groupId).toBe(-1)
    })))
})

describe("Sortieren, Verschieben, Ausschalten", () => {
  it.effect("Automatisch sortieren: passende Tabs in ausgeschaltete Bereiche werden gespeichert und geschlossen", () =>
    withApp((app) => Effect.gen(function*() {
      yield* app.user(() => {
        app.fake.createTab({ url: "https://www.youtube.com/watch?v=1" })
        app.fake.createTab({ url: "https://www.youtube.com/watch?v=2" })
        app.fake.createTab({ url: "https://andere.test/" })
      })
      expect(yield* app.ok({ type: "autoSort" })).toEqual({ moved: 2 })
      const yt = yield* app.group("YouTube")
      expect(yt.entries).toHaveLength(2)
      expect(yt.entries.every((e) => e.tabId == null)).toBe(true)
      expect(app.fake.tabs.map((t) => t.url)).toEqual(["https://andere.test/"])
    })))

  it.effect("Ausschalten speichert und schließt – der Browser bleibt dabei offen", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      yield* app.ok({ type: "deactivate", groupId: yield* groupId(app, "YouTube") })
      expect(yield* app.open("YouTube")).toEqual([])
      expect(app.fake.tabs.map((t) => t.url)).toEqual([MANAGER_URL]) // Ersatz-Tab statt leerem Browser
    })))

  it.effect("nach „Unsortiert“ verschieben öffnet den Tab, ohne ihn wieder einzusortieren", () =>
    withApp((app) => Effect.gen(function*() {
      yield* seed("Später lesen", 3)
      yield* app.ok({ type: "setSettings", patch: { autoAssignNew: true } })
      yield* app.ok({ type: "activate", groupId: yield* groupId(app, "Arbeit") })
      yield* app.ok({ type: "moveEntries", entryIds: ["Später lesen-1"], groupId: null })
      const s = yield* app.state
      expect(app.fake.tabs.some((t) => t.url === vurl(1))).toBe(true)
      expect(s.groups.some((g) => g.entries.some((e) => e.url === vurl(1)))).toBe(false)
    })))

  it.effect("Sortier-Richtung der Karte wird gespeichert", () =>
    withApp((app) => Effect.gen(function*() {
      yield* app.ok({ type: "updateGroup", groupId: yield* groupId(app, "Arbeit"), patch: { sortDir: "oldest" } })
      expect((yield* app.group("Arbeit")).sortDir).toBe("oldest")
    })))
})

describe("Anfragen der Verwaltungsseite", () => {
  it.effect("ungültige Anfragen ergeben klare Fehlermeldungen", () =>
    withApp((app) => Effect.gen(function*() {
      expect(yield* app.request({ type: "activate" })).toEqual({ ok: false, error: "Ungültige Anfrage: activate – groupId: Missing key" })
      expect((yield* app.request({ type: "setPin", entryIds: "x", pin: true })).error).toContain("entryIds")
      expect((yield* app.request({ type: "gibtsnicht" })).error).toContain("unbekannte Art")
      expect(yield* app.request({ type: "activate", groupId: "nein" })).toEqual({ ok: false, error: "Bereich nicht gefunden" })
    })))

  it.effect("Bereich anlegen, umbenennen (Tabgruppe folgt), löschen (offene Tabs bleiben offen)", () =>
    withApp((app) => Effect.gen(function*() {
      const id = (yield* app.ok({ type: "createGroup", name: "Neu", color: "cyan" })) as string
      const t = app.fake.createTab({ url: "https://x.test/" })
      yield* app.drain
      yield* app.ok({ type: "activate", groupId: id })
      yield* app.ok({ type: "assign", tabIds: [t.id], groupId: id })
      yield* app.ok({ type: "updateGroup", groupId: id, patch: { name: "Umbenannt" } })
      expect(app.fake.groups.get(app.fake.find(t.id)!.groupId)!.title).toBe("Umbenannt")
      yield* app.ok({ type: "deleteGroup", groupId: id })
      expect((yield* app.state).groups.some((g) => g.id === id)).toBe(false)
      expect(app.fake.find(t.id)).toMatchObject({ groupId: -1 })
    })))
})

describe("Speicher, Sicherungen, Import", () => {
  it.effect("kaputter gespeicherter Zustand wird gesichert, nicht stillschweigend überschrieben", () =>
    withApp((app) => Effect.gen(function*() {
      const s = yield* app.state
      expect(s.groups.map((g) => g.name)).toEqual(["Privat", "Arbeit", "YouTube", "Später lesen"])
      expect(app.fake.local.get("corruptState")).toMatchObject({ raw: { groups: "kaputt" } })
    }), { setup: (fake) => fake.local.set("state", { groups: "kaputt" }) }))

  it.effect("Abgleich beim Start nur einmal pro Browser-Sitzung; nach Neustart werden Tabs per Adresse neu zugeordnet", () =>
    withApp((app) => Effect.gen(function*() {
      yield* App.startup
      yield* youtube5(app)
      const backups = () => (app.fake.local.get("backups") as Array<unknown> | undefined)?.length ?? 0
      const before = backups()
      yield* App.startup // Aufwachen: kein erneuter Abgleich, keine neue Sicherung
      expect(backups()).toBe(before)
      // Browser-Neustart: Tabs bekommen neue IDs, storage.session ist leer
      const urls = app.fake.tabs.map((t) => t.url!)
      app.fake.removeTabs(app.fake.tabs.map((t) => t.id), true)
      app.fake.events.length = 0
      app.fake.session.clear()
      for (const url of urls) app.fake.createTab({ url })
      app.fake.events.length = 0
      yield* app.sleep
      yield* App.startup
      expect(yield* app.open("YouTube")).toEqual([29, 28, 27, 26, 25])
    })))

  it.effect("Import ersetzt Bereiche (vorher Sicherung), Wiederherstellen holt den alten Stand zurück", () =>
    withApp((app) => Effect.gen(function*() {
      yield* seed("Arbeit", 2)
      yield* app.ok({ type: "importState", data: { groups: [{ name: "Importiert", color: "pink", entries: [{ url: "https://i.test/" }] }] } })
      expect((yield* app.state).groups.map((g) => g.name)).toEqual(["Importiert"])
      const list = (yield* app.ok({ type: "getBackups" })) as Array<{ time: number; reason: string }>
      expect(list[0].reason).toBe("Vor dem Import")
      yield* app.ok({ type: "restoreBackup", time: list[0].time })
      expect((yield* app.group("Arbeit")).entries).toHaveLength(2)
      expect((yield* app.request({ type: "importState", data: { nope: 1 } })).error).toBe("Ungültige Datei")
    })))
})

describe("Browser-Unterschiede", () => {
  it.effect("Firefox: Tabs öffnen ungeladen (discarded)", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      expect(app.fake.tabs.filter((t) => t.url?.includes("v.test") || num(t.url ?? "") >= 0).every((t) => t.discarded)).toBe(true)
    }), { isFirefox: true }))

  it.effect("ohne Tabgruppen-Unterstützung funktioniert alles, nur ohne Gruppen", () =>
    withApp((app) => Effect.gen(function*() {
      yield* youtube5(app)
      expect(yield* app.open("YouTube")).toEqual([29, 28, 27, 26, 25])
      expect(app.fake.groups.size).toBe(0)
      const victim = yield* tabOf(app, "YouTube", 27)
      yield* app.user(() => app.fake.removeTabs([victim]))
      expect(yield* app.open("YouTube")).toEqual([29, 28, 26, 25, 24])
    }), { supportsTabGroups: false }))
})
