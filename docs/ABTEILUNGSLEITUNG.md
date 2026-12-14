# Merkdatei: Funktion „Abteilungsleitung“ (SPA)

> Stand: 14.12.2026 · Status: **Quick-Lösung T1 aktiv, echte Funktion noch offen**
> Diese Datei ist der Ausgangspunkt, um die Funktion später sauber auszuarbeiten und die Quick-Lösung zurückzubauen.

## 1. Ausgangslage

Eine Abteilungsleitung soll die Noten **aller SPA-Klassen** auslesen, eintragen und verändern können – **über die Zuordnungen der
einzelnen Lehrkräfte hinweg**. Das gibt es in der App bisher nicht: Zugriff auf Fächer gibt es nur über die Zuordnung zu einem Fach
(`fach_zuweisungen`), über die Klassenleitung (nur Sync-Stand, keine Live-Noten) oder als Admin (alles, aber ohne API-Zugang).

Weil der Bedarf sofort besteht, gibt es eine **vorübergehende Quick-Lösung (Code T1)**, die später durch eine echte Funktion ersetzt werden soll.

## 2. Quick-Lösung T1 („TMP-SPA-API“)

**Was sie tut:** Ein API-Schlüssel (`/api/v1`, Schulkonto/LDAP) kann vom **Admin** unter *Admin → API-Zugänge* für 1–90 Tage (Vorgabe 14)
mit „T1 SPA-Vollzugriff“ freigeschaltet werden. Der Schlüssel darf dann:

* **lesen:** alle SPA-Klassen (`GET /klassen`, `/klassen/{id}/schueler`, Fächer, Lernfelder, Komponenten, Noten, Teilnehmer, Statistik …),
* **schreiben** (nur wenn der Schlüssel die Berechtigung „schreiben“ hat): Klausuren, Unterrichtsleistungen, Termine/Datumsnoten, Ergebnisse,
  Endnoten usw. in allen SPA-Fächern – unabhängig davon, welche Lehrkraft dem Fach zugeordnet ist.

**Freischaltung – drei Wege (alle befristet, alle wirken auf bestehende Schlüssel, der Schlüsselinhaber braucht KEIN Admin-Konto):**

1. *Admin → API-Zugänge → „Pro Konto“*: gilt für **alle** Schlüssel des Kontos, auch bereits bestehende (empfohlen – kein neuer Schlüssel nötig).
2. *Admin → API-Zugänge → Tabelle „Alle Schlüssel“*: nur für einen einzelnen Schlüssel.
3. **Ohne Admin-Oberfläche** (nur Server-Zugriff, z. B. Plesk → Node.js → Umgebungsvariablen): `TMP_SPA_API_USERS="benutzername1,benutzername2"` (Groß-/Kleinschreibung egal) und `TMP_SPA_API_BIS="2027-01-31"`. Das Datum ist Pflicht; ohne gültiges, noch nicht erreichtes Datum bleibt die Variable wirkungslos. Nach dem Setzen die App neu starten.

Wichtig: Der **Admin-Status des Kontos spielt keine Rolle** (`admin: false` bleibt) – freigeschaltet wird das Konto/der Schlüssel, nicht eine Rolle. `GET /me` zeigt bei aktiver Freischaltung `temporaer: { code: "T1", spa_vollzugriff: true }`; fehlt das, ist (noch) nichts freigeschaltet. Das Konto wird über den **Benutzernamen** (`GET /me → nutzer.benutzername`) angesprochen.

