/**
 * Korrekturen aus dem Review: Beitritt nur zu echten Klassen, Anmeldesperre mit Obergrenze (auch bei gleichzeitigen Versuchen),
 * Notensperre in SPA-Fächern, Notizen der Notenkonferenz, Zuordnung je Halbjahr, CSV-Export, Passwort-Reset, Fehlzeiten einzeln speichern.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-review-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-review-korrekturen-lang-genug';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { hashPassword, setLdapAuthenticatorForTests } = await import('../src/auth.js');
const { erzeugeSchluessel } = await import('../src/api-keys.js');
const { legeKlasseAn } = await import('../src/klasse-anlegen.js');
const { pruefeSperre, vermerkeFehlversuch, MAX_SPERRE_MS } = await import('../src/auth/login-ratelimit.js');

const app = await buildApp({ logger: false });
test.after(() => app.close());
const db = getDb();
const HJ = '1. Halbjahr';
const PW = 'geheim-1234';

function client() {
  const cookies = new Map();
  return async (url, body, kopf = {}) => {
    const headers = { ...kopf };
    if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const o = { method: body === undefined ? 'GET' : 'POST', url, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      o.payload = new URLSearchParams(body).toString();
    }
    const r = await app.inject(o);
    for (const roh of [].concat(r.headers['set-cookie'] || [])) {
      const [k, ...v] = roh.split(';')[0].split('=');
      cookies.set(k.trim(), v.join('=').trim());
    }
    return r;
  };
}
/** Lehrkraft mit laufender Anmeldung; standardmäßig mit LDAP-Zugang (darf Klassen und Kurse selbst anlegen und übernehmen). */
async function lehrkraft(name, quelle = 'ldap') {
  const id = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role, active, auth_source) VALUES (?, ?, ?, 'teacher', 1, 'lokal')")
    .run(name, name, hashPassword(PW)).lastInsertRowid);
  const req = client();
  assert.equal((await req('/login', { username: name, password: PW })).statusCode, 302);
  db.prepare('UPDATE users SET auth_source = ? WHERE id = ?').run(quelle, id);
  return { id, req };
}
const zuordnen = (user, fach, halbjahre = null) => db.prepare('INSERT INTO fach_zuweisungen (user_id, fach_id, halbjahre) VALUES (?, ?, ?)').run(user.id, fach, halbjahre);
const neueKlasse = (name) => Number(db.prepare("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv) VALUES (?, ?, 'IHK', '')").run(sj, name).lastInsertRowid);
const neuesFach = (klasse, name) => Number(db.prepare('INSERT INTO faecher (klasse_id, name) VALUES (?, ?)').run(klasse, name).lastInsertRowid);
const neuePerson = (klasse, nachname) => Number(db.prepare("INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, 'Kim')").run(klasse, nachname).lastInsertRowid);
const fachIdAus = (r) => Number(/fach\/(\d+)/.exec(r.headers.location)[1]);

const admin = client();
let sj; let klasse; let mathe; let anna; let leitung;

test('Aufbau: Klasse mit Klassenleitung und einer Person', async () => {
  assert.equal((await admin('/setup', { username: 'admin', display_name: 'Admin', password: PW, password2: PW })).statusCode, 302);
  sj = Number(db.prepare("INSERT INTO schuljahre (bezeichnung) VALUES ('2025/26')").run().lastInsertRowid);
  klasse = neueKlasse('K1');
  mathe = neuesFach(klasse, 'Mathe');
  anna = neuePerson(klasse, 'Adler');
  db.prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(mathe, anna);
  leitung = await lehrkraft('leitung');
  zuordnen(leitung, mathe);
  db.prepare('INSERT INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)').run(leitung.id, klasse);
});

