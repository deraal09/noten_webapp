/**
 * API für SPA-Klassen: SPA-Fächer aus der Vorlage anlegen (POST /klassen/{id}/spa-faecher), Eingaben der Lernfelder lesen/schreiben
 * (GET /faecher/{id}/spa, PUT /faecher/{id}/spa/eingaben) und die dafür nötigen Rechte -- auch mit dem vorübergehenden SPA-Vollzugriff (T1).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-api-spa-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-api-spa-bitte-lang-genug-12345';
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
let spaKlasse; let ihkKlasse; let abtKey; let abtKeyId; let fremdKey; let anna; let adler; let bauer;

test('Aufbau: leere SPA-Klasse mit zwei Personen; Konto „abt“ (ohne jede Zuordnung) und „fremd“', async () => {
  await fetch(`${base}/setup`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' }) });
  const sj = db().prepare('INSERT INTO schuljahre (bezeichnung) VALUES (?)').run('2025/26').lastInsertRowid;
  const ldap = (n) => db().prepare("INSERT INTO users (username, display_name, password_hash, role, auth_source) VALUES (?, ?, 'x', 'teacher', 'ldap')").run(n, `Lehrkraft ${n}`).lastInsertRowid;
  anna = ldap('anna'); const abt = ldap('abt'); const fremd = ldap('fremd');
  spaKlasse = db().prepare("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, spa_bildungsgang, created_by_id) VALUES (?, 'SPA25b', 'SPA', '', 'SPA_REGULAR', ?)").run(sj, anna).lastInsertRowid;
  ihkKlasse = db().prepare("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv) VALUES (?, 'BG25', 'BG', '')").run(sj).lastInsertRowid;
  adler = db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(spaKlasse, 'Adler', 'Anna').lastInsertRowid;
  bauer = db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(spaKlasse, 'Bauer', 'Ben').lastInsertRowid;
  const k = erzeugeSchluessel(abt, { name: 'Abt', scope: 'schreiben' });
  abtKey = k.key; abtKeyId = k.id;
  fremdKey = erzeugeSchluessel(fremd, { name: 'F', scope: 'schreiben' }).key;
});

test('Ohne Freischaltung: weder SPA-Fächer anlegen noch Fach anlegen (403)', async () => {
  assert.equal((await api(abtKey, 'POST', `/klassen/${spaKlasse}/spa-faecher`, {})).status, 403);
  assert.equal((await api(abtKey, 'POST', `/klassen/${spaKlasse}/faecher`, { name: 'Mathe' })).status, 403);
  assert.equal((await api(abtKey, 'PUT', `/klassen/${spaKlasse}/laufzeit`, { einschulung_jahr: 2025 })).status, 403);
});

test('Mit T1: Fach anlegen (Nutzerbericht „403 Kein Zugriff auf diese Klasse“), Laufzeit korrigieren, SPA-Fächer aus der Vorlage mit Zuordnung', async () => {
  setzeSpaVollzugriff(abtKeyId, true, 14);
  let r = await api(abtKey, 'POST', `/klassen/${spaKlasse}/faecher`, { name: 'Zusatzfach', lehrkraefte: ['anna'] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await api(abtKey, 'PUT', `/klassen/${spaKlasse}/laufzeit`, { einschulung_jahr: 2025, anzahl_jahre: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal((await api(abtKey, 'POST', `/klassen/${ihkKlasse}/faecher`, { name: 'X' })).status, 403, 'weiterhin nur SPA-Klassen');
  assert.equal((await api(abtKey, 'POST', `/klassen/${ihkKlasse}/spa-faecher`, {})).status, 409, 'keine SPA-Klasse');

  r = await api(abtKey, 'POST', `/klassen/${spaKlasse}/spa-faecher?dry_run=true`, {});
  assert.equal(r.status, 200);
  assert.equal(r.json.dry_run, true);
  assert.ok(r.json.wuerde_anlegen.length >= 10);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM faecher WHERE spa_fach_key IS NOT NULL').get().c, 0, 'Probelauf legt nichts an');
  r = await api(abtKey, 'POST', `/klassen/${spaKlasse}/spa-faecher`, { zuordnung: { LF3: ['anna'], GIBTSNICHT: ['anna'] } });
  assert.equal(r.status, 422, 'unbekannter Fach-Schlüssel');
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM faecher WHERE spa_fach_key IS NOT NULL').get().c, 0, 'alles oder nichts');
  r = await api(abtKey, 'POST', `/klassen/${spaKlasse}/spa-faecher`, { zuordnung: { LF3: ['anna'], LF2: ['anna', 'fremd'] } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.angelegt.length >= 10);
  const lf3 = r.json.faecher.find((f) => f.spa_fach_key === 'LF3');
  assert.deepEqual(lf3.lehrkraefte, ['anna']);
  assert.deepEqual(r.json.faecher.find((f) => f.spa_fach_key === 'LF2').lehrkraefte.sort(), ['anna', 'fremd']);
  // wiederholbar: nichts doppelt
  const n = db().prepare('SELECT COUNT(*) AS c FROM faecher WHERE klasse_id = ?').get(spaKlasse).c;
  r = await api(abtKey, 'POST', `/klassen/${spaKlasse}/spa-faecher`, {});
  assert.equal(r.status, 200);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM faecher WHERE klasse_id = ?').get(spaKlasse).c, n);
});

test('Lernfeld: Eingaben lesen und schreiben (Direktwert, Prüfungswert, n/a, Komponenten), alles oder nichts, Probelauf, Rechte', async () => {
  const lf2 = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF2'").get(spaKlasse).id;
  const lf3 = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF3'").get(spaKlasse).id;
  let r = await api(abtKey, 'GET', `/faecher/${lf2}/spa?halbjahr=1`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.fach.spa_fach_key, 'LF2');
  assert.ok(Array.isArray(r.json.schueler));
  assert.deepEqual(r.json.schueler.map((s) => s.nachname).sort(), ['Adler', 'Bauer']);
  assert.ok(r.json.felder.includes('direktwert'));
  const modus = r.json.modus;

  // Direktwert und n/a schreiben
  r = await api(abtKey, 'PUT', `/faecher/${lf2}/spa/eingaben?dry_run=true`, { halbjahr: 1, schueler: [{ schueler_id: adler, direktwert: 11 }] });
  assert.equal(r.json.dry_run, true);
  assert.equal((await api(abtKey, 'GET', `/faecher/${lf2}/spa?halbjahr=1`)).json.schueler.find((s) => s.id === adler).eingaben.direktwert, null, 'Probelauf speichert nichts');
  r = await api(abtKey, 'PUT', `/faecher/${lf2}/spa/eingaben`, { halbjahr: 1, schueler: [{ schueler_id: adler, direktwert: 11, pruefungswert: 9 }, { schueler_id: bauer, ist_na: true }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.werte, 3);
  r = await api(abtKey, 'GET', `/faecher/${lf2}/spa?halbjahr=1`);
  const a = r.json.schueler.find((s) => s.id === adler);
  assert.equal(a.eingaben.direktwert, 11);
  assert.equal(a.eingaben.pruefungswert, 9);
  assert.equal(r.json.schueler.find((s) => s.id === bauer).eingaben.ist_na, true);
  // leeren
  await api(abtKey, 'PUT', `/faecher/${lf2}/spa/eingaben`, { halbjahr: 1, schueler: [{ schueler_id: adler, direktwert: null }] });
  assert.equal((await api(abtKey, 'GET', `/faecher/${lf2}/spa?halbjahr=1`)).json.schueler.find((s) => s.id === adler).eingaben.direktwert, null);

  // Komponenten (LF3 hat gewichtete Komponenten im 1. Halbjahr)
  const g3 = await api(abtKey, 'GET', `/faecher/${lf3}/spa?halbjahr=1`);
  assert.equal(g3.status, 200);
  const komp = g3.json.komponenten[0]?.schluessel;
  if (komp) {
    r = await api(abtKey, 'PUT', `/faecher/${lf3}/spa/eingaben`, { halbjahr: 1, schueler: [{ schueler_id: adler, komponenten: { [komp]: 13 } }] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal((await api(abtKey, 'GET', `/faecher/${lf3}/spa?halbjahr=1`)).json.schueler.find((s) => s.id === adler).eingaben.komponenten[komp], 13);
  }

  // Fehler: alles oder nichts, gezielte Stellen
  r = await api(abtKey, 'PUT', `/faecher/${lf2}/spa/eingaben`, { halbjahr: 1, schueler: [{ schueler_id: adler, direktwert: 5 }, { schueler_id: bauer, direktwert: 16 }, { schueler_id: 999999, direktwert: 3 }, { schueler_id: adler, komponenten: { gibts_nicht: 3 } }] });
  assert.equal(r.status, 422);
  assert.ok(r.json.details.fehler.length >= 2);
  assert.equal((await api(abtKey, 'GET', `/faecher/${lf2}/spa?halbjahr=1`)).json.schueler.find((s) => s.id === adler).eingaben.direktwert, null, 'nichts gespeichert');
  assert.equal((await api(abtKey, 'PUT', `/faecher/${lf2}/spa/eingaben`, { halbjahr: 99, schueler: [{ schueler_id: adler, direktwert: 5 }] })).status, 400);
  assert.equal((await api(abtKey, 'PUT', `/faecher/${lf2}/spa/eingaben`, { halbjahr: 1, schueler: [] })).status, 422);
  // Nicht-SPA-Fach: 404; Fremder ohne Zugriff (nicht in Klasse zugeordnet, kein T1): 403
  const normal = db().prepare("SELECT id FROM faecher WHERE name = 'Zusatzfach'").get().id;
  assert.equal((await api(abtKey, 'GET', `/faecher/${normal}/spa`)).status, 404);
  assert.equal((await api(fremdKey, 'GET', `/faecher/${lf3}/spa`)).status, 403, 'fremd ist nur LF2 zugeordnet');
  assert.equal((await api(fremdKey, 'GET', `/faecher/${lf2}/spa?halbjahr=1`)).status, 200, 'zugeordnete Lehrkraft darf lesen');
  void modus;
});

test('Komponenten-Unterfächer zuordnen: per spa-faecher (Schlüssel „LF3/komponente“, „LF3/*“) und per mit_unterfaechern', async () => {
  const lf3 = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF3'").get(spaKlasse).id;
  const kinder = db().prepare('SELECT id, spa_komponente FROM faecher WHERE parent_fach_id = ? ORDER BY id').all(lf3);
  assert.ok(kinder.length >= 2, 'LF3 hat Komponenten-Unterfächer');
  const zugewiesen = (id) => db().prepare('SELECT u.username FROM fach_zuweisungen fz JOIN users u ON u.id = fz.user_id WHERE fz.fach_id = ? ORDER BY u.username').all(id).map((r) => r.username);

  // einzelne Komponente
  let r = await api(abtKey, 'POST', `/klassen/${spaKlasse}/spa-faecher`, { zuordnung: { [`LF3/${kinder[0].spa_komponente}`]: ['fremd'] } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(zugewiesen(kinder[0].id), ['fremd']);
  assert.deepEqual(zugewiesen(kinder[1].id), [], 'andere Komponenten unberührt');
  const lf3Antwort = r.json.faecher.find((f) => f.spa_fach_key === 'LF3');
  assert.ok(lf3Antwort.komponenten.some((k) => k.komponente === kinder[0].spa_komponente && k.lehrkraefte.includes('fremd')), 'Antwort nennt die Komponenten mit Lehrkräften');

  // alle Komponenten
  r = await api(abtKey, 'POST', `/klassen/${spaKlasse}/spa-faecher`, { zuordnung: { 'LF3/*': ['anna'] } });
  assert.equal(r.status, 200);
  for (const k of kinder) assert.ok(zugewiesen(k.id).includes('anna'), `Komponente ${k.spa_komponente}`);

  // unbekannte Komponente: alles oder nichts
  r = await api(abtKey, 'POST', `/klassen/${spaKlasse}/spa-faecher`, { zuordnung: { 'LF3/*': ['abt'], 'LF3/gibtsnicht': ['abt'] } });
  assert.equal(r.status, 422);
  assert.ok(!zugewiesen(kinder[0].id).includes('abt'));

  // bestehendes Fach: Lehrkraft + alle Unterfächer, Probelauf, GET mit Unterfächern
  r = await api(abtKey, 'POST', `/faecher/${lf3}/lehrkraefte?dry_run=true`, { lehrkraefte: ['abt'], mit_unterfaechern: true });
  assert.equal(r.json.unterfaecher, kinder.length);
  assert.ok(!zugewiesen(lf3).includes('abt'));
  r = await api(abtKey, 'POST', `/faecher/${lf3}/lehrkraefte`, { lehrkraefte: ['abt'], mit_unterfaechern: true });
  assert.equal(r.status, 200);
  for (const k of [lf3, ...kinder.map((x) => x.id)]) assert.ok(zugewiesen(k).includes('abt'));
  r = await api(abtKey, 'GET', `/faecher/${lf3}/lehrkraefte`);
  assert.equal(r.json.unterfaecher.length, kinder.length);
  assert.ok(r.json.unterfaecher.every((u) => u.lehrkraefte.includes('abt')));
  assert.equal((await api(abtKey, 'POST', `/faecher/${lf3}/lehrkraefte`, { lehrkraefte: ['abt'], mit_unterfaechern: 'ja' })).status, 422);
});
