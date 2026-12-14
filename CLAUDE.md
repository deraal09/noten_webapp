# Arbeitsregeln für dieses Projekt

## Git: direkt auf `main` pushen

**Jede Änderung wird direkt auf `main` gepusht** – außer, es wird ausdrücklich ein neuer Branch oder ein „Versuch“ erwähnt.
Keine Feature-Branches und keine Pull Requests auf eigene Faust.

Push-Ablauf: `git fetch origin main`, bei Bedarf `git merge --no-edit origin/main`, dann `git push origin main` (bei Netzfehlern bis zu 4× mit Pause
wiederholen) und anschließend mit `git rev-parse HEAD origin/main` prüfen, dass beides übereinstimmt.

## Ablauf bei jeder Änderung

1. Umsetzen und dazu passende Tests schreiben bzw. anpassen.
2. `npm test` – alle Tests müssen grün sein.
3. Version erhöhen: `package.json` (`version`, `releaseDate`) und `package-lock.json` (Zeile 3 und 9). Die Lock-Datei **nie** per
   Suchen-und-Ersetzen über alle Treffer ändern (Abhängigkeiten wie `path-scurry` haben eigene Versionen).
4. Eintrag in `CHANGELOG.md` oben: `## x.y.z[+T1] - JJJJ-MM-TT`.
5. Commit mit den Trailern aus der Sitzung (`Co-Authored-By`, `Claude-Session`), dann pushen (siehe oben).
6. Auf Deutsch berichten und ehrlich sagen, womit geprüft wurde (Tests, Headless-Browser, LibreOffice-Rendering) – nichts davon ersetzt eine Prüfung auf dem Live-System.

## Hinweise

- Vorübergehender SPA-Vollzugriff für die API (Marker `TMP-SPA-API`, Version mit `+T1`): siehe `docs/ABTEILUNGSLEITUNG.md` (mit Checkliste zum Entfernen).
- API-Beschreibung: `src/api-docs.js` (→ `/api/v1/docs`) und `docs/API.md` zusammen pflegen.
