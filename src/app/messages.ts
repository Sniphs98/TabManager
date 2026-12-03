/**
 * Nachrichten der Verwaltungsseite → Aktionen.
 * Jede Anfrage wird mit Schema geprüft: Fehlt ein Feld oder hat es den falschen Typ,
 * gibt es eine klare Fehlermeldung mit Pfad statt eines späteren, rätselhaften Absturzes.
 */
import { Effect, Either, ParseResult, Schema } from "effect"
import { SettingsPatch } from "../domain/model.js"
import { InvalidRequest } from "./errors.js"
import * as Ops from "./ops.js"

const Id = Schema.String
const Ids = Schema.Array(Schema.String)
const OptBefore = Schema.optional(Schema.NullOr(Schema.String))
const GroupInput = Schema.partial(Schema.Struct({
  name: Schema.String,
  color: Schema.String,
  rules: Schema.mutable(Schema.Array(Schema.String)),
  openLimit: Schema.Number,
  openOrder: Schema.Literal("newest", "oldest"),
  rolling: Schema.Boolean,
  sortDir: Schema.Literal("newest", "oldest")
}))

const msg = <T extends string, F extends Schema.Struct.Fields>(type: T, fields: F) =>
  Schema.Struct({ type: Schema.Literal(type), ...fields })

/** Alle Anfrage-Arten, je mit eigenem Schema (so zeigt eine Fehlermeldung nur das Relevante). */
const Requests = {
  getState: msg("getState", {}),
  activate: msg("activate", { groupId: Id }),
  deactivate: msg("deactivate", { groupId: Id }),
  openMore: msg("openMore", { groupId: Id }),
  setPin: msg("setPin", { entryIds: Ids, pin: Schema.Boolean }),
  assign: msg("assign", { tabIds: Schema.Array(Schema.Number), groupId: Id, beforeId: OptBefore }),
  moveEntries: msg("moveEntries", { entryIds: Ids, groupId: Schema.NullOr(Id), beforeId: OptBefore }),
  removeEntries: msg("removeEntries", { entryIds: Ids }),
  openEntry: msg("openEntry", { entryId: Id }),
  autoSort: msg("autoSort", {}),
  createGroup: Schema.extend(msg("createGroup", {}), GroupInput),
  updateGroup: msg("updateGroup", { groupId: Id, patch: GroupInput }),
  deleteGroup: msg("deleteGroup", { groupId: Id }),
  reorderGroups: msg("reorderGroups", { order: Ids }),
  setFocus: msg("setFocus", { groupId: Schema.NullOr(Id) }),
  setSettings: msg("setSettings", { patch: SettingsPatch }),
  getBackups: msg("getBackups", {}),
  backupNow: msg("backupNow", {}),
  restoreBackup: msg("restoreBackup", { time: Schema.Number }),
  importState: msg("importState", { data: Schema.Unknown })
} as const
type Requests = typeof Requests
export type Request = { [K in keyof Requests]: Requests[K]["Type"] }[keyof Requests]

/** Kurze Fehlermeldung mit Pfad, z. B. „groupId: is missing“. */
const formatIssues = (e: ParseResult.ParseError) =>
  ParseResult.ArrayFormatter.formatErrorSync(e).map((i) => `${i.path.join(".") || "(Anfrage)"}: ${i.message}`).join("; ")

export const decodeRequest = (raw: unknown): Either.Either<Request, InvalidRequest> => {
  const type = (raw as { type?: unknown } | null)?.type
  const schema = typeof type === "string" && Object.hasOwn(Requests, type) ? Requests[type as keyof Requests] : null
  if (!schema) return Either.left(new InvalidRequest({ detail: `unbekannte Art „${String(type)}“` }))
  return (Schema.decodeUnknownEither(schema as Schema.Schema<Request>, { onExcessProperty: "ignore" })(raw)).pipe(
    Either.mapLeft((e) => new InvalidRequest({ detail: `${String(type)} – ${formatIssues(e)}` }))
  )
}

/** Anfrage → Aktion. `satisfies never` sorgt dafür, dass keine Anfrage-Art vergessen wird. */
export const handle = (req: Request) => {
  switch (req.type) {
    case "getState": return Ops.getStateOp
    case "activate": return Ops.activate(req.groupId)
    case "deactivate": return Ops.deactivate(req.groupId)
    case "openMore": return Ops.openMore(req.groupId)
    case "setPin": return Ops.setPin(req.entryIds, req.pin)
    case "assign": return Ops.assign(req.tabIds, req.groupId, req.beforeId)
    case "moveEntries": return Ops.moveEntries(req.entryIds, req.groupId, req.beforeId)
    case "removeEntries": return Ops.removeEntries(req.entryIds)
    case "openEntry": return Ops.openEntry(req.entryId)
    case "autoSort": return Ops.autoSort
    case "createGroup": return Ops.createGroup(req)
    case "updateGroup": return Ops.updateGroup(req.groupId, req.patch)
    case "deleteGroup": return Ops.deleteGroup(req.groupId)
    case "reorderGroups": return Ops.reorderGroups(req.order)
    case "setFocus": return Ops.setFocus(req.groupId)
    case "setSettings": return Ops.setSettings(req.patch)
    case "getBackups": return Ops.getBackups
    case "backupNow": return Ops.backupNow
    case "restoreBackup": return Ops.restoreBackup(req.time)
    case "importState": return Ops.importState(req.data)
    default: return req satisfies never
  }
}

/** Unbekannte Nachrichten (z. B. von anderen Erweiterungsteilen) werden ignoriert. */
export const isKnownType = (raw: unknown): boolean => {
  const type = (raw as { type?: unknown } | null)?.type
  return typeof type === "string" && Object.hasOwn(Requests, type)
}

export const run = (raw: unknown) =>
  Effect.flatMap(decodeRequest(raw), (req) => handle(req) as Effect.Effect<unknown, unknown, Ops.Services>)
