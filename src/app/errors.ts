/** Fachliche Fehler – erscheinen als verständliche Meldung auf der Verwaltungsseite. */
import * as Data from "effect/Data"

export class GroupNotFound extends Data.TaggedError("GroupNotFound")<{ readonly groupId: string }> {
  override get message() { return "Bereich nicht gefunden" }
}

export class BackupNotFound extends Data.TaggedError("BackupNotFound")<{ readonly time: number }> {
  override get message() { return "Sicherung nicht gefunden" }
}

export class InvalidImport extends Data.TaggedError("InvalidImport")<{ readonly reason: string }> {
  override get message() { return this.reason }
}

export class CannotOpen extends Data.TaggedError("CannotOpen")<{ readonly url: string }> {
  override get message() { return "Diese Adresse darf von Erweiterungen nicht geöffnet werden." }
}

export class InvalidRequest extends Data.TaggedError("InvalidRequest")<{ readonly detail: string }> {
  override get message() { return `Ungültige Anfrage: ${this.detail}` }
}
