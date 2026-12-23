# API für KI-Agenten (`/api/v1`)

Mit der API lesen, werten und tragen ein KI-Agent oder ein Programm Noten ein -- im Namen einer Lehrkraft und mit deren Rechten.
Die ausführliche, immer aktuelle Beschreibung steht in der laufenden App: **`/api/v1/docs`** (Seite) und **`/api/v1/openapi.json`**
(OpenAPI 3, z. B. für Tool-/Function-Calling). Quelle der Beschreibung ist `src/api-docs.js`, der Code `src/routes/api-v1.js`.

## API-Schlüssel

* Jede Lehrkraft mit **Schulkonto (LDAP)** legt ihre Schlüssel selbst an: Menü **🤖 API-Zugang** (`/konto/api`). Lokale Konten
  (auch der Admin) haben keinen API-Zugang; ein Schlüssel eines Kontos, das kein Schulkonto (mehr) ist, wird mit `403 nur_ldap` abgelehnt.
* Format `nk_…`. Der Klartext wird **nur einmal** angezeigt; in der Datenbank steht nur der SHA-256-Hash (Tabelle `api_keys`).
* Berechtigung je Schlüssel: **lesen** (Abfragen und Berechnungen) oder **schreiben** (zusätzlich Noten eintragen).
* Gültigkeit: 30 Tage, 90 Tage, 6 Monate oder 1 Jahr (höchstens ein Jahr); Widerruf wirkt sofort. Die Gültigkeit verlängert man **nur in der App** (Seite „API-Zugang“, Knopf „↻ Verlängern“: auf die eingestellte Dauer ab heute) – **nicht über die API**; ohne Besuch in der App läuft ein Schlüssel also irgendwann ab. Höchstens 20 aktive Schlüssel je Person.
  Früher unbegrenzte Schlüssel laufen ein Jahr nach dem Update auf 0.131.0 ab.
* Admin (`/admin/api`): sieht alle Schlüssel, kann sie **deaktivieren** (`401`, wieder aktivierbar) oder **löschen** und die API
  insgesamt **abschalten** (Vorgabe: an) -- dann antwortet jeder Aufruf mit `503 api_deaktiviert`; die Dokumentation bleibt erreichbar.
  „Alle laufenden Anmeldungen von LDAP-Konten beenden“ (LDAP-Einstellungen) widerruft auch alle Schlüssel der LDAP-Konten.
* Ein Schlüssel handelt als seine Besitzerin/sein Besitzer: dieselben Rechte und Prüfungen wie in der Oberfläche (nur eigene Klassen/Fächer
  und Halbjahre, nur Teilnehmende des Fachs, keine Eingabe bei Notenkonferenz-Sperre).

```bash
curl -H "Authorization: Bearer nk_DEIN_SCHLUESSEL" https://<server>/api/v1/me
```

## Endpunkte (Kurzfassung)

