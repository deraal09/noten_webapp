/**
 * API: Fächer für andere Lehrkräfte anlegen (POST /klassen/{id}/faecher mit `lehrkraefte`) und Lehrkräfte einem Fach zuordnen
 * (GET/POST /faecher/{id}/lehrkraefte). Nur Klassenleitung/Ersteller/Admin; Kurse: die zugeordneten Lehrkräfte.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-api-faecher-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-api-faecher-bitte-lang-genug-12';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { erzeugeSchluessel } = await import('../src/api-keys.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
test.after(() => fastify.close());
const db = () => getDb();
async function api(key, method, url, body) {
  const r = await fetch(`${base}/api/v1${url}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch { /* leer */ }
  return { status: r.status, json };
}
const zugewiesen = (fachId) => db().prepare('SELECT u.username FROM fach_zuweisungen fz JOIN users u ON u.id = fz.user_id WHERE fz.fach_id = ? ORDER BY u.username').all(fachId).map((r) => r.username);
let leitung; let ben; let cora; let klasse; let leitungKey; let benKey; let fremdKey;

test('Aufbau: Klasse (Klassenleitung „leitung“), Lehrkräfte „ben“, „cora“, Schlüssel', async () => {
  const web = async (url, body) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  await web('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  const sj = db().prepare('INSERT INTO schuljahre (bezeichnung) VALUES (?)').run('2025/26').lastInsertRowid;
  const ldap = (n) => db().prepare("INSERT INTO users (username, display_name, password_hash, role, auth_source) VALUES (?, ?, 'x', 'teacher', 'ldap')").run(n, `Lehrkraft ${n}`).lastInsertRowid;
  leitung = ldap('leitung'); ben = ldap('Ben'); cora = ldap('cora'); const fremd = ldap('fremd');
  klasse = db().prepare("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, created_by_id) VALUES (?, 'BG25', 'BG', '', ?)").run(sj, leitung).lastInsertRowid;
  db().prepare('INSERT INTO klassenleitung (klasse_id, user_id) VALUES (?, ?)').run(klasse, leitung);
  db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(klasse, 'Adler', 'Anna');
  // Ben ist in der Klasse (eigenes Fach), „fremd“ nicht
  const benFach = db().prepare("INSERT INTO faecher (klasse_id, name) VALUES (?, 'Sport')").run(klasse).lastInsertRowid;
  db().prepare('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(ben, benFach);
  leitungKey = erzeugeSchluessel(leitung, { name: 'L', scope: 'schreiben' }).key;
  benKey = erzeugeSchluessel(ben, { name: 'B', scope: 'schreiben' }).key;
  fremdKey = erzeugeSchluessel(fremd, { name: 'F', scope: 'schreiben' }).key;
  assert.ok(leitungKey && benKey && fremdKey);
});

test('Fach für andere anlegen: nur für andere (mich_eintragen vorbelegt auf nein), Benutzername oder ID, Teilnehmer der Klasse', async () => {
  const r = await api(leitungKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Mathematik', lehrkraefte: ['ben', cora] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.gespeichert, true);
  const id = r.json.fach.id;
  assert.deepEqual(zugewiesen(id), ['Ben', 'cora'], 'die anlegende Klassenleitung ist nicht eingetragen');
  assert.deepEqual(r.json.fach.lehrkraefte.map((u) => u.benutzername).sort(), ['Ben', 'cora']);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM fach_teilnehmer WHERE fach_id = ?').get(id).c, 1, 'Teilnehmerliste startet mit der Klasse');

  // zusätzlich selbst eintragen
  const r2 = await api(leitungKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Englisch', lehrkraefte: ['cora'], mich_eintragen: true });
  assert.deepEqual(zugewiesen(r2.json.fach.id), ['cora', 'leitung']);
  // ohne lehrkraefte: wie bisher nur sich selbst
  const r3 = await api(leitungKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Kunst' });
  assert.deepEqual(zugewiesen(r3.json.fach.id), ['leitung']);
});

test('Prüfungen: Probelauf, unbekannte Konten, mich_eintragen false ohne Lehrkräfte, Wiederholen, Rechte', async () => {
  const vorher = db().prepare('SELECT COUNT(*) AS c FROM faecher').get().c;
  let r = await api(leitungKey, 'POST', `/klassen/${klasse}/faecher?dry_run=true`, { name: 'Physik', lehrkraefte: ['ben'] });
  assert.equal(r.json.dry_run, true);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM faecher').get().c, vorher, 'Probelauf legt nichts an');
  r = await api(leitungKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Physik', lehrkraefte: ['gibtsnicht'] });
  assert.equal(r.status, 422);
  assert.match(r.json.message || r.json.error || JSON.stringify(r.json), /gibtsnicht/);
  r = await api(leitungKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Physik', mich_eintragen: false });
  assert.equal(r.status, 422);
  r = await api(leitungKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Physik', lehrkraefte: 'ben' });
  assert.equal(r.status, 422);

  // Wiederholen: Fach existiert → weitere Lehrkräfte werden noch zugeordnet, nichts doppelt
  const mathe = db().prepare("SELECT id FROM faecher WHERE name = 'Mathematik'").get().id;
  r = await api(leitungKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Mathematik', lehrkraefte: ['ben', 'leitung'] });
  assert.equal(r.json.bereits_vorhanden, true);
  assert.deepEqual(zugewiesen(mathe), ['Ben', 'cora', 'leitung']);

  // Rechte: Ben (nur Fachlehrkraft) darf für andere nicht anlegen, für sich schon; Fremde ohne Zugriff gar nicht
  r = await api(benKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Musik', lehrkraefte: ['cora'] });
  assert.equal(r.status, 403);
  r = await api(benKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Musik' });
  assert.equal(r.status, 200);
  assert.equal((await api(fremdKey, 'POST', `/klassen/${klasse}/faecher`, { name: 'Bio', lehrkraefte: ['ben'] })).status, 403);
});

test('Lehrkräfte einem bestehenden Fach zuordnen (GET/POST /faecher/{id}/lehrkraefte)', async () => {
  const kunst = db().prepare("SELECT id FROM faecher WHERE name = 'Kunst'").get().id;
  let r = await api(leitungKey, 'GET', `/faecher/${kunst}/lehrkraefte`);
  assert.deepEqual(r.json.lehrkraefte.map((u) => u.benutzername), ['leitung']);
  r = await api(leitungKey, 'POST', `/faecher/${kunst}/lehrkraefte?dry_run=true`, { lehrkraefte: ['cora'] });
  assert.equal(r.json.dry_run, true);
  assert.deepEqual(zugewiesen(kunst), ['leitung']);
  r = await api(leitungKey, 'POST', `/faecher/${kunst}/lehrkraefte`, { lehrkraefte: ['cora', 'leitung'] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.neu_zugeordnet.map((u) => u.benutzername), ['cora']);
  assert.deepEqual(r.json.bereits_zugeordnet, ['leitung']);
  assert.deepEqual(zugewiesen(kunst), ['cora', 'leitung']);
  // Rechte: Fachlehrkraft Ben (anderes Fach) darf nicht; Fremde auch nicht; ohne Angabe 422
  assert.equal((await api(benKey, 'POST', `/faecher/${kunst}/lehrkraefte`, { lehrkraefte: ['ben'] })).status, 403);
  assert.equal((await api(fremdKey, 'GET', `/faecher/${kunst}/lehrkraefte`)).status, 403);
  assert.equal((await api(leitungKey, 'POST', `/faecher/${kunst}/lehrkraefte`, {})).status, 422);
  // Kurs: zugeordnete Lehrkräfte dürfen weitere eintragen
  const huelle = db().prepare("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, ist_kurs_huelle) VALUES ((SELECT id FROM schuljahre), '__kurs', 'BG', '', 1)").run().lastInsertRowid;
  const kurs = db().prepare("INSERT INTO faecher (klasse_id, name, ist_kurs) VALUES (?, 'Robotik', 1)").run(huelle).lastInsertRowid;
  db().prepare('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(ben, kurs);
  assert.equal((await api(benKey, 'POST', `/faecher/${kurs}/lehrkraefte`, { lehrkraefte: ['cora'] })).status, 200);
  assert.deepEqual(zugewiesen(kurs), ['Ben', 'cora']);
  assert.equal((await api(fremdKey, 'POST', `/faecher/${kurs}/lehrkraefte`, { lehrkraefte: ['fremd'] })).status, 403);
});
