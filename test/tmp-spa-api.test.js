/**
 * TMP-SPA-API (T1, vorübergehend, siehe docs/ABTEILUNGSLEITUNG.md): Ein vom Admin freigeschalteter API-Schlüssel darf in ALLEN SPA-Klassen
 * lesen und schreiben (über die Zuordnungen der Lehrkräfte hinweg), aber nur dort -- und nur befristet. Sobald die echte Funktion
 * „Abteilungsleitung“ existiert, dieses Testfile zusammen mit den TMP-SPA-API-Stellen entfernen.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-tmp-spa-api-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-tmp-spa-api-bitte-lang-genug-12';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { erzeugeSchluessel, setzeSpaVollzugriff, setzeSpaVollzugriffKonto } = await import('../src/api-keys.js');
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
async function api(key, method, url, body) {
  const r = await fetch(`${base}/api/v1${url}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch { /* leer */ }
  return { status: r.status, json };
}
let spaKlasse; let komponente; let normalFach; let abtKey; let abtKeyId; let lesenKey;

test('Aufbau: SPA-Klasse (von Anna unterrichtet), normale Klasse, Konto „abt“ ohne Zuordnung mit Schlüsseln', async () => {
  await web('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  await web('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  const db = getDb();
  const ldap = (name) => db.prepare("INSERT INTO users (username, display_name, password_hash, role, auth_source) VALUES (?, ?, 'x', 'teacher', 'ldap')").run(name, name).lastInsertRowid;
  const anna = ldap('anna'); const abt = ldap('abt');
  await web('/admin/klassen/neu', {});
  await web(`/admin/schuljahre/${sj}/klassen/neu`, { name: 'SPA1', notenschluessel: 'IHK' });
  await web(`/admin/schuljahre/${sj}/klassen/neu`, { name: '10X', notenschluessel: 'IHK' });
  spaKlasse = db.prepare("SELECT id FROM klassen WHERE name = 'SPA1'").get().id;
  const normal = db.prepare("SELECT id FROM klassen WHERE name = '10X'").get().id;
  db.prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(spaKlasse, 'Adler', 'Anna');
  // Umstellung auf SPA durch den Admin (neue Möglichkeit): legt die festen Fächer samt Komponenten an
  await web(`/admin/klassen/${spaKlasse}/notenschluessel`, { notenschluessel: 'SPA', spa_bildungsgang: 'SPA_REGULAR' });
  await web(`/admin/klassen/${normal}/faecher/neu`, { name: 'Mathe' });
  normalFach = db.prepare('SELECT id FROM faecher WHERE klasse_id = ?').get(normal).id;
  komponente = db.prepare('SELECT id FROM faecher WHERE klasse_id = ? AND spa_komponente IS NOT NULL').get(spaKlasse).id;
  db.prepare('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(anna, komponente);
  abtKeyId = erzeugeSchluessel(abt, { name: 'Abteilung', scope: 'schreiben' });
  abtKey = abtKeyId.key; abtKeyId = abtKeyId.id;
  lesenKey = erzeugeSchluessel(abt, { name: 'Nur lesen', scope: 'lesen' });
  assert.ok(abtKey && lesenKey.ok);
  lesenKey = { key: lesenKey.key, id: lesenKey.id };
});

test('Ohne Freischaltung: kein Zugriff auf fremde SPA-Fächer', async () => {
  assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 403);
  assert.equal((await api(abtKey, 'GET', `/klassen/${spaKlasse}/schueler`)).status, 403);
  const me = await api(abtKey, 'GET', '/me');
  assert.equal(me.json.temporaer, undefined);
});

test('Mit Freischaltung: alle SPA-Klassen lesen und Noten eintragen; normale Klassen bleiben gesperrt', async () => {
  const an = setzeSpaVollzugriff(abtKeyId, true, 14);
  assert.ok(an.ok);
  const me = await api(abtKey, 'GET', '/me');
  assert.deepEqual(me.json.temporaer, { code: 'T1', spa_vollzugriff: true });

  const klassen = await api(abtKey, 'GET', '/klassen');
  const spa = klassen.json.klassen.find((k) => k.id === spaKlasse);
  assert.ok(spa, 'SPA-Klasse erscheint in der Liste');
  assert.ok(spa.faecher.some((f) => f.id === komponente), 'inklusive der Komponenten');
  assert.ok(!klassen.json.klassen.some((k) => k.notenschluessel !== 'SPA'), 'keine normalen Klassen');

  assert.equal((await api(abtKey, 'GET', `/klassen/${spaKlasse}/schueler`)).status, 200);
  assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 200);
  assert.equal((await api(abtKey, 'GET', `/faecher/${normalFach}`)).status, 403, 'nicht-SPA bleibt gesperrt');

  const neu = await api(abtKey, 'POST', `/faecher/${komponente}/klausuren`, { name: 'K1', max_punkte: [10, 10] });
  assert.equal(neu.status, 200, JSON.stringify(neu.json));
  assert.equal(getDb().prepare('SELECT COUNT(*) AS c FROM klausuren WHERE fach_id = ?').get(komponente).c, 1, 'über die Zuordnung der Lehrkraft hinweg eingetragen');
  assert.equal((await api(abtKey, 'POST', `/faecher/${normalFach}/klausuren`, { name: 'K1', max_punkte: [10] })).status, 403);

  // Schlüssel nur zum Lesen: darf lesen, aber nicht schreiben
  setzeSpaVollzugriff(lesenKey.id, true, 14);
  assert.equal((await api(lesenKey.key, 'GET', `/faecher/${komponente}`)).status, 200);
  assert.equal((await api(lesenKey.key, 'POST', `/faecher/${komponente}/klausuren`, { name: 'K2', max_punkte: [10] })).status, 403);
});

