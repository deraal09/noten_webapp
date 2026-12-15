/**
 * API zum Aufräumen: Löschen (Fach, Klausur, Zusatzleistung, Termin, Teilnehmer, Person, Klasse endgültig), Verschieben (Person, Fach, Klassen
 * zusammenlegen), Ändern (Fach umbenennen, Unterfach anlegen, Notenschlüssel, SPA-Bildungsgang) -- mit denselben Rechten wie die App,
 * Probelauf, Schutz fremder Noten und dem SPA-Vollzugriff (T1).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-api-aufraeumen-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-api-aufraeumen-bitte-lang-genug-1';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { erzeugeSchluessel, setzeSpaVollzugriff } = await import('../src/api-keys.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
test.after(() => fastify.close());
const db = () => getDb();
async function api(key, method, url, body) {
  const r = await fetch(`${base}/api/v1${url}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch { /* leer */ }
  return { status: r.status, json };
}
const zaehle = (sql, ...p) => db().prepare(sql).get(...p).c;

let sj; let lena; let fremd; let adminId; let lenaKey; let fremdKey; let adminKey; let t1Key; let t1KeyId;
let bgA; let bgB; let spa;

const klasse = (name, ns, ersteller, extra = {}) => db().prepare('INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, created_by_id, spa_bildungsgang, einschulung_jahr) VALUES (?, ?, ?, ?, ?, ?, ?)')
  .run(sj, name, ns, '', ersteller, extra.bg ?? (ns === 'SPA' ? 'SPA_REGULAR' : null), 2025).lastInsertRowid;
