/**
 * Klassen zusammenlegen: Die QUELL-Klasse wird in die ZIEL-Klasse eingegliedert und verschwindet danach; es gehen keine Daten verloren.
 *
 *  - Personen: Gleicher Name (ohne Beachtung von Groß-/Kleinschreibung und überzähligen Leerzeichen) = dieselbe Person → sie wird NICHT doppelt
 *    geführt, alle ihre Daten (Klausuren, Noten, Endnoten, Fehlzeiten, Notizen, Teilnehmerlisten, SPA-Eingaben …) wandern zur Person der Zielklasse.
 *    Alle anderen Personen werden einfach in die Zielklasse übernommen.
 *  - Fächer: Gleicher Name (bei SPA gleicher Fach-Schlüssel) = dasselbe Fach → es wird zusammengeführt (Klausuren, Unterrichtsleistungen, Termine mit
 *    Noten, Lehrkraft-Zuordnungen, Teilnehmer …); Unterfächer/Komponenten ebenso. Fächer, die es nur in der Quellklasse gibt, ziehen mit allen Daten um.
 *  - Konflikte (derselbe Wert zweimal, z. B. zwei verschiedene Endnoten für dieselbe Person im selben Fach und Halbjahr): Das Ziel behält seinen Wert,
 *    leere Felder werden aus der Quelle ergänzt, und der verworfene Wert steht im Bericht (klassen_zusammenlegungen) -- nichts verschwindet unbemerkt.
 *
 * Alles geschieht in EINER Transaktion (ganz oder gar nicht). Die Vorschau führt dieselbe Rechnung aus und nimmt sie zurück.
 * Die Logik arbeitet über die Fremdschlüssel der Datenbank (PRAGMA foreign_key_list): neue Tabellen mit Verweis auf Personen, Fächer oder Klassen
 * werden damit automatisch mitgenommen.
 */

import { getDb } from './db.js';
import { klassenLaufzeit } from './klassen-jahre.js';

