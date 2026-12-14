/**
 * Frist für die Sammelklasse „Ohne Klasse“: Wer dort landet (Klasse gelöscht, Person aus der Klasse gelöscht oder dorthin versetzt), bleibt 30 Tage
 * und wird danach samt aller Noten endgültig gelöscht -- bis dahin lässt sich die Person über „Aus Ohne Klasse übernehmen“ in eine Klasse holen.
 * Der Zeitpunkt (schueler.ablage_seit) wird von Triggern in src/db.js bei jedem Klassenwechsel gesetzt bzw. gelöscht.
 */

import { getDb } from './db.js';

export const ABLAGE_FRIST_TAGE = 30;
const TAG_MS = 24 * 60 * 60 * 1000;

/** Zeitpunkt, an dem die Person endgültig gelöscht wird (ISO-Text), oder null. `seit` ist datetime('now') (UTC, "JJJJ-MM-TT hh:mm:ss"). */
export function ablageLoeschdatum(seit) {
  if (!seit) return null;
  const t = Date.parse(`${String(seit).replace(' ', 'T')}Z`);
  return Number.isNaN(t) ? null : new Date(t + ABLAGE_FRIST_TAGE * TAG_MS).toISOString();
}

/** Deutsches Datum (TT.MM.JJJJ) der Löschung, für die Anzeige. */
export function ablageLoeschdatumText(seit) {
  const iso = ablageLoeschdatum(seit);
  return iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '';
}

/**
 * Löscht alle Personen in einer Sammelklasse, deren 30 Tage um sind (samt Noten, per ON DELETE CASCADE).
 * @returns {number[]} IDs der gelöschten Personen
 */
export function loescheAbgelaufenePersonenInAblage(heute = new Date()) {
  const db = getDb();
  const grenze = new Date(heute.getTime() - ABLAGE_FRIST_TAGE * TAG_MS).toISOString().slice(0, 19).replace('T', ' ');
  const ids = db.prepare(`
    SELECT s.id FROM schueler s JOIN klassen k ON k.id = s.klasse_id
    WHERE k.ist_ablage = 1 AND s.ablage_seit IS NOT NULL AND s.ablage_seit <= ?
  `).all(grenze).map((r) => r.id);
  const del = db.prepare('DELETE FROM schueler WHERE id = ?');
  db.transaction(() => { for (const id of ids) del.run(id); })();
  return ids;
}
