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

test('SPA-Kurse: Kurs mit Notenschlüssel SPA, SPA-Schüler:innen als Teilnehmer, Verknüpfung mit dem WPK-Fach spiegelt die Kursnote', async () => {
  // Kurs anlegen (SPA wird akzeptiert) und die Personen der Klasse aufnehmen
  let r = await api(abtKey, 'POST', '/kurse', { name: 'WPK Tierpädagogik', schuljahr: '2025/26', notenschluessel: 'SPA' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.kurs.notenschluessel, 'SPA');
  const kurs = r.json.kurs.id;
  r = await api(abtKey, 'POST', `/faecher/${kurs}/teilnehmer`, { teilnehmer: [{ nachname: 'Adler', vorname: 'Anna', klasse: 'SPA25b' }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  // normale Kurse (BG) nehmen keine SPA-Schüler:innen auf
  const bg = (await api(abtKey, 'POST', '/kurse', { name: 'BG-Kurs', schuljahr: '2025/26', notenschluessel: 'BG' })).json.kurs.id;
  r = await api(abtKey, 'POST', `/faecher/${bg}/teilnehmer`, { teilnehmer: [{ nachname: 'Bauer', vorname: 'Ben', klasse: 'SPA25b' }] });
  assert.equal(r.status, 422, 'Notenschlüssel passt nicht');
  assert.equal((await api(abtKey, 'POST', '/kurse', { name: 'X', schuljahr: '2025/26', notenschluessel: 'XYZ' })).status, 422);

  // Verknüpfen: nur Kurse mit Notenschlüssel SPA
  const wpk = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'WPK'").get(spaKlasse).id;
  r = await api(abtKey, 'PUT', `/faecher/${wpk}/spa/kurse`, { kurse: [bg] });
  assert.equal(r.status, 422);
  r = await api(abtKey, 'PUT', `/faecher/${wpk}/spa/kurse`, { kurse: [987654] });
  assert.equal(r.status, 422);
  r = await api(abtKey, 'PUT', `/faecher/${wpk}/spa/kurse?dry_run=true`, { kurse: [kurs] });
  assert.equal(r.json.dry_run, true);
  assert.deepEqual((await api(abtKey, 'GET', `/faecher/${wpk}/spa/kurse`)).json.kurse, []);
  r = await api(abtKey, 'PUT', `/faecher/${wpk}/spa/kurse`, { kurse: [kurs] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.kurse, [{ id: kurs, name: 'WPK Tierpädagogik' }]);

  // Vor der Kursnote: leer. Danach (Kurs-Endnote 2 = 11 Punkte) steht der Wert im WPK-Fach – für Anna, nicht für Ben (nicht im Kurs)
  const hj = (await api(abtKey, 'GET', `/faecher/${wpk}/spa`)).json.aktive_halbjahre[0];
  const wert = async (id) => (await api(abtKey, 'GET', `/faecher/${wpk}/spa?halbjahr=${hj}`)).json.schueler.find((s) => s.id === id);
  assert.equal((await wert(adler)).berechnet.endpunkte, null);
  // Kurs-Endnote eines SPA-Kurses = Punkte 0-15 (wie die direkte Endnoteneingabe in SPA): 8 Punkte bleiben 8 Punkte
  db().prepare("INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, ?, 8)").run(kurs, adler, `${hj}. Halbjahr`);
  const a = await wert(adler);
  assert.equal(a.berechnet.endpunkte, 8, 'Kurs-Endnote 8 (Punkte) = 8 Punkte im WPK-Fach (Spiegelung), nicht „Note 8“');
  assert.equal(a.berechnet.tendenz, '3', '8 Punkte = Note 3');
  assert.equal((await wert(bauer)).berechnet.endpunkte, null, 'nur wer im Kurs ist');
  // Spalte "WPK": Kursname und Note je Person (null, wer in keinem verknüpften Kurs ist)
  assert.deepEqual(a.kurs, { id: kurs, name: 'WPK Tierpädagogik', wert: 8, einheit: 'Punkte', punkte: 8 });
  assert.equal((await wert(bauer)).kurs, null);
  // Aus Klausuren des Kurses berechnete Note (SPA rechnet nach dem IHK-Schlüssel, 1-6) -> Punkte 17 - 3 x Note
  await api(abtKey, 'POST', `/faecher/${kurs}/teilnehmer`, { teilnehmer: [{ nachname: 'Bauer', vorname: 'Ben', klasse: 'SPA25b' }] });
  const kHj = `${hj}. Halbjahr`;
  const kl = db().prepare("INSERT INTO klausuren (fach_id, halbjahr, name, max_punkte_pro_aufgabe, gewichtung) VALUES (?, ?, 'K1', '[10]', 100)").run(kurs, kHj).lastInsertRowid;
  db().prepare("INSERT INTO klausur_ergebnisse (klausur_id, schueler_id, punkte) VALUES (?, ?, '[8]')").run(kl, bauer);
  const { berechneGesamtnoteEinerPerson } = await import('../src/noten-service.js');
  const { punkteAusIhkNote } = await import('../src/spa-leistung.js');
  const erwartet = punkteAusIhkNote(berechneGesamtnoteEinerPerson(kurs, kHj, bauer));
  assert.ok(erwartet > 0 && erwartet <= 15, `Testannahme: berechnete Kursnote ergibt Punkte (${erwartet})`);
  assert.equal((await wert(bauer)).berechnet.endpunkte, erwartet, 'berechnete Kursnote wird in Punkte umgerechnet');
  // Von Hand eingetragener Wert hat Vorrang
  const modus = (await api(abtKey, 'GET', `/faecher/${wpk}/spa?halbjahr=${hj}`)).json.modus;
  if (modus === 'direkt') {
    await api(abtKey, 'PUT', `/faecher/${wpk}/spa/eingaben`, { halbjahr: hj, schueler: [{ schueler_id: adler, direktwert: 14 }] });
    assert.equal((await wert(adler)).berechnet.endpunkte, 14, 'Handeingabe schlägt Kurs');
  }
  // Verknüpfung aufheben
  await api(abtKey, 'PUT', `/faecher/${wpk}/spa/kurse`, { kurse: [] });
  assert.deepEqual((await api(abtKey, 'GET', `/faecher/${wpk}/spa/kurse`)).json.kurse, []);
});

test('Lehrkräfte austragen: DELETE /faecher/{id}/lehrkraefte/{lehrkraft} und POST …/entfernen, auch mit Unterfächern', async () => {
  const lf3 = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF3'").get(spaKlasse).id;
  const kinder = db().prepare('SELECT id FROM faecher WHERE parent_fach_id = ?').all(lf3).map((k) => k.id);
  const zugewiesen = (id) => db().prepare('SELECT u.username FROM fach_zuweisungen fz JOIN users u ON u.id = fz.user_id WHERE fz.fach_id = ? ORDER BY u.username').all(id).map((x) => x.username);
  assert.ok(zugewiesen(lf3).includes('anna') && zugewiesen(lf3).includes('abt'));
  // Probelauf, dann einzeln per Benutzername
  let r = await api(abtKey, 'DELETE', `/faecher/${lf3}/lehrkraefte/anna?dry_run=true`);
  assert.deepEqual(r.json.wuerde_austragen, ['anna']);
  assert.ok(zugewiesen(lf3).includes('anna'));
  r = await api(abtKey, 'DELETE', `/faecher/${lf3}/lehrkraefte/anna`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.ausgetragen.map((u) => u.benutzername), ['anna']);
  assert.ok(!zugewiesen(lf3).includes('anna'));
  assert.ok(kinder.some((k) => zugewiesen(k).includes('anna')), 'Komponenten bleiben ohne mit_unterfaechern unberührt');
  // nicht eingetragen: kein Fehler, wird gemeldet
  r = await api(abtKey, 'DELETE', `/faecher/${lf3}/lehrkraefte/anna`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.nicht_eingetragen, ['anna']);
  // mehrere + alle Unterfächer, per ID und Name
  const annaId = db().prepare("SELECT id FROM users WHERE username = 'anna'").get().id;
  r = await api(abtKey, 'POST', `/faecher/${lf3}/lehrkraefte/entfernen`, { lehrkraefte: [annaId, 'abt', 'fremd'], mit_unterfaechern: true });
  assert.equal(r.status, 200);
  for (const id of [lf3, ...kinder]) assert.deepEqual(zugewiesen(id), [], 'ein Fach ohne Lehrkraft ist erlaubt');
  // Rechte und Prüfung
  assert.equal((await api(fremdKey, 'DELETE', `/faecher/${lf3}/lehrkraefte/anna`)).status, 403);
  assert.equal((await api(abtKey, 'DELETE', `/faecher/${lf3}/lehrkraefte/gibtsnicht`)).status, 422);
  assert.equal((await api(abtKey, 'POST', `/faecher/${lf3}/lehrkraefte/entfernen`, {})).status, 422);
});
