/**
 * Datenmodell als effect/Schema.
 *
 * - Fehlende Felder (ältere Versionen) bekommen beim Laden ihren Standardwert.
 * - Unbekannte Felder bleiben erhalten (`onExcessProperty: "preserve"`), es geht also nichts verloren.
 * - Die Typen sind „mutable“: Der Zustand gehört genau einem Besitzer (dem Hintergrund) und wird nur
 *   innerhalb des Semaphors (siehe Lock) verändert.
 */
import { Either, Schema } from "effect"

const bool = (d: boolean) => Schema.optionalWith(Schema.Boolean, { default: () => d })
const num = (d: number) => Schema.optionalWith(Schema.Number, { default: () => d })
const str = (d: string) => Schema.optionalWith(Schema.String, { default: () => d })

export const Order = Schema.Literal("newest", "oldest")
export type Order = typeof Order.Type

export const Entry = Schema.mutable(Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  title: str(""),
  favIconUrl: str(""),
  /** ID des offenen Browser-Tabs – `null` = gespeichert (nicht offen) */
  tabId: Schema.optionalWith(Schema.NullOr(Schema.Number), { default: () => null }),
  /** Zeitpunkt, zu dem der Eintrag in DIESEN Bereich kam („neueste“) */
  addedAt: num(0),
  /** Zeitpunkt, zu dem der Eintrag von Hand aus der Karte geöffnet wurde (rollendes Fenster) */
  openedAt: Schema.optional(Schema.Number),
  /** 📌 öffnet beim Einschalten immer, zählt nicht zum Limit */
  pin: bool(false),
  /** neuer leerer Tab, der vorläufig zugeordnet ist – eine Regel darf ihn beim ersten Laden noch umziehen */
  tentative: bool(false)
}))
export type Entry = typeof Entry.Type

export const Group = Schema.mutable(Schema.Struct({
  id: Schema.String,
  name: str("Bereich"),
  color: str("grey"),
  rules: Schema.optionalWith(Schema.mutable(Schema.Array(Schema.String)), { default: () => [] }),
  active: bool(false),
  entries: Schema.optionalWith(Schema.mutable(Schema.Array(Entry)), { default: () => [] }),
  /** 0 = beim Einschalten alle öffnen, sonst nur N (+ angepinnte) */
  openLimit: num(0),
  openOrder: Schema.optionalWith(Order, { default: () => "newest" as const }),
  /** bei „die neuesten N“: immer nur N offen halten (älteste raus, nächstneueste rückt nach) */
  rolling: bool(true),
  /** Anzeige-Reihenfolge der Karte */
  sortDir: Schema.optionalWith(Order, { default: () => "newest" as const })
}))
export type Group = typeof Group.Type

export const Settings = Schema.mutable(Schema.Struct({
  /** jeden neuen Tab dem ★-Bereich zuordnen (auch in anderen Fenstern) */
  autoAssignNew: bool(false),
  /** Regeln auch für neue Tabs anwenden */
  rulesForNew: bool(false),
  /** Browser-Tabgruppen (Name + Farbe in der Tableiste) */
  useNativeGroups: bool(true),
  /** Firefox: Tabs beim Einschalten erst bei Klick laden */
  lazyLoad: bool(true)
}))
export type Settings = typeof Settings.Type

export const defaultSettings = (): Settings => ({ autoAssignNew: false, rulesForNew: false, useNativeGroups: true, lazyLoad: true })

/** Teilweise Einstellungen (Änderungen, Import) – ohne Standardwerte, jedes Feld optional. */
export const SettingsPatch = Schema.partial(Schema.Struct({
  autoAssignNew: Schema.Boolean,
  rulesForNew: Schema.Boolean,
  useNativeGroups: Schema.Boolean,
  lazyLoad: Schema.Boolean
}))

export const AppState = Schema.mutable(Schema.Struct({
  version: num(1),
  groups: Schema.optionalWith(Schema.mutable(Schema.Array(Group)), { default: () => [] }),
  focusGroupId: Schema.optionalWith(Schema.NullOr(Schema.String), { default: () => null }),
  settings: Schema.optionalWith(Settings, { default: defaultSettings }),
  /** 2 = „neue Tabs nur über ihre Tabgruppe“ (v0.2) wurde angewendet */
  settingsRev: num(1)
}))
export type AppState = typeof AppState.Type

/** Gespeicherten Zustand prüfen; Fehler enthalten den genauen Pfad (z. B. groups[2].entries[5].url). */
export const decodeState = (raw: unknown): Either.Either<AppState, string> =>
  Schema.decodeUnknownEither(AppState, { onExcessProperty: "preserve" })(raw).pipe(
    Either.mapLeft((e) => String(e.message ?? e))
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
  unsorted: Schema.optional(Schema.Array(Schema.Unknown)),
  settings: Schema.optional(SettingsPatch)
})
export type ImportFile = typeof ImportFile.Type

export const decodeImportFile = (raw: unknown): Either.Either<ImportFile, string> =>
  Schema.decodeUnknownEither(ImportFile, { onExcessProperty: "preserve" })(raw).pipe(
    Either.mapLeft(() => "Ungültige Datei")
  )
