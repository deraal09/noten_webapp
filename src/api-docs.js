/**
 * Beschreibung der API für KI-Agenten (/api/v1): einzige Quelle für die OpenAPI-Datei (/api/v1/openapi.json) und die
 * Dokumentationsseite (/api/v1/docs). Beim Ändern einer Route hier den Eintrag mit anpassen.
 */

export const API_BASIS = '/api/v1';

const FEHLER = {
  400: 'Ungültige Anfrage (z. B. falsches Halbjahr, fehlende Felder)',
  401: 'API-Schlüssel fehlt, ist ungültig, abgelaufen, widerrufen oder vom Admin deaktiviert',
  403: 'Keine Berechtigung (Schlüssel nur „lesen“, keine Rechte der Lehrkraft am Fach/Halbjahr, oder `nur_ldap`: das Konto ist kein Schulkonto (LDAP))',
  404: 'Nicht gefunden',
  409: 'Wird von der API (noch) nicht unterstützt (z. B. SPA-Fächer, Fächer aus Unterfächern) oder steht im Konflikt mit dem Stand (z. B. Klasse wird noch von anderen Lehrkräften genutzt oder enthält Noten ohne zugeordnete Lehrkraft, Laufzeit würde Halbjahre mit Daten abschneiden)',
  422: 'Eingaben ungültig oder gesperrt; es wurde nichts gespeichert (Liste unter details)',
  429: 'Zu viele Anfragen (höchstens 120 pro Minute und Schlüssel)',
  503: 'Die API ist vom Admin abgeschaltet (`api_deaktiviert`)',
};

