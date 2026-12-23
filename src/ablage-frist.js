/**
 * Löschschutz und Frist für die Sammelklasse „Ohne Klasse“.
 *
 * Wer dort landet (Klasse gelöscht, Person aus der Klasse gelöscht oder dorthin versetzt), kann in Fächern und Kursen noch eingetragen sein. Die
 * Lehrkräfte dieser Fächer werden benachrichtigt (Startseite, Seite /teacher/ohne-klasse) und nehmen die Person dort aus ihren Fächern. Erst wenn
 * ALLE das getan haben, beginnt die Frist von 30 Tagen (schueler.ablage_frist_ab); danach wird die Person samt aller Noten endgültig gelöscht.
 * Bis dahin lässt sie sich über „Aus Ohne Klasse übernehmen“ in eine Klasse holen. Der Admin kann jederzeit sofort endgültig löschen (mit Warnhinweis).
 *
 * Ein Fach hält die Frist auf, solange die Person dort Teilnehmer/in ist ODER Noten hat und nicht jede (aktive) Lehrkraft des Fachs zugestimmt hat
 * (Tabelle ablage_freigaben). Die Noten zählen mit, weil auch die Klassenleitung oder ein Skript die Teilnahme beenden kann -- das ist keine
 * Zustimmung der Lehrkraft, von der die Noten stammen. Noten in einem Fach ohne Lehrkraft halten die Frist auf, bis der Admin entscheidet.
 *
 * Trigger in src/db.js setzen beim Klassenwechsel ablage_seit (seit wann in „Ohne Klasse“) und verwerfen Frist und Zustimmungen.
 */

import { getDb } from './db.js';
import { NOTEN_EINTRAEGE } from './loeschschutz.js';

export const ABLAGE_FRIST_TAGE = 30;
const TAG_MS = 24 * 60 * 60 * 1000;

const alsSqlZeit = (datum) => datum.toISOString().slice(0, 19).replace('T', ' ');

/** Zeitpunkt der endgültigen Löschung (ISO-Text), oder null, solange keine Frist läuft. `fristAb` ist UTC, "JJJJ-MM-TT hh:mm:ss". */
export function ablageLoeschdatum(fristAb) {
  if (!fristAb) return null;
  const t = Date.parse(`${String(fristAb).replace(' ', 'T')}Z`);
  return Number.isNaN(t) ? null : new Date(t + ABLAGE_FRIST_TAGE * TAG_MS).toISOString();
}

/** Deutsches Datum (TT.MM.JJJJ) der Löschung, für die Anzeige. */
export function ablageLoeschdatumText(fristAb) {
  const iso = ablageLoeschdatum(fristAb);
  return iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '';
}

/** Aktive Lehrkräfte eines Fachs; hat es selbst keine, zählen die seiner Unterfächer bzw. seines übergeordneten Fachs. */
function lehrkraefteFuer(fach) {
  const abfrage = (wo, ...werte) => getDb().prepare(`
    SELECT DISTINCT u.id, COALESCE(NULLIF(u.display_name, ''), u.username) AS name
    FROM fach_zuweisungen fz JOIN users u ON u.id = fz.user_id
    WHERE u.active = 1 AND fz.fach_id IN (${wo}) ORDER BY name
  `).all(...werte);
  const direkt = abfrage('?', fach.fach_id);
  return direkt.length ? direkt : abfrage('SELECT id FROM faecher WHERE parent_fach_id = ? OR id = ?', fach.fach_id, fach.parent_fach_id ?? -1);
}

/**
 * Wer hält die Frist auf? Für alle Personen in „Ohne Klasse“ (oder nur `schuelerId`).
 * @returns {Map<number, Array<{fach_id, fach, klasse, hatNoten, lehrkraefte: {id, name}[], offen: {id, name}[], nurAdmin: boolean}>>}
 *   Jede Person ist enthalten; eine leere Liste heißt: nichts hält die Frist auf. `offen` = Lehrkräfte, die noch nicht entfernt haben.
 */