**Zusätzlich in SPA-Klassen (T1, seit 1.25.0):** Fächer anlegen und Lehrkräfte zuordnen (`POST /klassen/{id}/faecher`, `POST /faecher/{id}/lehrkraefte`), SPA-Fächer aus der Vorlage anlegen (`POST /klassen/{id}/spa-faecher`), die **Laufzeit** der Klasse ändern (`PUT /klassen/{id}/laufzeit`). **Aufräumen (seit 1.28.0):** In SPA-Klassen darf T1 außerdem Fächer, Personen, Klausuren, Zusatzleistungen, Termine und Teilnehmer löschen, Personen versetzen, Fächer verschieben und Klassen zusammenlegen/endgültig löschen (Rechte wie Klassenleitung); Noten anderer Lehrkräfte werden dabei nur nach `bestaetigt=true` mitgelöscht (`darfFremdeNotenLoeschen` in `src/routes/api-v1.js`, Marker `TMP-SPA-API`). Notenschlüssel von/auf SPA und der SPA-Bildungsgang bleiben dem Admin vorbehalten. Die SPA-Eingaben selbst gibt es als `GET /faecher/{id}/spa` und `PUT /faecher/{id}/spa/eingaben` (für alle mit Fachzugriff, nicht nur T1).

**Was sie bewusst NICHT tut:** Klassen löschen, Teilnehmerlisten, Klassenleitung ändern, Papierkorb, Kurse,
normale (IHK/BG-)Klassen, die Web-Oberfläche (Sitzungen sind nie betroffen). Nur Fach-gebundene Rechte (`userHatFachZgriff`,
`erlaubteHalbjahreImFach`) und das Lesen der Schülerliste sind erweitert.

**Schutzmaßnahmen:** nur der Admin kann es setzen · immer befristet (max. 90 Tage, danach automatisch aus) · pro Schlüssel (nicht pro Konto) ·
jede Anfrage mit dem Vollzugriff steht als Warnung im Server-Log (`TMP-SPA-API: Anfrage mit SPA-Vollzugriff`, mit Schlüssel-ID, URL, Methode) ·
Änderung der Freischaltung ebenfalls im Log · `GET /me` zeigt `temporaer: { code: "T1", spa_vollzugriff: true }`.

**Sichtbar in der Version (codiert):** Fußzeile `v1.20.0+T1 (…)` – kommt aus `package.json → tempCodes: ["T1"]`. Der Code wird beim Rückbau
aus `tempCodes` entfernt; weitere vorübergehende Funktionen bekommen T2, T3 … (hier eintragen).

| Code | Funktion | Marker im Code | Entfernen, wenn |
|------|----------|----------------|-----------------|
| T1 | SPA-Vollzugriff über die API (Abteilungsleitung) | `TMP-SPA-API` | echte Abteilungsleitung-Funktion produktiv ist |

### Stellen im Code (Suche nach `TMP-SPA-API`)

* `src/auth.js` – `gehoertZuSpaKlasse()`, Zeile in `userHatFachZgriff()` und `erlaubteHalbjahreImFach()` (`user.spaVollzugriff`)
* `src/api-keys.js` – Block „TMP-SPA-API“ (`spaVollzugriffAktiv`, `setzeSpaVollzugriff`, `spaVollzugriffKontoQuelle`, `setzeSpaVollzugriffKonto`, `ladeSpaKonten`, `TMP_SPA_API_MAX_TAGE`), Feld `spa_vollzugriff` in `pruefeSchluessel`, Spalte in `ladeAlleSchluessel`
* `src/routes/api-v1.js` – preHandler (setzt `spaVollzugriff`, Log), `GET /me` (`temporaer`), `GET /klassen`, `GET /klassen/:id/schueler`, `darfFaecherVerwalten` (Fächer/Lehrkräfte/SPA-Vorlage/Laufzeit)
* `src/routes/admin-api.js` + `views/admin/api.ejs` – Schalter pro Schlüssel
* `src/db.js` – Spalte `api_keys.spa_vollzugriff_bis`, Tabelle `api_spa_konten`
* `app.js` + `views/partials/layout.ejs` – Anzeige von `tempCodes` in der Fußzeile
* `package.json` – `tempCodes`
* `test/tmp-spa-api.test.js` – Tests (mit entfernen)

### Rückbau-Checkliste