/** @type {Array<{id: string, method: 'GET'|'POST'|'PUT'|'DELETE', path: string, scope: 'lesen'|'schreiben', summary: string, beschreibung: string, query?: Array<{name: string, beschreibung: string, pflicht?: boolean}>, body?: object, antwort: object}>} */
export const ENDPOINTS = [
  {
    id: 'me', method: 'GET', path: '/me', scope: 'lesen',
    summary: 'Wer bin ich? Konto, Schlüssel und Berechtigung',
    beschreibung: 'Gibt die Lehrkraft zurück, als die der Schlüssel handelt, sowie dessen Berechtigung und Ablaufdatum. Gut als erster Aufruf („Verbindungstest“).',
    antwort: { nutzer: { id: 3, benutzername: 'mmustermann', name: 'Max Mustermann', admin: false }, schluessel: { name: 'Claude', berechtigung: 'schreiben', laeuft_ab: '2026-12-31T08:00:00.000Z' } },
  },
  {
    id: 'klassen', method: 'GET', path: '/klassen', scope: 'lesen',
    summary: 'Meine Klassen mit meinen Fächern',
    beschreibung: 'Alle Klassen der Lehrkraft (ohne die, die sie in den Papierkorb gelegt hat) mit den Fächern, auf die sie Zugriff hat.',
    antwort: {
      klassen: [{
        id: 12, name: 'BG25a', schuljahr: '2025/26', notenschluessel: 'BG', klassenleitung: true,
        faecher: [
          { id: 41, name: 'Englisch', art: 'fach', uebergeordnet: null, halbjahre: ['5. Halbjahr', '6. Halbjahr'] },
          { id: 52, name: 'LF4 › DV-Unterricht', art: 'komponente', uebergeordnet: { id: 50, name: 'LF4' }, halbjahre: ['1. Halbjahr', '2. Halbjahr'] },
        ],
      }],
    },
  },
  {
    id: 'schueler', method: 'GET', path: '/klassen/{id}/schueler', scope: 'lesen',
    summary: 'Schüler:innen einer Klasse',
    beschreibung: 'Namen und IDs der Schüler:innen (die IDs braucht man beim Eintragen von Noten).',
    antwort: { klasse: { id: 12, name: 'BG25a' }, schueler: [{ id: 301, nachname: 'Adler', vorname: 'Anna', status: 'aktiv' }] },
  },
  {
    id: 'fach', method: 'GET', path: '/faecher/{id}', scope: 'lesen',
    summary: 'Ein Fach: Halbjahre, Klausuren, Zusatzleistungen, Termine',
    beschreibung: 'Aufbau eines Fachs im gewählten Halbjahr: Klausuren (mit IDs, Höchstpunkten je Aufgabe, Teilen, Gewichtung), Zusatzleistungen der Unterrichtsleistung und die Termine der Datumstabelle.',
    query: [{ name: 'halbjahr', beschreibung: 'z. B. 5 oder „5. Halbjahr“ (ohne Angabe: aktuelles Halbjahr)' }],
    antwort: {
      fach: { id: 41, name: 'Englisch', art: 'fach', uebergeordnet: null, klasse: 'BG25a', notenschluessel: 'BG', halbjahr: '5. Halbjahr', halbjahre: ['5. Halbjahr', '6. Halbjahr'] },
      klausuren: [{ id: 7, name: 'Klausur 1', datum: '2025-10-14', max_punkte: [15, 15, 15], gewichtung: 40, teile: null }],
      unterrichtsleistungen: [{ id: 3, name: 'Referat', datum: null, max_punkte: [10], gewichtung: 20 }],
      termine: [{ id: 90, datum: '2025-09-01' }],
      sync: { automatisch: true, zuletzt_synchronisiert_am: '2025-10-14 09:30:12', zuletzt_synchronisiert_von: 'Max Mustermann' },
      unterfaecher: [{ id: 52, name: 'DV-Unterricht', gewicht: null, halbjahre: ['1. Halbjahr', '2. Halbjahr'], zugriff: true }],
    },
  },
  {
    id: 'noten', method: 'GET', path: '/faecher/{id}/noten', scope: 'lesen',
    summary: 'Notenübersicht eines Fachs (alle Schüler:innen)',
    beschreibung: 'Je Person: Punkte und Note jeder Klausur und Zusatzleistung, Datumsnoten, schriftliche Note, Note der Unterrichtsleistung, Gesamtnote, direkt eingetragene Endnote. Die Noten sind genau berechnet (nicht gerundet).',
    query: [{ name: 'halbjahr', beschreibung: 'z. B. 5 oder „5. Halbjahr“ (ohne Angabe: aktuelles Halbjahr)' }],
    antwort: {
      fach: { id: 41, name: 'Englisch', notenschluessel: 'BG', halbjahr: '5. Halbjahr' },
      anteil_schriftlich_prozent: 40, anteil_unterrichtsleistung_prozent: 60,
      schueler: [{
        id: 301, nachname: 'Adler', vorname: 'Anna', gesperrt: false,
        klausuren: [{ id: 7, name: 'Klausur 1', punkte: [12, 11, 6], extrapunkte: null, note: 9.9, teilnoten: [12, 8.5] }],
        unterrichtsleistungen: [{ id: 3, name: 'Referat', punkte: [9], note: 9 }],
        datumsnoten: [{ termin_id: 90, datum: '2025-09-01', note: 10, nicht_anwesend: false, status: null }],
        note_schriftlich: 9.9, note_unterrichtsleistung: 10, gesamtnote: 9.96, endnote: null, nicht_bestanden: false,
      }],
    },
  },
  {
    id: 'statistik', method: 'GET', path: '/faecher/{id}/statistik', scope: 'lesen',
    summary: 'Auswertung: Notenspiegel, Durchschnitt, nicht bestanden',
    beschreibung: 'Verarbeitete Zahlen für ein Fach und Halbjahr: Durchschnitt, beste/schlechteste Gesamtnote, Verteilung auf ganze Noten und Zahl der nicht bestandenen. Berechnet aus den Gesamtnoten (bzw. Endnoten), Personen ohne Note zählen nicht mit.',
    query: [{ name: 'halbjahr', beschreibung: 'z. B. 5 oder „5. Halbjahr“' }],
    antwort: {
      fach: { id: 41, name: 'Englisch', halbjahr: '5. Halbjahr', notenschluessel: 'BG' },
      anzahl_mit_note: 24, anzahl_ohne_note: 2, durchschnitt: 8.71, beste: 14.2, schlechteste: 2.1, nicht_bestanden: 3,
      verteilung: [{ note: 8, anzahl: 4 }, { note: 9, anzahl: 5 }],
    },
  },
  {
    id: 'notenschluessel', method: 'GET', path: '/notenschluessel', scope: 'lesen',
    summary: 'Die geltenden Notenschlüssel (IHK, BG, SPA)',
    beschreibung: 'Tabellen „ab Prozent → Note“ der übergeordneten Schlüssel, wie sie die Administration festgelegt hat.',
    antwort: { notenschluessel: [{ typ: 'BG', einheit: 'Notenpunkte (0–15)', tabelle: [{ ab_prozent: 95, note: 15 }, { ab_prozent: 90, note: 14 }] }] },
  },
  {
    id: 'berechnen', method: 'POST', path: '/berechnen/klausur', scope: 'lesen',
    summary: 'Note aus Punkten berechnen (ohne etwas zu speichern)',
    beschreibung: 'Rechenhilfe für Agenten: aus erreichten und maximalen Punkten (optional Teile, Extrapunkte) die Note nach einem Notenschlüssel. Speichert nichts.',
    body: {
      notenschluessel: 'BG', max_punkte: [15, 15, 15], punkte: [12, 11, 6], extrapunkte: 0,
      teile: [{ name: 'Hörverstehen', aufgaben: 1, gewichtung: 40, art: 'hoeren' }, { name: 'Textaufgabe', aufgaben: 2, gewichtung: 60, art: 'inhalt_sprache', inhalt_anteil: 50 }],
    },
    antwort: { note: 9.9, teilnoten: [12, 8.5], prozent: 77.78 },
  },
  {
    id: 'klausur-neu', method: 'POST', path: '/faecher/{id}/klausuren', scope: 'schreiben',
    summary: 'Klausur anlegen',
    beschreibung: 'Legt eine Klausur im Halbjahr an. `max_punkte` hat einen Eintrag je Aufgabe (z. B. [10, 10, 5]). Ohne `gewichtung` werden die Gewichte der Klausuren des Halbjahres wie in der Oberfläche automatisch verteilt.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts speichern' }],
    body: { halbjahr: '5. Halbjahr', name: 'Klausur 2', datum: '2025-12-10', max_punkte: [10, 10, 5], gewichtung: 50 },
    antwort: { gespeichert: true, klausur: { id: 8, name: 'Klausur 2', max_punkte: [10, 10, 5], gewichtung: 50 } },
  },
  {
    id: 'klausur-ergebnisse', method: 'PUT', path: '/klausuren/{id}/ergebnisse', scope: 'schreiben',
    summary: 'Klausurpunkte eintragen (mehrere Personen auf einmal)',
    beschreibung: 'Setzt je Person die Punkte **aller** Aufgaben (Liste in der Reihenfolge der Aufgaben, `null` = noch nicht eingetragen). Alles oder nichts: ist auch nur ein Eintrag ungültig (Punkte über dem Maximum, Person nimmt nicht teil, Noten gesperrt), wird nichts gespeichert (422 mit Liste). Wiederholen ist gefahrlos (idempotent). Bei Hörverstehen-Teilen sind es die Verrechnungspunkte, bei „Inhalt & Sprache“ direkt die Noten.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen und die berechneten Noten zeigen, nichts speichern' }],
    body: { ergebnisse: [{ schueler_id: 301, punkte: [12, 11, 6] }, { schueler_id: 302, punkte: [9, null, null], extrapunkte: null }] },
    antwort: { gespeichert: true, anzahl: 2, ergebnisse: [{ schueler_id: 301, punkte: [12, 11, 6], note: 9.9 }] },
  },
  {
    id: 'ul-neu', method: 'POST', path: '/faecher/{id}/unterrichtsleistungen', scope: 'schreiben',
    summary: 'Zusatzleistung der Unterrichtsleistung anlegen (z. B. Referat)',
    beschreibung: 'Wie eine Klausur, aber für Zusatzleistungen. `gewichtung` ist der Anteil (0–100) am Topf der Unterrichtsleistung; ohne Angabe 0 (zählt dann noch nicht).',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts speichern' }],
    body: { halbjahr: '5. Halbjahr', name: 'Referat', datum: null, max_punkte: [10], gewichtung: 20 },
    antwort: { gespeichert: true, unterrichtsleistung: { id: 4, name: 'Referat', max_punkte: [10], gewichtung: 20 } },
  },
  {
    id: 'ul-ergebnisse', method: 'PUT', path: '/unterrichtsleistungen/{id}/ergebnisse', scope: 'schreiben',
    summary: 'Punkte einer Zusatzleistung eintragen',
    beschreibung: 'Wie bei Klausuren: je Person die Punkte aller Aufgaben, alles oder nichts.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts speichern' }],
    body: { ergebnisse: [{ schueler_id: 301, punkte: [9] }] },
    antwort: { gespeichert: true, anzahl: 1, ergebnisse: [{ schueler_id: 301, punkte: [9], note: 13 }] },
  },
  {
    id: 'termin-neu', method: 'POST', path: '/faecher/{id}/termine', scope: 'schreiben',
    summary: 'Termin in der Datumstabelle (Unterrichtsleistung) anlegen',
    beschreibung: 'Legt einen Unterrichtstermin an, für den dann Noten je Person eingetragen werden können.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts speichern' }],
    body: { halbjahr: '5. Halbjahr', datum: '2025-12-01' },
    antwort: { gespeichert: true, termin: { id: 91, datum: '2025-12-01' } },
  },
  {
    id: 'termin-noten', method: 'PUT', path: '/termine/{id}/noten', scope: 'schreiben',
    summary: 'Noten für einen Termin der Datumstabelle eintragen',
    beschreibung: '`note` ist eine Zahl im Bereich des Notenschlüssels (IHK 1–6, BG und SPA-Fächer nach Schlüssel des Fachs), `"n.a."` für nicht anwesend, `"e"` für entschuldigt (beide zählen nicht in den Durchschnitt), `"ne"` für nicht entschuldigt (zählt als schlechteste Note: 6 bzw. 0 Punkte) oder `null` zum Leeren. Hat die Datumstabelle Abschnitte (nur in der App einrichtbar), liefert der Lesezugriff `datumstabelle_abschnitte` und je Person `datums_abschnittsnoten` (Zwischennoten). Alles oder nichts.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts speichern' }],
    body: { noten: [{ schueler_id: 301, note: 11 }, { schueler_id: 302, note: 'n.a.' }, { schueler_id: 303, note: 'ne' }, { schueler_id: 304, note: null }] },
    antwort: { gespeichert: true, anzahl: 4 },
  },
  {
    id: 'endnoten', method: 'PUT', path: '/faecher/{id}/endnoten', scope: 'schreiben',
    summary: 'Endnoten (direkte Eingabe der Gesamtnote) eintragen',
    beschreibung: 'Ersetzt die berechnete Halbjahresnote durch eine feste Endnote. `note`: Zahl im Notenbereich des Schlüssels, `"ntg"` (nicht teilgenommen) oder `null` zum Entfernen. Gesperrte Personen (Notenkonferenz) werden abgelehnt. Alles oder nichts.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts speichern' }],
    body: { halbjahr: '5. Halbjahr', endnoten: [{ schueler_id: 301, note: 10 }, { schueler_id: 302, note: 'ntg' }, { schueler_id: 303, note: null }] },
    antwort: { gespeichert: true, halbjahr: '5. Halbjahr', anzahl: 3 },
  },
  {
    id: 'teilnehmer', method: 'GET', path: '/faecher/{id}/teilnehmer', scope: 'lesen',
    summary: 'Teilnehmerliste eines Fachs oder Kurses',
    beschreibung: 'Alle Personen, die am Fach teilnehmen, mit ID und Klasse. Bei Kursen sind es Personen aus verschiedenen Klassen.',
    antwort: { fach: { id: 47, name: 'Philosophie', kurs: true }, anzahl: 2, teilnehmer: [{ id: 301, nachname: 'Adler', vorname: 'Anna', klasse: 'BGG25A', aus_anderer_klasse: true }] },
  },
  {
    id: 'teilnehmer-neu', method: 'POST', path: '/faecher/{id}/teilnehmer', scope: 'schreiben',
    summary: 'Personen in die Teilnehmerliste aufnehmen (z. B. 25 Kursteilnehmer auf einmal)',
    beschreibung: 'Wie „Manuell anlegen“ bzw. CSV-Import in der App, je Eintrag mit Nachname, Vorname und Klasse: Fehlt die Person, wird sie in der Klasse angelegt; fehlt die Klasse im Schuljahr des Fachs, wird sie als leere Klasse mit dem Notenschlüssel des Fachs angelegt; wer schon Teilnehmer:in ist, wird übersprungen (Status `uebersprungen`). Der Notenschlüssel einer vorhandenen Klasse muss zum Fach passen. Erlaubt ist das, wer die Teilnehmer in der App verwalten darf (Klassenleitung, bei Kursen die Lehrkraft des Kurses). Alles oder nichts, auch angelegte Klassen und Personen werden dann zurückgenommen. Die zurückgegebenen `schueler_id` braucht man beim Eintragen von Noten.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen und das Ergebnis zeigen, nichts speichern' }],
    body: { teilnehmer: [{ nachname: 'Adler', vorname: 'Anna', klasse: 'BGG25A' }, { nachname: 'Berger', vorname: 'Bert', klasse: 'BGG25B' }] },
    antwort: {
      gespeichert: true, hinzugefuegt: 1, uebersprungen: 1,
      teilnehmer: [{ nachname: 'Adler', vorname: 'Anna', klasse: 'BGG25A', schueler_id: 301, status: 'hinzugefuegt' }, { nachname: 'Berger', vorname: 'Bert', klasse: 'BGG25B', status: 'uebersprungen' }],
    },
  },
  {
    id: 'klasse-neu', method: 'POST', path: '/klassen', scope: 'schreiben',
    summary: 'Klasse anlegen',
    beschreibung: 'Legt eine Klasse an (wie „+ Neue Klasse anlegen“ in der App); die Lehrkraft des Schlüssels ist die anlegende Person. `name` folgt der Namensvorgabe für Klassen: Schulart/Beruf (2–6 Buchstaben) + Einschulungsjahr zweistellig + optional ein Buchstabe, z. B. `BG25`, `SPA25b` (Groß-/Kleinschreibung wird vereinheitlicht; das Jahr muss zum Einschulungsjahr passen, sonst 422). `schuljahr` als Bezeichnung („2025/26“) oder ID, ohne Angabe das aktuelle Schuljahr. `notenschluessel`: `IHK` (Standard), `BG` oder `SPA`; bei `SPA` ist `spa_bildungsgang` Pflicht (`SPA_REGULAR` oder `SPA_PIA`) und `spa_vorlage` wählt die Fächervorgabe (`standard` = Vorgabe des Bildungsgangs, `keine` oder die ID einer eigenen Vorlage). Die Laufzeit stellt man mit `einschulung_jahr` (Startjahr, z. B. 2025 für 2025/26; Standard: das gewählte Schuljahr) und `anzahl_jahre` oder `abschluss_jahr` ein (Standard: SPA 2, sonst 3 Jahre). `offen_fuer_beitritt` wird nur noch aus Kompatibilitätsgründen angenommen und hat keine Wirkung mehr: Kolleg:innen können jeder Klasse ohne Rückfrage beitreten (Mitarbeit in Fächern mit Lehrkraft wird angefragt). Läuft die Klasse im Schuljahr schon, wird sie nicht doppelt angelegt, sondern mit `bereits_vorhanden: true` (und `zugriff`) zurückgegeben – auch ein Wiederholen ist also gefahrlos. Die Klasse startet ohne Personen; Schüler:innen und Fächer (bei SPA mit der Fächervorgabe) legt man in der App an. Anlegen dürfen Lehrkräfte mit Schul-Zugang (LDAP) und der Admin.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts anlegen' }],
    body: { name: 'BG25a', schuljahr: '2025/26', notenschluessel: 'BG', einschulung_jahr: 2025, anzahl_jahre: 3, offen_fuer_beitritt: false },
    antwort: { gespeichert: true, klasse: { id: 12, name: 'BG25a', schuljahr: '2025/26', notenschluessel: 'BG', spa_bildungsgang: null, einschulung_jahr: 2025, abschluss_jahr: 2027, offen_fuer_beitritt: false }, naechster_schritt: 'Schüler:innen und Fächer legst du in der App an (Meine Klassen → Klasse).' },
  },
  {
    id: 'klasse-laufzeit', method: 'PUT', path: '/klassen/{id}/laufzeit', scope: 'schreiben',
    summary: 'Laufzeit einer Klasse ändern',
    beschreibung: 'Ändert nachträglich Einschulung und Dauer einer Klasse (wie „Einschulungsjahr festlegen“ in der App). `einschulung_jahr`: Startjahr des Einschulungs-Schuljahres (2025 für 2025/26). Dauer entweder als `anzahl_jahre` oder als `abschluss_jahr` (Startjahr des Abschluss-Schuljahres); `null` = Standard (SPA 2, sonst 3 Jahre). Nicht angegebene Felder bleiben unverändert. Die Laufzeit lässt sich nicht so kürzen, dass Halbjahre mit eingetragenen Noten, Leistungen oder Fehlzeiten wegfallen (`409`). Wer darf: die Klassenleitung (sobald eine eingetragen ist), sonst die Person, die die Klasse angelegt hat; der Admin immer. Mit `dry_run` nur prüfen.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { einschulung_jahr: 2025, anzahl_jahre: 3 },
    antwort: { gespeichert: true, klasse: { id: 12, name: 'BG25a', einschulung_jahr: 2025, abschluss_jahr: 2027, anzahl_jahre: 3, schuljahre: ['2025/26', '2026/27', '2027/28'], halbjahre: 6, abschluss_ist_standard: false }, vorher: { einschulung_jahr: 2025, abschluss_jahr: 2027, anzahl_jahre: 3, schuljahre: ['2025/26', '2026/27', '2027/28'], halbjahre: 6, abschluss_ist_standard: true } },
  },
  {
    id: 'schueler-neu', method: 'POST', path: '/klassen/{id}/schueler', scope: 'schreiben',
    summary: 'Schüler:innen einer Klasse anlegen',
    beschreibung: 'Legt Personen in der Klasse an (wie „Mehrere auf einmal“ in der App). Wer in der Klasse schon mit gleichem Namen steht (Groß-/Kleinschreibung egal), wird nicht doppelt angelegt (`status: vorhanden`). Neue Personen werden automatisch Teilnehmer:innen aller Fächer der Klasse. Alles oder nichts: ist ein Eintrag ungültig, wird nichts angelegt (`422`, Liste unter `details`). Höchstens 500 Personen je Aufruf; wer Zugriff auf die Klasse hat, darf anlegen. Wiederholen ist gefahrlos.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts anlegen' }],
    body: { schueler: [{ nachname: 'Adler', vorname: 'Anna' }, { nachname: 'Berger', vorname: 'Ben' }] },
    antwort: { gespeichert: true, klasse: { id: 12, name: 'BG25a' }, neu: 1, vorhanden: 1, schueler: [{ id: 301, nachname: 'Adler', vorname: 'Anna', status: 'vorhanden' }, { id: 305, nachname: 'Berger', vorname: 'Ben', status: 'angelegt' }] },
  },
  {
    id: 'fach-neu', method: 'POST', path: '/klassen/{id}/faecher', scope: 'schreiben',
    summary: 'Fach in einer Klasse anlegen',
    beschreibung: 'Legt ein Fach an (wie „+ Neues Fach anlegen“ in der App) und ordnet es der Lehrkraft des Schlüssels zu; die Teilnehmerliste startet mit allen Personen der Klasse. `halbjahre`: Liste der Halbjahre, in denen das Fach gilt (Nummern `[3, 4]` oder Texte `["3. Halbjahr"]`); weglassen = alle Halbjahre der Klasse. Gibt es das Fach (gleicher Name) in der Klasse schon, wird es mit `bereits_vorhanden: true` zurückgegeben statt doppelt angelegt. Danach mit `POST /faecher/{id}/klausuren` bzw. `/unterrichtsleistungen` weitermachen. Verrechnung der Halbjahre stellt die Klassenleitung in der App ein. **Fächer für andere anlegen:** `lehrkraefte` (Liste von Benutzernamen oder IDs) ordnet das Fach diesen Lehrkräften zu; `mich_eintragen` (Vorgabe: ja, aber nein, sobald `lehrkraefte` angegeben ist) steuert, ob auch die Lehrkraft des Schlüssels eingetragen wird. Das dürfen nur die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) und der Admin. Gibt es das Fach schon, werden die genannten Lehrkräfte trotzdem noch zugeordnet.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts anlegen' }],
    body: { name: 'Mathematik', halbjahre: [3, 4], lehrkraefte: ['mmuster', 'anna.beispiel'], mich_eintragen: false },
    antwort: { gespeichert: true, fach: { id: 41, name: 'Mathematik', klasse_id: 12, halbjahre: ['3. Halbjahr', '4. Halbjahr'], lehrkraefte: [{ id: 5, benutzername: 'mmuster' }, { id: 9, benutzername: 'anna.beispiel' }] }, naechster_schritt: 'POST /faecher/41/klausuren oder /faecher/41/unterrichtsleistungen, um Leistungen anzulegen' },
  },
  {
    id: 'papierkorb', method: 'GET', path: '/papierkorb', scope: 'lesen',
    summary: 'Papierkorb: meine gelöschten Klassen',
    beschreibung: 'Listet die Klassen, die diese Lehrkraft gelöscht hat (wie die Seite „Papierkorb“ der App). `noch_aktiv` sind die Lehrkräfte, die die Klasse noch nutzen; erst wenn alle sie gelöscht haben (`noch_aktiv: 0`), läuft die Frist von 30 Tagen (`endgueltig_geloescht_am`, `resttage`) und `sofort_loeschbar` ist `true`. Stehen in einem Fach Noten, dem keine Lehrkraft (mehr) zugeordnet ist (`blockiert_durch_faecher`), wird die Klasse nicht endgültig gelöscht -- weder sofort noch nach der Frist; das entscheidet der Admin in der App.',
    antwort: { anzahl: 1, frist_tage: 30, klassen: [{ id: 12, name: 'BG25a', schuljahr: '2025/26', notenschluessel: 'BG', geloescht_am: '2026-11-11T10:00:00.000Z', noch_aktiv: 0, endgueltig_geloescht_am: '2026-12-11T10:00:00.000Z', resttage: 30, sofort_loeschbar: true, blockiert_durch_faecher: [] }] },
  },
  {
    id: 'klasse-loeschen', method: 'DELETE', path: '/klassen/{id}', scope: 'schreiben',
    summary: 'Klasse in den Papierkorb legen',
    beschreibung: 'Wie „Klasse löschen“ in der App für Lehrkräfte: Die Klasse verschwindet nur für diese Lehrkraft und liegt in ihrem Papierkorb; die anderen Lehrkräfte sehen sie weiter. Nichts geht verloren – `POST /papierkorb/{id}/wiederherstellen` holt sie zurück. Erst wenn alle Lehrkräfte der Klasse sie gelöscht haben, läuft die Frist von 30 Tagen; sofort endgültig löschen geht dann mit `DELETE /papierkorb/{id}`. Gilt auch für ein Admin-Konto (über die API wird nie direkt endgültig gelöscht).',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    antwort: { in_papierkorb: true, klasse: { id: 12, name: 'BG25a' }, noch_aktiv: 0, endgueltig_geloescht_am: '2026-12-11T10:00:00.000Z', sofort_loeschbar: true, hinweis: 'Alle Lehrkräfte haben die Klasse gelöscht: Sie wird nach der Frist endgültig gelöscht oder sofort mit DELETE /papierkorb/{id}.' },
  },
  {
    id: 'papierkorb-wiederherstellen', method: 'POST', path: '/papierkorb/{id}/wiederherstellen', scope: 'schreiben',
    summary: 'Klasse aus dem Papierkorb wiederherstellen',
    beschreibung: 'Holt eine Klasse aus dem eigenen Papierkorb zurück; eine laufende Frist entfällt. Heißt eine andere Klasse inzwischen genauso, bekommt die wiederhergestellte den Zusatz „ (wiederhergestellt)“.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    antwort: { wiederhergestellt: true, klasse: { id: 12, name: 'BG25a' } },
  },
  {
    id: 'papierkorb-loeschen', method: 'DELETE', path: '/papierkorb/{id}', scope: 'schreiben',
    summary: 'Klasse im Papierkorb sofort endgültig löschen',
    beschreibung: 'Löscht eine Klasse aus dem eigenen Papierkorb sofort und endgültig, ohne die 30 Tage abzuwarten – aber nur, wenn **keine weitere Lehrkraft** mehr mit der Klasse verbunden ist (alle haben sie gelöscht, `sofort_loeschbar: true` in `GET /papierkorb`); sonst `409` (`noch_verbunden`). Enthält die Klasse Noten in Fächern ohne zugeordnete Lehrkraft, ebenfalls `409` (`fremde_noten`, Fächer unter `details`) -- das entscheidet der Admin. Liegt die Klasse nicht im eigenen Papierkorb, `404` (zuerst `DELETE /klassen/{id}`). **Nicht rückgängig zu machen:** Fächer, Klausuren und Noten gehen verloren; die Personen (nur Name) bleiben in der Sammelklasse „Ohne Klasse“. Mit `dry_run` prüfen.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts löschen' }],
    antwort: { geloescht: true, klasse: { id: 12, name: 'BG25a' }, personen_in_ohne_klasse: 24 },
  },
  {
    id: 'kurs-neu', method: 'POST', path: '/kurse', scope: 'schreiben',
    summary: 'Kurs anlegen',
    beschreibung: 'Legt einen Kurs an (wie „+ Neuen Kurs anlegen“ in der App) und ordnet ihn der Lehrkraft des Schlüssels zu. `schuljahr` als Bezeichnung („2025/26“) oder ID, ohne Angabe das aktuelle Schuljahr. `notenschluessel`: `BG` (Standard), `IHK` oder `SPA` – **SPA-Schüler:innen lassen sich nur in Kurse mit Notenschlüssel SPA aufnehmen** (z. B. WPK-Kurse, Englisch-Kurse); solche Kurse speisen über `PUT /faecher/{id}/spa/kurse` das SPA-Fach der Klasse. Danach die Teilnehmer mit `POST /faecher/{id}/teilnehmer` aufnehmen. Gibt es den Kurs (gleicher Name und Schuljahr) für diese Lehrkraft schon, wird er mit `bereits_vorhanden: true` zurückgegeben statt doppelt angelegt. Anlegen dürfen Lehrkräfte mit Schul-Zugang (LDAP) und der Admin.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts anlegen' }],
    body: { name: 'Philosophie Q1', schuljahr: '2025/26', notenschluessel: 'BG' },
    antwort: { gespeichert: true, kurs: { id: 47, name: 'Philosophie Q1', schuljahr: '2025/26', notenschluessel: 'BG' }, naechster_schritt: 'POST /faecher/47/teilnehmer, um die Teilnehmer aufzunehmen' },
  },
  {
    id: 'klasse-name', method: 'PUT', path: '/klassen/{id}/name', scope: 'schreiben',
    summary: 'Klasse umbenennen',
    beschreibung: 'Ändert den Namen einer Klasse -- wie in der App darf das jede Lehrkraft, die der Klasse angehört. Der neue Name gilt sofort für alle, die in der Klasse eingetragen sind. Je Schuljahr muss der Name eindeutig sein (auch ohne Beachtung der Groß-/Kleinschreibung), höchstens 60 Zeichen, nicht mit „__“ beginnen. Die Sammelklasse „Ohne Klasse“ lässt sich nicht umbenennen.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { name: 'BG25a-neu' },
    antwort: { gespeichert: true, klasse: { id: 12, name: 'BG25a-neu', vorher: 'BG25a' } },
  },
  {
    id: 'kurs-name', method: 'PUT', path: '/faecher/{id}/name', scope: 'schreiben',
    summary: 'Kurs umbenennen',
    beschreibung: 'Ändert den Namen eines Kurses -- jede Lehrkraft, die dem Kurs zugeordnet ist, darf das; der Name gilt für alle Lehrkräfte des Kurses (Namen von Unterfächern ziehen mit). Höchstens 100 Zeichen. Nur für Kurse; Fächer einer Klasse bearbeitet die Klassenleitung in der App (409).',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { name: 'Philosophie Q1' },
    antwort: { gespeichert: true, kurs: { id: 47, name: 'Philosophie Q1', vorher: 'Philo-AG' } },
  },
  {
    id: 'schueler-name', method: 'PUT', path: '/schueler/{id}/name', scope: 'schreiben',
    summary: 'Schüler:in umbenennen (Schreibfehler korrigieren)',
    beschreibung: 'Ändert Nachname und/oder Vorname einer Person -- wie in der App darf das jede Lehrkraft, die der Klasse angehört. Es gibt je Person nur einen Datensatz: Die Korrektur gilt sofort für alle Lehrkräfte der Klasse, in allen Fächern und Kursen; `schueler_id` und alle Noten bleiben unverändert. Nicht angegebene Felder bleiben, wie sie sind. Leere oder mehr als 100 Zeichen lange Namen sind ein Fehler (422); gibt es in der Klasse schon eine Person mit diesem Namen (Groß-/Kleinschreibung egal), antwortet die API mit 409 `conflict`. Die IDs stehen bei `GET /klassen/{id}/schueler`.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { nachname: 'Müller', vorname: 'Anna' },
    antwort: { gespeichert: true, schueler: { id: 301, klasse_id: 12, nachname: 'Müller', vorname: 'Anna', vorher: { nachname: 'Mueler', vorname: 'Anna' } } },
  },
  {
    id: 'sync', method: 'POST', path: '/faecher/{id}/sync', scope: 'schreiben',
    summary: 'Fach mit der Klassenleitung synchronisieren („Jetzt synchronisieren“)',
    beschreibung: 'Überträgt den aktuellen Notenstand (Gesamtnote je Person) des Fachs und Halbjahres in den Stand, den die Klassenleitung sieht -- wie der Knopf in der App. Die Klassenleitung sieht nie die Live-Noten, nur den zuletzt synchronisierten Stand. Hat die Lehrkraft den automatischen Sync eingeschaltet, geschieht das nach jeder Eintragung von selbst.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nicht synchronisieren' }],
    body: { halbjahr: '5. Halbjahr' },
    antwort: { synchronisiert: true, halbjahr: '5. Halbjahr', sync: { automatisch: false, zuletzt_synchronisiert_am: '2025-10-14 09:30:12', zuletzt_synchronisiert_von: 'Max Mustermann' } },
  },
  {
    id: 'auto-sync', method: 'PUT', path: '/faecher/{id}/auto-sync', scope: 'schreiben',
    summary: 'Automatischen Sync mit der Klassenleitung ein- oder ausschalten',
    beschreibung: 'Der Haken „automatisch mit Klassenleitung synchronisieren“ gilt je Lehrkraft und Fach. Eingeschaltet wird sofort einmal synchronisiert, danach nach jeder Eintragung (auch über die API). Das Konto des Schlüssels muss dem Fach zugeordnet sein (sonst 409).',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { aktiv: true, halbjahr: '5. Halbjahr' },
    antwort: { gespeichert: true, sync: { automatisch: true, zuletzt_synchronisiert_am: '2025-10-14 09:31:40', zuletzt_synchronisiert_von: 'Max Mustermann' } },
  },
  {
    id: 'lehrkraefte', method: 'GET', path: '/faecher/{id}/lehrkraefte', scope: 'lesen',
    summary: 'Lehrkräfte eines Fachs ansehen',
    beschreibung: 'Die dem Fach zugeordneten Lehrkräfte (Benutzer-ID, Benutzername, Name) und je Unterfach/Komponente deren Lehrkräfte (`unterfaecher`). Sichtbar für Lehrkräfte des Fachs sowie für Klassenleitung und Admin.',
    antwort: { fach: { id: 41, name: 'Mathematik', klasse_id: 12 }, lehrkraefte: [{ id: 5, benutzername: 'mmuster', name: 'Max Muster' }] },
  },
  {
    id: 'lehrkraefte-zuordnen', method: 'POST', path: '/faecher/{id}/lehrkraefte', scope: 'schreiben',
    summary: 'Lehrkräfte einem Fach zuordnen (für andere)',
    beschreibung: 'Ordnet weitere Lehrkräfte einem bestehenden Fach zu (`lehrkraefte`: Liste von Benutzernamen oder IDs aktiver Konten, höchstens 30). Das dürfen die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) und der Admin; bei Kursen die dem Kurs zugeordneten Lehrkräfte. Bereits zugeordnete werden übersprungen. Mit `mit_unterfaechern: true` bekommen auch alle Unterfächer/Komponenten des Fachs (z. B. die Komponenten eines SPA-Lernfelds) dieselben Lehrkräfte. Fächer samt Lehrkräften legt `POST /klassen/{id}/faecher` in einem Schritt an.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { lehrkraefte: ['mmuster', 7], mit_unterfaechern: false },
    antwort: { gespeichert: true, neu_zugeordnet: [{ id: 5, benutzername: 'mmuster' }], bereits_zugeordnet: ['anna.beispiel'], lehrkraefte: [{ id: 5, benutzername: 'mmuster', name: 'Max Muster' }] },
  },
  {
    id: 'spa-faecher', method: 'POST', path: '/klassen/{id}/spa-faecher', scope: 'schreiben',
    summary: 'SPA-Fächer (Lernfelder, Fächer des Bildungsgangs) aus der Vorlage anlegen',
    beschreibung: 'Legt in einer **SPA-Klasse** die festen Fächer des Bildungsgangs an (Lernfelder LF1–LF4, Deutsch, Englisch, Mathematik, Religion, WiPo, WPK, Praxis …, samt Komponenten) – wie „Fächer aus Vorlage“ in der App. Ein mit `POST /klassen/{id}/faecher` angelegtes Fach ist dagegen ein normales Fach ohne SPA-Bewertung. `vorlage`: `standard` (Vorgabe des Bildungsgangs) oder die ID einer eigenen SPA-Vorlage. `zuordnung`: Lehrkräfte je Fach-Schlüssel, z. B. `{ "LF3": ["mmuster"] }`; auch für die **Komponenten-Unterfächer** eines Lernfelds: `"LF3/<komponente>"` für eine Komponente, `"LF3/*"` für alle (die Antwort nennt je Fach die `komponenten` mit ihren IDs und Lehrkräften); `mich_eintragen: true` trägt zusätzlich die Lehrkraft des Schlüssels in alle Fächer ein (Vorgabe: nein). Vorhandene Fächer bleiben unverändert, der Aufruf ist wiederholbar; alles oder nichts. Dürfen: Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat), Admin.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts anlegen (liefert wuerde_anlegen)' }],
    body: { vorlage: 'standard', zuordnung: { LF3: ['mmuster'], 'LF3/*': ['anna'], 'LF2/paedagogik': ['ben'] }, mich_eintragen: false },
    antwort: { gespeichert: true, angelegt: ['Lernfeld 1', 'Lernfeld 2'], faecher: [{ id: 220, name: 'Lernfeld 3', spa_fach_key: 'LF3', lehrkraefte: ['mmuster'], komponenten: [{ id: 231, name: 'Pädagogik', komponente: 'paedagogik', lehrkraefte: ['anna'] }] }] },
  },
  {
    id: 'spa-lesen', method: 'GET', path: '/faecher/{id}/spa', scope: 'lesen',
    summary: 'SPA-Eingaben eines Lernfelds/Fachs lesen',
    beschreibung: 'Für Fächer mit SPA-Bewertung (`spa_fach_key`): je Person die eingetragenen Werte (`direktwert`, `pruefungswert`, `ist_na`, `komponenten`) und die berechneten (`zwischennote`, `endpunkte`, `tendenz`) für ein Halbjahr, dazu Bewertungsmodus (`direkt` oder `komponenten_gewichtet`) und die Komponenten des Halbjahres. Punkte 0–15.',
    query: [{ name: 'halbjahr', beschreibung: 'Nummer des Halbjahres, z. B. 3 (ohne Angabe: das erste aktive)' }],
    antwort: { fach: { id: 220, name: 'Lernfeld 3', spa_fach_key: 'LF3', klasse_id: 84, klasse: 'SPA25b' }, halbjahr: 3, aktive_halbjahre: [1, 2, 3, 4], aktiv: true, modus: 'komponenten_gewichtet', komponenten: [{ schluessel: 'paedagogik', name: 'Pädagogik', gewicht_fix: 0.4, rest_anteil: false }], felder: ['direktwert', 'pruefungswert', 'ist_na', 'komponenten.paedagogik'], schueler: [{ id: 301, nachname: 'Adler', vorname: 'Anna', gesperrt: false, eingaben: { direktwert: null, pruefungswert: null, ist_na: false, komponenten: { paedagogik: 13 } }, berechnet: { zwischennote: 12.4, endpunkte: 12.4, tendenz: '2+' } }] },
  },
  {
    id: 'spa-eingaben', method: 'PUT', path: '/faecher/{id}/spa/eingaben', scope: 'schreiben',
    summary: 'SPA-Eingaben eines Lernfelds/Fachs eintragen',
    beschreibung: 'Trägt für ein Halbjahr je Person ein: `direktwert`, `pruefungswert` (Zahl 0–15, `null` leert), `ist_na` (true/false) und `komponenten` (`{ schluessel: Punkte }`). Nur angegebene Felder werden geändert. Alles oder nichts: Bei einem Fehler wird nichts gespeichert, `details.fehler` nennt die Stellen. Nur Personen, die am Fach teilnehmen und deren Noten nicht gesperrt sind. Das ist der Weg für Lernfelder und Fächer mit SPA-Bewertung (dort antwortet `PUT /faecher/{id}/endnoten` mit 409).',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { halbjahr: 3, schueler: [{ schueler_id: 301, direktwert: 11 }, { schueler_id: 302, komponenten: { paedagogik: 13, bericht: null } }, { schueler_id: 303, ist_na: true }] },
    antwort: { gespeichert: true, halbjahr: 3, werte: 4 },
  },
  {
    id: 'spa-kurse-lesen', method: 'GET', path: '/faecher/{id}/spa/kurse', scope: 'lesen',
    summary: 'Kurse ansehen, die ein SPA-Fach speisen',
    beschreibung: 'Die mit dem SPA-Fach (z. B. WPK, Englisch) verknüpften Kurse.',
    antwort: { fach: { id: 225, name: 'WPK', spa_fach_key: 'WPK' }, kurse: [{ id: 301, name: 'WPK Tierpädagogik' }, { id: 302, name: 'WPK OGS' }] },
  },
  {
    id: 'spa-kurse', method: 'PUT', path: '/faecher/{id}/spa/kurse', scope: 'schreiben',
    summary: 'Kurse mit einem SPA-Fach verknüpfen (Kursnote ins Zeugnis spiegeln)',
    beschreibung: 'Ersetzt die Liste der Kurse, die das SPA-Fach (z. B. **WPK** oder **Englisch**) speisen (`kurse`: Kurs-IDs, leere Liste hebt auf). Nur Kurse mit Notenschlüssel `SPA` (`POST /kurse`). Wer im Kurs **und** im SPA-Fach steht, dessen Leistungspunkte aus dem Kurs (Endnote des Kurses – bei SPA-Kursen wie überall in SPA Punkte 0–15 –, sonst die aus Klausuren/Unterrichtsleistung berechnete Note) gelten im SPA-Fach und damit im Zeugnis – live, ohne Kopie –, solange dort nichts von Hand (`spa/eingaben`) oder aus eigenen Klausuren eingetragen ist. Das Halbjahr wird über das Schuljahr zwischen Klasse und Kurs umgerechnet. Pro Person genügt der Kurs, in dem sie steht; so lassen sich verschiedene Kurse je Schüler:in abbilden. Dürfen: Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat), Admin.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { kurse: [301, 302] },
    antwort: { gespeichert: true, fach: { id: 225, name: 'WPK', spa_fach_key: 'WPK' }, kurse: [{ id: 301, name: 'WPK Tierpädagogik' }, { id: 302, name: 'WPK OGS' }] },
  },
  {
    id: 'lehrkraefte-entfernen', method: 'DELETE', path: '/faecher/{id}/lehrkraefte/{lehrkraft}', scope: 'schreiben',
    summary: 'Lehrkraft aus einem Fach austragen',
    beschreibung: '`{lehrkraft}`: Benutzername oder Benutzer-ID. Trägt die Lehrkraft aus dem Fach aus; die Noten bleiben beim Fach, ein Fach ohne Lehrkraft ist erlaubt. Mit `?mit_unterfaechern=true` auch aus allen Unterfächern/Komponenten. Mehrere auf einmal: `POST /faecher/{id}/lehrkraefte/entfernen` mit `{ "lehrkraefte": [...], "mit_unterfaechern": true }`. Rechte wie beim Zuordnen (Klassenleitung/Ersteller/Admin; bei Kursen die zugeordneten Lehrkräfte). War die Lehrkraft nicht eingetragen, steht sie unter `nicht_eingetragen`.',
    query: [{ name: 'mit_unterfaechern', beschreibung: 'true: auch aus allen Unterfächern/Komponenten' }, { name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    antwort: { gespeichert: true, ausgetragen: [{ id: 5, benutzername: 'mmuster' }], nicht_eingetragen: [], lehrkraefte: [], unterfaecher: [] },
  },
  {
    id: 'gewichtung', method: 'PUT', path: '/faecher/{id}/gewichtung', scope: 'schreiben',
    summary: 'Gewichtung Unterrichtsleistung / schriftliche Leistung einstellen',
    beschreibung: 'Wie die Einstellung „⚖ Gewichtung“ in der Notenübersicht: Anteil der Unterrichtsleistung bzw. der schriftlichen Leistung an der Gesamtnote dieses Fachs oder Kurses (gilt für alle Halbjahre), z. B. 65 / 35. Genau eine Angabe: unterrichtsleistung_prozent, schriftlich_prozent (0–100) oder standard: true (Vorgabe des Schuljahres wiederherstellen). Mit fuer_alle_faecher: true gilt der Wert auch in den anderen eigenen Fächern der Klasse (nicht bei Kursen). Es ändert sich nur die Gesamtnote; Gewichtungen innerhalb der Bereiche bleiben, die Klausur-Gewichtungen werden im gleichen Verhältnis auf den neuen schriftlichen Anteil umgerechnet. Nicht für Fächer, die sich aus Unterfächern zusammensetzen (409, dort je Unterfach) und nicht für abgeschlossene Fächer (409). Der aktuelle Anteil steht auch in GET /faecher/{id}/noten.',
    query: [{ name: 'dry_run', beschreibung: 'true: nur prüfen, nichts ändern' }],
    body: { unterrichtsleistung_prozent: 65, fuer_alle_faecher: false },
    antwort: { gespeichert: true, anteil_unterrichtsleistung_prozent: 65, anteil_schriftlich_prozent: 35, eigene_einstellung: true, faecher: [41] },
  },
];

export const FEHLERCODES = FEHLER;

/** OpenAPI-3.0-Beschreibung (JSON) aus ENDPOINTS. */
export function baueOpenApi({ version, serverUrl }) {
  const paths = {};
  for (const e of ENDPOINTS) {
    const parameter = [];
    for (const m of e.path.matchAll(/\{(\w+)\}/g)) {
      parameter.push({ name: m[1], in: 'path', required: true, schema: { type: 'integer' } });
    }
    for (const q of e.query || []) {
      parameter.push({ name: q.name, in: 'query', required: Boolean(q.pflicht), description: q.beschreibung, schema: { type: q.name === 'dry_run' ? 'boolean' : 'string' } });
    }
    const op = {
      operationId: e.id,
      summary: e.summary,
      description: `${e.beschreibung}\n\nBerechtigung des Schlüssels: **${e.scope}**.`,
      tags: [e.scope === 'schreiben' ? 'Eintragen' : 'Auslesen und Verarbeiten'],
      parameters: parameter,
      responses: {
        200: { description: 'Erfolg', content: { 'application/json': { example: e.antwort } } },
        ...Object.fromEntries(Object.entries(FEHLER).filter(([c]) => ['401', '403', '404', '422', '429', '503'].includes(c) || (c === '400') || (c === '409' && e.scope === 'schreiben'))
          .map(([c, t]) => [c, { description: t, content: { 'application/json': { example: { error: 'fehlercode', message: t } } } }])),
      },
    };
    if (e.body) op.requestBody = { required: true, content: { 'application/json': { example: e.body } } };
    (paths[e.path] ||= {})[e.method.toLowerCase()] = op;
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'Notenverwaltung API',
      version,
      description: 'API für KI-Agenten und Programme: Klassen, Fächer und Noten auslesen und verarbeiten, Noten eintragen. '
        + 'Jeder Schlüssel handelt mit den Rechten seiner Lehrkraft. Schlüssel gibt es nur für Schulkonten (LDAP), gültig höchstens ein Jahr. '
        + 'Die Gültigkeit lässt sich nur in der App verlängern (Seite „API-Zugang“, Knopf „Verlängern“) – nie über die API: Ohne Besuch in der App läuft ein Schlüssel ab. '
        + 'Ausführliche Anleitung: /api/v1/docs.',
    },
    servers: [{ url: serverUrl + API_BASIS }],
    components: { securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'API-Schlüssel (nk_…) aus dem Menü „API-Zugang“' } } },
    security: [{ apiKey: [] }],
    paths,
  };
}