export function ladeAblageBlockierungen(schuelerId = null) {
  const db = getDb();
  const personen = `SELECT s.id FROM schueler s JOIN klassen k ON k.id = s.klasse_id WHERE k.ist_ablage = 1${schuelerId === null ? '' : ' AND s.id = @s'}`;
  const p = schuelerId === null ? {} : { s: Number(schuelerId) };
  const ergebnis = new Map(db.prepare(personen).all(p).map((r) => [r.id, []]));
  if (!ergebnis.size) return ergebnis;
  const zeilen = db.prepare(`
    WITH p AS (${personen}), e AS (
      SELECT schueler_id, fach_id, 0 AS noten FROM fach_teilnehmer WHERE schueler_id IN (SELECT id FROM p)
      UNION ALL SELECT schueler_id, fach_id, 1 AS noten FROM (${NOTEN_EINTRAEGE}) WHERE schueler_id IN (SELECT id FROM p)
    )
    SELECT e.schueler_id, e.fach_id, MAX(e.noten) AS noten, f.name AS fach, f.parent_fach_id, f.ist_kurs, k.name AS klasse
    FROM e JOIN faecher f ON f.id = e.fach_id JOIN klassen k ON k.id = f.klasse_id
    GROUP BY e.schueler_id, e.fach_id ORDER BY f.ist_kurs, k.name, f.name
  `).all(p);
  const freigaben = new Set(db.prepare('SELECT schueler_id, fach_id, user_id FROM ablage_freigaben').all().map((r) => `${r.schueler_id}|${r.fach_id}|${r.user_id}`));
  const jeFach = new Map();
  for (const z of zeilen) {
    if (!jeFach.has(z.fach_id)) jeFach.set(z.fach_id, lehrkraefteFuer(z));
    const lehrkraefte = jeFach.get(z.fach_id);
    const offen = lehrkraefte.filter((l) => !freigaben.has(`${z.schueler_id}|${z.fach_id}|${l.id}`));
    const nurAdmin = !lehrkraefte.length && Boolean(z.noten);
    if (!offen.length && !nurAdmin) continue;
    ergebnis.get(z.schueler_id).push({
      fach_id: z.fach_id, fach: z.fach, klasse: z.ist_kurs ? 'Kurs' : z.klasse, hatNoten: Boolean(z.noten), lehrkraefte, offen, nurAdmin,
    });
  }
  return ergebnis;
}

/**
 * Startet bzw. stoppt die Frist je nach Stand: Hält niemand mehr auf, läuft sie ab jetzt (eine laufende wird nicht neu gestartet); ist die Person
 * (wieder) in einem Fach eingetragen, entfällt sie.
 * @returns {Map} die Blockierungen, siehe ladeAblageBlockierungen()
 */
export function aktualisiereAblageFrist(schuelerId = null, heute = new Date()) {
  const db = getDb();
  const blockierungen = ladeAblageBlockierungen(schuelerId);
  const starte = db.prepare('UPDATE schueler SET ablage_frist_ab = ? WHERE id = ? AND ablage_frist_ab IS NULL');
  const stoppe = db.prepare('UPDATE schueler SET ablage_frist_ab = NULL WHERE id = ? AND ablage_frist_ab IS NOT NULL');
  db.transaction(() => {
    for (const [id, liste] of blockierungen) {
      if (liste.length) stoppe.run(id);
      else starte.run(alsSqlZeit(heute), id);
    }
  })();
  return blockierungen;
}

/** Stand einer Person nach Aktualisierung der Frist: { blockierungen, loeschdatum (ISO oder null) }; null, wenn sie nicht in „Ohne Klasse“ steht. */
export function ablageStand(schuelerId) {
  const blockierungen = aktualisiereAblageFrist(schuelerId).get(Number(schuelerId));
  if (!blockierungen) return null;
  return { blockierungen, loeschdatum: ablageLoeschdatum(getDb().prepare('SELECT ablage_frist_ab FROM schueler WHERE id = ?').get(schuelerId).ablage_frist_ab) };
}

/** „Mathe (IT26A): Müller, Meier · Religion (Kurs): Schmidt“ -- wer die Person noch eingetragen hat. */
export function blockierungenText(blockierungen) {
  return blockierungen.map((b) => `${b.fach} (${b.klasse}): ${b.nurAdmin ? 'ohne Lehrkraft, nur Admin' : b.offen.map((l) => l.name).join(', ')}`).join(' · ');
}

