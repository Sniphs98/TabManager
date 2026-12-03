/**
 * Browser – alles, was die Erweiterung vom Browser braucht, als Effect-Service.
 *
 * Warum ein Service?
 *  - Live: ruft chrome.* / browser.* auf (Chrome, Brave, Edge, Firefox).
 *  - Tests: ein Fake-Browser im Speicher (src/testing/FakeBrowser.ts) mit denselben Ereignissen.
 *  - Fehler sind typisiert (BrowserError mit Name der Operation) statt still verschluckt:
 *    Wer einen Fehler ignorieren will, muss es sichtbar tun (z. B. Effect.option).
 */
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { BrowserTab, BrowserTabGroup, BrowserWindow, CreateTabProps } from "../domain/types.js"

export class BrowserError extends Data.TaggedError("BrowserError")<{
  readonly op: string
  readonly cause: unknown
}> {
  override get message() {
    const c = this.cause as any
    return `${this.op}: ${c?.message ?? String(c)}`
  }
}

export interface BrowserApi {
  readonly isFirefox: boolean
  /** Browser kann Tabgruppen (Chrome, Brave, Edge; Firefox ab 138) */
  readonly supportsTabGroups: boolean
  readonly managerUrl: string

  readonly tabs: {
    readonly get: (id: number) => Effect.Effect<BrowserTab, BrowserError>
    readonly query: (q: { windowId?: number; groupId?: number; active?: boolean }) => Effect.Effect<Array<BrowserTab>, BrowserError>
    readonly create: (props: CreateTabProps) => Effect.Effect<BrowserTab, BrowserError>
    readonly update: (id: number, props: { active?: boolean; pinned?: boolean }) => Effect.Effect<void, BrowserError>
    readonly remove: (ids: ReadonlyArray<number>) => Effect.Effect<void, BrowserError>
    readonly group: (props: { tabIds: ReadonlyArray<number>; groupId?: number; createProperties?: { windowId: number } }) => Effect.Effect<number, BrowserError>
    readonly ungroup: (ids: ReadonlyArray<number>) => Effect.Effect<void, BrowserError>
  }
  readonly tabGroups: {
    readonly get: (id: number) => Effect.Effect<BrowserTabGroup, BrowserError>
    readonly query: (q: { windowId?: number }) => Effect.Effect<Array<BrowserTabGroup>, BrowserError>
    readonly update: (id: number, props: { title?: string; color?: string }) => Effect.Effect<void, BrowserError>
  }
  readonly windows: {
    readonly get: (id: number) => Effect.Effect<BrowserWindow, BrowserError>
    readonly getLastFocused: () => Effect.Effect<BrowserWindow, BrowserError>
    readonly getAll: () => Effect.Effect<Array<BrowserWindow>, BrowserError>
    readonly create: () => Effect.Effect<BrowserWindow, BrowserError>
    readonly focus: (id: number) => Effect.Effect<void, BrowserError>
  }
  /** storage.local – bleibt auf der Festplatte */
  readonly local: {
    readonly get: <A = unknown>(key: string) => Effect.Effect<A | undefined, BrowserError>
    readonly set: (items: Record<string, unknown>) => Effect.Effect<void, BrowserError>
  }
  /** storage.session – überlebt das Einschlafen des Hintergrunds, nicht den Browser-Neustart */
  readonly session: {
    readonly get: <A = unknown>(key: string) => Effect.Effect<A | undefined, BrowserError>
    readonly set: (items: Record<string, unknown>) => Effect.Effect<void, BrowserError>
  }
}

export class Browser extends Context.Service<Browser, BrowserApi>()("TabBereiche/Browser") {}

/* ───────────────────────── Live (chrome.* / browser.*) ───────────────────────── */

const call = <A>(op: string, f: () => Promise<A> | A): Effect.Effect<A, BrowserError> =>
  Effect.tryPromise({ try: async () => f(), catch: (cause) => new BrowserError({ op, cause }) })

const normTab = (t: any): BrowserTab => ({
  id: t.id, windowId: t.windowId, index: t.index ?? 0,
  url: t.url, pendingUrl: t.pendingUrl, title: t.title, favIconUrl: t.favIconUrl,
  groupId: typeof t.groupId === "number" ? t.groupId : -1,
  pinned: !!t.pinned, active: !!t.active, incognito: !!t.incognito, discarded: !!t.discarded,
  openerTabId: t.openerTabId
})

/** Live-Umsetzung für den Browser, in dem die Erweiterung läuft. */
export const makeLiveBrowser = (api: any): BrowserApi => {
  const isFirefox = api.runtime.getURL("").startsWith("moz-extension:")
  const supportsTabGroups = !!(api.tabs && api.tabs.group && api.tabGroups)
  const storage = (area: any, name: string) => ({
    get: <A>(key: string) => call(`storage.${name}.get`, async () => {
      if (!area) return undefined
      return (await area.get(key))[key] as A | undefined
    }),
    set: (items: Record<string, unknown>) => call(`storage.${name}.set`, async () => { if (area) await area.set(items) })
  })
  return {
    isFirefox,
    supportsTabGroups,
    managerUrl: api.runtime.getURL("manager.html"),
    tabs: {
      get: (id) => call("tabs.get", async () => normTab(await api.tabs.get(id))),
      query: (q) => call("tabs.query", async () => (await api.tabs.query(q)).map(normTab)),
      create: (p) => call("tabs.create", async () => normTab(await api.tabs.create(p))),
      update: (id, p) => call("tabs.update", async () => { await api.tabs.update(id, p) }),
      remove: (ids) => call("tabs.remove", async () => { await api.tabs.remove([...ids]) }),
      group: (p) => call("tabs.group", () => api.tabs.group({ ...p, tabIds: [...p.tabIds] })),
      ungroup: (ids) => call("tabs.ungroup", async () => { if (api.tabs.ungroup) await api.tabs.ungroup([...ids]) })
    },
    tabGroups: {
      get: (id) => call("tabGroups.get", () => api.tabGroups.get(id)),
      query: (q) => call("tabGroups.query", () => api.tabGroups.query(q)),
      update: (id, p) => call("tabGroups.update", async () => { await api.tabGroups.update(id, p) })
    },
    windows: {
      get: (id) => call("windows.get", () => api.windows.get(id)),
      getLastFocused: () => call("windows.getLastFocused", () => api.windows.getLastFocused({ windowTypes: ["normal"] })),
      getAll: () => call("windows.getAll", () => api.windows.getAll({ windowTypes: ["normal"] })),
      create: () => call("windows.create", () => api.windows.create({})),
      focus: (id) => call("windows.update", async () => { await api.windows.update(id, { focused: true }) })
    },
    local: storage(api.storage.local, "local"),
    session: storage(api.storage.session, "session")
  }
}

export const BrowserLive = (api: any) => Layer.succeed(Browser, makeLiveBrowser(api))
