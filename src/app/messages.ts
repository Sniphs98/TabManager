/**
 * Nachrichten der Verwaltungsseite → Aktionen.
 * Jede Anfrage wird mit Schema geprüft: Fehlt ein Feld oder hat es den falschen Typ,
 * gibt es eine klare Fehlermeldung mit Pfad statt eines späteren, rätselhaften Absturzes.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { formatSchemaError, Order, SettingsPatch } from "../domain/model.js"
import { InvalidRequest } from "./errors.js"
import * as Ops from "./ops.js"

const Id = Schema.String
const Ids = Schema.Array(Schema.String)
const OptBefore = Schema.optionalKey(Schema.NullOr(Schema.String))
/** Felder eines Bereichs, alle optional (anlegen / ändern) */
const groupInputFields = {
  name: Schema.optionalKey(Schema.String),
  color: Schema.optionalKey(Schema.String),
  rules: Schema.optionalKey(Schema.Array(Schema.String)),
  openLimit: Schema.optionalKey(Schema.Number),
  openOrder: Schema.optionalKey(Order),
  rolling: Schema.optionalKey(Schema.Boolean),
  sortDir: Schema.optionalKey(Order)
}
const GroupInput = Schema.Struct(groupInputFields)

const msg = <const T extends string, const F extends Schema.Struct.Fields>(type: T, fields: F) =>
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
  createGroup: msg("createGroup", groupInputFields),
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

/** Anfrage prüfen – Fehlermeldung kurz und mit Pfad, z. B. „activate – groupId: Missing key“. */
export const decodeRequest = (raw: unknown): Result.Result<Request, InvalidRequest> => {
  const type = (raw as { type?: unknown } | null)?.type
  const schema = typeof type === "string" && Object.hasOwn(Requests, type) ? Requests[type as keyof Requests] : null
  if (!schema) return Result.fail(new InvalidRequest({ detail: `unbekannte Art „${String(type)}“` }))
  const decode = Schema.decodeUnknownResult(schema as unknown as Schema.Codec<Request, unknown>, { errors: "all" })
  return decode(raw).pipe(
    Result.mapError((e) => new InvalidRequest({ detail: `${String(type)} – ${formatSchemaError(e)}` }))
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
  Effect.flatMap(Effect.fromResult(decodeRequest(raw)), (req) => handle(req) as Effect.Effect<unknown, unknown, Ops.Services>)
