/**
 * Endnoten aus Excel/CSV einlesen (Klassenleitung): Tabelle prüfen, Vorschau, Übernehmen, Regeln der Direkteingabe.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-endimport-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-endnoten-import-bitte-lang-genug';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { parseTabelle, namenSchluessel } = await import('../src/endnoten-import.js');
const { HALBJAHRE } = await import('../src/grade-calc.js');

test('Tabelle lesen: Tab, Semikolon und Komma werden erkannt; Anführungszeichen und BOM', () => {
  assert.deepEqual(parseTabelle('Nachname\tVorname\tDeutsch\nAdler\tAnna\t2,3').daten, [['Adler', 'Anna', '2,3']]);
  assert.deepEqual(parseTabelle('﻿Nachname;Vorname;Deutsch\r\n"Müller; Lang";Eva;ntg\r\n').daten, [['Müller; Lang', 'Eva', 'ntg']]);
  assert.deepEqual(parseTabelle('Nachname,Vorname,Deutsch\nAdler,Anna,2').kopf, ['Nachname', 'Vorname', 'Deutsch']);
  assert.deepEqual(parseTabelle('').kopf, []);
  assert.equal(namenSchluessel('Müller-Lüdenscheidt'), namenSchluessel('Mueller Luedenscheidt'));
  assert.equal(namenSchluessel('  STRAßE '), 'strasse');
});

const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
const HJ1 = HALBJAHRE[0];
const cookies = new Map();
async function req(url, opts = {}) {
  const headers = { ...opts.headers };
  if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(base + url, { ...opts, headers, redirect: 'manual' });
  for (const raw of r.headers.getSetCookie()) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
  return r;
}
const post = (url, body) => req(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
const anonym = async (url, body) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
let klasseId; let deutsch; let mathe; let ohneLehrkraft; let ids;

test('Vorbereitung: Klasse (Laufzeit vorbei), Fächer, Personen', async () => {
  await post('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  getDb().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'admin'").run();
  await post('/admin/schuljahre/neu', { bezeichnung: '2023/24' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  // Einschulung 2023, 3 Jahre: Das 1. Halbjahr (2023/24) liegt in der Testzeit (heute = 1.10.2025) in der Vergangenheit
  await post('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '10C', notenschluessel: 'IHK', einschulung_jahr: '2023', anzahl_jahre: '3' });
  klasseId = getDb().prepare('SELECT id FROM klassen').get().id;
  await post(`/teacher/klassen/${klasseId}/klassenlehrer/eintragen`, {});
  for (const n of ['Deutsch', 'Mathe']) await post(`/teacher/klassen/${klasseId}/faecher/neu`, { name: n });
  deutsch = getDb().prepare("SELECT id FROM faecher WHERE name = 'Deutsch'").get().id;
  mathe = getDb().prepare("SELECT id FROM faecher WHERE name = 'Mathe'").get().id;
  for (const [n, v] of [['Adler', 'Anna'], ['Müller', 'Max'], ['Conrad', 'Cora']]) await post(`/teacher/klassen/${klasseId}/schueler/neu`, { nachname: n, vorname: v });
  ids = Object.fromEntries(getDb().prepare('SELECT id, nachname FROM schueler').all().map((r) => [r.nachname, r.id]));
  assert.ok(ids.Adler && ids['Müller'] && ids.Conrad);
});

const imp = (aktion, text, hj = HJ1) => post(`/teacher/klassen/${klasseId}/endnoten/import`, { halbjahr: hj, aktion, text });
const tabelle = [
  'Nachname;Vorname;Deutsch;Mathe;Sport',
  'Adler;Anna;2,3;ntg;1',
  'Mueller;Max;4;;',
  'Unbekannt;Uwe;1;1;',
  'Conrad;Cora;7;3;',
].join('\n');

test('Vorschau: erkennt Personen (Umlaute egal), Spalten, ungültige Werte; speichert nichts', async () => {
  const r = await imp('vorschau', tabelle);
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.ok, true);
  assert.deepEqual(d.zaehler, { neu: 4, gleich: 0, fehler: 1 });
  const wert = (person, fach) => d.eintraege.find((e) => e.person.startsWith(person) && e.fach === fach);
  assert.equal(wert('Adler', 'Deutsch').neu, '2,3');
  assert.equal(wert('Adler', 'Mathe').neu, 'ntg');
  assert.equal(wert('Müller', 'Deutsch').neu, '4', '„Mueller“ passt zu „Müller“');
  assert.equal(wert('Conrad', 'Deutsch').status, 'fehler');
  assert.match(wert('Conrad', 'Deutsch').grund, /keine gültige Endnote/);
  assert.equal(wert('Conrad', 'Mathe').neu, '3');
  assert.ok(!d.eintraege.some((e) => e.person.startsWith('Müller') && e.fach === 'Mathe'), 'leere Zelle: kein Eintrag');
  assert.ok(d.probleme.some((p) => /Spalte „Sport“/.test(p)), 'Spalte ohne Fach');
  assert.ok(d.probleme.some((p) => /Unbekannt, Uwe/.test(p)), 'unbekannte Person');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS c FROM halbjahr_endnoten').get().c, 0, 'Vorschau speichert nicht');
});

test('Übernehmen: speichert die gültigen Einträge, leere Zellen und Fehler ändern nichts', async () => {
  const r = await imp('uebernehmen', tabelle);
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.gespeichert, 4);
  const hole = (fach, sid) => getDb().prepare('SELECT note, ntg FROM halbjahr_endnoten WHERE fach_id = ? AND schueler_id = ? AND halbjahr = ?').get(fach, sid, HJ1);
  assert.deepEqual({ ...hole(deutsch, ids.Adler) }, { note: 2.3, ntg: 0 });
  assert.deepEqual({ ...hole(mathe, ids.Adler) }, { note: null, ntg: 1 });
  assert.equal(hole(deutsch, ids['Müller']).note, 4);
  assert.equal(hole(mathe, ids['Müller']), undefined);
  assert.equal(hole(deutsch, ids.Conrad), undefined, 'ungültiger Wert wird nicht gespeichert');
  assert.equal(hole(mathe, ids.Conrad).note, 3);
  // Zweiter Durchlauf: nichts mehr zu tun
  const d2 = await (await imp('vorschau', tabelle)).json();
  assert.deepEqual(d2.zaehler, { neu: 0, gleich: 4, fehler: 1 });
  // Die Noten erscheinen im Raster
  const html = await (await req(`/klassenlehrer/klasse/${klasseId}?hj=${encodeURIComponent(HJ1)}&tab=endnoten`)).text();
  assert.match(html, /value="2,3"/);
  assert.match(html, /value="ntg"/);
});

test('Regeln der Direkteingabe gelten auch hier: gesperrte Personen, Nicht-Teilnehmende, laufende Halbjahre', async () => {
  const db = getDb();
  // gesperrt
  const { sperren } = await import('../src/noten-sperre.js');
  sperren(klasseId, [ids.Conrad], HJ1, 1);
  let d = await (await imp('vorschau', 'Nachname;Vorname;Mathe\nConrad;Cora;1')).json();
  assert.equal(d.eintraege[0].status, 'fehler');
  assert.match(d.eintraege[0].grund, /gesperrt/);
  // nicht im Fach
  db.prepare('DELETE FROM fach_teilnehmer WHERE fach_id = ? AND schueler_id = ?').run(deutsch, ids['Müller']);
  d = await (await imp('vorschau', 'Nachname;Vorname;Deutsch\nMüller;Max;2')).json();
  assert.match(d.eintraege[0].grund, /nicht teil/);
  // Halbjahr, das noch läuft bzw. in der Zukunft liegt: mit Lehrkraft nicht möglich
  const zukunft = '5. Halbjahr'; // 1. Halbjahr 2025/26: läuft zum Testzeitpunkt (1.10.2025)
  db.prepare('INSERT OR IGNORE INTO fach_zuweisungen (user_id, fach_id) VALUES (1, ?)').run(mathe);
  d = await (await imp('vorschau', 'Nachname;Vorname;Mathe\nAdler;Anna;1', zukunft)).json();
  assert.equal(d.ok, true);
  assert.equal(d.eintraege[0].status, 'fehler');
  assert.match(d.eintraege[0].grund, /keine Direkteingabe/);
});

test('Fehlerfälle: ohne Kopfzeile, ohne passende Fächer, leer, zu groß, ohne Berechtigung/Anmeldung', async () => {
  for (const text of ['', 'Adler;Anna;2', 'Nachname;Vorname;Latein\nAdler;Anna;2']) {
    const r = await imp('vorschau', text);
    assert.equal(r.status, 400, text);
    assert.ok((await r.json()).error);
  }
  assert.equal((await imp('vorschau', 'x'.repeat(200001))).status, 400);
  assert.equal((await imp('uebernehmen', '')).status, 400);
  assert.equal((await post('/teacher/klassen/99999/endnoten/import', { aktion: 'vorschau', text: 'a' })).status, 404);
  assert.notEqual((await anonym(`/teacher/klassen/${klasseId}/endnoten/import`, { aktion: 'vorschau', text: tabelle })).status, 200);
  // Name in einer Spalte
  const d = await (await imp('vorschau', 'Name;Deutsch\n"Adler, Anna";2')).json();
  assert.equal(d.eintraege[0].person, 'Adler, Anna');
});

test('Fachlehrkraft: Import im Fach (Direkte Endnoteneingabe) mit Spalte „Endnote“ oder Fachname', async () => {
  const fimp = (aktion, text, hj = HJ1) => post(`/teacher/fach/${deutsch}/endnoten/import`, { halbjahr: hj, aktion, text });
  const db = getDb();
  db.prepare('INSERT OR IGNORE INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(deutsch, ids['Müller']);
  db.prepare('DELETE FROM halbjahr_endnoten').run();
  let d = await (await fimp('vorschau', 'Nachname\tVorname\tEndnote\nAdler\tAnna\t1,7\nMueller\tMax\tntg\nNiemand\tNora\t2')).json();
  assert.equal(d.ok, true);
  assert.deepEqual(d.zaehler, { neu: 2, gleich: 0, fehler: 0 });
  assert.ok(d.probleme.some((p) => /Niemand, Nora/.test(p)));
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM halbjahr_endnoten').get().c, 0, 'Vorschau speichert nichts');
  const r = await (await fimp('uebernehmen', 'Nachname;Vorname;Deutsch\nAdler;Anna;1,7\nMüller;Max;ntg')).json();
  assert.equal(r.gespeichert, 2);
  const hole = (sid) => db.prepare('SELECT note, ntg FROM halbjahr_endnoten WHERE fach_id = ? AND schueler_id = ? AND halbjahr = ?').get(deutsch, sid, HJ1);
  assert.deepEqual({ ...hole(ids.Adler) }, { note: 1.7, ntg: 0 });
  assert.equal(hole(ids['Müller']).ntg, 1);
  // Mathe-Spalte oder fremde Überschrift im Einzelfach: nicht passend
  assert.equal((await fimp('vorschau', 'Nachname;Vorname;Latein\nAdler;Anna;2')).status, 400);
  // gesperrt, ungültig
  const { sperren } = await import('../src/noten-sperre.js');
  sperren(klasseId, [ids.Adler], HJ1, 1);
  d = await (await fimp('vorschau', 'Nachname;Vorname;Note\nAdler;Anna;2\nMüller;Max;9')).json();
  assert.deepEqual(d.eintraege.map((e) => e.status), ['fehler', 'fehler']);
  assert.match(d.eintraege[0].grund, /gesperrt/);
  assert.match(d.eintraege[1].grund, /keine gültige Endnote/);
  // Rechte
  assert.equal((await post('/teacher/fach/99999/endnoten/import', { aktion: 'vorschau', text: 'a' })).status, 404);
  assert.notEqual((await anonym(`/teacher/fach/${deutsch}/endnoten/import`, { aktion: 'vorschau', text: 'a' })).status, 200);
  // Fachseite zeigt den Bereich
  const html = await (await req(`/teacher/fach/${deutsch}?hj=${encodeURIComponent(HJ1)}`)).text();
  assert.match(html, /id="endnoten-import"/);
  assert.match(html, new RegExp(`/teacher/fach/${deutsch}/endnoten/import`));
});

test('Oberfläche: Einlese-Bereich im Reiter Endnoten, Hilfe nennt ihn', async () => {
  const html = await (await req(`/klassenlehrer/klasse/${klasseId}?hj=${encodeURIComponent(HJ1)}&tab=endnoten`)).text();
  assert.match(html, /id="endnoten-import"/);
  assert.match(html, /Endnoten aus Excel oder CSV einlesen/);
  assert.match(html, /\/teacher\/klassen\/\d+\/endnoten\/import/);
  const hilfe = await (await fetch(`${base}/hilfe/endnoten-klassenleitung`)).text();
  assert.match(hilfe, /Aus Excel oder CSV einlesen/);
  const hilfe2 = await (await fetch(`${base}/hilfe/verrechnung-endnoten`)).text();
  assert.match(hilfe2, /Endnoten aus Excel oder CSV einlesen/);
});

test.after(async () => { await fastify.close(); });
