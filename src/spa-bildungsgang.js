/**
 * Bildungsgang einer SPA-Klasse wechseln (SPA regulär <-> SPA PiA). Nur die Administration (Route /admin/klassen/:id/spa-bildungsgang,
 * API PUT /klassen/{id}/spa-bildungsgang).
 *
 * Der Bildungsgang bestimmt das Bewertungsschema der festen SPA-Fächer (src/spa-schema.js; Unterschiede: Praxis und Blockpraxis, Lernfeld 4
 * abschaltbar bei PiA). Eingaben und Noten hängen an Fach, Person und Halbjahr und bleiben beim Wechsel erhalten. Im Einzelnen:
 *  - Fächer, deren Schema sich zwischen den Bildungsgängen unterscheidet und die eine gespeicherte (Vorlagen-)Kopie haben, werden auf den
 *    Standard des neuen Bildungsgangs zurückgesetzt (sonst würde der Wechsel dort nichts ändern);
 *  - Fächer, die es im neuen Bildungsgang gibt, aber noch nicht in der Klasse (z. B. Blockpraxis bei PiA), werden angelegt;
 *  - Fächer, die es im neuen Bildungsgang nicht gibt (z. B. Blockpraxis bei regulär): ohne Eingaben werden sie entfernt; mit Eingaben
 *    verhindert das den Wechsel (die Daten gingen sonst aus dem Notenspiegel verloren).
 */

import { getDb } from './db.js';
import { BILDUNGSGAENGE, spaSchemaFuer, spaFaecherFuerBildungsgang } from './spa-schema.js';
import { seedeSpaFaecher } from './spa-noten-service.js';

export const bildungsgangText = (schluessel) => BILDUNGSGAENGE.find((b) => b.schluessel === schluessel)?.bezeichnung ?? 'SPA';

/** Anzeigetext des Notenschlüssels einer Klasse: bei SPA mit Bildungsgang („SPA (regulär)“, „SPA PiA“). */
export function notenschluesselText(klasse) {
  if (!klasse) return '';
  return klasse.notenschluessel === 'SPA' && klasse.spa_bildungsgang ? bildungsgangText(klasse.spa_bildungsgang) : klasse.notenschluessel;
}

const gleich = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Fächer mit Eingaben (sonst darf es wegfallen)? */
function hatEingaben(db, fachId) {
  return Boolean(db.prepare(`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM spa_eingaben WHERE fach_id = ?)
      OR EXISTS (SELECT 1 FROM spa_komponenten_noten WHERE fach_id = ?)
      OR EXISTS (SELECT 1 FROM halbjahr_endnoten WHERE fach_id = ?)
      OR EXISTS (SELECT 1 FROM klausuren WHERE fach_id = ?)
      OR EXISTS (SELECT 1 FROM unterrichtsleistungen WHERE fach_id = ?)
  `).get(fachId, fachId, fachId, fachId, fachId));
}

/**
 * @param {{ klasse: object, bildungsgang: string, userId: number, nurPruefen?: boolean }} p
 * @returns {{ok: true, vorher: string, neu: string, zurueckgesetzt: string[], angelegt: string[], entfernt: string[]}
 *   | {ok: false, status: number, fehler: string}}
 */
export function wechsleSpaBildungsgang({ klasse, bildungsgang, userId, nurPruefen = false }) {
  const db = getDb();
  if (klasse.notenschluessel !== 'SPA') return { ok: false, status: 409, fehler: 'Das ist keine SPA-Klasse.' };
  if (!BILDUNGSGAENGE.some((b) => b.schluessel === bildungsgang)) return { ok: false, status: 422, fehler: `Unbekannter Bildungsgang (erlaubt: ${BILDUNGSGAENGE.map((b) => b.schluessel).join(', ')}).` };
  if (bildungsgang === klasse.spa_bildungsgang) return { ok: false, status: 409, fehler: `Die Klasse ist schon „${bildungsgangText(bildungsgang)}“.` };

  const faecher = db.prepare('SELECT * FROM faecher WHERE klasse_id = ? AND spa_fach_key IS NOT NULL AND parent_fach_id IS NULL').all(klasse.id);
  const wegfallend = faecher.filter((f) => spaSchemaFuer(f.spa_fach_key, bildungsgang).length === 0);
  const blockiert = wegfallend.filter((f) => hatEingaben(db, f.id));
  if (blockiert.length) {
    return { ok: false, status: 409, fehler: `Im Bildungsgang „${bildungsgangText(bildungsgang)}“ gibt es ${blockiert.map((f) => `„${f.name}“`).join(', ')} nicht, es stehen aber schon Eingaben darin. Bitte zuerst die Eingaben entfernen.` };
  }
  const zuruecksetzen = faecher.filter((f) => f.spa_schema && !wegfallend.includes(f)
    && !gleich(spaSchemaFuer(f.spa_fach_key, klasse.spa_bildungsgang), spaSchemaFuer(f.spa_fach_key, bildungsgang)));
  const vorhandeneKeys = new Set(faecher.map((f) => f.spa_fach_key));
  const anzulegen = spaFaecherFuerBildungsgang(bildungsgang).filter((f) => !vorhandeneKeys.has(f.schluessel)).map((f) => f.name);
  const bericht = { ok: true, vorher: klasse.spa_bildungsgang, neu: bildungsgang, zurueckgesetzt: zuruecksetzen.map((f) => f.name), angelegt: anzulegen, entfernt: wegfallend.map((f) => f.name) };
  if (nurPruefen) return bericht;

  db.transaction(() => {
    db.prepare('UPDATE klassen SET spa_bildungsgang = ? WHERE id = ?').run(bildungsgang, klasse.id);
    for (const f of zuruecksetzen) db.prepare('UPDATE faecher SET spa_schema = NULL WHERE id = ?').run(f.id);
    for (const f of wegfallend) db.prepare('DELETE FROM faecher WHERE id = ?').run(f.id);
    seedeSpaFaecher(db, klasse.id, bildungsgang, userId, null, { zuweisen: false });
  })();
  return bericht;
}
