/**
 * Wechsel des Schlüsseltyps einer Klasse (IHK <-> BG, und durch die Administration von/auf SPA): gemeinsame Ausführung für die
 * Administration (routes/admin.js) und die Klassenleitung (routes/teacher.js). Rechte und Sonderfälle prüfen die Routen vorher.
 *
 * Klausur- und Zusatzleistungsnoten werden aus den Punkten neu berechnet; direkt eingetragene Endnoten und Konferenznoten bleiben
 * unverändert (alte Skala) und werden im Protokoll gezählt -- die Lehrkräfte der Klasse sehen dazu einen Hinweis
 * (src/notenschluessel.js, klassenWechselHinweiseFuer). Fächer mit automatischem Sync werden sofort neu synchronisiert.
 */

import { getDb } from './db.js';
import { protokolliereKlassenWechsel, markiereKlassenHinweisGelesen } from './notenschluessel.js';
import { syncFach } from './noten-sync.js';
import { seedeSpaFaecher } from './spa-noten-service.js';

/**
 * @param {{ klasse: object, ns: string, csv?: string, userId: number, spaBildungsgang?: string }} p
 * @returns {{ protokoll: { id: number, endnoten: number, konferenznoten: number }, angelegteSpaFaecher: string[] }}
 */
export function fuehreSchluesselWechselAus({ klasse, ns, csv = '', userId, spaBildungsgang = '' }) {
  const db = getDb();
  let angelegteSpaFaecher = [];
  if (ns === 'SPA') {
    db.prepare('UPDATE klassen SET notenschluessel = ?, notenschluessel_csv = ?, spa_bildungsgang = ? WHERE id = ?').run('SPA', '', spaBildungsgang, klasse.id);
    angelegteSpaFaecher = seedeSpaFaecher(db, klasse.id, spaBildungsgang, userId, null, { zuweisen: false });
  } else {
    db.prepare('UPDATE klassen SET notenschluessel = ?, notenschluessel_csv = ? WHERE id = ?').run(ns, csv, klasse.id);
  }
  const protokoll = protokolliereKlassenWechsel(klasse.id, klasse.notenschluessel, ns, userId);
  // Wer den Wechsel selbst vornimmt, braucht den Hinweis nicht mehr.
  markiereKlassenHinweisGelesen(userId, [protokoll.id]);
  const syncs = db.prepare(`
    SELECT m.fach_id, m.halbjahr, MIN(z.user_id) AS user_id FROM fach_sync_meta m
    JOIN faecher f ON f.id = m.fach_id JOIN fach_zuweisungen z ON z.fach_id = f.id AND z.auto_sync = 1
    WHERE f.klasse_id = ? GROUP BY m.fach_id, m.halbjahr
  `).all(klasse.id);
  for (const sy of syncs) { try { syncFach(sy.fach_id, sy.halbjahr, sy.user_id); } catch { /* wird beim nächsten Sync nachgeholt */ } }
  return { protokoll, angelegteSpaFaecher };
}