1. Echte Funktion fertig und eingesetzt, Abteilungsleitung arbeitet damit.
2. Alle T1-Freischaltungen im Admin ausschalten (oder abwarten: laufen von selbst ab).
3. Umgebungsvariablen `TMP_SPA_API_USERS`/`TMP_SPA_API_BIS` auf dem Server entfernen. `grep -rn TMP-SPA-API` → alle Stellen oben entfernen, Test-Datei löschen, `tempCodes` leeren, Spalte `spa_vollzugriff_bis` kann bleiben (ungenutzt) oder per Migration entfernt werden.
4. CHANGELOG-Eintrag, diese Datei auf „erledigt“ setzen.

## 3. Die echte Funktion – zu klären

Offene Fragen (bitte hier beantworten, dann umsetzen):

1. **Rolle statt Schlüssel-Flag:** Eigene Rolle/Zuordnung „Abteilungsleitung“ am Konto (Admin vergibt) – oder pro Abteilung/Bildungsgang (z. B. nur *SPA regulär*, nur *PiA*, später auch BG/IHK-Abteilungen)? Gibt es mehrere Abteilungen und mehrere Leitungen je Abteilung?
2. **Geltungsbereich:** Alle Klassen einer Abteilung automatisch (auch neue Schuljahre)? Nur laufende Schuljahre oder auch vergangene (Endnoten-Import)?
3. **Rechte im Detail:** Nur Noten lesen/ändern – oder auch Klassen/Fächer anlegen, Lehrkräfte zuordnen, Teilnehmerlisten, Notenkonferenz, Zeugnisse, Fehlzeiten, Sperren/Entsperren, Notenschlüssel? Soll die Abteilungsleitung wie Klassenleitung für alle Klassen der Abteilung auftreten?
4. **Oberfläche:** Reicht die API, oder braucht die Abteilungsleitung eine Übersicht in der App (alle Klassen/Fächer der Abteilung, Noten, Export)? Auch Zugriff über die Web-Oberfläche?
5. **Transparenz/Nachvollziehbarkeit:** Sollen Lehrkräfte sehen, dass und wann die Abteilungsleitung Noten geändert hat (Hinweis, Änderungsprotokoll, „zuletzt geändert von“)? Pflicht aus Datenschutzsicht (Verzeichnis, Impressum/Datenschutzseite anpassen, Protokollierung)?
6. **Konflikte:** Was gilt, wenn Lehrkraft und Abteilungsleitung gleichzeitig ändern (letzte Eingabe gewinnt wie bisher, oder Hinweis)? Sperren nach der Notenkonferenz: darf die Abteilungsleitung sie überschreiben?
7. **Synchronisation:** Soll die Abteilungsleitung wie eine Fachlehrkraft synchronisieren/auto-sync nutzen (Zuordnung zu Fächern) oder bewusst nicht?
8. **API:** Eigener Schlüssel-Typ „Abteilung“ mit Berechtigung lesen/schreiben und Gültigkeit? Rate-Limit? Nur LDAP-Konten (wie bisher)?
9. **Übergang:** Wie lange darf T1 laufen? Wer kontrolliert, dass die Freischaltungen wieder ausgeschaltet werden (Erinnerung im Admin-Bereich)?

## 4. Entwurf für später (Vorschlag, noch nicht beschlossen)

* Tabelle `abteilungsleitung (user_id, abteilung, …)`; Rechte-Helfer in `src/auth.js` (`userIstAbteilungsleitung`), analog zu `userIstKlassenlehrer`, und dort statt `user.spaVollzugriff` auswerten.
* Abteilung zunächst = Notenschlüssel/Bildungsgang (SPA); später frei definierbar.
* Änderungsprotokoll für Noteneingaben durch Abteilungsleitung; Hinweis bei den betroffenen Lehrkräften.
* Admin-Seite „Abteilungsleitung“ zum Zuweisen, in der Hilfe beschrieben, eigener Abschnitt in der Datenschutzerklärung.
