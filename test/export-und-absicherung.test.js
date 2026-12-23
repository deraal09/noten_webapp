/**
 * CSV-Export nur mit eigenen Fächern/Halbjahren und mit den Noten der App; Grenzen für externe Konten; Warnungen zu LDAP und Datenbankschlüssel;
 * kein Zwischenspeichern hinter der Anmeldung; Log ohne Suchbegriffe; Einladungen höchstens 30 Tage.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { Writable } from 'node:stream';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-absicherung-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-export-und-absicherung-lang-genug';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { hashPassword } = await import('../src/auth.js');
const { legeEinladungAn } = await import('../src/einladungen.js');
const { istSichereLdapUrl, schluesselHinweis, sicherheitsHinweise } = await import('../src/sicherheitshinweise.js');

let log = '';
const app = await buildApp({ logger: { level: 'info', stream: new Writable({ write(c, _e, cb) { log += c; cb(); } }) } });
test.after(async () => { await app.close(); fs.rmSync(tempDir, { recursive: true, force: true }); });
const db = getDb();
const PW = 'geheim-1234';
const H1 = '1. Halbjahr'; const H2 = '2. Halbjahr';

function client() {
  const cookies = new Map();
  return async (url, body) => {
    const headers = {};
    if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const o = { method: body === undefined ? 'GET' : 'POST', url, headers };
    if (body !== undefined) { headers['content-type'] = 'application/x-www-form-urlencoded'; o.payload = new URLSearchParams(body).toString(); }
    const r = await app.inject(o);
    for (const roh of [].concat(r.headers['set-cookie'] || [])) { const [k, ...v] = roh.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
    return r;
  };
}
const id = (sql, ...w) => Number(db.prepare(sql).run(...w).lastInsertRowid);
async function konto(name, quelle) {
  const uid = id("INSERT INTO users (username, display_name, password_hash, role, active, auth_source) VALUES (?, ?, ?, 'teacher', 1, 'lokal')", name, name, hashPassword(PW));
  const req = client();
  assert.equal((await req('/login', { username: name, password: PW })).statusCode, 302);
  db.prepare('UPDATE users SET auth_source = ? WHERE id = ?').run(quelle, uid);
  return { id: uid, req };
}
const klasse = (name, ns = 'IHK', extra = {}) => id(
  'INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, created_by_id, ist_ablage, ist_kurs_huelle) VALUES (?, ?, ?, \'\', ?, ?, ?)',
  sj, name, ns, extra.von ?? null, extra.ablage ?? 0, extra.huelle ?? 0);
const fach = (k, name, eltern = null, halbjahre = null) => id('INSERT INTO faecher (klasse_id, name, parent_fach_id, halbjahre) VALUES (?, ?, ?, ?)', k, name, eltern, halbjahre);
const person = (k, n) => id("INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, 'Kim')", k, n);
const teil = (f, s) => db.prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(f, s);
const zu = (u, f, hj = null) => db.prepare('INSERT INTO fach_zuweisungen (user_id, fach_id, halbjahre) VALUES (?, ?, ?)').run(u.id, f, hj);
const endnote = (f, s, hj, note) => db.prepare('INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, ?, ?)').run(f, s, hj, note);
const datumsnote = (f, s, hj, wert) => id('INSERT INTO unterricht_noten (termin_id, schueler_id, wert) VALUES (?, ?, ?)',
  id("INSERT INTO unterricht_termine (fach_id, halbjahr, datum) VALUES (?, ?, '2025-10-01')", f, hj), s, wert);
/** Zeilen des Halbjahresteils als { fach|hj: { note, fehl } } für eine Person */
function lies(csv, name = 'Adler') {
  const [oben, unten] = csv.split('=== Jahresnoten ===');
  const noten = {};
  for (const z of oben.split('\n').map((l) => l.split(';')).filter((z) => z[4] === name)) noten[`${z[3]}|${z[6][0]}`] = { note: z[9], fehl: z[11] };
  return { noten, jahr: Object.fromEntries((unten || '').split('\n').map((l) => l.split(';')).filter((z) => z[3] === name).map((z) => [z[2], z[5]])) };
}

const admin = client();
let sj; let k; let mathe; let deutsch; let anna; let leitung;

