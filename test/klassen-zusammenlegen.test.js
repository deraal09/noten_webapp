/**
 * Klassen zusammenlegen (src/klassen-zusammenlegen.js): Personen mit gleichem Namen werden nicht doppelt geführt, gleichnamige Fächer werden
 * zusammengeführt, alle Noten bleiben erhalten, Konflikte stehen im Bericht; nur gleiche Notenschlüssel/Schuljahre/Einschulungsjahre.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-zusammenlegen-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-zusammenlegen-bitte-lang-genug-12';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { legeKlassenZusammen, pruefeZusammenlegung } = await import('../src/klassen-zusammenlegen.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
test.after(() => fastify.close());
const db = () => getDb();
const cookies = new Map();
async function web(url, body) {
  const headers = {};
  if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  const opts = { headers, redirect: 'manual' };
  if (body) { opts.method = 'POST'; headers['content-type'] = 'application/x-www-form-urlencoded'; opts.body = new URLSearchParams(body); }
  const r = await fetch(base + url, opts);
  for (const raw of r.headers.getSetCookie()) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
  return r;
}
let sj; let A; let B; let C;
const schuelerId = (klasse, nach) => db().prepare('SELECT id FROM schueler WHERE klasse_id = ? AND nachname = ?').get(klasse, nach)?.id;
const fachId = (klasse, name) => db().prepare('SELECT id FROM faecher WHERE klasse_id = ? AND name = ?').get(klasse, name)?.id;

test('Aufbau: Klasse A (Ziel) und B (Quelle) mit Doppelungen: Anna in beiden, Ben nur in A, Cara nur in B; Deutsch in beiden, Kunst nur in B', async () => {
  await web('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  getDb().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'admin'").run();
  await web('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  sj = db().prepare('SELECT id FROM schuljahre').get().id;
  for (const n of ['A', 'B', 'C']) await web(`/admin/schuljahre/${sj}/klassen/neu`, { name: n });
  [A, B, C] = ['A', 'B', 'C'].map((n) => db().prepare('SELECT id FROM klassen WHERE name = ?').get(n).id);
  db().prepare("UPDATE klassen SET notenschluessel = 'BG' WHERE id = ?").run(C);
  const ins = (k, n, v) => db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(k, n, v).lastInsertRowid;
  ins(A, 'Adler', 'Anna'); ins(A, 'Bauer', 'Ben');
  ins(B, 'ADLER', ' anna '); ins(B, 'Chor', 'Cara');
  for (const [k, f] of [[A, 'Deutsch'], [B, 'Deutsch'], [B, 'Kunst']]) await web(`/admin/klassen/${k}/faecher/neu`, { name: f });
  // Daten: Klausur in B-Deutsch mit Ergebnis für B-Anna und B-Cara; Endnote Anna in beiden (Konflikt) ; Fehlzeiten Anna nur in B; Notiz Cara
  const bAnna = schuelerId(B, 'ADLER'); const bCara = schuelerId(B, 'Chor'); const aAnna = schuelerId(A, 'Adler');
  const bDeutsch = fachId(B, 'Deutsch'); const aDeutsch = fachId(A, 'Deutsch'); const kunst = fachId(B, 'Kunst');
  const k = db().prepare("INSERT INTO klausuren (fach_id, halbjahr, name, max_punkte_pro_aufgabe, gewichtung) VALUES (?, '1. Halbjahr', 'B-Klausur', '[10]', 40)").run(bDeutsch).lastInsertRowid;
  db().prepare("INSERT INTO klausur_ergebnisse (klausur_id, schueler_id, punkte) VALUES (?, ?, '[9]')").run(k, bAnna);
  db().prepare("INSERT INTO klausur_ergebnisse (klausur_id, schueler_id, punkte) VALUES (?, ?, '[4]')").run(k, bCara);
  db().prepare("INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, '1. Halbjahr', 2)").run(aDeutsch, aAnna);
  db().prepare("INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, '1. Halbjahr', 3)").run(bDeutsch, bAnna);
  db().prepare("INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, '2. Halbjahr', 1)").run(bDeutsch, bAnna);
  db().prepare("INSERT INTO fehlzeiten (schueler_id, halbjahr, typ, stunden) VALUES (?, '1. Halbjahr', 'entschuldigt', 6)").run(bAnna);
  db().prepare("INSERT INTO fehlzeiten (schueler_id, halbjahr, typ, stunden) VALUES (?, '1. Halbjahr', 'entschuldigt', 4)").run(aAnna);
  db().prepare("INSERT INTO schueler_notizen (schueler_id, text) VALUES (?, 'Cara ist neu')").run(bCara);
  db().prepare("INSERT INTO klausuren (fach_id, halbjahr, name, max_punkte_pro_aufgabe, gewichtung) VALUES (?, '1. Halbjahr', 'Kunstmappe', '[10]', 0)").run(kunst);
});

test('Prüfung: nur gleiche Notenschlüssel, Schuljahre und Einschulungsjahre', () => {
  assert.equal(pruefeZusammenlegung(A, A).ok, false);
  assert.match(pruefeZusammenlegung(B, C).fehler, /unterschiedliche Notenschlüssel/);
  assert.equal(pruefeZusammenlegung(B, A).ok, true);
  db().prepare('UPDATE klassen SET einschulung_jahr = 2024 WHERE id = ?').run(A);
  assert.match(pruefeZusammenlegung(B, A).fehler, /Einschulungsjahre/);
  db().prepare('UPDATE klassen SET einschulung_jahr = NULL WHERE id = ?').run(A);
});

test('Vorschau verändert nichts und nennt Personen, Fächer und Konflikte', () => {
  const vorher = db().prepare('SELECT COUNT(*) AS c FROM schueler').get().c;
  const r = legeKlassenZusammen(B, A, { nurVorschau: true });
  assert.equal(r.ok, true);
  assert.equal(r.vorschau, true);
  assert.deepEqual(r.bericht.schueler.zusammengefuehrt, ['ADLER,  anna ']);
  assert.deepEqual(r.bericht.schueler.uebernommen, ['Chor, Cara']);
  assert.deepEqual(r.bericht.faecher.zusammengefuehrt, ['Deutsch']);
  assert.deepEqual(r.bericht.faecher.uebernommen, ['Kunst']);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM schueler').get().c, vorher, 'nichts geändert');
  assert.ok(db().prepare('SELECT 1 FROM klassen WHERE id = ?').get(B), 'Quellklasse noch da');
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM klassen_zusammenlegungen').get().c, 0);
});

test('Zusammenlegen: keine doppelten Personen, alle Noten bleiben, Konflikte stehen im Protokoll', () => {
  const aAnna = schuelerId(A, 'Adler'); const aDeutsch = fachId(A, 'Deutsch'); const bCara = schuelerId(B, 'Chor');
  const r = legeKlassenZusammen(B, A, { userId: 1 });
  assert.equal(r.ok, true);
  assert.ok(!db().prepare('SELECT 1 FROM klassen WHERE id = ?').get(B), 'Quellklasse ist weg');

  // Personen: Anna einmal, Ben, Cara
  const namen = db().prepare('SELECT nachname FROM schueler WHERE klasse_id = ? ORDER BY nachname').all(A).map((s) => s.nachname);
  assert.deepEqual(namen, ['Adler', 'Bauer', 'Chor']);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM schueler').get().c, 3);
  // Klausur der Quelle liegt im zusammengeführten Fach, beide Ergebnisse an den richtigen Personen
  const kl = db().prepare("SELECT id, fach_id FROM klausuren WHERE name = 'B-Klausur'").get();
  assert.equal(kl.fach_id, aDeutsch);
  const erg = db().prepare('SELECT schueler_id, punkte FROM klausur_ergebnisse WHERE klausur_id = ? ORDER BY punkte DESC').all(kl.id);
  assert.deepEqual(erg.map((e) => [e.schueler_id, e.punkte]), [[aAnna, '[9]'], [bCara, '[4]']]);
  // Kunst zieht samt Klausur um
  assert.equal(db().prepare("SELECT klasse_id FROM faecher WHERE name = 'Kunst'").get().klasse_id, A);
  assert.ok(db().prepare("SELECT 1 FROM klausuren WHERE name = 'Kunstmappe'").get());
  // Endnoten: 1. Halbjahr Konflikt (Ziel behält 2), 2. Halbjahr kommt dazu
  const en = db().prepare('SELECT halbjahr, note FROM halbjahr_endnoten WHERE fach_id = ? AND schueler_id = ? ORDER BY halbjahr').all(aDeutsch, aAnna);
  assert.deepEqual(en.map((e) => [e.halbjahr, e.note]), [['1. Halbjahr', 2], ['2. Halbjahr', 1]]);
  // Fehlzeiten: größerer Wert, nicht doppelt gezählt
  assert.equal(db().prepare("SELECT stunden FROM fehlzeiten WHERE schueler_id = ? AND typ = 'entschuldigt'").get(aAnna).stunden, 6);
  // Notiz an Cara bleibt
  assert.equal(db().prepare('SELECT text FROM schueler_notizen WHERE schueler_id = ?').get(bCara).text, 'Cara ist neu');
  // Protokoll mit dem verworfenen Wert
  const log = db().prepare('SELECT * FROM klassen_zusammenlegungen').get();
  assert.equal(log.quelle_name, 'B');
  assert.equal(log.ziel_klasse_id, A);
  const bericht = JSON.parse(log.bericht);
  const konflikt = bericht.konflikte.find((x) => x.tabelle === 'halbjahr_endnoten');
  assert.deepEqual(konflikt.verworfen, { note: 3 });
  assert.deepEqual(konflikt.behalten, { note: 2 });
  assert.ok(bericht.hinweise.length >= 1);
  // keine verwaisten Zeilen (Fremdschlüssel in Ordnung)
  assert.deepEqual(db().prepare('PRAGMA foreign_key_check').all(), []);
});

test('Oberfläche: Vorschau und Ausführung für die Administration, Fehler bei verschiedenen Notenschlüsseln', async () => {
  // zwei frische gleiche Klassen
  for (const n of ['D', 'E']) await web(`/admin/schuljahre/${sj}/klassen/neu`, { name: n });
  const D = db().prepare("SELECT id FROM klassen WHERE name = 'D'").get().id;
  const E = db().prepare("SELECT id FROM klassen WHERE name = 'E'").get().id;
  db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(D, 'Dorn', 'Dora');
  db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(E, 'Dorn', 'Dora');
  let html = await (await web(`/teacher/klassen/${D}/zusammenlegen`)).text();
  assert.match(html, /Klasse „D“ zusammenlegen/);
  assert.match(html, new RegExp(`value="${E}"`));
  assert.doesNotMatch(html, new RegExp(`<option value="${C}"`), 'andere Notenschlüssel werden nicht angeboten');
  html = await (await web(`/teacher/klassen/${D}/zusammenlegen?mit=${E}`)).text();
  assert.match(html, /Vorschau/);
  assert.match(html, /Dorn, Dora/);
  assert.ok(db().prepare('SELECT 1 FROM klassen WHERE id = ?').get(D), 'Vorschau ändert nichts');
  const r = await web(`/teacher/klassen/${D}/zusammenlegen`, { ziel_id: String(E), bestaetigt: '1' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/teacher/klassen/${E}`);
  assert.ok(!db().prepare('SELECT 1 FROM klassen WHERE id = ?').get(D));
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM schueler WHERE klasse_id = ?').get(E).c, 1, 'Dora nur einmal');
  // ohne Bestätigung passiert nichts
  const x = await web(`/teacher/klassen/${E}/zusammenlegen`, { ziel_id: String(A) });
  assert.ok(db().prepare('SELECT 1 FROM klassen WHERE id = ?').get(E));
  assert.equal(x.status, 302);
});

test('Protokoll-Seite für die Administration zeigt die verworfenen Werte', async () => {
  const html = await (await web('/admin/zusammenlegungen')).text();
  assert.match(html, /Zusammengelegte Klassen/);
  assert.match(html, /<strong>B<\/strong> → <strong>A<\/strong>/);
  assert.match(html, /halbjahr_endnoten/);
  assert.match(html, /verworfen <code>\{&#34;note&#34;:3\}<\/code>/);
});
