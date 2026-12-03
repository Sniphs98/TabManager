/**
 * Datenmodell als effect/Schema (Effect 4).
 *
 * - Fehlende Felder (ältere Versionen) bekommen beim Laden ihren Standardwert (`withDecodingDefaultKey`).
 * - Unbekannte Felder werden beim Laden entfernt (Effect 4 kennt kein „preserve“ mehr). Unsere eigene
 *   Version erzeugt keine; betroffen wären nur Daten einer künftigen Version nach einem Downgrade.
 * - Die TypeScript-Typen sind „DeepMutable“: Der Zustand gehört genau einem Besitzer (dem Hintergrund)
 *   und wird nur innerhalb der Sperre (siehe Lock) verändert.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import type * as Types from "effect/Types"

const str = (d: string) => Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(d)))
const num = (d: number) => Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(d)))
const bool = (d: boolean) => Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(d)))
const order = Schema.Literals(["newest", "oldest"])

export const Order = order
export type Order = typeof Order.Type

export const Entry = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  title: str(""),
  favIconUrl: str(""),
  /** ID des offenen Browser-Tabs – `null` = gespeichert (nicht offen) */
  tabId: Schema.NullOr(Schema.Number).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** Zeitpunkt, zu dem der Eintrag in DIESEN Bereich kam („neueste“) */
  addedAt: num(0),
  /** Zeitpunkt, zu dem der Eintrag von Hand aus der Karte geöffnet wurde (rollendes Fenster) */
  openedAt: Schema.optionalKey(Schema.Number),
  /** 📌 öffnet beim Einschalten immer, zählt nicht zum Limit */
  pin: bool(false),
  /** neuer leerer Tab, der vorläufig zugeordnet ist – eine Regel darf ihn beim ersten Laden noch umziehen */
  tentative: bool(false)
})
export type Entry = Types.DeepMutable<typeof Entry.Type>

export const Group = Schema.Struct({
  id: Schema.String,
  name: str("Bereich"),
  color: str("grey"),
  rules: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.sync(() => []))),
  active: bool(false),
  entries: Schema.Array(Entry).pipe(Schema.withDecodingDefaultKey(Effect.sync(() => []))),
  /** 0 = beim Einschalten alle öffnen, sonst nur N (+ angepinnte) */
  openLimit: num(0),
  openOrder: order.pipe(Schema.withDecodingDefaultKey(Effect.succeed("newest" as const))),
  /** bei „die neuesten N“: immer nur N offen halten (älteste raus, nächstneueste rückt nach) */
  rolling: bool(true),
  /** Anzeige-Reihenfolge der Karte */
  sortDir: order.pipe(Schema.withDecodingDefaultKey(Effect.succeed("newest" as const)))
})
export type Group = Types.DeepMutable<typeof Group.Type>

export const Settings = Schema.Struct({
  /** jeden neuen Tab dem ★-Bereich zuordnen (auch in anderen Fenstern) */
  autoAssignNew: bool(false),
  /** Regeln auch für neue Tabs anwenden */
  rulesForNew: bool(false),
  /** Browser-Tabgruppen (Name + Farbe in der Tableiste) */
  useNativeGroups: bool(true),
  /** Firefox: Tabs beim Einschalten erst bei Klick laden */
  lazyLoad: bool(true)
})
export type Settings = Types.DeepMutable<typeof Settings.Type>

export const defaultSettings = (): Settings => ({ autoAssignNew: false, rulesForNew: false, useNativeGroups: true, lazyLoad: true })

/** Teilweise Einstellungen (Änderungen, Import) – ohne Standardwerte, jedes Feld optional. */
export const SettingsPatch = Schema.Struct({
  autoAssignNew: Schema.optionalKey(Schema.Boolean),
  rulesForNew: Schema.optionalKey(Schema.Boolean),
  useNativeGroups: Schema.optionalKey(Schema.Boolean),
  lazyLoad: Schema.optionalKey(Schema.Boolean)
})

export const AppState = Schema.Struct({
  version: num(1),
  groups: Schema.Array(Group).pipe(Schema.withDecodingDefaultKey(Effect.sync(() => []))),
  focusGroupId: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  // `{}` ist eine gültige kodierte Form – die Standardwerte der einzelnen Felder greifen dann
  settings: Settings.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  /** 2 = „neue Tabs nur über ihre Tabgruppe“ (v0.2) wurde angewendet */
  settingsRev: num(1)
})
export type AppState = Types.DeepMutable<typeof AppState.Type>

/* ───────── Fehlermeldungen ───────── */

const formatter = SchemaIssue.makeFormatterStandardSchemaV1()

/** Kurze Meldung mit Pfad je Problem, z. B. „groups.2.entries.5.url: Expected string, got 5“. */
export const formatSchemaError = (e: Schema.SchemaError): string =>
  formatter(e.issue).issues
    .map((i) => `${(i.path ?? []).map((p) => (typeof p === "object" && p !== null && "key" in p ? String(p.key) : String(p))).join(".") || "(Wurzel)"}: ${i.message}`)
    .join("; ")

/** Gespeicherten Zustand prüfen; Fehler enthalten den genauen Pfad. */
export const decodeState = (raw: unknown): Result.Result<AppState, string> =>
  Schema.decodeUnknownResult(AppState, { errors: "all" })(raw).pipe(
    Result.map((s) => s as AppState),
    Result.mapError(formatSchemaError)
  )

/* ───────── Sicherungen ───────── */

export interface UnsortedItem {
  url: string
  title: string
  favIconUrl: string
}

export interface Backup {
  time: number
  reason: string
  groups: Array<Omit<Partial<Group>, "entries"> & { entries?: Array<Partial<Entry>> }>
  unsorted: Array<UnsortedItem>
  sig?: string
}

export interface BackupSummary {
  time: number
  reason: string
  groups: number
  tabs: number
  unsorted: number
}

/* ───────── Import-Datei ───────── */

export const ImportFile = Schema.Struct({
  groups: Schema.Array(Schema.Unknown),
  unsorted: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  settings: Schema.optionalKey(SettingsPatch)
})
export type ImportFile = typeof ImportFile.Type

export const decodeImportFile = (raw: unknown): Result.Result<ImportFile, string> =>
  Schema.decodeUnknownResult(ImportFile)(raw).pipe(Result.mapError(() => "Ungültige Datei"))
