# Tab-Bereiche

Tab-Manager für **Chrome und Firefox** (Manifest V3, ein Code für beide).

![Tab-Bereiche: links die unsortierten Tabs, rechts farbige Bereiche mit Ein/Aus-Schalter](docs/screenshot.png)

## Download

Fertige Pakete liegen unter **[Releases](../../releases)**:

- **latest**: wird bei jeder Änderung auf `main` automatisch neu gebaut
- **vX.Y.Z**: ein festes Release pro Versionsnummer (entsteht, sobald `version` in `manifest.json` erhöht wird)

Jedes Release enthält zwei Dateien:

| Datei | Für |
|---|---|
| `tab-bereiche-chrome-<version>.zip` | Chrome, Edge, Brave, Vivaldi, Opera |
| `tab-bereiche-firefox-<version>.zip` | Firefox |

Selbst bauen: `node scripts/build.mjs` (braucht Node 18+ und `zip`), danach liegen beide ZIPs in `dist/`.

## Installieren

**Chrome / Edge / Brave**
1. `chrome://extensions` öffnen → oben rechts **Entwicklermodus** einschalten
2. **Entpackte Erweiterung laden** → diesen Ordner `tab-bereiche` wählen
3. Auf das Icon in der Leiste klicken (oder `Alt+Shift+T`)

**Firefox** (ab 121, Browser-Tabgruppen ab 138)
1. `about:debugging#/runtime/this-firefox` → **Temporäres Add-on laden…** → `manifest.json` wählen
   (temporär = bis zum Neustart von Firefox. Dauerhaft: über addons.mozilla.org signieren lassen,
   oder Firefox Developer Edition/Nightly mit `xpinstall.signatures.required = false`)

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

## Dateien

| Datei | Zweck |
|---|---|
| `manifest.json` | Erweiterungsbeschreibung (Chrome: `service_worker`, Firefox: `scripts`) |
| `background.js` | Logik: Speichern, Ein/Aus, Regeln, neue Tabs, Browser-Tabgruppen, Sicherungen |
| `common.js` | Farben, Regel-Abgleich, Hilfsfunktionen |
| `manager.html/.css/.js` | Die Verwaltungsseite |