/** Personen in „Ohne Klasse“, die diese Lehrkraft noch in ihren Fächern hat (Benachrichtigung und Seite /teacher/ohne-klasse). */
export function ablagePersonenVon(userId, blockierungen = ladeAblageBlockierungen()) {
  const meine = [...blockierungen].map(([id, liste]) => ({
    id,
    faecher: liste.filter((b) => b.offen.some((l) => l.id === userId)),
    andere: [...new Set(liste.flatMap((b) => b.offen).filter((l) => l.id !== userId).map((l) => l.name))],
  })).filter((x) => x.faecher.length);
  const person = getDb().prepare('SELECT nachname, vorname, ablage_seit FROM schueler WHERE id = ?');
  return meine.map((x) => ({ ...x, ...person.get(x.id) }))
    .sort((a, b) => a.nachname.localeCompare(b.nachname, 'de') || a.vorname.localeCompare(b.vorname, 'de'));
}

/** Anzahl der Personen, bei denen nur noch der Admin entscheiden kann (Noten in Fächern ohne Lehrkraft). */
export function ablageNurAdmin(blockierungen = ladeAblageBlockierungen()) {
  return [...blockierungen.values()].filter((liste) => liste.some((b) => b.nurAdmin)).length;
}

/**
 * Die Lehrkraft nimmt Personen aus „Ohne Klasse“ aus ihren Fächern (= ihre Zustimmung zur Löschung nach der Frist). Haben alle Lehrkräfte eines Fachs
 * zugestimmt, endet dort auch die Teilnahme. Die Noten bleiben bis zum Ablauf der Frist gespeichert.
 * @param {number[]|null} fachIds nur diese Fächer (null = alle eigenen)
 * @returns {{personen: number, fristLaeuft: number}}
 */
export function entferneAusMeinenFaechern(userId, schuelerIds, fachIds = null) {
  const db = getDb();
  const freigabe = db.prepare('INSERT OR IGNORE INTO ablage_freigaben (schueler_id, fach_id, user_id) VALUES (?, ?, ?)');
  const austragen = db.prepare('DELETE FROM fach_teilnehmer WHERE schueler_id = ? AND fach_id = ?');
  let personen = 0;
  let fristLaeuft = 0;
  db.transaction(() => {
    for (const id of new Set(schuelerIds)) {
      const meine = (ladeAblageBlockierungen(id).get(id) || [])
        .filter((b) => b.offen.some((l) => l.id === userId) && (fachIds === null || fachIds.includes(b.fach_id)));
      if (!meine.length) continue;
      for (const b of meine) {
        freigabe.run(id, b.fach_id, userId);
        if (b.offen.length === 1) austragen.run(id, b.fach_id);
      }
      personen += 1;
      if (!aktualisiereAblageFrist(id).get(id).length) fristLaeuft += 1;
    }
  })();
  return { personen, fristLaeuft };
}

/**
 * Löscht alle Personen in „Ohne Klasse“, deren 30 Tage um sind (samt Noten, per ON DELETE CASCADE). Der Stand wird vorher neu geprüft: Wer (wieder)
 * in einem Fach eingetragen ist, wird nicht gelöscht.
 * @returns {number[]} IDs der gelöschten Personen
 */
export function loescheAbgelaufenePersonenInAblage(heute = new Date()) {
  const db = getDb();
  const blockierungen = aktualisiereAblageFrist(null, heute);
  const grenze = alsSqlZeit(new Date(heute.getTime() - ABLAGE_FRIST_TAGE * TAG_MS));
  const abgelaufen = db.prepare('SELECT 1 FROM schueler WHERE id = ? AND ablage_frist_ab IS NOT NULL AND ablage_frist_ab <= ?');
  const ids = [...blockierungen.keys()].filter((id) => abgelaufen.get(id, grenze));
  const del = db.prepare('DELETE FROM schueler WHERE id = ?');
  db.transaction(() => { for (const id of ids) del.run(id); })();
  return ids;
}
