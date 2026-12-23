/**
 * Warnseite vor dem endgültigen Löschen von Personen durch den Admin. Er darf immer sofort löschen -- auch wenn noch Lehrkräfte die Person in ihren
 * Fächern haben --, sieht vorher aber, wessen Noten verloren gehen, und den Verweis auf die 30-Tage-Regel (src/ablage-frist.js). Die Prüfung liegt
 * auf dem Server: Ohne `bestaetigt=1` wird nicht gelöscht, auch nicht ohne JavaScript oder bei einem direkten Aufruf.
 */

import { getDb } from './db.js';
import { ABLAGE_FRIST_TAGE, aktualisiereAblageFrist, blockierungenText, ablageLoeschdatumText } from './ablage-frist.js';
import { fremdeNotenDerPerson } from './loeschschutz.js';

/** Personen (Zeilen mit id, nachname, vorname) mit dem, was beim sofortigen Löschen verloren geht. */
function personenMitFolgen(personen, user) {
  const blockierungen = aktualisiereAblageFrist();
  const frist = getDb().prepare('SELECT ablage_frist_ab FROM schueler WHERE id = ?');
  return personen.map((p) => {
    const inAblage = blockierungen.has(p.id);
    const offen = blockierungen.get(p.id) || [];
    return {
      id: p.id, name: `${p.nachname}, ${p.vorname}`, inAblage,
      eingetragen: blockierungenText(offen),
      loeschdatum: inAblage ? ablageLoeschdatumText(frist.get(p.id)?.ablage_frist_ab) : '',
      // Auch der Admin soll sehen, dass es Noten anderer sind (fremdeNotenDerPerson nimmt Admins sonst aus).
      noten: fremdeNotenDerPerson({ id: user.id, isAdmin: false }, p.id),
    };
  });
}

/**
 * true = darf weitergehen (bestätigt oder nichts betroffen); false = die Warnseite wurde gesendet.
 * @param {{titel: string, personen: object[], zurueck: string, versetzbar?: boolean}} angaben
 */
export async function loeschungBestaetigt(request, reply, { titel, personen, zurueck, versetzbar = false }) {
  if (request.body?.bestaetigt === '1' || !personen.length) return true;
  await reply.viewEjs('endgueltig_loeschen.ejs', {
    user: request.user, titel, personen: personenMitFolgen(personen, request.user), aktion: request.url.split('?')[0], zurueck, versetzbar, tage: ABLAGE_FRIST_TAGE,
  });
  return false;
}

export const personZumLoeschen = (id) => getDb().prepare('SELECT id, nachname, vorname, klasse_id FROM schueler WHERE id = ?').all(id);
export const personenDerKlasse = (klasseId) => getDb().prepare('SELECT id, nachname, vorname FROM schueler WHERE klasse_id = ? ORDER BY nachname, vorname').all(klasseId);
export const personenDesSchuljahrs = (schuljahrId) => getDb().prepare(`
  SELECT s.id, s.nachname, s.vorname FROM schueler s JOIN klassen k ON k.id = s.klasse_id WHERE k.schuljahr_id = ? ORDER BY s.nachname, s.vorname
`).all(schuljahrId);