test('Aufbau', async () => {
  assert.equal((await admin('/setup', { username: 'admin', display_name: 'Admin', password: PW, password2: PW })).statusCode, 302);
  sj = id("INSERT INTO schuljahre (bezeichnung) VALUES ('2025/26')");
  leitung = await konto('leitung', 'ldap');
  k = klasse('K1');
  db.prepare('INSERT INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)').run(leitung.id, k);
  mathe = fach(k, 'Mathe'); deutsch = fach(k, 'Deutsch');
  anna = person(k, 'Adler');
  for (const f of [mathe, deutsch]) { teil(f, anna); for (const h of [H1, H2]) datumsnote(f, anna, h, '4'); }
  db.prepare("INSERT INTO fehlzeiten (schueler_id, halbjahr, typ, stunden) VALUES (?, ?, 'unentschuldigt', 7)").run(anna, H1);
});

test('Export: Beitritt zu einer Klasse öffnet nicht die Noten der anderen Fächer', async () => {
  const neu = await konto('neu', 'ldap');
  assert.equal((await neu.req(`/teacher/klassen/${k}/verknuepfen`, { fach: 'Yoga' })).statusCode, 302);
  for (const url of [`/export/klasse/${k}.csv`, `/export/schuljahr/${sj}.csv`]) {
    const r = await neu.req(url);
    assert.equal(r.statusCode, 200, url);
    const { noten, jahr } = lies(r.body);
    assert.deepEqual([...new Set(Object.keys(noten).map((x) => x.split('|')[0]))], ['Yoga'], url);
    assert.deepEqual(Object.keys(jahr), ['Yoga'], url);
    assert.equal(noten['Yoga|1'].fehl, '', 'keine Fehlzeiten für Fachlehrkräfte');
  }
});

test('Export: Zuordnung nur für ein Halbjahr gilt auch hier, ohne Jahresnote', async () => {
  const extern = await konto('extern-export', 'lokal');
  zu(extern, deutsch, '[2]');
  const { noten, jahr } = lies((await extern.req(`/export/klasse/${k}.csv`)).body);
  assert.deepEqual(noten, { 'Deutsch|2': { note: '4,0', fehl: '' } });
  assert.deepEqual(jahr, {});
});

test('Export: Klassenleitung mit eigenem Fach bekommt dieses und die Fehlzeiten; Admin und Ersteller/in (ohne Klassenleitung) alles', async () => {
  zu(leitung, deutsch);
  const l = lies((await leitung.req(`/export/klasse/${k}.csv`)).body);
  assert.equal(l.noten['Deutsch|1'].fehl, '7');
  assert.equal(l.noten['Mathe|1'], undefined);
  const a = lies((await admin(`/export/klasse/${k}.csv`)).body);
  assert.deepEqual([a.noten['Mathe|1'], a.noten['Deutsch|2'].note], [{ note: '4,0', fehl: '7' }, '4,0']);

  const erstellt = await konto('erstellt', 'ldap');
  const eigene = klasse('K-Eigen', 'IHK', { von: erstellt.id });
  const s = person(eigene, 'Adler'); const f = fach(eigene, 'Physik'); teil(f, s); datumsnote(f, s, H1, '3');
  assert.equal(lies((await erstellt.req(`/export/klasse/${eigene}.csv`)).body).noten['Physik|1'].note, '3,0');
  db.prepare('INSERT INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)').run(leitung.id, eigene);
  assert.equal((await erstellt.req(`/export/klasse/${eigene}.csv`)).statusCode, 403, 'mit Klassenleitung nicht mehr');
});