| Methode | Pfad | Schlüssel | Zweck |
|---|---|---|---|
| GET | `/me` | lesen | Konto und Berechtigung des Schlüssels |
| GET | `/klassen` | lesen | meine Klassen, Fächer (IDs), Kurse |
| GET | `/klassen/{id}/schueler` | lesen | Schüler:innen mit IDs |
| GET | `/faecher/{id}?halbjahr=` | lesen | Klausuren, Zusatzleistungen, Termine mit IDs |
| GET | `/faecher/{id}/noten?halbjahr=` | lesen | Noten aller Personen |
| GET | `/faecher/{id}/statistik?halbjahr=` | lesen | Durchschnitt, Verteilung, nicht bestanden |
| GET | `/notenschluessel` | lesen | Notenschlüssel IHK, BG, SPA |
| POST | `/berechnen/klausur` | lesen | Note aus Punkten berechnen (speichert nichts) |
| POST | `/klassen` | schreiben | Klasse anlegen (IHK/BG/SPA, Laufzeit; wiederholbar) |
| PUT | `/klassen/{id}/laufzeit` | schreiben | Laufzeit (Einschulung, Dauer) nachträglich ändern |
| POST | `/klassen/{id}/schueler` | schreiben | Schüler:innen anlegen (Doppelte werden übersprungen) |
| POST | `/klassen/{id}/faecher` | schreiben | Fach anlegen (Halbjahre wählbar; wiederholbar; mit `lehrkraefte` auch für andere) |
| GET | `/papierkorb` | lesen | meine gelöschten Klassen mit Frist, `sofort_loeschbar` und `blockiert_durch_faecher` |
| DELETE | `/klassen/{id}` | schreiben | Klasse in den Papierkorb legen (wiederherstellbar); mit `?endgueltig=true` sofort endgültig löschen |
| POST | `/papierkorb/{id}/wiederherstellen` | schreiben | Klasse aus dem Papierkorb holen |
| DELETE | `/papierkorb/{id}` | schreiben | Klasse sofort endgültig löschen (nur wenn niemand sonst sie nutzt und keine fremden Noten enthält) |
| POST | `/kurse` | schreiben | Kurs anlegen (Standard BG; wiederholbar) |
| PUT | `/klassen/{id}/name` | schreiben | Klasse umbenennen (jede Lehrkraft der Klasse; gilt für alle) |
| PUT | `/faecher/{id}/name` | schreiben | Fach, Unterfach oder Kurs umbenennen (Kurs: jede Lehrkraft des Kurses; Fach: Klassenleitung) |
| PUT | `/schueler/{id}/name` | schreiben | Schüler:in umbenennen (Schreibfehler; jede Lehrkraft der Klasse; gilt für alle) |
| GET | `/faecher/{id}/teilnehmer` | lesen | Teilnehmerliste mit IDs |
| POST | `/faecher/{id}/teilnehmer` | schreiben | Personen aufnehmen (Nachname, Vorname, Klasse; wie CSV-Import) |
| POST | `/faecher/{id}/klausuren` | schreiben | Klausur anlegen |
| PUT | `/klausuren/{id}/ergebnisse` | schreiben | Klausurpunkte (mehrere Personen) |
| POST | `/faecher/{id}/unterrichtsleistungen` | schreiben | Zusatzleistung anlegen |
| PUT | `/unterrichtsleistungen/{id}/ergebnisse` | schreiben | Punkte der Zusatzleistung |
| POST | `/faecher/{id}/termine` | schreiben | Termin der Datumstabelle anlegen |
| PUT | `/termine/{id}/noten` | schreiben | Noten je Termin (auch `"n.a."`, `"e"`, `"ne"`) |
| PUT | `/faecher/{id}/endnoten` | schreiben | Endnoten / `"ntg"` |
| POST | `/faecher/{id}/sync` | schreiben | mit der Klassenleitung synchronisieren (in der App: „An Klassenleitung übertragen“) |
| PUT | `/faecher/{id}/auto-sync` | schreiben | automatischen Sync ein-/ausschalten |
| PUT | `/faecher/{id}/gewichtung` | schreiben | Gewichtung Unterrichtsleistung / schriftliche Leistung einstellen |
| POST | `/klassen/{id}/spa-faecher` | schreiben | SPA-Fächer (Lernfelder …) aus der Vorlage anlegen, mit Lehrkraft-Zuordnung |
| GET | `/faecher/{id}/spa` | lesen | SPA-Eingaben eines Lernfelds/Fachs lesen |
| PUT | `/faecher/{id}/spa/eingaben` | schreiben | SPA-Eingaben eintragen (Direkt-, Prüfungswert, n/a, Komponenten) |
| POST | `/faecher/{id}/spa/schema-standard` | schreiben | gespeichertes Schema eines SPA-Fachs verwerfen: wieder Standard des Bildungsgangs (regulär/PiA) |
| GET | `/faecher/{id}/spa/kurse` | lesen | Kurse ansehen, die ein SPA-Fach speisen |
| PUT | `/faecher/{id}/spa/kurse` | schreiben | Kurse (Notenschlüssel SPA) mit einem SPA-Fach verknüpfen: Kursnote ins Zeugnis spiegeln |
| DELETE | `/faecher/{id}/lehrkraefte/{lehrkraft}` | schreiben | Lehrkraft aus einem Fach austragen (`/lehrkraefte/entfernen` für mehrere) |
| DELETE | `/faecher/{id}` | schreiben | Fach/Kurs löschen (samt Unterfächern und Noten) |
| DELETE | `/klausuren/{id}` | schreiben | Klausur löschen |
| DELETE | `/unterrichtsleistungen/{id}` | schreiben | Zusatzleistung löschen |
| DELETE | `/termine/{id}` | schreiben | Termin löschen |
| DELETE | `/faecher/{id}/teilnehmer/{schueler}` | schreiben | Teilnehmer/in aus einem Fach nehmen (`/teilnehmer/entfernen` für mehrere) |
| DELETE | `/schueler/{id}` | schreiben | Person aus der Klasse löschen: nach „Ohne Klasse“; 30 Tage, nachdem alle Lehrkräfte sie aus ihren Fächern entfernt haben (`wartet_auf`), endgültig weg (`?endgueltig=true` sofort, bei fremden Noten nur Admin/T1 mit `bestaetigt=true`) |
| POST | `/schueler/{id}/versetzen` | schreiben | Person in eine andere Klasse versetzen (alle Noten bleiben); nach `"ohne-klasse"` mit `wartet_auf` wie beim Löschen |
| POST | `/schueler/{id}/abgang` | schreiben | Abgang eintragen (`/reaktivieren` macht ihn rückgängig) |
| PUT | `/klassen/{id}/notenschluessel` | schreiben | Notenschlüssel der Klasse ändern (IHK/BG; SPA nur Admin) |
| PUT | `/klassen/{id}/spa-bildungsgang` | schreiben | SPA-Bildungsgang wechseln: regulär / PiA (nur Admin) |
| POST | `/klassen/{id}/zusammenlegen` | schreiben | Klasse in eine andere eingliedern |
| POST | `/faecher/{id}/unterfaecher` | schreiben | Unterfach anlegen |
| POST | `/faecher/{id}/verschieben` | schreiben | Fach samt Unterfächern in eine andere Klasse verschieben |
| GET | `/faecher/{id}/lehrkraefte` | lesen | Lehrkräfte eines Fachs ansehen |
| POST | `/faecher/{id}/lehrkraefte` | schreiben | Lehrkräfte einem Fach zuordnen (für andere) |