const person = (klasseId, nachname, vorname = 'X') => db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(klasseId, nachname, vorname).lastInsertRowid;
const fach = (klasseId, name, userId) => {
  const id = db().prepare('INSERT INTO faecher (klasse_id, name) VALUES (?, ?)').run(klasseId, name).lastInsertRowid;
  if (userId) db().prepare('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(userId, id);
  for (const s of db().prepare('SELECT id FROM schueler WHERE klasse_id = ?').all(klasseId)) db().prepare('INSERT OR IGNORE INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(id, s.id);
  return id;
};

test('Aufbau', async () => {
  await fetch(`${base}/setup`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' }) });
  sj = db().prepare('INSERT INTO schuljahre (bezeichnung) VALUES (?)').run('2025/26').lastInsertRowid;
  const ldap = (n) => db().prepare("INSERT INTO users (username, display_name, password_hash, role, auth_source) VALUES (?, ?, 'x', 'teacher', 'ldap')").run(n, n).lastInsertRowid;
  lena = ldap('lena'); fremd = ldap('fremd'); const t1 = ldap('t1');
  adminId = db().prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  db().prepare("UPDATE users SET auth_source = 'ldap' WHERE id = ?").run(adminId); // die API gibt es nur für Schulkonten (LDAP); ein LDAP-Konto kann Admin sein
  lenaKey = erzeugeSchluessel(lena, { name: 'L', scope: 'schreiben' }).key;
  fremdKey = erzeugeSchluessel(fremd, { name: 'F', scope: 'schreiben' }).key;
  adminKey = erzeugeSchluessel(adminId, { name: 'A', scope: 'schreiben' }).key;
  const k = erzeugeSchluessel(t1, { name: 'T', scope: 'schreiben' }); t1Key = k.key; t1KeyId = k.id;
  bgA = klasse('BG25a', 'BG', lena); bgB = klasse('BG25b', 'BG', lena); spa = klasse('SPA25b', 'SPA', adminId);
});

test('Fach löschen: nur Klassenleitung/Ersteller/in, Probelauf, Unterfächer gehen mit, SPA-Komponenten nicht', async () => {
  const f = fach(bgA, 'Mathe', lena); const u = db().prepare("INSERT INTO faecher (klasse_id, name, parent_fach_id, kurzname) VALUES (?, 'Mathe › Algebra', ?, 'Algebra')").run(bgA, f).lastInsertRowid;
  assert.equal((await api(fremdKey, 'DELETE', `/faecher/${f}`)).status, 403);
  let r = await api(lenaKey, 'DELETE', `/faecher/${f}?dry_run=true`);
  assert.equal(r.status, 200); assert.equal(r.json.dry_run, true); assert.equal(r.json.unterfaecher_betroffen, 1);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM faecher WHERE id = ?', f), 1, 'Probelauf löscht nichts');
  r = await api(lenaKey, 'DELETE', `/faecher/${f}`);
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.geloescht, true);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM faecher WHERE id IN (?, ?)', f, u), 0);
  assert.equal((await api(lenaKey, 'DELETE', `/faecher/${f}`)).status, 404);
  const komp = db().prepare("INSERT INTO faecher (klasse_id, name, spa_komponente) VALUES (?, 'Komp', 'x')").run(spa).lastInsertRowid;
  assert.equal((await api(adminKey, 'DELETE', `/faecher/${komp}`)).status, 409);
  // lesender Schlüssel
  const lese = erzeugeSchluessel(lena, { name: 'R', scope: 'lesen' }).key;
  assert.equal((await api(lese, 'DELETE', `/faecher/${f}`)).status, 403);
});

test('Fremde Noten: normale Lehrkraft 403, Admin und T1 (SPA) erst nach Bestätigung', async () => {
  const f = fach(bgB, 'Deutsch', fremd);
  const s = person(bgB, 'Meier');
  db().prepare("INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, '1. Halbjahr', 8)").run(f, s);
  let r = await api(lenaKey, 'DELETE', `/faecher/${f}`);
  assert.equal(r.status, 403); assert.equal(r.json.error, 'fremde_noten');
  assert.equal((await api(lenaKey, 'DELETE', `/schueler/${s}`)).status, 403, 'Person mit fremden Noten');
  r = await api(adminKey, 'DELETE', `/faecher/${f}?dry_run=true`);
  assert.equal(r.status, 200, 'Admin: fremde Noten gibt es für den Admin nicht'); // Admin darf immer
  r = await api(adminKey, 'DELETE', `/faecher/${f}`);
  assert.equal(r.json.geloescht, true);

  // T1: nur SPA-Klassen, nur mit Bestätigung
  setzeSpaVollzugriff(t1KeyId, true, 14);
  const sf = fach(spa, 'LF9', fremd); const ss = person(spa, 'Schmidt');
  db().prepare("INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, '1. Halbjahr', 8)").run(sf, ss);
  assert.equal((await api(t1Key, 'DELETE', `/faecher/${f}`)).status, 404, 'schon gelöscht');
  const bf = fach(bgB, 'Englisch', fremd);
  assert.equal((await api(t1Key, 'DELETE', `/faecher/${bf}`)).status, 403, 'T1 gilt nur für SPA-Klassen');
  r = await api(t1Key, 'DELETE', `/faecher/${sf}`);
  assert.equal(r.status, 409); assert.equal(r.json.error, 'bestaetigung_noetig');
  r = await api(t1Key, 'DELETE', `/faecher/${sf}?dry_run=true`);
  assert.equal(r.status, 200); assert.equal(r.json.braucht_bestaetigung, true);
  r = await api(t1Key, 'DELETE', `/faecher/${sf}?bestaetigt=true`);
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.geloescht, true);
  assert.equal((await api(t1Key, 'DELETE', `/schueler/${ss}`)).status, 200, 'Person ohne Noten: T1 darf in SPA-Klassen löschen');
});

test('Klausur, Zusatzleistung und Termin löschen', async () => {
  const f = fach(bgA, 'Physik', lena);
  const k = db().prepare("INSERT INTO klausuren (fach_id, halbjahr, name, max_punkte_pro_aufgabe, gewichtung) VALUES (?, '1. Halbjahr', 'K1', '[10]', 100)").run(f).lastInsertRowid;
  const u = db().prepare("INSERT INTO unterrichtsleistungen (fach_id, halbjahr, name, gewichtung) VALUES (?, '1. Halbjahr', 'U1', 100)").run(f).lastInsertRowid;
  const t = db().prepare("INSERT INTO unterricht_termine (fach_id, halbjahr, datum) VALUES (?, '1. Halbjahr', '2025-10-01')").run(f).lastInsertRowid;
  for (const [pfad, id, tabelle] of [['klausuren', k, 'klausuren'], ['unterrichtsleistungen', u, 'unterrichtsleistungen'], ['termine', t, 'unterricht_termine']]) {
    assert.equal((await api(fremdKey, 'DELETE', `/${pfad}/${id}`)).status, 403, `${pfad}: fremde Lehrkraft`);
    let r = await api(lenaKey, 'DELETE', `/${pfad}/${id}?dry_run=true`);
    assert.equal(r.json.dry_run, true); assert.equal(zaehle(`SELECT COUNT(*) AS c FROM ${tabelle} WHERE id = ?`, id), 1);
    r = await api(lenaKey, 'DELETE', `/${pfad}/${id}`);
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(zaehle(`SELECT COUNT(*) AS c FROM ${tabelle} WHERE id = ?`, id), 0);
    assert.equal((await api(lenaKey, 'DELETE', `/${pfad}/${id}`)).status, 404);
  }
});

test('Teilnehmer aus einem Fach nehmen (einzeln und Liste)', async () => {
  const f = fach(bgA, 'Chemie', lena);
  const a = person(bgA, 'Aaa'); const b = person(bgA, 'Bbb');
  db().prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(f, a); db().prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(f, b);
  assert.equal((await api(fremdKey, 'DELETE', `/faecher/${f}/teilnehmer/${a}`)).status, 403);
  assert.equal((await api(lenaKey, 'DELETE', `/faecher/${f}/teilnehmer/99999`)).status, 422);
  let r = await api(lenaKey, 'DELETE', `/faecher/${f}/teilnehmer/${a}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM fach_teilnehmer WHERE fach_id = ? AND schueler_id = ?', f, a), 0);
  r = await api(lenaKey, 'POST', `/faecher/${f}/teilnehmer/entfernen`, { schueler_ids: [b], });
  assert.equal(r.json.anzahl, 1);
  assert.equal((await api(lenaKey, 'POST', `/faecher/${f}/teilnehmer/entfernen`, { schueler_ids: 'x' })).status, 400);
});

test('Person: versetzen (auch „ohne-klasse“), Abgang/Reaktivieren, löschen', async () => {
  const p = person(bgA, 'Versetzt', 'Vera');
  assert.equal((await api(fremdKey, 'POST', `/schueler/${p}/versetzen`, { ziel_klasse_id: bgB })).status, 403);
  assert.equal((await api(lenaKey, 'POST', `/schueler/${p}/versetzen`, {})).status, 422);
  assert.equal((await api(lenaKey, 'POST', `/schueler/${p}/versetzen`, { ziel_klasse_id: spa })).status, 403, 'Zielklasse nicht verwaltet');
  let r = await api(lenaKey, 'POST', `/schueler/${p}/versetzen?dry_run=true`, { ziel_klasse_id: bgB });
  assert.equal(r.status, 200); assert.equal(r.json.dry_run, true);
  assert.equal(db().prepare('SELECT klasse_id FROM schueler WHERE id = ?').get(p).klasse_id, bgA, 'Probelauf rollt zurück');
  r = await api(lenaKey, 'POST', `/schueler/${p}/versetzen`, { ziel_klasse_id: bgB });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.schueler.klasse, 'BG25b'); assert.equal(r.json.schueler.vorher.klasse, 'BG25a');
  assert.equal((await api(lenaKey, 'POST', `/schueler/${p}/versetzen`, { ziel_klasse_id: bgB })).status, 409, 'schon dort');
  r = await api(lenaKey, 'POST', `/schueler/${p}/abgang`);
  assert.equal(r.json.abgang, true); assert.equal(db().prepare('SELECT status FROM schueler WHERE id = ?').get(p).status, 'abgang');
  assert.equal((await api(lenaKey, 'POST', `/schueler/${p}/versetzen`, { ziel_klasse_id: bgA })).status, 409, 'mit Abgang');
  await api(lenaKey, 'POST', `/schueler/${p}/reaktivieren`);
  assert.equal(db().prepare('SELECT status FROM schueler WHERE id = ?').get(p).status, 'aktiv');
  r = await api(lenaKey, 'POST', `/schueler/${p}/versetzen`, { ziel_klasse_id: 'ohne-klasse' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(db().prepare('SELECT k.ist_ablage FROM schueler s JOIN klassen k ON k.id = s.klasse_id WHERE s.id = ?').get(p).ist_ablage, 1);
  // aus der Sammelklasse darf Lena nichts verwalten
  assert.equal((await api(lenaKey, 'DELETE', `/schueler/${p}`)).status, 403);
  r = await api(adminKey, 'DELETE', `/schueler/${p}?dry_run=true`);
  assert.equal(r.json.dry_run, true);
  assert.equal((await api(adminKey, 'DELETE', `/schueler/${p}`)).json.geloescht, true);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM schueler WHERE id = ?', p), 0);
});

test('Notenschlüssel einer Klasse ändern; SPA nur Admin', async () => {
  const k = klasse('BG25z', 'BG', lena);
  assert.equal((await api(fremdKey, 'PUT', `/klassen/${k}/notenschluessel`, { notenschluessel: 'IHK' })).status, 403);
  assert.equal((await api(lenaKey, 'PUT', `/klassen/${k}/notenschluessel`, { notenschluessel: 'XX' })).status, 422);
  assert.equal((await api(lenaKey, 'PUT', `/klassen/${k}/notenschluessel`, { notenschluessel: 'SPA', spa_bildungsgang: 'SPA_REGULAR' })).status, 403);
  let r = await api(lenaKey, 'PUT', `/klassen/${k}/notenschluessel?dry_run=true`, { notenschluessel: 'IHK' });
  assert.equal(r.json.dry_run, true); assert.equal(db().prepare('SELECT notenschluessel FROM klassen WHERE id = ?').get(k).notenschluessel, 'BG');
  r = await api(lenaKey, 'PUT', `/klassen/${k}/notenschluessel`, { notenschluessel: 'IHK' });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.klasse.vorher, 'BG');
  assert.equal(db().prepare('SELECT notenschluessel FROM klassen WHERE id = ?').get(k).notenschluessel, 'IHK');
  assert.equal((await api(lenaKey, 'PUT', `/klassen/${k}/notenschluessel`, { notenschluessel: 'IHK' })).json.gespeichert, false, 'bereits IHK');
  assert.equal((await api(adminKey, 'PUT', `/klassen/${k}/notenschluessel`, { notenschluessel: 'SPA' })).status, 422, 'Bildungsgang fehlt');
  r = await api(adminKey, 'PUT', `/klassen/${k}/notenschluessel`, { notenschluessel: 'SPA', spa_bildungsgang: 'SPA_PIA' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(zaehle("SELECT COUNT(*) AS c FROM faecher WHERE klasse_id = ? AND spa_fach_key IS NOT NULL", k) > 5, 'SPA-Fächer angelegt');
});

test('Klassen zusammenlegen (Probelauf und echt)', async () => {
  const q = klasse('BG25q', 'BG', lena); const z = klasse('BG25r', 'BG', lena);
  person(q, 'Quelle1'); person(q, 'Quelle2'); fach(q, 'Kunde', lena);
  assert.equal((await api(fremdKey, 'POST', `/klassen/${q}/zusammenlegen`, { ziel_id: z })).status, 403);
  assert.equal((await api(lenaKey, 'POST', `/klassen/${q}/zusammenlegen`, {})).status, 422);
  assert.equal((await api(lenaKey, 'POST', `/klassen/${q}/zusammenlegen`, { ziel_id: spa })).status, 403, 'Ziel nicht verwaltet');
  let r = await api(lenaKey, 'POST', `/klassen/${q}/zusammenlegen?dry_run=true`, { ziel_id: z });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.dry_run, true);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM klassen WHERE id = ?', q), 1);
  r = await api(lenaKey, 'POST', `/klassen/${q}/zusammenlegen`, { ziel_id: z });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.zusammengelegt, true);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM schueler WHERE klasse_id = ?', z), 2);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM klassen WHERE id = ?', q), 0, 'Quellklasse verschwindet');
});

test('Fach: Unterfach anlegen, umbenennen, in eine andere Klasse verschieben', async () => {
  const f = fach(bgA, 'Wirtschaft', lena);
  assert.equal((await api(fremdKey, 'POST', `/faecher/${f}/unterfaecher`, { name: 'Recht' })).status, 403);
  assert.equal((await api(lenaKey, 'POST', `/faecher/${f}/unterfaecher`, { name: ' ' })).status, 422);
  let r = await api(lenaKey, 'POST', `/faecher/${f}/unterfaecher?dry_run=true`, { name: 'Recht' });
  assert.equal(r.json.dry_run, true); assert.equal(zaehle('SELECT COUNT(*) AS c FROM faecher WHERE parent_fach_id = ?', f), 0);
  r = await api(lenaKey, 'POST', `/faecher/${f}/unterfaecher`, { name: 'Recht' });
  assert.equal(r.status, 200, JSON.stringify(r.json)); const u = r.json.unterfach.id;
  assert.equal(db().prepare('SELECT name FROM faecher WHERE id = ?').get(u).name, 'Wirtschaft › Recht');
  // Fach umbenennen: Unterfach zieht mit; Unterfach selbst umbenennen
  r = await api(lenaKey, 'PUT', `/faecher/${f}/name`, { name: 'Ökonomie' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(db().prepare('SELECT name FROM faecher WHERE id = ?').get(u).name, 'Ökonomie › Recht');
  r = await api(lenaKey, 'PUT', `/faecher/${u}/name`, { name: 'Wirtschaftsrecht' });
  assert.equal(db().prepare('SELECT name FROM faecher WHERE id = ?').get(u).name, 'Ökonomie › Wirtschaftsrecht');
  // verschieben
  assert.equal((await api(fremdKey, 'POST', `/faecher/${f}/verschieben`, { ziel_klasse_id: bgB })).status, 403);
  assert.equal((await api(lenaKey, 'POST', `/faecher/${f}/verschieben`, {})).status, 422);
  assert.equal((await api(lenaKey, 'POST', `/faecher/${f}/verschieben`, { ziel_klasse_id: bgA })).status, 409, 'gleiche Klasse');
  assert.equal((await api(lenaKey, 'POST', `/faecher/${u}/verschieben`, { ziel_klasse_id: bgB })).status, 409, 'Unterfach wandert mit dem Fach');
  fach(bgB, 'Ökonomie', lena);
  r = await api(lenaKey, 'POST', `/faecher/${f}/verschieben`, { ziel_klasse_id: bgB });
  assert.equal(r.status, 409); assert.equal(r.json.error, 'name_vergeben');
  db().prepare("UPDATE faecher SET name = 'Ökonomie-alt' WHERE klasse_id = ? AND name = 'Ökonomie'").run(bgB);
  r = await api(lenaKey, 'POST', `/faecher/${f}/verschieben?dry_run=true`, { ziel_klasse_id: bgB });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(db().prepare('SELECT klasse_id FROM faecher WHERE id = ?').get(f).klasse_id, bgA);
  r = await api(lenaKey, 'POST', `/faecher/${f}/verschieben`, { ziel_klasse_id: bgB });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.unterfaecher_mitverschoben, 1);
  assert.equal(db().prepare('SELECT klasse_id FROM faecher WHERE id = ?').get(u).klasse_id, bgB, 'Unterfach wandert mit');
  const ihk = klasse('IHK25', 'IHK', lena);
  assert.equal((await api(lenaKey, 'POST', `/faecher/${f}/verschieben`, { ziel_klasse_id: ihk })).status, 409, 'anderer Notenschlüssel');
});

test('Klasse sofort endgültig löschen (?endgueltig=true): Personen landen in „Ohne Klasse“', async () => {
  const k = klasse('BG25del', 'BG', lena); person(k, 'Rest'); fach(k, 'Weg', lena);
  assert.equal((await api(fremdKey, 'DELETE', `/klassen/${k}?endgueltig=true`)).status, 403);
  let r = await api(lenaKey, 'DELETE', `/klassen/${k}?endgueltig=true&dry_run=true`);
  assert.equal(r.json.dry_run, true); assert.equal(r.json.personen_in_ohne_klasse, 1); assert.equal(zaehle('SELECT COUNT(*) AS c FROM klassen WHERE id = ?', k), 1);
  r = await api(lenaKey, 'DELETE', `/klassen/${k}?endgueltig=true`);
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.geloescht, true);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM klassen WHERE id = ?', k), 0);
  assert.equal(zaehle("SELECT COUNT(*) AS c FROM schueler s JOIN klassen k ON k.id = s.klasse_id WHERE k.ist_ablage = 1 AND s.nachname = 'Rest'"), 1);
  // ohne ?endgueltig bleibt es beim Papierkorb
  const k2 = klasse('BG25pk', 'BG', lena);
  r = await api(lenaKey, 'DELETE', `/klassen/${k2}`);
  assert.equal(r.json.in_papierkorb, true); assert.equal(zaehle('SELECT COUNT(*) AS c FROM klassen WHERE id = ?', k2), 1);
});

test('SPA-Bildungsgang wechseln (regulär <-> PiA): nur Admin, Daten bleiben, Anzeige an der Klasse', async () => {
  const k = klasse('SPA25c', 'SPA', adminId);
  await api(adminKey, 'POST', `/klassen/${k}/spa-faecher`, {});
  const klassenFaecher = () => db().prepare('SELECT spa_fach_key FROM faecher WHERE klasse_id = ? AND spa_fach_key IS NOT NULL').all(k).map((f) => f.spa_fach_key);
  assert.ok(!klassenFaecher().includes('BLOCKPRAXIS'), 'regulär: keine Blockpraxis');
  const lf1 = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF1'").get(k).id;
  const s = person(k, 'Spa');
  db().prepare("INSERT INTO spa_eingaben (fach_id, schueler_id, halbjahr, direktwert) VALUES (?, ?, 1, 11)").run(lf1, s);
  assert.equal((await api(lenaKey, 'PUT', `/klassen/${k}/spa-bildungsgang`, { spa_bildungsgang: 'SPA_PIA' })).status, 403);
  assert.equal((await api(adminKey, 'PUT', `/klassen/${k}/spa-bildungsgang`, { spa_bildungsgang: 'QUATSCH' })).status, 422);
  assert.equal((await api(adminKey, 'PUT', `/klassen/${k}/spa-bildungsgang`, { spa_bildungsgang: 'SPA_REGULAR' })).status, 409, 'schon regulär');
  assert.equal((await api(adminKey, 'PUT', `/klassen/${bgA}/spa-bildungsgang`, { spa_bildungsgang: 'SPA_PIA' })).status, 409, 'keine SPA-Klasse');
  let r = await api(adminKey, 'PUT', `/klassen/${k}/spa-bildungsgang?dry_run=true`, { spa_bildungsgang: 'SPA_PIA' });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.deepEqual(r.json.angelegt.length > 0, true);
  assert.equal(db().prepare('SELECT spa_bildungsgang FROM klassen WHERE id = ?').get(k).spa_bildungsgang, 'SPA_REGULAR');
  r = await api(adminKey, 'PUT', `/klassen/${k}/spa-bildungsgang`, { spa_bildungsgang: 'SPA_PIA' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(db().prepare('SELECT spa_bildungsgang FROM klassen WHERE id = ?').get(k).spa_bildungsgang, 'SPA_PIA');
  assert.ok(klassenFaecher().includes('BLOCKPRAXIS'), 'PiA: Blockpraxis angelegt');
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM spa_eingaben WHERE fach_id = ?', lf1), 1, 'Eingaben bleiben');
  // Anzeige: Admin-Klassenseite und Schuljahresübersicht nennen den Bildungsgang
  db().prepare("UPDATE users SET auth_source = 'lokal' WHERE id = ?").run(adminId); // für die Anmeldung per Formular
  const cookie = await (async () => {
    const r2 = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: 'admin', password: 'adminpass123' }) });
    return (r2.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  })();
  db().prepare("UPDATE users SET auth_source = 'ldap' WHERE id = ?").run(adminId);
  const seite = async (url) => (await fetch(`${base}${url}`, { headers: { cookie } })).text();
  assert.ok((await seite(`/admin/klassen/${k}`)).includes('SPA PiA'), 'Klassenseite zeigt PiA');
  assert.ok((await seite(`/admin/schuljahre/${sj}`)).includes('SPA PiA'), 'Schuljahresübersicht zeigt PiA');
  // und zurück: Blockpraxis ohne Eingaben fällt weg, mit Eingaben blockiert es
  const bp = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'BLOCKPRAXIS'").get(k).id;
  db().prepare("INSERT INTO spa_eingaben (fach_id, schueler_id, halbjahr, direktwert) VALUES (?, ?, 3, 9)").run(bp, s);
  r = await api(adminKey, 'PUT', `/klassen/${k}/spa-bildungsgang`, { spa_bildungsgang: 'SPA_REGULAR' });
  assert.equal(r.status, 409, 'Eingaben in der Blockpraxis verhindern den Wechsel');
  db().prepare('DELETE FROM spa_eingaben WHERE fach_id = ?').run(bp);
  r = await api(adminKey, 'PUT', `/klassen/${k}/spa-bildungsgang`, { spa_bildungsgang: 'SPA_REGULAR' });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.ok(r.json.entfernt.length > 0);
  assert.ok(!klassenFaecher().includes('BLOCKPRAXIS'));
  assert.ok((await seite(`/admin/klassen/${k}`)).includes('SPA (regulär)'));
  // Admin-Seite: Wechsel über das Formular
  const post = await fetch(`${base}/admin/klassen/${k}/spa-bildungsgang`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ spa_bildungsgang: 'SPA_PIA' }) });
  assert.equal(post.status, 302);
  assert.equal(db().prepare('SELECT spa_bildungsgang FROM klassen WHERE id = ?').get(k).spa_bildungsgang, 'SPA_PIA');
});

test('Person aus der Klasse löschen: landet 30 Tage in „Ohne Klasse“ (weg aus den Fächern, Noten bleiben), danach endgültig gelöscht', async () => {
  const { loescheAbgelaufenePersonenInAblage, ABLAGE_FRIST_TAGE, ablageLoeschdatumText } = await import('../src/ablage-frist.js');
  const { uebernehmeAusAblage } = await import('../src/klassenwechsel.js');
  assert.equal(ABLAGE_FRIST_TAGE, 30);
  const k = klasse('BG25lo', 'BG', lena);
  const f = fach(k, 'Bio', lena);
  const p = person(k, 'Loesch', 'Lars'); const q = person(k, 'Bleibt', 'Bea');
  db().prepare('INSERT OR IGNORE INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(f, p);
  db().prepare("INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, '1. Halbjahr', 9)").run(f, p);
  assert.equal(db().prepare('SELECT ablage_seit FROM schueler WHERE id = ?').get(p).ablage_seit, null, 'in der Klasse: keine Frist');

  let r = await api(lenaKey, 'DELETE', `/schueler/${p}?dry_run=true`);
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.dry_run, true); assert.equal(r.json.endgueltig, false);
  assert.equal(db().prepare('SELECT klasse_id FROM schueler WHERE id = ?').get(p).klasse_id, k, 'Probelauf ändert nichts');
  r = await api(lenaKey, 'DELETE', `/schueler/${p}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.endgueltig, false); assert.equal(r.json.in_ohne_klasse, true); assert.equal(r.json.frist_tage, 30);
  assert.ok(r.json.endgueltig_geloescht_am, 'Löschdatum genannt');
  const s = db().prepare('SELECT s.*, k.ist_ablage FROM schueler s JOIN klassen k ON k.id = s.klasse_id WHERE s.id = ?').get(p);
  assert.equal(s.ist_ablage, 1); assert.ok(s.ablage_seit, 'Frist läuft');
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM fach_teilnehmer WHERE schueler_id = ?', p), 0, 'aus den Fachlisten genommen');
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM halbjahr_endnoten WHERE schueler_id = ?', p), 1, 'Noten bleiben vorerst');
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM schueler WHERE klasse_id = ?', k), 1, 'andere Person bleibt');

  // Vor Ablauf: nichts passiert; nach 29 Tagen auch nicht; nach 31 Tagen weg (mit Noten)
  const seit = Date.parse(`${s.ablage_seit.replace(' ', 'T')}Z`);
  assert.deepEqual(loescheAbgelaufenePersonenInAblage(new Date(seit + 29 * 86400000)), []);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM schueler WHERE id = ?', p), 1);
  assert.match(ablageLoeschdatumText(s.ablage_seit), /^\d\d\.\d\d\.\d{4}$/);

  // Zurückholen in eine Klasse beendet die Frist
  const retter = person(bgA, 'Zurueck', 'Zoe');
  await api(lenaKey, 'DELETE', `/schueler/${retter}`);
  assert.ok(db().prepare('SELECT ablage_seit FROM schueler WHERE id = ?').get(retter).ablage_seit);
  uebernehmeAusAblage(bgB, [retter]);
  assert.equal(db().prepare('SELECT ablage_seit FROM schueler WHERE id = ?').get(retter).ablage_seit, null);

  assert.ok(loescheAbgelaufenePersonenInAblage(new Date(seit + 31 * 86400000)).includes(p));
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM schueler WHERE id = ?', p), 0);
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM halbjahr_endnoten WHERE schueler_id = ?', p), 0, 'Noten mit gelöscht');
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM schueler WHERE id = ?', retter), 1, 'Zurückgeholte Person bleibt');
  assert.equal(zaehle('SELECT COUNT(*) AS c FROM schueler WHERE id = ?', q), 1);

  // sofort und endgültig; gleichnamige Person in „Ohne Klasse“ -> 409
  const e = person(k, 'Sofort', 'Sam');
  r = await api(lenaKey, 'DELETE', `/schueler/${e}?endgueltig=true`);
  assert.equal(r.json.endgueltig, true); assert.equal(zaehle('SELECT COUNT(*) AS c FROM schueler WHERE id = ?', e), 0);
  const d1 = person(k, 'Doppelt', 'Dora');
  assert.equal((await api(lenaKey, 'DELETE', `/schueler/${d1}`)).status, 200);
  const d2 = person(k, 'Doppelt', 'Dora');
  r = await api(lenaKey, 'DELETE', `/schueler/${d2}`);
  assert.equal(r.status, 409); assert.equal(r.json.error, 'name_vergeben');
  assert.equal(db().prepare('SELECT klasse_id FROM schueler WHERE id = ?').get(d2).klasse_id, k, 'unverändert');

  // Klasse löschen setzt die Frist ebenfalls
  const kk = klasse('BG25fr', 'BG', lena); const pp = person(kk, 'Klassenrest');
  await api(lenaKey, 'DELETE', `/klassen/${kk}?endgueltig=true`);
  assert.ok(db().prepare('SELECT ablage_seit FROM schueler WHERE id = ?').get(pp).ablage_seit, 'Person aus gelöschter Klasse: Frist läuft');
});

test('PiA: LF3 ohne Bericht im 2. Hj., Präsentation im 4. Hj.; gespeichertes Schema lässt sich auf den Standard zurücksetzen', async () => {
  const k = klasse('SPA25p', 'SPA', adminId, { bg: 'SPA_PIA' });
  person(k, 'Pia', 'Paula');
  let r = await api(adminKey, 'POST', `/klassen/${k}/spa-faecher`, {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const lf3 = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF3'").get(k).id;
  const komp = async (hj) => (await api(adminKey, 'GET', `/faecher/${lf3}/spa?halbjahr=${hj}`)).json.komponenten.map((c) => `${c.schluessel}:${c.gewicht_fix ?? '-'}`);
  assert.ok(!(await komp(2)).some((c) => c.startsWith('bericht')), 'Hj 2 ohne Bericht');
  assert.ok((await komp(2)).includes('paedagogik:0.31'));
  assert.ok((await komp(3)).includes('bericht:0.2'));
  assert.ok((await komp(4)).includes('paedagogik:0.4') && !(await komp(4)).some((c) => /^(bericht|praesentation)/.test(c)), 'Hj 4: Pädagogik 40 %, kein Bericht, keine Präsentation');
  // Komponenten-Unterfächer folgen dem Schema: Bericht nur im 3., Präsentation nur im 4. Hj.
  const halbjahre = (kuerzel) => db().prepare('SELECT halbjahre FROM faecher WHERE parent_fach_id = ? AND spa_komponente = ?').get(lf3, kuerzel)?.halbjahre;
  assert.equal(halbjahre('bericht'), '[3]'); assert.equal(halbjahre('praesentation'), undefined, 'kein Unterfach Präsentation');

  // Ein gespeichertes (altes) Schema bleibt bestehen, bis es zurückgesetzt wird
  const regulaer = (await import('../src/spa-schema.js')).spaSchemaFuer('LF3', 'SPA_REGULAR');
  db().prepare('UPDATE faecher SET spa_schema = ? WHERE id = ?').run(JSON.stringify(regulaer), lf3);
  assert.ok((await komp(2)).some((c) => c.startsWith('bericht')), 'gespeichertes Schema gilt');
  assert.equal((await api(lenaKey, 'POST', `/faecher/${lf3}/spa/schema-standard`)).status, 403);
  r = await api(adminKey, 'POST', `/faecher/${lf3}/spa/schema-standard?dry_run=true`);
  assert.equal(r.json.dry_run, true); assert.equal(r.json.hatte_eigenes_schema, true);
  assert.ok(db().prepare('SELECT spa_schema FROM faecher WHERE id = ?').get(lf3).spa_schema, 'Probelauf ändert nichts');
  r = await api(adminKey, 'POST', `/faecher/${lf3}/spa/schema-standard`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(db().prepare('SELECT spa_schema FROM faecher WHERE id = ?').get(lf3).spa_schema, null);
  assert.ok(!(await komp(2)).some((c) => c.startsWith('bericht')), 'wieder Standard (PiA)');
  const normal = fach(bgA, 'KeinSpa', lena);
  assert.equal((await api(lenaKey, 'POST', `/faecher/${normal}/spa/schema-standard`)).status, 409);
});

test('PiA: Praxisnote im 4. Hj. = 70 % Praxis (4. Hj.) + 30 % Blockpraxis (3. Hj.); Blockpraxis als Fach vorhanden', async () => {
  const k = db().prepare("SELECT id FROM klassen WHERE name = 'SPA25p'").get().id;
  const f = (key) => db().prepare('SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = ?').get(k, key)?.id;
  const praxis = f('PRAXIS'); const block = f('BLOCKPRAXIS');
  assert.ok(praxis && block, 'Praxis und Blockpraxis sind angelegt');
  const pia = db().prepare("SELECT id FROM schueler WHERE klasse_id = ? AND nachname = 'Pia'").get(k).id;
  let r = await api(adminKey, 'PUT', `/faecher/${block}/spa/eingaben`, { halbjahr: 3, schueler: [{ schueler_id: pia, direktwert: 6 }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await api(adminKey, 'PUT', `/faecher/${praxis}/spa/eingaben`, { halbjahr: 4, schueler: [{ schueler_id: pia, direktwert: 10 }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await api(adminKey, 'GET', `/faecher/${praxis}/spa?halbjahr=4`);
  const p = r.json.schueler.find((s) => s.id === pia);
  assert.ok(Math.abs(p.berechnet.endpunkte - (0.7 * 10 + 0.3 * 6)) < 1e-9, `0,7·10 + 0,3·6 = 8,8, war ${p.berechnet.endpunkte}`);
  // ändert sich die Blockpraxisnote, folgt die Praxisnote sofort
  await api(adminKey, 'PUT', `/faecher/${block}/spa/eingaben`, { halbjahr: 3, schueler: [{ schueler_id: pia, direktwert: 8 }] });
  const p2 = (await api(adminKey, 'GET', `/faecher/${praxis}/spa?halbjahr=4`)).json.schueler.find((s) => s.id === pia);
  assert.ok(Math.abs(p2.berechnet.endpunkte - (0.7 * 10 + 0.3 * 8)) < 1e-9, 'folgt der Blockpraxisnote live');
});
