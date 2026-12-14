/**
 * Ein Fach in eine andere Klasse verschieben (API: POST /faecher/{id}/verschieben).
 *
 * Verschoben werden nur normale Fächer samt ihren Unterfächern, mit allen Klausuren, Leistungen und Noten. Die Halbjahre eines Fachs sind
 * ab der Einschulung der Klasse gezählt -- deshalb müssen Quell- und Zielklasse denselben Notenschlüssel (bei SPA: Bildungsgang) und dasselbe
 * Einschulungsjahr haben, sonst würde „1. Halbjahr“ plötzlich ein anderes Schuljahr meinen. Teilnehmer/innen des Fachs bleiben erhalten (ihre
 * Noten hängen an ihnen); zusätzlich werden die aktiven Personen der Zielklasse aufgenommen, wie bei einem neu angelegten Fach.
 */

import { getDb } from './db.js';
import { klassenLaufzeit } from './klassen-jahre.js';
import { seedeTeilnehmerAusKlasse } from './fach-teilnehmer.js';

/** @returns {{ok: true, fach: object, ziel: object, unterfaecher: number} | {ok: false, status: number, code: string, fehler: string}} */
export function pruefeFachVerschieben(fachId, zielKlasseId) {
  const db = getDb();
  const fach = db.prepare('SELECT * FROM faecher WHERE id = ?').get(fachId);
  if (!fach) return { ok: false, status: 404, code: 'not_found', fehler: 'Fach nicht gefunden.' };
  if (fach.ist_kurs) return { ok: false, status: 409, code: 'nicht_unterstuetzt', fehler: 'Kurse gehören keiner Klasse an und lassen sich nicht verschieben.' };
  if (fach.spa_fach_key || fach.spa_komponente) return { ok: false, status: 409, code: 'nicht_unterstuetzt', fehler: 'Vorgegebene SPA-Fächer und -Komponenten lassen sich nicht verschieben.' };
  if (fach.parent_fach_id) return { ok: false, status: 409, code: 'nicht_unterstuetzt', fehler: 'Ein Unterfach wandert mit seinem Fach -- bitte das übergeordnete Fach verschieben.' };
  const quelle = db.prepare('SELECT * FROM klassen WHERE id = ?').get(fach.klasse_id);
  const ziel = Number.isInteger(zielKlasseId) ? db.prepare('SELECT * FROM klassen WHERE id = ?').get(zielKlasseId) : null;
  if (!ziel || ziel.ist_kurs_huelle || ziel.ist_ablage) return { ok: false, status: 404, code: 'not_found', fehler: 'Zielklasse nicht gefunden.' };
  if (ziel.id === quelle.id) return { ok: false, status: 409, code: 'gleiche_klasse', fehler: 'Das Fach gehört schon zu dieser Klasse.' };
  if (ziel.notenschluessel !== quelle.notenschluessel || (quelle.notenschluessel === 'SPA' && (quelle.spa_bildungsgang ?? '') !== (ziel.spa_bildungsgang ?? ''))) {
    return { ok: false, status: 409, code: 'notenschluessel', fehler: 'Die Zielklasse hat einen anderen Notenschlüssel (bei SPA: anderen Bildungsgang).' };
  }
  if (klassenLaufzeit(quelle.id)?.einschulungJahr !== klassenLaufzeit(ziel.id)?.einschulungJahr) {
    return { ok: false, status: 409, code: 'einschulung', fehler: 'Die Klassen haben unterschiedliche Einschulungsjahre -- die Halbjahre des Fachs würden auf ein anderes Schuljahr zeigen.' };
  }
  const kinder = db.prepare('SELECT id, name FROM faecher WHERE parent_fach_id = ?').all(fach.id);
  const namen = [fach.name, ...kinder.map((k) => k.name)];
  const vergeben = db.prepare(`SELECT name FROM faecher WHERE klasse_id = ? AND name IN (${namen.map(() => '?').join(', ')})`).all(ziel.id, ...namen).map((r) => r.name);
  if (vergeben.length) return { ok: false, status: 409, code: 'name_vergeben', fehler: `In der Zielklasse gibt es schon ein Fach „${vergeben[0]}“ -- bitte erst umbenennen.` };
  return { ok: true, fach, quelle, ziel, unterfaecher: kinder.length };
}

/** Führt das Verschieben aus (nach pruefeFachVerschieben). */
export function verschiebeFach(fachId, zielKlasseId) {
  const p = pruefeFachVerschieben(fachId, zielKlasseId);
  if (!p.ok) return p;
  const db = getDb();
  db.transaction(() => {
    const ids = [p.fach.id, ...db.prepare('SELECT id FROM faecher WHERE parent_fach_id = ?').all(p.fach.id).map((k) => k.id)];
    for (const id of ids) {
      db.prepare('UPDATE faecher SET klasse_id = ? WHERE id = ?').run(p.ziel.id, id);
      seedeTeilnehmerAusKlasse(id, p.ziel.id);
    }
  })();
  return p;
}