test('Beitritt nur zu echten Klassen: weder zur Hülle eines Kurses noch zu „Ohne Klasse“', async () => {
  const inhaber = await lehrkraft('inhaber');
  const kurs = fachIdAus(await inhaber.req('/teacher/kurse/neu', { schuljahr_id: sj, name: 'Religion', notenschluessel: 'IHK' }));
  const huelle = db.prepare('SELECT klasse_id FROM faecher WHERE id = ?').get(kurs).klasse_id;
  const ablage = Number(db.prepare("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, ist_ablage) VALUES (?, 'Ohne Klasse', 'IHK', '', 1)").run(sj).lastInsertRowid);
  const eve = await lehrkraft('eve');
  for (const id of [huelle, ablage]) {
    assert.equal((await eve.req(`/teacher/klassen/${id}/verknuepfen`)).statusCode, 404);
    assert.equal((await eve.req(`/teacher/klassen/${id}/verknuepfen`, { fach: 'X' })).statusCode, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM faecher WHERE klasse_id = ? AND name = 'X'").get(id).c, 0);
  }
  await inhaber.req(`/teacher/klassen/${huelle}/klassenlehrer/eintragen`, {});
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM klassenleitung WHERE klasse_id = ?').get(huelle).c, 0, 'ein Kurs hat keine Klassenleitung');
  assert.equal((await inhaber.req(`/teacher/fach/${kurs}`)).statusCode, 200, 'der eigene Kurs bleibt erreichbar');
  assert.equal((await eve.req(`/teacher/klassen/${klasse}/verknuepfen`, { fach: 'Sport' })).statusCode, 302, 'einer echten Klasse tritt man weiter bei');
});

test('Anmeldesperre: höchstens 15 Minuten, ältere überlange Sperren gelten nicht mehr', () => {
  for (let i = 0; i < 20; i++) {
    db.prepare("UPDATE login_ratelimit SET gesperrt_bis = ? WHERE schluessel = 'dauer'").run(Date.now() - 1);
    vermerkeFehlversuch('dauer');
  }
  assert.ok(pruefeSperre('dauer').restSekunden <= MAX_SPERRE_MS / 1000);
  assert.ok(pruefeSperre('dauer').restSekunden > 14 * 60);
  const vorher = db.prepare("SELECT fehlversuche FROM login_ratelimit WHERE schluessel = 'dauer'").get().fehlversuche;
  vermerkeFehlversuch('dauer');
  assert.equal(db.prepare("SELECT fehlversuche FROM login_ratelimit WHERE schluessel = 'dauer'").get().fehlversuche, vorher, 'während der Sperre zählt nichts');
  db.prepare("UPDATE login_ratelimit SET gesperrt_bis = ? WHERE schluessel = 'dauer'").run(Date.now() + 1000 * 86400 * 365);
  assert.equal(pruefeSperre('dauer').gesperrt, false);
});

test('Anmeldesperre greift auch bei gleichzeitigen Versuchen; andere Konten warten nicht darauf', async (t) => {
  let aufrufe = 0;
  setLdapAuthenticatorForTests({
    authenticate: async (name, passwort) => {
      aufrufe += 1;
      await new Promise((r) => { setTimeout(r, 20); });
      return passwort === PW ? { username: name, displayName: name } : null;
    },
  });
  t.after(() => setLdapAuthenticatorForTests(undefined));
  db.prepare("INSERT INTO users (username, display_name, password_hash, role, active, auth_source, login_sub) VALUES ('ziel', 'Ziel', 'x', 'teacher', 1, 'ldap', 'ziel')").run();
  const antworten = await Promise.all(Array.from({ length: 30 }, () => client()('/login', { username: 'ziel', password: 'falsch' })));
  assert.equal(aufrufe, 3, 'nach drei Fehlversuchen erreicht kein weiterer das Verzeichnis');
  assert.equal(antworten.filter((r) => /Zu viele Fehlversuche/.test(r.body)).length, 27);
  assert.ok(pruefeSperre('ziel').restSekunden <= 30);
});

test('Notensperre gilt auch in SPA-Fächern: Eingabe, Import, API und Anzeige', async () => {
  const spa = legeKlasseAn({ userId: leitung.id, schuljahrId: sj, name: 'SPA25a', notenschluessel: 'SPA', spaBildungsgang: 'SPA_REGULAR', spaVorlage: 'standard' }).klasseId;
  await leitung.req(`/teacher/klassen/${spa}/schueler/neu`, { nachname: 'Spatz', vorname: 'Ina' });
  await leitung.req(`/teacher/klassen/${spa}/schueler/neu`, { nachname: 'Star', vorname: 'Uli' });
  const person = (n) => db.prepare('SELECT id FROM schueler WHERE klasse_id = ? AND nachname = ?').get(spa, n).id;
  db.prepare('INSERT OR IGNORE INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)').run(leitung.id, spa);
  const fach = db.prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'DEUTSCH'").get(spa).id;
  const lehrerin = await lehrkraft('spalehrkraft');
  zuordnen(lehrerin, fach);
  const wert = (id, hj = 1) => db.prepare('SELECT direktwert FROM spa_eingaben WHERE fach_id = ? AND schueler_id = ? AND halbjahr = ?').get(fach, id, hj)?.direktwert ?? null;
  const eingabe = (wer, id, halbjahr, w) => wer.req(`/teacher/fach/${fach}/spa/eingabe`, { schueler_id: id, halbjahr, feld: 'direktwert', wert: w });
  const ina = person('Spatz'); const uli = person('Star');
  assert.equal((await eingabe(lehrerin, ina, '1', '10')).statusCode, 200);
  assert.equal((await leitung.req(`/teacher/klassen/${spa}/konferenz/${ina}/sperren`, { halbjahr: HJ })).statusCode, 302);

  const r = await eingabe(lehrerin, ina, '1', '2');
  assert.equal(r.statusCode, 403);
  assert.equal(r.json().error, 'gesperrt');
  const text = 'Nachname;Vorname;Punkte\nSpatz;Ina;3\nStar;Uli;9';
  const importiert = await lehrerin.req(`/teacher/fach/${fach}/spa/endnoten/import`, { halbjahr: '1', aktion: 'uebernehmen', text });
  assert.equal(importiert.statusCode, 200, importiert.body);
  const { key } = erzeugeSchluessel(lehrerin.id, { name: 'T', scope: 'schreiben' });
  const api = (method, url, body) => app.inject({ method, url: `/api/v1${url}`, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body ? { payload: JSON.stringify(body) } : {}) });
  assert.equal((await api('PUT', `/faecher/${fach}/spa/eingaben`, { halbjahr: 1, schueler: [{ schueler_id: ina, direktwert: 1 }] })).statusCode, 422);
  const gelesen = (await api('GET', `/faecher/${fach}/spa?halbjahr=1`)).json().schueler;
  assert.deepEqual(gelesen.map((s) => [s.nachname, s.gesperrt]).sort(), [['Spatz', true], ['Star', false]]);
  assert.equal(wert(ina), 10, 'der Stand der Konferenz bleibt');
  assert.equal(wert(uli), 9, 'nicht gesperrte Personen werden importiert');
  assert.equal((await eingabe(lehrerin, ina, '2', '8')).statusCode, 200, 'andere Halbjahre bleiben offen');

  await leitung.req(`/teacher/klassen/${spa}/konferenz/${ina}/entsperren`, { halbjahr: HJ });
  assert.equal((await eingabe(lehrerin, ina, '1', '11')).statusCode, 200);

  // Zuordnung nur für das 1. Halbjahr: "2x" darf nicht als 2. Halbjahr durchgehen.
  const nurErstes = await lehrkraft('nurerstes');
  zuordnen(nurErstes, fach, '[1]');
  await eingabe(lehrerin, uli, '2', '13');
  assert.equal((await eingabe(nurErstes, uli, '1', '7')).statusCode, 200);
  for (const hj of ['2', '2x', ' 2', '2. Halbjahr']) assert.ok([400, 403].includes((await eingabe(nurErstes, uli, hj, '4')).statusCode), hj);
  for (const hj of ['2', '2x']) {
    const imp = await nurErstes.req(`/teacher/fach/${fach}/spa/endnoten/import`, { halbjahr: hj, aktion: 'uebernehmen', text: 'Nachname;Vorname;Punkte\nStar;Uli;4' });
    assert.ok([400, 403].includes(imp.statusCode), hj);
    const daten = await nurErstes.req(`/teacher/fach/${fach}/spa/daten?hj=${hj}`);
    assert.ok(daten.statusCode === 403 || daten.json().halbjahr === 1, hj);
    assert.doesNotMatch((await nurErstes.req(`/teacher/fach/${fach}?ansicht=endnoten&hj=${hj}`)).body, /value="13"/, hj);
  }
  assert.equal(wert(uli, 2), 13);
  // Zuordnung nur für das 2. Halbjahr: ohne gültige Angabe zeigt die Endnotentabelle das erste aktive -- das ist hier nicht erlaubt.
  const nurZweites = await lehrkraft('nurzweites');
  zuordnen(nurZweites, fach, '[2]');
  assert.notEqual((await nurZweites.req(`/teacher/fach/${fach}?ansicht=endnoten&hj=1x`)).statusCode, 200);
  assert.equal((await nurZweites.req(`/teacher/fach/${fach}?ansicht=endnoten&hj=2`)).statusCode, 200);
});

