/**
 * SPA: Klausuren und Unterrichtsleistung werden wie bei IHK abgehandelt
 * (Klausuren mit Teilen, Datumstabelle, Zusatzleistungen, Gewichtung
 * schriftlich/Unterrichtsleistung), aber mit Leistungspunkten: der Prozentwert wird nach dem IHK-Schlüssel in eine Note (1-6, siehe getNotenschluesselCsv in
 * noten-service.js); daraus werden die Leistungspunkte 0-15 (punkteAusIhkNote) und die
 * Tendenznote (1+ ... 6) mit der SPA-Skala abgeleitet. Die Leistungspunkte eines Halbjahres
 *  - ersetzen bei Fächern mit einem Punktwert je Halbjahr (halbjahrModus
 *    'direkt') den Direktwert,
 *  - füttern bei Fächern mit Komponenten (z. B. LF2/LF3) die Komponente, die
 *    pro Fach und Halbjahr gewählt ist (spa_leistung_ziele).
 * Ein von Hand eingetragener Wert hat immer Vorrang. Nur die Zeugnisnoten
 * folgen danach dem eigenen SPA-Bewertungssystem (src/spa-grade-calc.js).
 */

import { berechneGesamtnoteEinerPerson } from './noten-service.js';
import { tendenzAusEndpunkten, STANDARD_NOTENSKALA } from './spa-grade-calc.js';
import { verrechnungsProzent, wendeVerrechnungAn, klassenLaufzeit } from './klassen-jahre.js';

/**
 * IHK-Note (1-6) -> Punkte 0-15, passend zur SPA-Notenskala (1 = 14, 2 = 11, 3 = 8, 4 = 5, 5 = 2, 6 = 0;
 * 1,3 = 13 = 1-, 1,7 = 12 = 2+ usw.): Punkte = 17 - 3 x Note, auf 0-15 begrenzt, auf zwei Stellen gerundet.
 */
export function punkteAusIhkNote(note) {
  if (note === null || note === undefined) return null;
  return Math.round(Math.max(0, Math.min(15, 17 - 3 * note)) * 100) / 100;
}

/** Tendenznote einer IHK-Note (Klausur-/Unterrichtsleistungs-Gesamtnote) über die Punkte. */
export function spaTendenzAusNote(note) {
  return spaTendenz(punkteAusIhkNote(note));
}

/** Tendenznote (1+ ... 6) zu Punkten 0-15 nach der SPA-Notenskala; null bei fehlendem Wert. */
export function spaTendenz(punkte) {
  return punkte === null || punkte === undefined ? null : tendenzAusEndpunkten(punkte, STANDARD_NOTENSKALA);
}

/**
 * Leistungspunkte einer Person in einem SPA-Fach/Halbjahr (1-4) -- oder null, wenn nichts bepunktet ist.
 * Mit eingestellter Verrechnung (siehe verrechnungsProzent, je Fach) fließen zu diesem Prozentsatz die
 * (selbst schon verrechneten) Leistungspunkte des Vorhalbjahres ein.
 */
export function leistungsPunkte(db, fachId, halbjahrNr, schuelerId) {
  const fach = db.prepare('SELECT * FROM faecher WHERE id = ?').get(fachId);
  // Komponenten-Unterfach: direkt eingetragene Gesamtpunkte (Direkteingabe) ersetzen die berechneten Leistungspunkte.
  if (fach?.spa_komponente) {
    const direkt = db.prepare('SELECT note, ntg FROM halbjahr_endnoten WHERE fach_id = ? AND schueler_id = ? AND halbjahr = ?')
      .get(fachId, schuelerId, `${halbjahrNr}. Halbjahr`);
    if (direkt) return direkt.ntg || direkt.note === null ? null : Math.round(direkt.note * 100) / 100;
  }
  const punkte = punkteAusIhkNote(berechneGesamtnoteEinerPerson(fachId, `${halbjahrNr}. Halbjahr`, schuelerId));
  if (punkte === null) return fach && !fach.ist_kurs ? kursPunkteFuerSpaFach(db, fachId, halbjahrNr, schuelerId) : null;
  const prozent = fach ? verrechnungsProzent(fach.klasse_id, `${halbjahrNr}. Halbjahr`, fach) : 0;
  const vorher = prozent ? leistungsPunkte(db, fachId, halbjahrNr - 1, schuelerId) : null;
  return Math.round(wendeVerrechnungAn(punkte, vorher, prozent) * 100) / 100;
}

/** Gewählte Komponente, in die die Leistungsnote bei Fächern mit Komponenten einfließt (oder null). */
export function leistungsZiel(db, fachId, halbjahrNr) {
  return db.prepare('SELECT komponente_schluessel FROM spa_leistung_ziele WHERE fach_id = ? AND halbjahr = ?')
    .get(fachId, halbjahrNr)?.komponente_schluessel ?? null;
}

/** Setzt/entfernt (leerer Wert) die Ziel-Komponente. */
export function setzeLeistungsZiel(db, fachId, halbjahrNr, komponente) {
  if (!komponente) {
    db.prepare('DELETE FROM spa_leistung_ziele WHERE fach_id = ? AND halbjahr = ?').run(fachId, halbjahrNr);
    return;
  }
  db.prepare(`
    INSERT INTO spa_leistung_ziele (fach_id, halbjahr, komponente_schluessel) VALUES (?, ?, ?)
    ON CONFLICT(fach_id, halbjahr) DO UPDATE SET komponente_schluessel = excluded.komponente_schluessel
  `).run(fachId, halbjahrNr, komponente);
}

