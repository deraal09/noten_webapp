/**
 * Anfrage, sich zu einem Fach dazuzusetzen, in dem schon Lehrkräfte eingetragen sind (Tabelle fach_anfragen).
 *
 * Ablauf: Eine Lehrkraft (mit LDAP-Zugang) stellt die Anfrage. Entscheiden dürfen die im Fach eingetragenen Lehrkräfte und die Klassenleitung
 * der Klasse; beide sehen die offene Anfrage auf der Startseite. Sobald eine von ihnen bestätigt oder ablehnt, ist sie für alle erledigt
 * und verschwindet dort. Bestätigen trägt die anfragende Person für alle Halbjahre des Fachs ein (wie eine Zuordnung durch die
 * Klassenleitung); die anfragende Person sieht die Antwort auf ihrer Startseite, bis sie sie wegklickt.
 *
 * Für Fächer ohne Lehrkraft braucht es keine Anfrage: dort tragen sich Lehrkräfte selbst ein (traegeMichEin in src/unterfaecher.js).
 */

import { getDb } from './db.js';
import { halbjahreOhneUnterfaecher, weiseLehrkraftZu, lehrkraefteDesFachs } from './unterfaecher.js';
import { klassenLaufzeit } from './klassen-jahre.js';

/** Lehrkräfte (User-IDs), die dem Fach in irgendeinem Halbjahr zugeordnet sind. */
function eingetrageneLehrkraefte(fachId) {
  return getDb().prepare('SELECT DISTINCT user_id FROM fach_zuweisungen WHERE fach_id = ?').all(fachId).map((r) => r.user_id);
}

/** Klassenleitung der Klasse (beide Quellen: klassenleitung und klassen_lehrkraefte) als User-IDs. */
function klassenleitung(klasseId) {
  const db = getDb();
  return [...new Set([
    ...db.prepare('SELECT user_id FROM klassenleitung WHERE klasse_id = ?').all(klasseId).map((r) => r.user_id),
    ...db.prepare('SELECT user_id FROM klassen_lehrkraefte WHERE klasse_id = ?').all(klasseId).map((r) => r.user_id),
  ])];
}

/** Darf diese Person über Anfragen zu diesem Fach entscheiden (eingetragene Lehrkraft, Klassenleitung der Klasse, Admin)? */
export function darfEntscheiden(user, fach) {
  if (user.isAdmin) return true;
  return eingetrageneLehrkraefte(fach.id).includes(user.id) || klassenleitung(fach.klasse_id).includes(user.id);
}

/**
 * Kann sich diese Person zu dem Fach anfragen? Das Fach braucht schon mindestens eine eingetragene Lehrkraft (sonst direkt eintragen),
 * die Person darf noch nicht für alle Halbjahre des Fachs eingetragen sein und keine offene Anfrage haben.
 * @returns {{ ok: true } | { ok: false, fehler: string, direkt?: true, offen?: true }}
 */
export function kannAnfragen(fach, userId) {
  const db = getDb();
  if (fach.ist_kurs || fach.parent_fach_id) return { ok: false, fehler: 'Für dieses Fach gibt es keine Anfrage (Kurse und Unterfächer ordnet die Klassenleitung zu).' };
  const laufzeit = klassenLaufzeit(fach.klasse_id);
  if (!halbjahreOhneUnterfaecher(fach, laufzeit).length) return { ok: false, fehler: 'Dieses Fach setzt sich aus Unterfächern zusammen -- bitte der Klassenleitung sagen, in welchem Unterfach du mitarbeiten möchtest.' };
  const lehrkraefte = eingetrageneLehrkraefte(fach.id);
  if (!lehrkraefte.length) return { ok: false, direkt: true, fehler: 'In diesem Fach ist noch keine Lehrkraft eingetragen -- du kannst dich direkt eintragen.' };
  if (lehrkraefte.includes(userId)) {
    const z = db.prepare('SELECT * FROM fach_zuweisungen WHERE fach_id = ? AND user_id = ?').get(fach.id, userId);
    if (!z?.halbjahre) return { ok: false, fehler: 'Du bist für dieses Fach schon eingetragen.' };
  }
  if (db.prepare("SELECT 1 FROM fach_anfragen WHERE fach_id = ? AND user_id = ? AND status = 'offen'").get(fach.id, userId)) {
    return { ok: false, offen: true, fehler: 'Deine Anfrage für dieses Fach wartet schon auf eine Antwort.' };
  }
  return { ok: true };
}

