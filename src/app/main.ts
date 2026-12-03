/**
 * Zusammenbau: Dienste (Layer), Sperre und Einstiegspunkte für Ereignisse und Nachrichten.
 * Wird vom echten Hintergrund (src/background.ts) UND von den Tests benutzt –
 * der einzige Unterschied ist die Browser-Schicht (Live vs. Fake).
 */
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { BrowserTab, RemoveInfo, TabChangeInfo } from "../domain/types.js"
import type { Browser } from "../services/Browser.js"
import { type Ids, IdsLive, Lock, LockLive, Store, StoreLive } from "../services/Store.js"
import * as Ev from "./events.js"
import * as Msg from "./messages.js"
import type { Services } from "./ops.js"
import { reconcileOncePerSession, snapshot } from "./tabs.js"

export type AppServices = Services | Lock

/** Alle Dienste der Erweiterung über einer Browser-Schicht. */
export const appLayer = (browser: Layer.Layer<Browser>, ids: Layer.Layer<Ids> = IdsLive) =>
  Layer.mergeAll(StoreLive, LockLive).pipe(Layer.provideMerge(Layer.merge(browser, ids)))

/** Nacheinander ausführen (Sperre) und Fehler mit Namen protokollieren. */
export const serial = <A, E, R>(name: string, self: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Lock, (lock) => lock.run(self)).pipe(
    Effect.tapCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(`[${name}] fehlgeschlagen`, cause)),
    Effect.withLogSpan(name)
  )

/** Ereignis-Handler dürfen den Hintergrund nie zum Absturz bringen: Fehler werden protokolliert und geschluckt. */
const event = <E, R>(name: string, self: Effect.Effect<void, E, R>) =>
  serial(name, self).pipe(Effect.catchCause(() => Effect.void))

export const onTabCreated = (tab: BrowserTab) => event("tabs.onCreated", Ev.onTabCreated(tab))
export const onTabUpdated = (tabId: number, change: TabChangeInfo, tab: BrowserTab) =>
  event("tabs.onUpdated", Ev.onTabUpdated(tabId, change, tab))
export const onTabRemoved = (tabId: number, info: RemoveInfo) => event("tabs.onRemoved", Ev.onTabRemoved(tabId, info))
export const onTabReplaced = (added: number, removed: number) => event("tabs.onReplaced", Ev.onTabReplaced(added, removed))
export const openManager = event("openManager", Ev.openManager)
export const backupAlarm = event("Sicherung", snapshot("Automatisch"))
export const startup = event("Start", Effect.asVoid(reconcileOncePerSession))

export interface Response {
  ok: boolean
  result?: unknown
  error?: string
}

/** Nachricht der Verwaltungsseite beantworten: { ok, result } oder { ok: false, error } */
export const respond = (raw: unknown): Effect.Effect<Response, never, AppServices> =>
  serial(`Nachricht ${(raw as { type?: string })?.type ?? "?"}`, Msg.run(raw)).pipe(
    Effect.map((result): Response => ({ ok: true, result })),
    Effect.catchCause((cause) => {
      const err = Cause.squash(cause) as { message?: string }
      return Effect.succeed<Response>({ ok: false, error: String(err?.message ?? err) })
    })
  )

/** Für Tests: Hintergrund „einschlafen“ lassen (Cache verwerfen wie nach ~30 s Ruhe in Chrome/Brave). */
export const sleepBackground = Effect.flatMap(Store, (s) => s.forget)

/** Für Tests/Fehlersuche: aktueller Zustand */
export const debugState = Effect.flatMap(Store, (s) => s.state)

/** Für Tests/Fehlersuche: Zustand unter der Sperre ändern und speichern */
export const debugMutate = (fn: (s: unknown) => void | Promise<void>) =>
  serial("debugMutate", Effect.gen(function*() {
    const store = yield* Store
    const state = yield* store.state
    yield* Effect.promise(async () => fn(state))
    yield* store.save
  }))

export { isKnownType } from "./messages.js"