test('Notizen der Notenkonferenz: nur für Lehrkräfte der Klasse, nur über die eigenen Schüler/innen', async () => {
  assert.equal((await leitung.req(`/teacher/klassen/${klasse}/konferenz/${anna}/notiz`, { halbjahr: HJ, text: 'KONFERENZNOTIZ' })).statusCode, 302);
  const besprechung = async (wer, fach) => (await wer.req(`/teacher/fach/${fach}/besprechung/${anna}?hj=1`));
  const fachlehrkraft = await lehrkraft('fachlehrkraft');
  zuordnen(fachlehrkraft, mathe);
  assert.match((await besprechung(fachlehrkraft, mathe)).body, /KONFERENZNOTIZ/, 'Fachlehrkraft der Klasse sieht sie weiterhin');

  const fremd = await lehrkraft('fremd');
  const kurs = fachIdAus(await fremd.req('/teacher/kurse/neu', { schuljahr_id: sj, name: 'AG', notenschluessel: 'IHK' }));
  db.prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(kurs, anna);
  await fremd.req(`/teacher/fach/${kurs}/besprechung/${anna}/notiz`, { halbjahr: HJ, text: 'KURSNOTIZ' });
  const seite = await besprechung(fremd, kurs);
  assert.equal(seite.statusCode, 200);
  assert.match(seite.body, /KURSNOTIZ/);
  assert.doesNotMatch(seite.body, /KONFERENZNOTIZ/);

  const andereKlasse = neueKlasse('K2');
  const ben = neuePerson(andereKlasse, 'Bauer');
  for (const aktion of ['notiz', 'sperren', 'entsperren']) {
    assert.equal((await leitung.req(`/teacher/klassen/${klasse}/konferenz/${ben}/${aktion}`, { halbjahr: HJ, text: 'X' })).statusCode, 403, aktion);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notenbesprechung_notizen WHERE schueler_id = ?').get(ben).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notensperren WHERE schueler_id = ?').get(ben).c, 0);
});