/** Legt die Anfrage an. */
export function stelleAnfrage(fach, userId) {
  const pruefung = kannAnfragen(fach, userId);
  if (!pruefung.ok) return pruefung;
  const info = getDb().prepare('INSERT INTO fach_anfragen (fach_id, user_id) VALUES (?, ?)').run(fach.id, userId);
  return { ok: true, id: Number(info.lastInsertRowid) };
}

/** Zeile einer Anfrage mit Namen von Fach, Klasse, Schuljahr und anfragender Person. */
const BASIS = `
  SELECT a.*, f.name AS fach_name, f.klasse_id, k.name AS klasse_name, s.bezeichnung AS schuljahr,
         u.display_name AS von_name, u.username AS von_username
  FROM fach_anfragen a
  JOIN faecher f ON f.id = a.fach_id
  JOIN klassen k ON k.id = f.klasse_id
  JOIN schuljahre s ON s.id = k.schuljahr_id
  JOIN users u ON u.id = a.user_id
`;

/** Offene Anfragen, über die diese Person entscheiden darf (eingetragene Lehrkraft oder Klassenleitung), älteste zuerst. */
export function offeneAnfragenFuer(userId) {
  const db = getDb();
  const rows = db.prepare(`${BASIS} WHERE a.status = 'offen' AND a.user_id != ? ORDER BY a.erstellt_am, a.id`).all(userId);
  return rows.filter((r) => darfEntscheiden({ id: userId, isAdmin: false }, { id: r.fach_id, klasse_id: r.klasse_id }))
    .map((r) => ({ ...r, lehrkraefte: lehrkraefteDesFachs({ id: r.fach_id, klasse_id: r.klasse_id }) }));
}

/** Eigene Anfragen: offene (wartend) und beantwortete, die noch nicht weggeklickt wurden. */
export function eigeneAnfragen(userId) {
  return getDb().prepare(`${BASIS} WHERE a.user_id = ? AND (a.status = 'offen' OR a.gesehen = 0) ORDER BY a.erstellt_am, a.id`).all(userId);
}

/**
 * Bestätigt oder lehnt ab. Nur wer entscheiden darf, nur solange die Anfrage offen ist (wer zuerst entscheidet, entscheidet für alle).
 * @returns {{ ok: true, status: string, fach: string } | { ok: false, fehler: string, erledigt?: true }}
 */
export function entscheideAnfrage(anfrageId, user, bestaetigen) {
  const db = getDb();
  const a = db.prepare(`${BASIS} WHERE a.id = ?`).get(anfrageId);
  if (!a) return { ok: false, fehler: 'Anfrage nicht gefunden.' };
  const fach = db.prepare('SELECT * FROM faecher WHERE id = ?').get(a.fach_id);
  if (!darfEntscheiden(user, fach)) return { ok: false, fehler: 'Über diese Anfrage dürfen nur die Lehrkräfte des Fachs und die Klassenleitung entscheiden.', verboten: true };
  if (a.status !== 'offen') return { ok: false, erledigt: true, fehler: 'Diese Anfrage wurde schon beantwortet.' };
  if (bestaetigen) {
    // Die anfragende Person bekommt das Fach in allen Halbjahren (eine bestehende Teil-Zuordnung wird erweitert).
    const z = weiseLehrkraftZu(fach, a.user_id, null);
    if (!z.ok && !/besteht bereits/.test(z.fehler)) return { ok: false, fehler: z.fehler };
  }
  db.prepare("UPDATE fach_anfragen SET status = ?, entschieden_von_id = ?, entschieden_am = datetime('now') WHERE id = ?")
    .run(bestaetigen ? 'bestaetigt' : 'abgelehnt', user.id, a.id);
  return { ok: true, status: bestaetigen ? 'bestaetigt' : 'abgelehnt', fach: a.fach_name, von: a.von_name || a.von_username };
}

/** Die anfragende Person zieht eine offene Anfrage zurück oder klickt die Antwort weg. */
export function schliesseEigeneAnfrage(anfrageId, userId) {
  const db = getDb();
  const a = db.prepare('SELECT * FROM fach_anfragen WHERE id = ? AND user_id = ?').get(anfrageId, userId);
  if (!a) return false;
  if (a.status === 'offen') db.prepare('DELETE FROM fach_anfragen WHERE id = ?').run(a.id);
  else db.prepare('UPDATE fach_anfragen SET gesehen = 1 WHERE id = ?').run(a.id);
  return true;
}
