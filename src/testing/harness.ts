/**
 * Test-Harness: die komplette Erweiterungs-Logik gegen den FakeBrowser.
 *
 *   it.effect("…", () => withApp((app) => Effect.gen(function*() {
 *     const win = app.fake.focusedWindow!
 *     yield* app.request({ type: "activate", groupId })
 *     yield* app.user(() => app.fake.removeTabs([tabId]))   // Nutzer schließt Tab
 *     expect(yield* app.open("YouTube")).toEqual([29, 28, …])
 *   })))
 *
 * Nach jeder Aktion liefert `drain` alle dabei entstandenen Browser-Ereignisse an die Handler –
 * in derselben Reihenfolge wie ein echter Browser (auch die Ereignisse der eigenen Aktionen).
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import * as App from "../app/main.js"
import type { AppState, Group } from "../domain/model.js"
import { Browser } from "../services/Browser.js"
import { IdsCounter } from "../services/Store.js"
import { FakeBrowserState, type FakeOptions, makeFakeBrowser } from "./FakeBrowser.js"

/** Startzeit der Test-Uhr (TestClock beginnt sonst bei 0) */
export const T0 = 1_750_000_000_000

export interface TestApp {
  readonly fake: FakeBrowserState
  /** alle anstehenden Browser-Ereignisse verarbeiten */
  readonly drain: Effect.Effect<void, never, App.AppServices>
  /** Aktion des Nutzers im Browser (Tab schließen, ziehen …), danach Ereignisse verarbeiten */
  readonly user: (f: () => void) => Effect.Effect<void, never, App.AppServices>
  /** wie die Verwaltungsseite: Anfrage stellen, danach Ereignisse verarbeiten */
  readonly request: (msg: Record<string, unknown>) => Effect.Effect<App.Response, never, App.AppServices>
  /** wie request, aber schlägt fehl, wenn die Antwort ein Fehler ist */
  readonly ok: (msg: Record<string, unknown>) => Effect.Effect<unknown, Error, App.AppServices>
  readonly state: Effect.Effect<AppState, never, App.AppServices>
  readonly group: (name: string) => Effect.Effect<Group, Error, App.AppServices>
  /** Nummern der offenen Einträge eines Bereichs, absteigend (Adressen der Form https://v<N>.test/) */
  readonly open: (name: string) => Effect.Effect<Array<number>, Error, App.AppServices>
  /** Hintergrund einschlafen lassen (wie Chrome/Brave nach ~30 s Ruhe) */
  readonly sleep: Effect.Effect<void, never, App.AppServices>
  /** Zeit vergehen lassen */
  readonly tick: (ms?: number) => Effect.Effect<void>
}

/** „https://v12.test/“ → 12 (−1, wenn die Adresse nicht so aussieht) */
export const num = (url: string): number => Number(/v(\d+)\.test/.exec(url)?.[1] ?? -1)

/** Testadresse Nr. i */
export const vurl = (i: number) => `https://v${i}.test/`

const makeTestApp = (fake: FakeBrowserState): TestApp => {
  const drain = Effect.gen(function*() {
    for (let i = 0; i < 10_000; i++) {
      const ev = fake.takeEvent()
      if (!ev) return
      switch (ev.type) {
        case "created": yield* App.onTabCreated(ev.tab); break
        case "updated": yield* App.onTabUpdated(ev.tabId, ev.change, ev.tab); break
        case "removed": yield* App.onTabRemoved(ev.tabId, ev.info); break
      }
    }
    return yield* Effect.die(new Error("drain: mehr als 10 000 Ereignisse – Endlosschleife?"))
  })
  const state = Effect.orDie(App.debugState)
  const group = (name: string) => Effect.flatMap(state, (s) => {
    const g = s.groups.find((x) => x.name === name)
    return g ? Effect.succeed(g) : Effect.fail(new Error(`Kein Bereich „${name}“`))
  })
  const request = (msg: Record<string, unknown>) => Effect.tap(App.respond(msg), () => drain)
  return {
    fake,
    drain,
    user: (f) => Effect.andThen(Effect.sync(f), drain),
    request,
    ok: (msg) => Effect.flatMap(request(msg), (r) => r.ok ? Effect.succeed(r.result) : Effect.fail(new Error(`${String(msg.type)}: ${r.error}`))),
    state,
    group,
    open: (name) => Effect.map(group(name), (g) => g.entries.filter((e) => e.tabId != null).map((e) => num(e.url)).sort((a, b) => b - a)),
    sleep: App.sleepBackground,
    tick: (ms = 1000) => TestClock.adjust(ms)
  }
}

/** Komplette App mit frischem Fake-Browser (ein Fenster) und Zähler-IDs bereitstellen. */
export const withApp = <A, E>(
  body: (app: TestApp) => Effect.Effect<A, E, App.AppServices>,
  options: FakeOptions & { readonly setup?: (fake: FakeBrowserState) => void } = {}
) => {
  const fake = new FakeBrowserState(options)
  fake.openWindow()
  options.setup?.(fake)
  const layer = App.appLayer(Layer.succeed(Browser, makeFakeBrowser(fake)), IdsCounter)
  return Effect.gen(function*() {
    yield* TestClock.setTime(T0)
    return yield* body(makeTestApp(fake))
  }).pipe(Effect.provide(layer))
}