test('CSV-Export: Zellen, die wie eine Formel beginnen, werden entschärft', async () => {
  const k = neueKlasse('K3');
  const f = neuesFach(k, '+Fach');
  const s = neuePerson(k, '=1+1');
  db.prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(f, s);
  const csv = (await admin(`/export/klasse/${k}.csv`)).body;
  assert.match(csv, /;'\+Fach;'=1\+1;Kim;/);
  assert.match(csv, /;1\. Halbjahr;;;-;/, '„-“ für „keine Note“ bleibt unverändert');
  assert.match(csv, /^=== Jahresnoten ===$/m, 'die Zwischenüberschrift bleibt unverändert');
});

test('Passwort-Reset durch den Admin beendet laufende Anmeldungen und hebt die Anmeldesperre auf', async () => {
  const lokal = await lehrkraft('lokal', 'lokal');
  assert.equal((await lokal.req('/teacher/klassen')).statusCode, 200);
  for (let i = 0; i < 3; i++) await client()('/login', { username: 'lokal', password: 'falsch' });
  assert.equal(pruefeSperre('lokal').gesperrt, true);
  await admin(`/admin/users/${lokal.id}/reset`, { password: 'kurz' });
  assert.equal((await lokal.req('/teacher/klassen')).statusCode, 200, 'abgelehntes Passwort ändert nichts');
  await admin(`/admin/users/${lokal.id}/reset`, { password: 'neues-passwort' });
  assert.equal((await lokal.req('/teacher/klassen')).statusCode, 401, 'die alte Anmeldung gilt nicht mehr');
  assert.equal((await client()('/login', { username: 'lokal', password: 'neues-passwort' })).statusCode, 302);
  const eigene = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  await admin(`/admin/users/${eigene}/reset`, { password: PW });
  assert.equal((await admin('/admin/users')).statusCode, 200, 'die eigene Anmeldung bleibt');
});

test('Fehlzeiten: ein einzelnes Feld speichern (Hintergrund-Aufruf) lässt die übrigen unverändert', async () => {
  const ben = neuePerson(klasse, 'Bauer');
  const url = `/klassenlehrer/klasse/${klasse}/speichern`;
  const hintergrund = { accept: 'application/json' };
  await leitung.req(url, { hj: HJ, [`stunden_${ben}_entschuldigt`]: '3' }, hintergrund);
  const r = await leitung.req(url, { hj: HJ, [`stunden_${anna}_unentschuldigt`]: '4.5' }, hintergrund);
  assert.deepEqual(r.json(), { ok: true, gespeichert: 1 });
  const stand = db.prepare('SELECT schueler_id, typ, stunden FROM fehlzeiten WHERE schueler_id IN (?, ?) ORDER BY schueler_id').all(anna, ben);
  assert.deepEqual(stand, [{ schueler_id: anna, typ: 'unentschuldigt', stunden: 4.5 }, { schueler_id: ben, typ: 'entschuldigt', stunden: 3 }]);
  assert.equal((await leitung.req(url, { hj: HJ, [`stunden_${anna}_unentschuldigt`]: '5' }, { accept: 'text/html' })).statusCode, 302, 'der Knopf funktioniert wie bisher');
  assert.match((await leitung.req(`/klassenlehrer/klasse/${klasse}?hj=1&tab=fehlzeiten`)).body, /id="fehlzeiten-form"/);
});