test('Export: Noten wie in der App – direkte Endnote, ntg, Unterfächer; SPA-Punkte sind gekennzeichnet', async () => {
  endnote(mathe, anna, H1, 1);
  db.prepare('INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note, ntg) VALUES (?, ?, ?, NULL, 1)').run(deutsch, anna, H1);
  let a = lies((await admin(`/export/klasse/${k}.csv`)).body);
  assert.equal(a.noten['Mathe|1'].note, '1,0');
  assert.equal(a.noten['Mathe|2'].note, '4,0');
  assert.equal(a.jahr.Mathe, '2,5');
  assert.equal(a.noten['Deutsch|1'].note, '-');

  const k2 = klasse('K2'); const s = person(k2, 'Adler');
  const lf = fach(k2, 'Lernfeld'); const u1 = fach(k2, 'Teil A', lf, '[1]'); const u2 = fach(k2, 'Teil B', lf, '[1]');
  for (const f of [lf, u1, u2]) teil(f, s);
  datumsnote(u1, s, H1, '2'); datumsnote(u2, s, H1, '4');
  const teilA = await konto('teil-a', 'ldap'); zu(teilA, u1);
  assert.equal(lies((await admin(`/export/klasse/${k2}.csv`)).body).noten['Lernfeld|1'].note, '3,0');
  assert.deepEqual(Object.keys(lies((await teilA.req(`/export/klasse/${k2}.csv`)).body).noten), ['Lernfeld|1'], 'nur das zusammengesetzte Halbjahr');

  const spa = klasse('SPA1', 'SPA'); const p = person(spa, 'Adler'); const sf = fach(spa, 'Politik'); teil(sf, p);
  datumsnote(sf, p, H1, '2'); endnote(sf, p, H2, 12);
  db.prepare('INSERT INTO spa_eingaben (fach_id, schueler_id, halbjahr, direktwert) VALUES (?, ?, 3, 9)').run(sf, p);
  a = lies((await admin(`/export/klasse/${spa}.csv`)).body);
  assert.deepEqual([1, 2, 3].map((n) => a.noten[`Politik|${n}`].note), ['2,0', '12 Punkte', '9 Punkte']);
  assert.equal(a.jahr.Politik, '-', 'Noten und Punkte werden nicht gemischt');
});

test('Externe Konten: Suche und Aufnahme nur aus eigenen Klassen, „Ohne Klasse“ gesperrt; Schulkonten unverändert', async () => {
  const huelle = klasse('__kurs_1', 'IHK', { huelle: 1 });
  const kurs = id("INSERT INTO faecher (klasse_id, name, ist_kurs) VALUES (?, 'AG', 1)", huelle);
  const k3 = klasse('K3'); const zebra = person(k3, 'Zebra');
  const ablage = klasse('Ohne Klasse', 'IHK', { ablage: 1 }); const olm = person(ablage, 'Olm');
  const ext = await konto('ext', 'lokal'); const schule = await konto('schule', 'ldap');
  zu(ext, kurs); zu(schule, kurs); zu(ext, deutsch);
  const suche = async (wer, q) => (await wer.req(`/teacher/fach/${kurs}/teilnehmer/suche?q=${q}`)).json().treffer.map((t) => t.nachname);
  assert.deepEqual(await suche(ext, 'Zebra'), []);
  assert.deepEqual([...new Set(await suche(ext, 'Adler'))], ['Adler'], 'eigene Klasse');
  assert.equal((await suche(ext, 'Adler')).length, 1);
  assert.deepEqual(await suche(schule, 'Zebra'), ['Zebra']);
  const drin = (s) => Boolean(db.prepare('SELECT 1 FROM fach_teilnehmer WHERE fach_id = ? AND schueler_id = ?').get(kurs, s));
  for (const s of [zebra, olm]) { await ext.req(`/teacher/fach/${kurs}/teilnehmer/hinzufuegen`, { schueler_id: String(s) }); assert.equal(drin(s), false); }
  await ext.req(`/teacher/fach/${kurs}/teilnehmer/hinzufuegen`, { schueler_id: String(anna) }); assert.equal(drin(anna), true);
  await schule.req(`/teacher/fach/${kurs}/teilnehmer/hinzufuegen`, { schueler_id: String(zebra) }); assert.equal(drin(zebra), true);
  assert.match((await ext.req(`/teacher/fach/${kurs}/teilnehmer`)).body, /nur Personen aus Klassen, in denen du ein Fach hast/);
  assert.doesNotMatch((await schule.req(`/teacher/fach/${kurs}/teilnehmer`)).body, /nur Personen aus Klassen, in denen du ein Fach hast/);

  assert.equal((await ext.req(`/teacher/klassen/${ablage}`)).statusCode, 403);
  assert.equal((await schule.req(`/teacher/klassen/${ablage}`)).statusCode, 200);
  const link = new RegExp(`/teacher/klassen/${ablage}"`);
  assert.doesNotMatch((await ext.req('/teacher/klassen')).body, link);
  assert.match((await schule.req('/teacher/klassen')).body, link);
  // Auch als Klassenleitung sieht ein externes Konto die Sammelklasse nicht
  const k4 = klasse('K4'); db.prepare('INSERT INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)').run(ext.id, k4);
  assert.doesNotMatch((await ext.req(`/teacher/klassen/${k4}`)).body, /Olm/);
  assert.equal((await ext.req(`/teacher/klassen/${k4}/schueler/aus-ablage`, { schueler_id: String(olm) })).statusCode, 403);
  // Eigene Personen in „Ohne Klasse“ kann es weiterhin freigeben
  assert.equal((await ext.req('/teacher/ohne-klasse')).statusCode, 200);
});

