/**
 * Strikte Vorgabe für Klassennamen: <Schulart/Beruf><Einschulungsjahr zweistellig><optionaler Buchstabe> (BG25, SPA25b); Kurse sind frei.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-klassennamen-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-klassennamen-regel-bitte-lang-genug';
process.env.NODE_ENV = 'test';
process.env.KLASSENNAMEN_STRIKT_TEST = '1';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { pruefeKlassenname, vereinheitlicheKlassenname } = await import('../src/klassennamen-regel.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
test.after(() => fastify.close());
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
const namen = () => getDb().prepare("SELECT name FROM klassen WHERE ist_kurs_huelle = 0 AND ist_ablage = 0 ORDER BY id").all().map((k) => k.name);

test('Regel: Schulart + zweistelliges Einschulungsjahr + optional Buchstabe; Eingaben werden vereinheitlicht', () => {
  for (const [eingabe, erwartet] of [['SPA25b', 'SPA25b'], ['spa 25B', 'SPA25b'], ['bg-25', 'BG25'], [' BFI25a ', 'BFI25a'], ['FIAE24', 'FIAE24']]) {
    assert.equal(vereinheitlicheKlassenname(eingabe), erwartet);
    assert.deepEqual(pruefeKlassenname(eingabe, { einschulungJahr: Number(`20${erwartet.match(/(\d{2})/)[1]}`) }), { ok: true, name: erwartet });
  }
  for (const falsch of ['', '10A', '12BFI1', '25SPA', 'S25', 'SPA2025', 'SPA25bb', 'SPA25B1', 'SPA 25 b c', 'TOOLONGX25', 'SPA5']) {
    assert.equal(pruefeKlassenname(falsch, { einschulungJahr: 2025 }).ok, false, falsch);
  }
  const jahr = pruefeKlassenname('SPA24b', { einschulungJahr: 2025 });
  assert.equal(jahr.ok, false);
  assert.match(jahr.fehler, /passt nicht zum Einschulungsjahr/);
  assert.match(jahr.fehler, /SPA25b/, 'nennt den erwarteten Namen');
});

test('Klasse anlegen (Oberfläche): nur regelkonforme Namen; „spa25B“ wird zu „SPA25b“; ein Kurs bleibt frei', async () => {
  await web('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  getDb().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'admin'").run();
  await web('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = String(getDb().prepare('SELECT id FROM schuljahre').get().id);

  let r = await web('/teacher/klassen/neu', { schuljahr_id: sj, name: '12BFI1', notenschluessel: 'IHK' });
  assert.equal(r.status, 302);
  assert.deepEqual(namen(), [], 'alter Namensstil wird nicht mehr angelegt');
  r = await web('/teacher/klassen/neu', { schuljahr_id: sj, name: 'SPA24b', notenschluessel: 'IHK' });
  assert.deepEqual(namen(), [], 'falsches Jahr');
  r = await web('/teacher/klassen/neu', { schuljahr_id: sj, name: 'spa25B', notenschluessel: 'IHK' });
  assert.deepEqual(namen(), ['SPA25b']);
  // dieselbe Klasse (andere Schreibweise) wird nicht doppelt angelegt
  await web('/teacher/klassen/neu', { schuljahr_id: sj, name: 'SPA 25b', notenschluessel: 'IHK' });
  assert.deepEqual(namen(), ['SPA25b']);
  // Einschulung früher: der Name richtet sich nach dem Einschulungsjahr, nicht nach dem Schuljahr
  await web('/teacher/klassen/neu', { schuljahr_id: sj, name: 'BG24a', notenschluessel: 'BG', einschulung_jahr: '2024' });
  assert.deepEqual(namen(), ['SPA25b', 'BG24a']);
  await web('/teacher/klassen/neu', { schuljahr_id: sj, name: 'BG25', notenschluessel: 'BG' });
  assert.deepEqual(namen(), ['SPA25b', 'BG24a', 'BG25']);

  // Kurse: frei
  await web('/teacher/kurse/neu', { schuljahr_id: sj, name: 'Robotik-AG (Do 14 Uhr)', notenschluessel: 'IHK' });
  assert.ok(getDb().prepare("SELECT 1 FROM faecher WHERE ist_kurs = 1 AND name = 'Robotik-AG (Do 14 Uhr)'").get());
});

test('Umbenennen und Admin-Anlage folgen derselben Regel', async () => {
  const id = getDb().prepare("SELECT id FROM klassen WHERE name = 'BG25'").get().id;
  await web(`/teacher/klassen/${id}/umbenennen`, { name: 'Klasse 5' });
  assert.equal(getDb().prepare('SELECT name FROM klassen WHERE id = ?').get(id).name, 'BG25');
  await web(`/teacher/klassen/${id}/umbenennen`, { name: 'BG26' });
  assert.equal(getDb().prepare('SELECT name FROM klassen WHERE id = ?').get(id).name, 'BG25', 'Jahr passt nicht zum Einschulungsjahr');
  await web(`/teacher/klassen/${id}/umbenennen`, { name: 'bg25c' });
  assert.equal(getDb().prepare('SELECT name FROM klassen WHERE id = ?').get(id).name, 'BG25c');

  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  await web(`/admin/schuljahre/${sj}/klassen/neu`, { name: 'Klasse X' });
  await web(`/admin/schuljahre/${sj}/klassen/neu`, { name: 'fiae25a' });
  assert.ok(getDb().prepare("SELECT 1 FROM klassen WHERE name = 'FIAE25a'").get());
  assert.ok(!getDb().prepare("SELECT 1 FROM klassen WHERE name = 'Klasse X'").get());
  const seite = await (await web('/teacher/klassen')).text();
  assert.match(seite, /data-klassen-assistent/);
});

test('API: Klassennamen folgen derselben Regel (422 mit Hinweis), Kurse bleiben frei', async () => {
  const { erzeugeSchluessel } = await import('../src/api-keys.js');
  const key = erzeugeSchluessel(getDb().prepare("SELECT id FROM users WHERE username = 'admin'").get().id, { name: 'K', scope: 'schreiben' }).key;
  const api = async (method, url, body) => {
    const r = await fetch(`${base}/api/v1${url}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  let r = await api('POST', '/klassen', { name: '12BFI1', schuljahr: '2025/26' });
  assert.equal(r.status, 422);
  assert.match(JSON.stringify(r.json), /Namensvorgabe/);
  r = await api('POST', '/klassen', { name: 'BG24', schuljahr: '2025/26' });
  assert.equal(r.status, 422, 'Jahr passt nicht zur Einschulung 2025');
  r = await api('POST', '/klassen', { name: 'fiae25c', schuljahr: '2025/26', notenschluessel: 'IHK' });
  assert.equal(r.status, 200);
  assert.equal(r.json.klasse.name, 'FIAE25c');
  r = await api('POST', '/klassen', { name: 'FIAE23', schuljahr: '2025/26', einschulung_jahr: 2023, anzahl_jahre: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await api('POST', '/kurse', { name: 'Frei gewählter Kursname!', schuljahr: '2025/26' });
  assert.equal(r.status, 200);
});

test('Jede Klasse gibt es nur einmal: gleicher Name (auch anders geschrieben, auch in einem anderen Schuljahr) legt nichts doppelt an', async () => {
  const { klassenSchluessel, levenshtein, aehnlicheKlassen, findeKlasseMitName } = await import('../src/klassen-suche.js');
  assert.equal(klassenSchluessel(' spa-25 B.'), 'SPA25B');
  assert.equal(levenshtein('SPA25B', 'SPA25C'), 1);
  assert.equal(levenshtein('SPA25B', 'SPA2B'), 1);
  const bestehend = findeKlasseMitName('bg 25 C');
  assert.equal(bestehend?.name, 'BG25c');
  assert.deepEqual(aehnlicheKlassen('BG25d').map((k) => [k.name, k.art]), [['BG25c', 'aehnlich']], 'Parallelklasse c ist ähnlich, BG24a nicht');
  assert.equal(aehnlicheKlassen('bg25c')[0].art, 'gleich');
  assert.deepEqual(aehnlicheKlassen('QQQ99'), []);

  // zweites Schuljahr: dieselbe Klasse lässt sich auch dort nicht noch einmal anlegen
  await web('/admin/schuljahre/neu', { bezeichnung: '2026/27' });
  const sj2 = getDb().prepare("SELECT id FROM schuljahre WHERE bezeichnung = '2026/27'").get().id;
  const vorher = namen().length;
  const r = await web('/teacher/klassen/neu', { schuljahr_id: String(sj2), name: 'bg 25 c', notenschluessel: 'BG', einschulung_jahr: '2025' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /\/teacher\/klassen\/\d+(\/verknuepfen)?$/, 'weiter zur vorhandenen Klasse');
  assert.equal(namen().length, vorher, 'nichts doppelt angelegt');
  // Admin-Weg
  await web(`/admin/schuljahre/${sj2}/klassen/neu`, { name: 'BG25c' });
  assert.equal(namen().length, vorher);
  // API: bereits_vorhanden statt Duplikat; Probelauf nennt ähnliche Klassen
  const { erzeugeSchluessel } = await import('../src/api-keys.js');
  const key = erzeugeSchluessel(getDb().prepare("SELECT id FROM users WHERE username = 'admin'").get().id, { name: 'K2', scope: 'schreiben' }).key;
  const api = async (url, body) => {
    const x = await fetch(`${base}/api/v1${url}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: x.status, json: await x.json() };
  };
  let a = await api('/klassen', { name: 'BG 25c', schuljahr: '2026/27', einschulung_jahr: 2025 });
  assert.equal(a.status, 200); assert.equal(a.json.bereits_vorhanden, true); assert.equal(a.json.klasse.name, 'BG25c');
  assert.equal(namen().length, vorher);
  a = await api('/klassen?dry_run=true', { name: 'BG25d', schuljahr: '2025/26' });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.ok(a.json.aehnliche_klassen.some((k) => k.name === 'BG25c'), 'Hinweis auf die ähnliche Klasse BG25c');
});
