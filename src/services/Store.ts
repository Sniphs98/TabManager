/**
 * Store – der Zustand der Erweiterung (Bereiche, Einstellungen) und kurzlebige Merklisten.
 *
 * - Zustand liegt in storage.local und wird bei JEDER Änderung sofort geschrieben (absturzsicher).
 * - Im Speicher wird er nur gecacht. `forget` verwirft den Cache – genau das passiert, wenn
 *   Chrome/Brave den Hintergrund nach ~30 s Ruhe beenden. Tests können das so nachstellen.
 * - Kaputte gespeicherte Daten werden NICHT stillschweigend überschrieben, sondern vorher
 *   unter `corruptState` gesichert und mit genauer Fehlermeldung protokolliert.
 */
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Semaphore from "effect/Semaphore"
import { defaultState, migrate } from "../domain/logic.js"
import { type AppState, decodeState } from "../domain/model.js"
import { Browser, type BrowserError } from "./Browser.js"

/* ───────── IDs ───────── */

export class Ids extends Context.Service<Ids, { readonly next: Effect.Effect<string> }>()("TabBereiche/Ids") {}

export const IdsLive = Layer.succeed(Ids, {
  next: Effect.sync(() =>
    globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)
  )
})

/** Für Tests: e1, e2, e3 … */
export const IdsCounter = Layer.effect(
  Ids,
  Effect.map(Ref.make(0), (n) => ({ next: Ref.updateAndGet(n, (x) => x + 1).pipe(Effect.map((x) => `id${x}`)) }))
)

/* ───────── Merklisten (überleben das Einschlafen, nicht den Browser-Neustart) ───────── */

export interface SessionSet {
  readonly has: (id: number) => Effect.Effect<boolean, BrowserError>
  readonly add: (id: number) => Effect.Effect<void, BrowserError>
  /** entfernt und meldet, ob der Eintrag vorhanden war */
  readonly take: (id: number) => Effect.Effect<boolean, BrowserError>
  readonly remove: (id: number) => Effect.Effect<void, BrowserError>
}

/* ───────── Store ───────── */

export interface StoreApi {
  /** aktueller Zustand (lädt beim ersten Zugriff aus storage.local und migriert) */
  readonly state: Effect.Effect<AppState, BrowserError>
  /** sofort speichern */
  readonly save: Effect.Effect<void, BrowserError>
  /** Cache verwerfen – wie nach dem Einschlafen des Hintergrunds */
  readonly forget: Effect.Effect<void>
  /** Tabs, die wir selbst bewusst „unsortiert“ öffnen */
  readonly noAutoAssign: SessionSet
  /** neue Tabs ohne Adresse – eine Regel darf beim ersten Laden noch greifen */
  readonly freshTabs: SessionSet
}

export class Store extends Context.Service<Store, StoreApi>()("TabBereiche/Store") {}

export const StoreLive = Layer.effect(
  Store,
  Effect.gen(function*() {
    const browser = yield* Browser
    const ids = yield* Ids
    const cache = yield* Ref.make<AppState | null>(null)

    const persist = (state: AppState) => browser.local.set({ state })

    const load = Effect.gen(function*() {
      const raw = yield* browser.local.get<unknown>("state")
      const now = yield* Clock.currentTimeMillis
      if (raw === undefined) {
        const uids = yield* Effect.all(Array.from({ length: 4 }, () => ids.next))
        let i = 0
        const fresh = defaultState(() => uids[i++])
        yield* persist(fresh)
        return fresh
      }
      const decoded = decodeState(raw)
      if (Result.isFailure(decoded)) {
        // Nie still überschreiben: Rohdaten sichern, Fehler mit Pfad protokollieren, dann neu anfangen
        yield* Effect.logError(`Gespeicherter Zustand ungültig – gesichert als „corruptState“:\n${decoded.failure}`)
        yield* browser.local.set({ corruptState: { time: now, raw } })
        const uids = yield* Effect.all(Array.from({ length: 4 }, () => ids.next))
        let i = 0
        const fresh = defaultState(() => uids[i++])
        yield* persist(fresh)
        return fresh
      }
      const state = decoded.success
      if (migrate(state, now)) yield* persist(state)
      return state
    })

    const state = Effect.flatMap(Ref.get(cache), (s) =>
      s ? Effect.succeed(s) : Effect.tap(load, (loaded) => Ref.set(cache, loaded))
    )

    const setRefs: Array<Ref.Ref<Set<number> | null>> = []
    const makeSet = (key: string): SessionSet => {
      const setRef = Ref.makeUnsafe<Set<number> | null>(null)
      setRefs.push(setRef)
      const current = Effect.flatMap(Ref.get(setRef), (s) =>
        s ? Effect.succeed(s) : browser.session.get<Array<number>>(key).pipe(
          Effect.orElseSucceed(() => undefined),
          Effect.map((arr) => new Set(arr ?? [])),
          Effect.tap((loaded) => Ref.set(setRef, loaded))
        )
      )
      const write = (s: Set<number>) => browser.session.set({ [key]: [...s] }).pipe(Effect.catch(() => Effect.void))
      return {
        has: (id) => Effect.map(current, (s) => s.has(id)),
        add: (id) => Effect.flatMap(current, (s) => { s.add(id); return write(s) }),
        take: (id) => Effect.flatMap(current, (s) => s.delete(id) ? Effect.as(write(s), true) : Effect.succeed(false)),
        remove: (id) => Effect.flatMap(current, (s) => s.delete(id) ? write(s) : Effect.void)
      }
    }
    const noAutoAssign = makeSet("noAutoAssign")
    const freshTabs = makeSet("freshTabs")

    return {
      state,
      save: Effect.flatMap(state, persist),
      forget: Effect.all([Ref.set(cache, null), ...setRefs.map((r) => Ref.set(r, null))], { discard: true }),
      noAutoAssign,
      freshTabs
    } satisfies StoreApi
  })
)

/* ───────── Sperre: alle Änderungen strikt nacheinander ───────── */

export interface LockApi {
  readonly run: <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

export class Lock extends Context.Service<Lock, LockApi>()("TabBereiche/Lock") {}

export const LockLive = Layer.effect(
  Lock,
  Effect.map(Semaphore.make(1), (sem) => ({ run: (self) => sem.withPermits(1)(self) }))
)