test('LDAP: nur ldaps://; Warnung auf dem Dashboard für unverschlüsselt und ohne Zertifikatsprüfung', async () => {
  assert.deepEqual(['ldaps://dc:636', 'LDAPS://dc', 'ldap://localhost:389', 'ldap://127.0.0.1', 'ldap://dc', 'ldap://localhost.boese.de', 'dc', ''].map(istSichereLdapUrl),
    [true, true, true, true, false, false, false, false]);
  const url = () => db.prepare('SELECT url FROM ldap_settings WHERE id = 1').get()?.url ?? null;
  const speichern = (body) => admin('/admin/ldap/einstellungen', { base_dn: 'dc=x', ...body });
  const dashboard = async () => (await admin('/admin')).body;
  await speichern({ url: 'ldap://dc.example' });
  assert.equal(url(), null);
  assert.match((await admin('/admin/ldap/einstellungen')).body, /Nicht gespeichert: Bitte eine Adresse mit ldaps/);
  await speichern({ url: 'ldaps://dc.example' });
  assert.equal(url(), 'ldaps://dc.example');
  assert.doesNotMatch(await dashboard(), /Sicherheit:/);
  await speichern({ url: 'ldaps://dc.example', tls_insecure: '1' });
  assert.match(await dashboard(), /Zertifikatsprüfung für LDAP ist ausgeschaltet/);
  // Altbestand: bleibt nutzbar (andere Felder lassen sich speichern), aber mit Warnung
  db.prepare("UPDATE ldap_settings SET url = 'ldap://alt.example'").run();
  await speichern({ url: 'ldap://alt.example', required_group: 'LUL' });
  assert.equal(db.prepare('SELECT required_group AS g FROM ldap_settings').get().g, 'LUL');
  assert.match(await dashboard(), /Schulpasswörter im Klartext/);
  db.prepare('DELETE FROM ldap_settings').run();
  assert.equal(sicherheitsHinweise({}).length, 0);
  assert.equal(sicherheitsHinweise({ LDAP_URL: 'ldap://dc' }).length, 1);
  assert.equal(sicherheitsHinweise({ LDAP_URL: 'ldaps://dc', LDAP_TLS_REJECT_UNAUTHORIZED: 'false' }).length, 1);
});

test('Datenbankschlüssel: Warnung bei Beispielwert und zu kurzem Schlüssel, ohne ihn zu nennen', () => {
  const beispiel = /^DB_ENCRYPTION_KEY=(.+)$/m.exec(fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8'))[1];
  assert.match(schluesselHinweis(beispiel).text, /Beispielwert/);
  assert.match(schluesselHinweis('kurz-und-geheim').text, /kürzer als 32/);
  assert.doesNotMatch(schluesselHinweis('kurz-und-geheim').text, /kurz-und-geheim/);
  assert.equal(schluesselHinweis('a'.repeat(64)), null);
});

test('Hinter der Anmeldung wird nichts zwischengespeichert; statische Dateien schon', async () => {
  for (const url of ['/start', `/export/klasse/${k}.csv`, `/teacher/klassen/${k}`]) assert.equal((await admin(url)).headers['cache-control'], 'no-store', url);
  assert.notEqual((await admin('/static/css/app.css')).headers['cache-control'], 'no-store');
  assert.equal((await client()('/login')).headers['cache-control'], undefined);
});

test('Im Log steht nur der Pfad, nicht der Suchbegriff', async () => {
  log = '';
  await admin(`/teacher/fach/${mathe}/teilnehmer/suche?q=Geheimname`);
  assert.match(log, /teilnehmer\/suche/);
  assert.doesNotMatch(log, /Geheimname/);
});

test('Einladungen gelten 1 bis 30 Tage', () => {
  const tage = (ttlDays) => {
    const e = legeEinladungAn({ userId: 1, displayName: 'X', ttlDays });
    return Math.round((new Date(db.prepare('SELECT expires_at AS t FROM invitations WHERE id = ?').get(e.id).t) - Date.now()) / 86400000);
  };
  assert.deepEqual(['99999', '30', '7', '-5', 'x'].map(tage), [30, 30, 7, 1, 14]);
});
