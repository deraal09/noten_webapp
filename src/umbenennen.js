/**
 * Klasse bzw. Kurs umbenennen (gemeinsam für die Oberfläche und die API): Prüfungen und Speichern. Der Name steht nur einmal in der Klasse und
 * gilt damit sofort für alle, die in der Klasse eingetragen sind. Je Schuljahr muss er eindeutig sein.
 */

import { getDb } from './db.js';
import { ladeUnterfaecher, UNTERFACH_TRENNER } from './unterfaecher.js';
import { gibKlassennamenFrei } from './klassennamen.js';
import { pruefeKlassenname } from './klassennamen-regel.js';
import { parseSchuljahr } from './schuljahr-utils.js';

export const MAX_KLASSENNAME = 60;

/**
 * @param {{id: number, name: string, schuljahr_id: number}} klasse
 * @param {unknown} rohName
 * @param {{speichern?: boolean}} [optionen] speichern: false = nur prüfen
 * @returns {{ok: true, alt: string, neu: string, geaendert: boolean} | {ok: false, fehler: string}}
 */
export function benenneKlasseUm(klasse, rohName, { speichern = true } = {}) {
  let name = String(rohName ?? '').trim();
  if (!name) return { ok: false, fehler: 'Bitte einen Namen angeben.' };
  if (!klasse.ist_ablage && !klasse.ist_kurs_huelle && name !== klasse.name) {
    // Strikte Namensvorgabe (Schulart + Einschulungsjahr + optional Buchstabe), gemessen am Einschulungsjahr der Klasse
    const bez = getDb().prepare('SELECT bezeichnung FROM schuljahre WHERE id = ?').get(klasse.schuljahr_id)?.bezeichnung;
    const einschulungJahr = klasse.einschulung_jahr ?? parseSchuljahr(bez)?.startJahr ?? null;
    const geprueft = pruefeKlassenname(name, { einschulungJahr });
    if (!geprueft.ok) return { ok: false, fehler: geprueft.fehler };
    name = geprueft.name;
  }
  if (name.length > MAX_KLASSENNAME) return { ok: false, fehler: `Der Name ist zu lang (höchstens ${MAX_KLASSENNAME} Zeichen).` };
  if (name.startsWith('__')) return { ok: false, fehler: 'Der Name darf nicht mit „__“ beginnen.' };
  if (name === klasse.name) return { ok: true, alt: klasse.name, neu: name, geaendert: false };
  if (getDb().prepare('SELECT 1 FROM klassen WHERE schuljahr_id = ? AND name = ? COLLATE NOCASE AND id != ? AND papierkorb_ab IS NULL').get(klasse.schuljahr_id, name, klasse.id)) {
    return { ok: false, fehler: `Im Schuljahr gibt es schon eine Klasse „${name}“.` };
  }
  if (speichern) {
    gibKlassennamenFrei(klasse.schuljahr_id, name, klasse.id); // eine Klasse im Papierkorb mit diesem Namen weicht
    getDb().prepare('UPDATE klassen SET name = ? WHERE id = ?').run(name, klasse.id);
  }
  return { ok: true, alt: klasse.name, neu: name, geaendert: true };
}

export const MAX_KURSNAME = 100;

/**
 * Kurs (Fach mit ist_kurs = 1) umbenennen; die Namen eventueller Unterfächer ziehen mit.
 * @returns {{ok: true, alt: string, neu: string, geaendert: boolean} | {ok: false, fehler: string}}
 */
export function benenneKursUm(fach, rohName, { speichern = true } = {}) {
  const name = String(rohName ?? '').trim();
  if (!name) return { ok: false, fehler: 'Bitte einen Namen angeben.' };
  if (name.length > MAX_KURSNAME) return { ok: false, fehler: `Der Name ist zu lang (höchstens ${MAX_KURSNAME} Zeichen).` };
  if (name === fach.name) return { ok: true, alt: fach.name, neu: name, geaendert: false };
  if (speichern) {
    try {
      const db = getDb();
      db.transaction(() => {
        db.prepare('UPDATE faecher SET name = ? WHERE id = ?').run(name, fach.id);
        for (const u of ladeUnterfaecher(fach.id)) db.prepare('UPDATE faecher SET name = ? WHERE id = ?').run(`${name}${UNTERFACH_TRENNER}${u.kurzname || u.name}`, u.id);
      })();
    } catch {
      return { ok: false, fehler: `Einen Kurs „${name}“ gibt es schon.` };
    }
  }
  return { ok: true, alt: fach.name, neu: name, geaendert: true };
}

/**
 * Normales Fach (kein Kurs, kein SPA-Fach) oder Unterfach umbenennen; die Namen der Unterfächer ziehen mit (`Fach › Unterfach`).
 * @returns {{ok: true, alt: string, neu: string, geaendert: boolean} | {ok: false, fehler: string}}
 */
export function benenneFachUm(fach, rohName, { speichern = true } = {}) {
  const kurz = String(rohName ?? '').trim();
  const grenze = fach.parent_fach_id ? 60 : MAX_KURSNAME;
  if (!kurz) return { ok: false, fehler: 'Bitte einen Namen angeben.' };
  if (kurz.length > grenze) return { ok: false, fehler: `Der Name ist zu lang (höchstens ${grenze} Zeichen).` };
  const db = getDb();
  const eltern = fach.parent_fach_id ? db.prepare('SELECT name FROM faecher WHERE id = ?').get(fach.parent_fach_id) : null;
  const neu = eltern ? `${eltern.name}${UNTERFACH_TRENNER}${kurz}` : kurz;
  if (neu === fach.name) return { ok: true, alt: fach.name, neu, geaendert: false };
  if (speichern) {
    try {
      db.transaction(() => {
        if (eltern) {
          db.prepare('UPDATE faecher SET name = ?, kurzname = ? WHERE id = ?').run(neu, kurz, fach.id);
        } else {
          db.prepare('UPDATE faecher SET name = ? WHERE id = ?').run(kurz, fach.id);
          for (const u of ladeUnterfaecher(fach.id)) db.prepare('UPDATE faecher SET name = ? WHERE id = ?').run(`${kurz}${UNTERFACH_TRENNER}${u.kurzname || u.name}`, u.id);
        }
      })();
    } catch {
      return { ok: false, fehler: `Ein Fach „${neu}“ gibt es in dieser Klasse schon.` };
    }
  }
  return { ok: true, alt: fach.name, neu, geaendert: true };
}
