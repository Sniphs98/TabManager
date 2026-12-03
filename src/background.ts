/**
 * Tab-Bereiche – Hintergrund (Chrome/Brave: Service Worker, Firefox: Event-Page).
 *
 * Nur die Verdrahtung mit dem echten Browser: Alle Listener werden SYNCHRON beim Laden registriert
 * (sonst verpasst ein aufgeweckter Service Worker Ereignisse) und reichen an die Effect-Logik weiter.
 */
import * as Effect from "effect/Effect"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as App from "./app/main.js"
import { BrowserLive } from "./services/Browser.js"

const api = (globalThis as any).browser ?? (globalThis as any).chrome
const BACKUP_EVERY_MIN = 10

const runtime = ManagedRuntime.make(App.appLayer(BrowserLive(api)))
const fire = <A, E>(self: Effect.Effect<A, E, App.AppServices>) => { runtime.runFork(self) }
const tab = (t: any) => ({ ...t, groupId: typeof t.groupId === "number" ? t.groupId : -1, pinned: !!t.pinned, active: !!t.active, incognito: !!t.incognito })

api.tabs.onCreated.addListener((t: any) => fire(App.onTabCreated(tab(t))))
api.tabs.onUpdated.addListener((tabId: number, change: any, t: any) => {
  if (!("url" in change || "title" in change || "favIconUrl" in change || "groupId" in change)) return
  fire(App.onTabUpdated(tabId, change, tab(t)))
})
api.tabs.onRemoved.addListener((tabId: number, info: any) => fire(App.onTabRemoved(tabId, info)))
api.tabs.onReplaced?.addListener((added: number, removed: number) => fire(App.onTabReplaced(added, removed)))

api.action.onClicked.addListener(() => fire(App.openManager))

api.runtime.onMessage.addListener((msg: unknown, _sender: unknown, sendResponse: (r: App.Response) => void) => {
  if (!App.isKnownType(msg)) return false
  runtime.runPromise(App.respond(msg)).then(sendResponse)
  return true // Antwort kommt asynchron
})

api.runtime.onInstalled.addListener((details: { reason: string }) => {
  api.alarms.create("backup", { periodInMinutes: BACKUP_EVERY_MIN })
  if (details.reason === "install") fire(App.openManager)
})
api.runtime.onStartup.addListener(() => {
  api.alarms.create("backup", { periodInMinutes: BACKUP_EVERY_MIN })
})
api.alarms.onAlarm.addListener((a: { name: string }) => {
  if (a.name === "backup") fire(App.backupAlarm)
})

// Abgleich nur einmal pro Browser-Sitzung (siehe reconcileOncePerSession)
fire(App.startup)

/**
 * Schnittstelle für Tests und Fehlersuche (nur im Hintergrund-Kontext erreichbar, z. B. über die
 * DevTools des Service Workers oder Playwright):
 *   await __tabBereiche.state()                         → aktueller Zustand
 *   await __tabBereiche.mutate(s => { … })              → Zustand gesperrt ändern + speichern
 *   await __tabBereiche.request({ type: "activate", groupId })  → wie die Verwaltungsseite
 *   await __tabBereiche.forget()                        → „Einschlafen“ nachstellen (Cache verwerfen)
 */
;(globalThis as any).__tabBereiche = {
  state: () => runtime.runPromise(App.debugState),
  mutate: (fn: (s: unknown) => void | Promise<void>) => runtime.runPromise(App.debugMutate(fn)),
  request: (msg: unknown) => runtime.runPromise(App.respond(msg)),
  forget: () => runtime.runPromise(App.sleepBackground)
}