## Verhalten für Agenten

* **Alles oder nichts:** Ist bei einem Aufruf mit mehreren Personen ein Eintrag ungültig, wird nichts gespeichert (`422`, Liste unter `details`).
* **Probelauf:** `?dry_run=true` prüft und zeigt die berechneten Noten, ohne zu speichern -- vor dem Eintragen immer nutzen.
* **Idempotent:** Wiederholen schadet nicht. **Aufräumen (Löschen, Verschieben):** Klassen gehen mit `DELETE /klassen/{id}` zunächst in den Papierkorb (wiederherstellbar), `?endgueltig=true` löscht sofort; Fächer, Klausuren, Zusatzleistungen, Termine, Teilnehmer und Personen löschen die `DELETE`-Endpunkte oben (unwiderruflich -- erst mit `dry_run=true` prüfen). Es gelten dieselben Rechte wie in der App; Noten anderer Lehrkräfte schützt die API (`403 fremde_noten`), nur Admin und T1-Schlüssel (nur SPA-Klassen) dürfen sie nach `bestaetigt=true` mitlöschen. `DELETE /papierkorb/{id}` löscht eine Papierkorb-Klasse sofort endgültig – aber nur, wenn keine weitere Lehrkraft mehr mit der Klasse verbunden ist (`409 noch_verbunden` sonst) und kein Fach Noten enthält, dem keine Lehrkraft (mehr) zugeordnet ist (`409 fremde_noten`, `details.faecher`; solche Klassen löscht nur der Admin in der App, auch der automatische Ablauf der Frist überspringt sie). Sonst lässt sich nichts löschen (leeren geht mit `null`).
* **Lernfelder, Komponenten, Unterfächer:** Ein Fach, das zu einem Lernfeld (SPA) bzw. zu einem übergeordneten Fach gehört, steht mit `art` und `uebergeordnet` in
  `GET /klassen` und `GET /faecher/{id}`. Eingetragen wird **im Unterfach bzw. in der Komponente selbst** (eigene ID, dort wo die Lehrkraft zugeordnet ist); das
  Lernfeld bzw. Fach mit Unterfächern lässt sich lesen (auch von Lehrkräften, die nur einem Unterfach zugeordnet sind), aber nicht beschreiben (`409`, `details`
  nennt die Unterfach-IDs). In SPA-Fächern kommen `leistungspunkte` und `tendenz` dazu; Endnoten sind dort Gesamtpunkte 0–15.
* **Personen anlegen:** Die Teilnehmerliste eines Fachs oder Kurses füllt `POST /faecher/{id}/teilnehmer` (Nachname, Vorname, Klasse je Person; legt
  fehlende Personen und Klassen an, überspringt Doppelte). Eine **Klasse** legt `POST /klassen` an (leer, bei SPA mit der Fächervorgabe); die Schüler:innen einer Klasse legt `POST /klassen/{id}/schueler` an (Nachname, Vorname je Person; Doppelte werden übersprungen), Fächer einer Klasse `POST /klassen/{id}/faecher`.
