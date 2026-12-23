/**
 * „+ Heute“: ein Klick auf der Fachkarte oder der Fachseite legt die Spalte mit dem heutigen Datum in der Datumstabelle an (oder
 * nimmt die vorhandene). Es geht immer um das laufende Halbjahr der Klasse, egal welches Halbjahr gerade angezeigt wird.
 */

import { getDb } from './db.js';
import { userHatFachZgriff } from './auth.js';
import { klassenLaufzeit, aktuellesHalbjahrDerKlasse, klasseLaeuftImSchuljahr, fachGiltInHalbjahr, jetzt } from './klassen-jahre.js';
import { aktuellesStartjahr } from './schuljahr-utils.js';
import { unterfaecherDesHalbjahrs } from './noten-service.js';

/** Heutiges Datum (JJJJ-MM-TT) in der Ortszeit der Schule. */
export function heuteDatum() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(jetzt());
}

/**
 * Halbjahr, in das „+ Heute“ einträgt, oder null, wenn es den Knopf für diese Person und dieses Fach nicht gibt: Klasse läuft gerade
 * nicht, Fach gilt im laufenden Halbjahr nicht, es setzt sich aus Unterfächern zusammen (eingetragen wird dort), keine Zuordnung.
 */
export function heuteHalbjahr(user, fach) {
  const laufzeit = klassenLaufzeit(fach.klasse_id);
  if (!klasseLaeuftImSchuljahr(laufzeit, aktuellesStartjahr(jetzt()))) return null;
  const halbjahr = aktuellesHalbjahrDerKlasse(laufzeit, jetzt());
  if (!fachGiltInHalbjahr(fach, halbjahr, laufzeit) || unterfaecherDesHalbjahrs(fach, halbjahr).length) return null;
  return userHatFachZgriff(user, fach.id, halbjahr) ? halbjahr : null;
}

/** Id der heutigen Spalte; legt sie an, wenn es sie noch nicht gibt (Korrektur-Spalten der Notenbesprechung zählen nicht). */
export function heutigerTermin(fachId, halbjahr) {
  const datum = heuteDatum();
  const db = getDb();
  const da = db.prepare('SELECT id FROM unterricht_termine WHERE fach_id = ? AND halbjahr = ? AND datum = ? AND korrektur = 0 ORDER BY id LIMIT 1').get(fachId, halbjahr, datum);
  return da ? da.id : Number(db.prepare('INSERT INTO unterricht_termine (fach_id, halbjahr, datum) VALUES (?, ?, ?)').run(fachId, halbjahr, datum).lastInsertRowid);
}

/** Adresse der Fachseite, die diese Spalte öffnet und den Cursor hineinsetzt. */
export function terminAdresse(fachId, halbjahr, terminId) {
  return `/teacher/fach/${fachId}?hj=${encodeURIComponent(halbjahr)}&tab=uls&open=ul-panel-datumstabelle&termin=${terminId}`;
}

/** Tag, den die Liste am Handy zuerst zeigt: der gewünschte, sonst heute, sonst der letzte vergangene, sonst der erste. */
export function anzuzeigenderTermin(termine, gewuenscht) {
  const heute = heuteDatum();
  const vergangen = termine.filter((t) => t.datum <= heute);
  return (termine.find((t) => String(t.id) === String(gewuenscht ?? '')) ?? vergangen.find((t) => t.datum === heute && !t.korrektur)
    ?? vergangen[vergangen.length - 1] ?? termine[0])?.id ?? null;
}