/**
 * Kurs-Spiegelung: Ein mit dem SPA-Fach verknüpfter Kurs (spa_fach_kurse, z. B. WPK-Kurs, Englisch-Kurs) liefert die Leistungspunkte, wenn das SPA-Fach selbst
 * für diese Person/dieses Halbjahr nichts hat. Gilt nur für Personen, die im Kurs UND im SPA-Fach stehen. Das Halbjahr des SPA-Fachs wird über das Schuljahr
 * auf das Halbjahr des Kurses umgerechnet. Direkt im Kurs eingetragene Endnoten haben Vorrang vor den berechneten Noten des Kurses.
 * @returns {number|null} Punkte 0-15
 */
export function kursPunkteFuerSpaFach(db, spaFachId, halbjahrNr, schuelerId) {
  return kursErgebnisFuerSpaFach(db, spaFachId, halbjahrNr, schuelerId)?.punkte ?? null;
}

/**
 * Wie kursPunkteFuerSpaFach, liefert aber auch den Kurs selbst (für die Spalte "Kurs"/"WPK" in den Klassenlisten):
 * { kursId, kursName, punkte (0-15 oder null), wert (Kurs-Note bzw. -Punkte, wie im Kurs geführt, oder null), einheit ('Note'|'Punkte') }.
 * Gibt es für die Person einen verknüpften Kurs, der in diesem Schuljahr läuft, kommt immer ein Ergebnis zurück (auch ohne Note); sonst null.
 * Hat die Person mehrere verknüpfte Kurse, gewinnt der erste mit Note, sonst der erste.
 */
export function kursErgebnisFuerSpaFach(db, spaFachId, halbjahrNr, schuelerId) {
  const kurse = db.prepare(`
    SELECT f.id, f.name, k.notenschluessel, k.id AS huelle_id FROM spa_fach_kurse sk
    JOIN faecher f ON f.id = sk.kurs_fach_id JOIN klassen k ON k.id = f.klasse_id
    JOIN fach_teilnehmer ft ON ft.fach_id = f.id AND ft.schueler_id = ?
    WHERE sk.spa_fach_id = ? ORDER BY f.id
  `).all(schuelerId, spaFachId);
  if (!kurse.length) return null;
  const klasseId = db.prepare('SELECT klasse_id FROM faecher WHERE id = ?').get(spaFachId)?.klasse_id;
  const sjStart = klasseId ? klassenLaufzeit(klasseId)?.schuljahre[Math.floor((halbjahrNr - 1) / 2)]?.startJahr : null;
  if (sjStart === null || sjStart === undefined) return null;
  const punkte = (wert) => Math.round(Math.max(0, Math.min(15, wert)) * 100) / 100;
  let erster = null;
  for (const kurs of kurse) {
    const lz = klassenLaufzeit(kurs.huelle_id);
    const idx = lz ? sjStart - lz.einschulungJahr : -1;
    if (!lz || idx < 0 || idx >= lz.jahre) continue; // Der Kurs läuft in diesem Schuljahr nicht
    const kursHj = `${idx * 2 + ((halbjahrNr - 1) % 2) + 1}. Halbjahr`;
    const ohneNote = { kursId: kurs.id, kursName: kurs.name, punkte: null, wert: null, einheit: kurs.notenschluessel === 'IHK' ? 'Note' : 'Punkte' };
    erster = erster ?? ohneNote;
    const direkt = db.prepare('SELECT note, ntg FROM halbjahr_endnoten WHERE fach_id = ? AND schueler_id = ? AND halbjahr = ?').get(kurs.id, schuelerId, kursHj);
    // Direkt eingetragene Endnoten (Kurs-Endnote) sind bei BG UND SPA Punkte 0-15 (nur IHK: Note 1-6); aus Klausuren/Unterrichtsleistung berechnete Noten
    // sind bei BG Punkte, bei SPA und IHK Noten 1-6 (SPA bewertet Klausuren nach dem IHK-Schlüssel, siehe oben).
    if (direkt) {
      if (direkt.ntg || direkt.note === null || direkt.note === undefined) continue;
      return {
        kursId: kurs.id, kursName: kurs.name, wert: direkt.note, einheit: kurs.notenschluessel === 'IHK' ? 'Note' : 'Punkte',
        punkte: kurs.notenschluessel === 'IHK' ? punkteAusIhkNote(direkt.note) : punkte(direkt.note),
      };
    }
    const note = berechneGesamtnoteEinerPerson(kurs.id, kursHj, schuelerId);
    if (note === null || note === undefined) continue;
    return {
      kursId: kurs.id, kursName: kurs.name, wert: Math.round(note * 100) / 100, einheit: kurs.notenschluessel === 'BG' ? 'Punkte' : 'Note',
      punkte: kurs.notenschluessel === 'BG' ? punkte(note) : punkteAusIhkNote(note),
    };
  }
  return erster;
}