* **Grenzen:** 120 Anfragen pro Minute und Schlüssel, 500 Einträge je Aufruf, 40 Aufgaben je Klausur.
* **Datenschutz:** Namen und Noten verlassen das System. Der Einsatz eines externen KI-Dienstes muss datenschutzrechtlich zulässig sein.
* Fehlerformat: `{ "error": "code", "message": "…", "details": [ … ] }`.

## Synchronisation mit der Klassenleitung

Die Klassenleitung sieht in ihrer Übersicht den zuletzt **synchronisierten** Stand eines Fachs (sie kann ihn auch selbst abrufen und Endnoten eintragen). Über die API geht beides wie in der App:

* `PUT /faecher/{id}/auto-sync` mit `{"aktiv": true}` schaltet den Haken „automatisch übertragen“ ein (je Lehrkraft und Fach). Danach löst **jede
  Eintragung über die API** den Sync von selbst aus; beim Einschalten wird sofort einmal synchronisiert.
* `POST /faecher/{id}/sync` synchronisiert auf Knopfdruck (z. B. am Ende einer Eintragung ohne Auto-Sync).
* `GET /faecher/{id}` zeigt unter `sync`, ob der Auto-Sync an ist und wann zuletzt (und von wem) synchronisiert wurde.

## SPA: Lernfelder anlegen und Eingaben schreiben

SPA-Fächer (Lernfelder, Komponenten, Fächer des Bildungsgangs) haben ein eigenes Bewertungsmodell. Ein Fach, das `POST /klassen/{id}/faecher` anlegt, ist ein **normales** Fach ohne SPA-Bewertung. Die SPA-Fächer entstehen aus der Vorlage:

```bash
# 1. SPA-Fächer der Klasse anlegen (wiederholbar), Lehrkräfte gleich zuordnen
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"zuordnung": {"LF3": ["mmuster"], "LF3/*": ["anna"], "LF2/paedagogik": ["ben"]}}' "$BASE/api/v1/klassen/84/spa-faecher"
# 2. Eingaben lesen und schreiben (Punkte 0–15)
curl -H "Authorization: Bearer $KEY" "$BASE/api/v1/faecher/220/spa?halbjahr=3"
curl -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"halbjahr": 3, "schueler": [{"schueler_id": 301, "direktwert": 11}, {"schueler_id": 302, "komponenten": {"paedagogik": 13}}]}' \
  "$BASE/api/v1/faecher/220/spa/eingaben"
```

Schlüssel in `zuordnung`: `LF3` (das Fach), `LF3/<komponente>` (eine Komponente/ein Unterfach, deren Lehrkräfte Klausuren und Zusatzleistungen eintragen) oder `LF3/*` (alle Komponenten). Bei bestehenden Fächern ordnet `POST /faecher/{id}/lehrkraefte` mit `"mit_unterfaechern": true` die Lehrkräfte dem Fach **und** all seinen Komponenten zu.

Auf einem Lernfeld selbst lässt sich nicht über `PUT /faecher/{id}/endnoten` schreiben (409) – dafür ist `spa/eingaben` da; Klausuren und Zusatzleistungen der Komponenten tragen weiter die Komponenten-Unterfächer.

## SPA-Kurse (WPK, Englisch …) und Zeugnis

Wahlpflichtkurse (WPK) und Englisch-Kurse, in denen die Schüler:innen einer SPA-Klasse **je Person** unterschiedlich zugeordnet sind, werden als **Kurse mit Notenschlüssel SPA** geführt:

```bash
# Kurs anlegen und die Personen aufnehmen
curl -X POST ... -d '{"name": "WPK Tierpädagogik", "schuljahr": "2025/26", "notenschluessel": "SPA"}' "$BASE/api/v1/kurse"
curl -X POST ... -d '{"teilnehmer": [{"nachname": "Adler", "vorname": "Anna", "klasse": "SPA25b"}]}' "$BASE/api/v1/faecher/301/teilnehmer"
# Die Kurse mit dem WPK-Fach der Klasse verknüpfen
curl -X PUT ... -d '{"kurse": [301, 302, 303, 304]}' "$BASE/api/v1/faecher/225/spa/kurse"
```