const norm = (s) => String(s ?? '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
class Vorschau extends Error {}

/** Spalten, deren Abweichung keinen Konflikt darstellt (nur Zeit-/Urheber-Metadaten). */
const META = /(_at|_am|_von_id|_von)$|^(id|created_at|updated_at)$/;

const cache = new WeakMap();
function schema(db) {
  if (cache.has(db)) return cache.get(db);
  const tabellen = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const fk = { schueler: [], faecher: [], klassen: [], unterricht_termine: [] };
  const eindeutig = {};
  const spalten = {};
  for (const t of tabellen) {
    for (const f of db.prepare(`PRAGMA foreign_key_list("${t}")`).all()) if (fk[f.table]) fk[f.table].push({ tabelle: t, spalte: f.from });
    spalten[t] = db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
    eindeutig[t] = db.prepare(`PRAGMA index_list("${t}")`).all().filter((i) => i.unique)
      .map((i) => db.prepare(`PRAGMA index_info("${i.name}")`).all().map((c) => c.name));
  }
  const s = { fk, eindeutig, spalten };
  cache.set(db, s);
  return s;
}

/**
 * Verschiebt alle Zeilen von `tabelle`, deren `spalte` = vonId ist, auf nachId. Kollidiert eine Zeile mit einer vorhandenen (Eindeutigkeit):
 * Ziel behalten, leere Felder ergänzen, abweichende Werte in den Bericht schreiben, Quellzeile löschen.
 */
function verschiebeZeilen(db, tabelle, spalte, vonId, nachId, bericht, bezeichnung = '') {
  const { eindeutig, spalten } = schema(db);
  const indizes = eindeutig[tabelle].filter((cols) => cols.includes(spalte));
  const zeilen = db.prepare(`SELECT rowid AS _rid, * FROM "${tabelle}" WHERE "${spalte}" = ?`).all(vonId);
  for (const z of zeilen) {
    let konflikt = null; let index = null;
    for (const cols of indizes) {
      const bed = cols.map((c) => (c === spalte ? `"${c}" = ?` : `"${c}" IS ?`)).join(' AND ');
      const werte = cols.map((c) => (c === spalte ? nachId : z[c]));
      konflikt = db.prepare(`SELECT rowid AS _rid, * FROM "${tabelle}" WHERE ${bed} LIMIT 1`).get(...werte);
      if (konflikt) { index = cols; break; }
    }
    if (!konflikt) {
      db.prepare(`UPDATE "${tabelle}" SET "${spalte}" = ? WHERE rowid = ?`).run(nachId, z._rid);
      continue;
    }
    const fuellen = {}; const verworfen = {};
    for (const c of spalten[tabelle]) {
      if (c === spalte || index.includes(c) || c === 'id') continue;
      const ziel = konflikt[c]; const quelle = z[c];
      const leer = (v) => v === null || v === undefined || v === '';
      if (c === 'stunden' && Number(quelle) > Number(ziel)) fuellen[c] = quelle;
      else if (leer(ziel) && !leer(quelle)) fuellen[c] = quelle;
      else if (!leer(quelle) && quelle !== ziel && !META.test(c) && c !== 'stunden') verworfen[c] = quelle;
    }
    const keys = Object.keys(fuellen);
    if (keys.length) db.prepare(`UPDATE "${tabelle}" SET ${keys.map((c) => `"${c}" = ?`).join(', ')} WHERE rowid = ?`).run(...keys.map((c) => fuellen[c]), konflikt._rid);
    if (Object.keys(verworfen).length) {
      bericht.konflikte.push({ tabelle, wo: bezeichnung, behalten: Object.fromEntries(Object.keys(verworfen).map((c) => [c, konflikt[c]])), verworfen });
    }
    db.prepare(`DELETE FROM "${tabelle}" WHERE rowid = ?`).run(z._rid);
  }
}

function fuehreSchuelerZusammen(db, quelleId, zielId, bericht, wo) {
  const { fk } = schema(db);
  for (const { tabelle, spalte } of fk.schueler) verschiebeZeilen(db, tabelle, spalte, quelleId, zielId, bericht, wo);
  const q = db.prepare('SELECT status FROM schueler WHERE id = ?').get(quelleId);
  const z = db.prepare('SELECT status FROM schueler WHERE id = ?').get(zielId);
  if (q?.status === 'aktiv' && z?.status !== 'aktiv') db.prepare("UPDATE schueler SET status = 'aktiv', abgang_am = NULL WHERE id = ?").run(zielId);
  db.prepare('DELETE FROM schueler WHERE id = ?').run(quelleId);
}

function fuehreFachZusammen(db, quelleId, zielId, bericht, wo) {
  const { fk } = schema(db);
  // Termine mit gleichem Datum: Noten auf den vorhandenen Termin, dann Doppeltermin entfernen
  const ziel = db.prepare('SELECT klasse_id FROM faecher WHERE id = ?').get(zielId);
  for (const t of db.prepare('SELECT * FROM unterricht_termine WHERE fach_id = ?').all(quelleId)) {
    const gleich = db.prepare('SELECT id FROM unterricht_termine WHERE fach_id = ? AND halbjahr = ? AND datum = ?').get(zielId, t.halbjahr, t.datum);
    if (!gleich) continue;
    for (const { tabelle, spalte } of fk.unterricht_termine) verschiebeZeilen(db, tabelle, spalte, t.id, gleich.id, bericht, `${wo}, Termin ${t.datum}`);
    db.prepare('DELETE FROM unterricht_termine WHERE id = ?').run(t.id);
  }
  // Lehrkraft-Zuordnungen: bei Doppelungen die Halbjahre vereinen (leer = alle)
  for (const z of db.prepare('SELECT * FROM fach_zuweisungen WHERE fach_id = ?').all(quelleId)) {
    const t = db.prepare('SELECT * FROM fach_zuweisungen WHERE fach_id = ? AND user_id = ?').get(zielId, z.user_id);
    if (!t) continue;
    let vereint = null;
    if (t.halbjahre && z.halbjahre) {
      try { vereint = JSON.stringify([...new Set([...JSON.parse(t.halbjahre), ...JSON.parse(z.halbjahre)])].sort((a, b) => a - b)); } catch { vereint = t.halbjahre; }
    }
    db.prepare('UPDATE fach_zuweisungen SET halbjahre = ? WHERE fach_id = ? AND user_id = ?').run(vereint, zielId, z.user_id);
  }
  // Unterfächer/Komponenten
  for (const kind of db.prepare('SELECT * FROM faecher WHERE parent_fach_id = ?').all(quelleId)) {
    const gleich = db.prepare('SELECT id FROM faecher WHERE parent_fach_id = ? AND ((spa_komponente IS NOT NULL AND spa_komponente = ?) OR LOWER(name) = LOWER(?)) LIMIT 1')
      .get(zielId, kind.spa_komponente, kind.name);
    if (gleich) fuehreFachZusammen(db, kind.id, gleich.id, bericht, `${wo} › ${kind.kurzname || kind.name}`);
    else db.prepare('UPDATE faecher SET parent_fach_id = ?, klasse_id = ? WHERE id = ?').run(zielId, ziel.klasse_id, kind.id);
  }
  for (const { tabelle, spalte } of fk.faecher) {
    if (tabelle === 'faecher') continue;
    verschiebeZeilen(db, tabelle, spalte, quelleId, zielId, bericht, wo);
  }
  db.prepare('DELETE FROM faecher WHERE id = ?').run(quelleId);
}

/** Prüft, ob zwei Klassen zusammengelegt werden können. @returns {{ok: true, quelle, ziel} | {ok: false, fehler: string}} */
export function pruefeZusammenlegung(quelleId, zielId) {
  const db = getDb();
  const lade = (id) => db.prepare('SELECT k.*, s.bezeichnung AS schuljahr_bezeichnung FROM klassen k JOIN schuljahre s ON s.id = k.schuljahr_id WHERE k.id = ?').get(id);
  const quelle = lade(quelleId); const ziel = lade(zielId);
  if (!quelle || !ziel) return { ok: false, fehler: 'Klasse nicht gefunden.' };
  if (quelle.id === ziel.id) return { ok: false, fehler: 'Eine Klasse lässt sich nicht mit sich selbst zusammenlegen.' };
  for (const k of [quelle, ziel]) {
    if (k.ist_kurs_huelle || k.ist_ablage) return { ok: false, fehler: 'Kurse und die Sammelklasse „Ohne Klasse“ lassen sich nicht zusammenlegen.' };
  }
  if (quelle.notenschluessel !== ziel.notenschluessel) return { ok: false, fehler: `Die Klassen haben unterschiedliche Notenschlüssel (${quelle.notenschluessel} / ${ziel.notenschluessel}). Bitte zuerst den Notenschlüssel angleichen.` };
  if (quelle.notenschluessel === 'SPA' && quelle.spa_bildungsgang !== ziel.spa_bildungsgang) return { ok: false, fehler: 'Die SPA-Klassen haben unterschiedliche Bildungsgänge.' };
  if (quelle.schuljahr_id !== ziel.schuljahr_id) return { ok: false, fehler: 'Die Klassen gehören zu unterschiedlichen Schuljahren.' };
  if (klassenLaufzeit(quelle.id)?.einschulungJahr !== klassenLaufzeit(ziel.id)?.einschulungJahr) return { ok: false, fehler: 'Die Klassen haben unterschiedliche Einschulungsjahre – die Halbjahre würden nicht zusammenpassen.' };
  return { ok: true, quelle, ziel };
}

/**
 * Legt die Quellklasse in die Zielklasse. `nurVorschau`: rechnet alles und nimmt es zurück (Bericht ohne Spuren).
 * @returns {{ok: true, bericht: object, vorschau: boolean} | {ok: false, fehler: string}}
 */
export function legeKlassenZusammen(quelleId, zielId, { userId = null, nurVorschau = false } = {}) {
  const pruefung = pruefeZusammenlegung(quelleId, zielId);
  if (!pruefung.ok) return pruefung;
  const { quelle, ziel } = pruefung;
  const db = getDb();
  const bericht = {
    quelle: { id: quelle.id, name: quelle.name }, ziel: { id: ziel.id, name: ziel.name },
    schueler: { uebernommen: [], zusammengefuehrt: [] }, faecher: { zusammengefuehrt: [], uebernommen: [] }, konflikte: [], hinweise: [],
  };
  const { fk } = schema(db);
  let logId = null;
  try {
    db.transaction(() => {
      // 1) Personen
      const zielPersonen = new Map(db.prepare('SELECT id, nachname, vorname FROM schueler WHERE klasse_id = ?').all(ziel.id).map((s) => [`${norm(s.nachname)}|${norm(s.vorname)}`, s.id]));
      for (const s of db.prepare('SELECT * FROM schueler WHERE klasse_id = ? ORDER BY id').all(quelle.id)) {
        const key = `${norm(s.nachname)}|${norm(s.vorname)}`;
        const name = `${s.nachname}, ${s.vorname}`;
        if (zielPersonen.has(key)) {
          fuehreSchuelerZusammen(db, s.id, zielPersonen.get(key), bericht, `Person ${name}`);
          bericht.schueler.zusammengefuehrt.push(name);
        } else {
          db.prepare('UPDATE schueler SET klasse_id = ? WHERE id = ?').run(ziel.id, s.id);
          zielPersonen.set(key, s.id);
          bericht.schueler.uebernommen.push(name);
        }
      }
      // 2) Fächer
      const zielFaecher = db.prepare('SELECT * FROM faecher WHERE klasse_id = ? AND parent_fach_id IS NULL').all(ziel.id);
      for (const f of db.prepare('SELECT * FROM faecher WHERE klasse_id = ? AND parent_fach_id IS NULL ORDER BY id').all(quelle.id)) {
        const gleich = zielFaecher.find((g) => (f.spa_fach_key && g.spa_fach_key === f.spa_fach_key) || norm(g.name) === norm(f.name));
        if (gleich) {
          fuehreFachZusammen(db, f.id, gleich.id, bericht, `Fach ${gleich.name}`);
          bericht.faecher.zusammengefuehrt.push(gleich.name);
        } else {
          db.prepare('UPDATE faecher SET klasse_id = ? WHERE id = ? OR parent_fach_id = ?').run(ziel.id, f.id, f.id);
          zielFaecher.push({ ...f, klasse_id: ziel.id });
          bericht.faecher.uebernommen.push(f.name);
        }
      }
      // 3) Daten der Klasse selbst (Klassenleitung, Sperren, Sitzpläne …)
      for (const { tabelle, spalte } of fk.klassen) {
        if (tabelle === 'faecher' || tabelle === 'schueler' || tabelle === 'klassen_geloescht') continue;
        verschiebeZeilen(db, tabelle, spalte, quelle.id, ziel.id, bericht, `Klasse (${tabelle})`);
      }
      // 4) Hinweise für die Nacharbeit
      const nurEine = [...bericht.faecher.uebernommen];
      const nurZiel = zielFaecher.filter((g) => g.klasse_id === ziel.id && !bericht.faecher.zusammengefuehrt.includes(g.name) && !bericht.faecher.uebernommen.includes(g.name)).map((g) => g.name);
      if (nurEine.length || nurZiel.length) bericht.hinweise.push(`Fächer, die es nur in einer der beiden Klassen gab (${[...nurEine, ...nurZiel].join(', ')}): Teilnehmerlisten bitte prüfen – die Personen der anderen Klasse sind dort nicht automatisch eingetragen.`);
      if (bericht.faecher.zusammengefuehrt.length) bericht.hinweise.push('In zusammengeführten Fächern stehen die Klausuren/Zusatzleistungen beider Klassen nebeneinander (gleichnamige Doppelungen bitte löschen) – Gewichtungen und Übertragung an die Klassenleitung prüfen.');
      if (bericht.konflikte.length) bericht.hinweise.push(`${bericht.konflikte.length} Wert(e) gab es in beiden Klassen unterschiedlich: Die Zielklasse hat ihren Wert behalten, die verworfenen Werte stehen im Bericht.`);
      db.prepare('DELETE FROM klassen WHERE id = ?').run(quelle.id); // Rest (z. B. verwaiste Sperren) geht per CASCADE mit
      if (nurVorschau) throw new Vorschau();
      logId = Number(db.prepare('INSERT INTO klassen_zusammenlegungen (ziel_klasse_id, quelle_name, ziel_name, durchgefuehrt_von_id, bericht) VALUES (?, ?, ?, ?, ?)')
        .run(ziel.id, quelle.name, ziel.name, userId, JSON.stringify(bericht)).lastInsertRowid);
    })();
  } catch (e) {
    if (!(e instanceof Vorschau)) throw e;
  }
  return { ok: true, bericht, vorschau: nurVorschau, logId };
}
