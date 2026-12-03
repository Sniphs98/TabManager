# Tab-Bereiche

Tab-Manager für **Chrome und Firefox** (Manifest V3, ein Code für beide).

![Tab-Bereiche: links die unsortierten Tabs, rechts farbige Bereiche mit Ein/Aus-Schalter](docs/screenshot.png)

## Download

Fertige Pakete liegen unter **[Releases](../../releases)**:

- **latest**: wird bei jeder Änderung auf `main` automatisch neu gebaut
- **vX.Y.Z**: ein festes Release pro Versionsnummer (entsteht, sobald `version` in `manifest.json` erhöht wird)

Jedes Release enthält:

| Datei | Für |
|---|---|
| `tab-bereiche-chrome-<version>.zip` | Chrome, Edge, Brave, Vivaldi, Opera |
| `tab-bereiche-firefox-<version>.xpi` | **Firefox, dauerhaft** – von Mozilla signiert, aktualisiert sich selbst (an den `vX.Y.Z`-Releases) |
| `tab-bereiche-firefox-<version>.zip` | Firefox, unsigniert (temporäres Laden zum Testen) |

Selbst bauen: `npm ci && npm run build` (braucht Node 20+ und `zip`), danach liegen beide ZIPs und
die entpackten Ordner `dist/chrome` bzw. `dist/firefox` in `dist/`. Siehe [Entwicklung](#entwicklung).

## Installieren

**Chrome / Edge / Brave**
1. `chrome://extensions` öffnen → oben rechts **Entwicklermodus** einschalten
2. **Entpackte Erweiterung laden** → den entpackten Ordner der Chrome-ZIP wählen
   (oder nach `npm run build` den Ordner `dist/chrome`)
3. Auf das Icon in der Leiste klicken (oder `Alt+Shift+T`)

**Firefox** (ab 121, Browser-Tabgruppen ab 138)
- **Dauerhaft (empfohlen):** Die `.xpi` vom neuesten `vX.Y.Z`-Release in Firefox öffnen (anklicken oder auf
  ein Firefox-Fenster ziehen) → **Hinzufügen**. Sie ist von Mozilla signiert und bleibt nach Neustarts.
  Neue Versionen installiert Firefox **automatisch** (oder sofort: `about:addons` → Zahnrad → *Nach Updates suchen*).
- **Nur zum Testen:** `about:debugging#/runtime/this-firefox` → **Temporäres Add-on laden…** → die Firefox-ZIP
  (verschwindet beim Neustart von Firefox).
- Wechsel vom temporären zum dauerhaften Add-on: vorher ⚙ → **Exportieren**, danach ⚙ → **Importieren**
  (das signierte Add-on hat eine andere Kennung, die gespeicherten Bereiche wandern nicht von selbst mit).

## So funktioniert's

- **Unsortiert** (links): alle offenen Tabs, die noch keinem Bereich gehören.
  **Klick** wählt einen Tab aus, **⇧-Klick** wählt alles bis dorthin, **Strg/Cmd-Klick** fügt einzelne hinzu,
  **Doppelklick** springt zum Tab.
- **Bereiche** (rechts): farbige Karten. Tabs per Drag & Drop hineinziehen oder auswählen und
  unten in der Leiste den Ziel-Bereich wählen.
- **Suche**: oben über alles, zusätzlich ein eigenes Suchfeld in jeder Karte (Esc leert es).
  „Alle“ in *Unsortiert* wählt nur die gerade gefundenen Tabs aus.
- **Schalter** am Bereich:
  - **aus** → die Tabs des Bereichs werden gespeichert und geschlossen
  - **an** → die gespeicherten Tabs werden wieder geöffnet (als Browser-Tabgruppe mit Name und Farbe)
- **Große Bereiche** (z. B. 1000 YouTube-Tabs): unter `···` → *Beim Einschalten öffnen* einstellen,
  dass nur **die neuesten** oder **die ältesten N** Tabs geöffnet werden (N frei wählbar).
  „Neueste“ = zuletzt in den Bereich gekommen. Der Rest bleibt gespeichert, mit **Weitere N öffnen**
  holst du den nächsten Schwung. Tabs mit **📌** (beim Darüberfahren am Tab) öffnen immer zusätzlich.
  Ohne Limit fragt der Schalter ab 50 Tabs nach.
- **Rollendes Fenster** (Standard: an, bei „die neuesten N“): Es bleiben immer nur N Tabs offen.
  Kommt ein neuer Tab in den Bereich, wird der älteste offene gespeichert und geschlossen –
  nie angepinnte und nie der gerade angezeigte. Ein Tab, den du von Hand aus der Karte öffnest, zählt als neu.
  Schließt du einen offenen Tab des Bereichs (oder entfernst/verschiebst ihn), **rückt der nächstneueste
  gespeicherte nach**, sodass wieder N offen sind. Beim Schließen eines ganzen Fensters rückt nichts nach.
- Ein Tab, den du in einen **ausgeschalteten** Bereich ziehst, wird gespeichert und geschlossen.
- **Neue Tabs** kommen nur in einen Bereich, wenn sie **in dessen Tabgruppe** entstehen:
  „Neuer Tab in Gruppe“, ein Link aus einem Tab der Gruppe, oder du ziehst den Tab in der Tableiste
  in die Gruppe. Ein neuer Tab in einem anderen Fenster bleibt unsortiert, ebenso ein **Link aus einem
  freien Tab**. Ziehst du einen Tab in der Tableiste **aus** der Gruppe heraus, landet er auch hier in
  *Unsortiert* (angeheftete Tabs ausgenommen, die nimmt der Browser selbst aus der Gruppe).
  Unter ⚙ lässt sich zusätzlich einschalten, dass *jeder* neue Tab im Bereich mit ★ landet
  bzw. dass Regeln auch für neue Tabs gelten.
- **Regeln** (Bereich → `···`): z. B. `youtube.com`. **Automatisch sortieren** sortiert alle passenden
  unsortierten Tabs auf einmal ein.
- Klick auf einen Tab in einem Bereich: offener Tab → hinspringen; gespeicherter Tab → öffnen.
- **Reihenfolge in einer Karte:** standardmäßig **neueste oben** (zuletzt in den Bereich gekommen).
  Der Pfeil-Knopf im Kartenkopf schaltet auf **älteste oben** um, die Einstellung gilt pro Bereich.
- Bereiche umsortieren: am Titel ziehen.

## Datensicherheit

- Alles liegt lokal in `storage.local` (auf der Festplatte) und wird **bei jeder Änderung sofort**
  geschrieben, auch die Adressen offener Tabs eines Bereichs, sobald sie sich ändern.
- Nach einem Absturz oder Neustart werden die Tabs anhand ihrer Adresse wieder zugeordnet.
  Was nicht mehr offen ist, bleibt als „gespeichert“ im Bereich.
- Zusätzlich gibt es **Sicherungskopien**: alle 10 Minuten, bei jedem Start sowie vor dem Löschen, dem Import
  und dem Wiederherstellen. Die letzten 30 bleiben erhalten und lassen sich unter ⚙ wiederherstellen.
  Auch Tabs, die damals unsortiert waren, sind darin enthalten.
- ⚙ → **Exportieren / Importieren** als JSON-Datei.

## Entwicklung

Die Hintergrund-Logik ist in **TypeScript mit [Effect 4](https://effect.website)** geschrieben und wird mit
esbuild gebündelt. Die Verwaltungsseite (`manager.*`) ist schlichtes HTML/CSS/JavaScript.

> **Wichtig für kleine Bündel:** Effect immer aus den Einzelmodulen importieren
> (`import * as Effect from "effect/Effect"`), **nicht** aus `"effect"`. Über das Sammelmodul
> landen ungenutzte Teile im Bündel (gemessen: Schema allein 319 KB statt 76 KB).

```bash
npm ci                 # Abhängigkeiten
npm run typecheck      # TypeScript prüfen
npm test               # Unit-Tests (Effect + Fake-Browser, < 1 s)
npm run build          # dist/chrome, dist/firefox + ZIPs
npm run test:e2e       # echte Browser-Tests mit Playwright/Chromium (vorher bauen)
npm run test:e2e -- --ui   # zusätzlich Oberflächen-Test mit echter Tastatur/Maus (xvfb-run, xdotool)
```

### Aufbau

| Ort | Inhalt |
|---|---|
| `src/background.ts` | Verdrahtung mit dem echten Browser: Listener → Effect-Logik |
| `src/app/` | Aktionen der Verwaltungsseite (`ops.ts`), Reaktionen auf Browser-Ereignisse (`events.ts`), Bausteine (`tabs.ts`), Nachrichten mit Schema-Prüfung (`messages.ts`), Zusammenbau (`main.ts`) |
| `src/domain/` | Datenmodell mit `effect/Schema` (`model.ts`) und reine Logik ohne Browser (`logic.ts`) |
| `src/services/` | `Browser` (echte Browser-API als Service mit typisierten Fehlern), `Store` (Speicher), `Lock` (alle Änderungen nacheinander) |
| `src/shared/` | Farben und Regeln – auch von der Verwaltungsseite genutzt (`src/common.ts` → globales `TB`) |
| `src/testing/` | `FakeBrowser` (Browser im Speicher, löst dieselben Ereignisse aus wie ein echter) und Test-Harness |
| `tests/unit/` | Unit- und Ablauf-Tests gegen den Fake-Browser, inkl. Regressionstests früherer Fehler |
| `tests/e2e/` | Playwright-Tests mit der gebauten Erweiterung in Chromium |

### Firefox-Signatur einrichten (einmalig)

Die GitHub Action lässt jede neue Version bei addons.mozilla.org **„selbst verteilt“ (unlisted)** signieren –
sie erscheint dadurch nicht öffentlich im Store – und hängt die `.xpi` sowie `updates.json` (für die
automatischen Updates) an das Release `vX.Y.Z`. Dafür braucht sie API-Schlüssel:

1. Bei [addons.mozilla.org](https://addons.mozilla.org) anmelden (kostenloser Firefox-Account) und unter
   **[Entwickler-Hub → API-Schlüssel](https://addons.mozilla.org/developers/addon/api/key/)** Schlüssel erzeugen.
2. Im GitHub-Repository unter **Settings → Secrets and variables → Actions** zwei Secrets anlegen:
   - `AMO_JWT_ISSUER` = „JWT-Aussteller“ (sieht aus wie `user:12345:678`)
   - `AMO_JWT_SECRET` = „JWT-Geheimnis“
3. Fertig. Fehlt einem bestehenden Release noch die `.xpi`, unter **Actions → Erweiterung bauen →
   Run workflow** (Branch `main`) nachholen.

Ohne die Secrets läuft alles wie bisher, die Signatur wird nur übersprungen (Hinweis im Action-Log).
Mozilla signiert jede Versionsnummer nur **einmal** – für eine neue `.xpi` also `version` in `manifest.json` erhöhen.

### Fehlersuche

- **Typisierte Fehler** statt stiller `catch`-Blöcke: Fehlschläge werden mit Namen der Operation protokolliert
  (DevTools des Service Workers: `chrome://extensions` → Tab-Bereiche → „Service Worker“).
- **Source-Maps** liegen im Paket: Fehlermeldungen zeigen TypeScript-Dateien und -Zeilen.
- **Anfragen der Verwaltungsseite** werden geprüft, z. B. „Ungültige Anfrage: activate – groupId: is missing“.
- **Kaputte gespeicherte Daten** werden nie stillschweigend überschrieben, sondern unter `corruptState` gesichert.
- In der Service-Worker-Konsole steht `__tabBereiche` zur Verfügung:
  `await __tabBereiche.state()`, `await __tabBereiche.request({ type: "getBackups" })`,
  `await __tabBereiche.forget()` (Einschlafen nachstellen).