Wer im Kurs und im SPA-Fach steht, dessen Kursnote gilt im SPA-Fach (und damit in Endnotentabelle und Zeugnis) – live, ohne Kopie. Vorrang: von Hand eingetragener Wert (`spa/eingaben`), dann eigene Klausuren/Unterrichtsleistung des SPA-Fachs, dann der Kurs. Direkt im Kurs eingetragene Endnoten haben Vorrang vor den berechneten Noten des Kurses; bei Kursen mit Notenschlüssel SPA sind sie – wie die Endnoten in SPA-Klassen – **Punkte 0–15** (8 = 8 Punkte, nicht Note 8). Mit `GET /faecher/{id}/spa` sieht man die Kurse (`quellkurse`) und die Werte; je Person steht dort außerdem `kurs` (`id`, `name`, `wert`, `einheit` = „Note“ oder „Punkte“, `punkte` 0–15 oder `null`) – der Kursname (z. B. „U3“) und die Note der Person. In der Web-Oberfläche erscheint das als Spalte „Kurs (Note)“ in der Fachseite und als Kleinschrift unter dem Wert in der Zeugnisübersicht.

## Lehrkräfte wieder austragen

`DELETE /faecher/{id}/lehrkraefte/{lehrkraft}` (Benutzername oder ID; `?mit_unterfaechern=true` für die Komponenten) bzw. `POST /faecher/{id}/lehrkraefte/entfernen` mit `{"lehrkraefte": [...]}` trägt Lehrkräfte aus einem Fach aus. Die Noten bleiben beim Fach.

## Fächer für andere Lehrkräfte anlegen

Die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) und der Admin können Fächer **für andere Lehrkräfte** anlegen:

```bash
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"name": "Mathematik", "lehrkraefte": ["mmuster", 7]}' "$BASE/api/v1/klassen/12/faecher"
```

* `lehrkraefte`: Benutzernamen oder Benutzer-IDs aktiver Konten. Mit `lehrkraefte` ist die anlegende Lehrkraft **nicht** automatisch eingetragen – dafür `"mich_eintragen": true`.
* Gibt es das Fach schon, werden die genannten Lehrkräfte trotzdem noch zugeordnet (wiederholbar).
* Bestehenden Fächern ordnet `POST /faecher/{id}/lehrkraefte` weitere Lehrkräfte zu; `GET /faecher/{id}/lehrkraefte` listet sie.

## Gewichtung Unterrichtsleistung / schriftliche Leistung

`PUT /faecher/{id}/gewichtung` stellt wie „⚖ Gewichtung“ in der App ein, wie viel Prozent der Gesamtnote aus der Unterrichtsleistung bzw. der
schriftlichen Leistung kommen (gilt für alle Halbjahre des Fachs oder Kurses):

```bash
curl -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"unterrichtsleistung_prozent": 65}' "$BASE/api/v1/faecher/41/gewichtung"
```

* Genau eine Angabe: `unterrichtsleistung_prozent`, `schriftlich_prozent` (je 0–100) oder `"standard": true` (Vorgabe des Schuljahres).
* `"fuer_alle_faecher": true` übernimmt den Wert in den anderen eigenen Fächern der Klasse (nicht bei Kursen).
* Nur die Gesamtnote ändert sich. Gewichtungen innerhalb der Bereiche bleiben; die Klausur-Gewichtungen werden im gleichen Verhältnis auf den neuen schriftlichen
  Anteil umgerechnet (mehrere Klausuren teilen sich diesen Anteil, eine einzelne zählt 100 % davon).
* Den aktuellen Anteil liefert `GET /faecher/{id}/noten` (`anteil_unterrichtsleistung_prozent`, `anteil_schriftlich_prozent`).

## Beispiel: Klausurpunkte eintragen

```bash
# 1. IDs holen
curl -H "Authorization: Bearer $KEY" "$BASE/api/v1/klassen"
curl -H "Authorization: Bearer $KEY" "$BASE/api/v1/faecher/41?halbjahr=5"

# 2. Probelauf
curl -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"ergebnisse":[{"schueler_id":301,"punkte":[12,11,6]},{"schueler_id":302,"punkte":[9,null,null]}]}' \
  "$BASE/api/v1/klausuren/7/ergebnisse?dry_run=true"

# 3. Speichern (ohne dry_run) und kontrollieren
curl -X PUT ... "$BASE/api/v1/klausuren/7/ergebnisse"
curl -H "Authorization: Bearer $KEY" "$BASE/api/v1/faecher/41/noten?halbjahr=5"
```