test('Befristet und abschaltbar; Version zeigt den Code T1; Admin-Seite', async () => {
  // abgelaufen
  getDb().prepare("UPDATE api_keys SET spa_vollzugriff_bis = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(abtKeyId);
  assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 403, 'nach Ablauf gesperrt');
  assert.equal(setzeSpaVollzugriff(abtKeyId, true, 0).ok, false, 'Dauer 1 bis 90 Tage');
  assert.equal(setzeSpaVollzugriff(abtKeyId, true, 14).ok, true);
  assert.equal(setzeSpaVollzugriff(abtKeyId, false).ok, true);
  assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 403, 'ausgeschaltet');

  const seite = await (await web('/admin/api')).text();
  assert.match(seite, /T1 · Vorübergehender SPA-Vollzugriff/);
  assert.match(seite, new RegExp(`/admin/api/${abtKeyId}/spa-vollzugriff`));
  const r = await web(`/admin/api/${abtKeyId}/spa-vollzugriff`, { aktiv: '1', tage: '7' });
  assert.equal(r.status, 302);
  assert.ok(getDb().prepare('SELECT spa_vollzugriff_bis FROM api_keys WHERE id = ?').get(abtKeyId).spa_vollzugriff_bis);

  const start = await (await web('/admin/api')).text();
  assert.match(start, /v\d+\.\d+\.\d+\+T1/, 'Footer: Version mit Code T1');
});

test('Freischaltung pro Konto gilt auch für bereits bestehende Schlüssel (ohne Neuanlage, ohne Admin-Konto des Schlüsselinhabers)', async () => {
  const abt = getDb().prepare("SELECT id FROM users WHERE username = 'abt'").get().id;
  // Schlüssel-Freischaltungen aus den Tests davor entfernen -> nur noch das Konto entscheidet
  getDb().prepare('UPDATE api_keys SET spa_vollzugriff_bis = NULL').run();
  assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 403);
  const admin = getDb().prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  assert.equal(setzeSpaVollzugriffKonto(abt, true, admin, 0).ok, false, 'Dauer 1 bis 90 Tage');
  assert.equal(setzeSpaVollzugriffKonto(abt, true, admin, 7).ok, true);
  const me = await api(abtKey, 'GET', '/me');
  assert.equal(me.json.nutzer.admin, false, 'das Konto ist kein Admin');
  assert.deepEqual(me.json.temporaer, { code: 'T1', spa_vollzugriff: true });
  assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 200, 'bestehender Schlüssel funktioniert sofort');
  assert.equal((await api(lesenKey.key, 'GET', `/faecher/${komponente}`)).status, 200, 'auch der zweite Schlüssel des Kontos');
  assert.equal((await api(abtKey, 'GET', `/faecher/${normalFach}`)).status, 403, 'weiterhin nur SPA');
  // über die Admin-Oberfläche
  const seite = await (await web('/admin/api')).text();
  assert.match(seite, new RegExp(`/admin/api/konto/${abt}/spa-vollzugriff`));
  assert.equal((await web(`/admin/api/konto/${abt}/spa-vollzugriff`, { aktiv: '0' })).status, 302);
  assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 403, 'Konto-Freischaltung ausgeschaltet');
});

test('Ohne Admin-Oberfläche: Umgebungsvariablen TMP_SPA_API_USERS + TMP_SPA_API_BIS (Datum ist Pflicht)', async () => {
  getDb().prepare('DELETE FROM api_spa_konten').run();
  process.env.TMP_SPA_API_USERS = 'ABT, anna';
  try {
    delete process.env.TMP_SPA_API_BIS;
    assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 403, 'ohne Datum wirkungslos');
    process.env.TMP_SPA_API_BIS = '2020-01-01';
    assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 403, 'Datum in der Vergangenheit');
    process.env.TMP_SPA_API_BIS = '2099-12-31';
    assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 200, 'Benutzername (ohne Groß-/Kleinschreibung) + Datum');
    assert.equal((await api(abtKey, 'GET', `/faecher/${normalFach}`)).status, 403);
    process.env.TMP_SPA_API_USERS = 'jemand';
    assert.equal((await api(abtKey, 'GET', `/faecher/${komponente}`)).status, 403, 'anderer Benutzername');
  } finally {
    delete process.env.TMP_SPA_API_USERS; delete process.env.TMP_SPA_API_BIS;
  }
});
