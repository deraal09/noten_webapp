/**
 * „Ohne Klasse“: Die 30-Tage-Frist beginnt erst, wenn alle Lehrkräfte die Person aus ihren Fächern entfernt haben; sie werden benachrichtigt.
 * Der Admin darf immer sofort löschen, aber nie ohne Warnseite (src/ablage-frist.js, src/loesch-warnung.js).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-ohneklasse-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-ohne-klasse-loeschschutz-lang-genug';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { hashPassword } = await import('../src/auth.js');
const { erzeugeSchluessel } = await import('../src/api-keys.js');
const { loescheAbgelaufenePersonenInAblage, ablageStand } = await import('../src/ablage-frist.js');
const { fuegeTeilnehmerHinzu } = await import('../src/fach-teilnehmer.js');

const app = await buildApp({ logger: false });
test.after(async () => { await app.close(); fs.rmSync(tempDir, { recursive: true, force: true }); });
const db = getDb();
const PW = 'geheim-1234';
const HJ = '1. Halbjahr';
const inTagen = (n) => new Date(Date.now() + n * 86400000);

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
const zahl = (sql, ...w) => db.prepare(sql).get(...w).c;
const da = (s) => zahl('SELECT COUNT(*) AS c FROM schueler WHERE id = ?', s) === 1;
const frist = (s) => db.prepare('SELECT ablage_frist_ab AS f FROM schueler WHERE id = ?').get(s).f;
const imFach = (f, s) => zahl('SELECT COUNT(*) AS c FROM fach_teilnehmer WHERE fach_id = ? AND schueler_id = ?', f, s) === 1;
const namen = (s) => ablageStand(s).blockierungen.map((b) => `${b.fach}:${b.nurAdmin ? 'admin' : b.offen.map((l) => l.name).join('+')}`).sort();

const admin = client();
const u = {};
let sj;
async function lehrkraft(name) {
  const uid = id("INSERT INTO users (username, display_name, password_hash, role, active, auth_source) VALUES (?, ?, ?, 'teacher', 1, 'lokal')", name, name, hashPassword(PW));
  const req = client();
  assert.equal((await req('/login', { username: name, password: PW })).statusCode, 302);
  db.prepare("UPDATE users SET auth_source = 'ldap' WHERE id = ?").run(uid);
  u[name] = { id: uid, req };
}
let nr = 0;
/** Klasse mit Klassenleitung „Leitung“, Fächern { Name: [Lehrkräfte] } und einer Person mit Note in jedem Fach. */
function aufbau(faecher, { noten = true } = {}) {
  nr += 1;
  const k = id("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv) VALUES (?, ?, 'IHK', '')", sj, `K${nr}`);
  id('INSERT INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)', u.Leitung.id, k);
  const s = id("INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, 'Kim')", k, `Person${nr}`);
  const f = {};
  for (const [name, wer] of Object.entries(faecher)) {
    f[name] = id('INSERT INTO faecher (klasse_id, name) VALUES (?, ?)', k, name);
    for (const w of wer) id('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)', u[w].id, f[name]);
    id('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)', f[name], s);
    if (noten) id('INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, ?, 2)', f[name], s, HJ);
  }
  return { k, s, f, name: `Person${nr}` };
}
const nachOhneKlasse = (s) => u.Leitung.req(`/teacher/schueler/${s}/versetzen`, { ziel_klasse_id: 'ohne-klasse' });
const entferne = (wer, ...s) => u[wer].req('/teacher/ohne-klasse/entfernen', s.map((x) => ['schueler_id', String(x)]));

test('Aufbau', async () => {
  assert.equal((await admin('/setup', { username: 'admin', display_name: 'Admin', password: PW, password2: PW })).statusCode, 302);
  sj = id("INSERT INTO schuljahre (bezeichnung) VALUES ('2025/26')");
  for (const n of ['Leitung', 'Mia', 'Ben', 'Gast']) await lehrkraft(n);
});

test('Frist läuft erst, wenn alle Lehrkräfte entfernt haben; alle werden benachrichtigt und genannt', async () => {
  const { s, f, name } = aufbau({ Mathe: ['Mia'], Deutsch: ['Ben'] });
  assert.equal((await nachOhneKlasse(s)).statusCode, 302);
  assert.equal(frist(s), null);
  assert.deepEqual(namen(s), ['Deutsch:Ben', 'Mathe:Mia']);
  assert.deepEqual(loescheAbgelaufenePersonenInAblage(inTagen(400)), [], 'auch nach über einem Jahr nicht');

  const ablage = db.prepare('SELECT klasse_id FROM schueler WHERE id = ?').get(s).klasse_id;
  const seite = (await u.Gast.req(`/teacher/klassen/${ablage}`)).body;
  assert.match(seite, /Noch eingetragen bei/);
  assert.match(seite, /<strong>Mia<\/strong>[^<]*<small class="hint">Mathe/);
  assert.match(seite, /<strong>Ben<\/strong>[^<]*<small class="hint">Deutsch/);
  for (const wer of ['Mia', 'Ben']) assert.match((await u[wer].req('/start')).body, new RegExp(`Kim ${name}[\\s\\S]*href="/teacher/ohne-klasse"`), wer);
  assert.doesNotMatch((await u.Gast.req('/start')).body, /teacher\/ohne-klasse/);

  // Unbeteiligte und die Klassenleitung können nicht für andere zustimmen
  await entferne('Gast', s); await entferne('Leitung', s);
  assert.deepEqual(namen(s), ['Deutsch:Ben', 'Mathe:Mia']);

  await entferne('Mia', s);
  assert.equal(imFach(f.Mathe, s), false);
  assert.equal(frist(s), null, 'Ben fehlt noch');
  assert.doesNotMatch((await u.Mia.req('/start')).body, new RegExp(name));
  await entferne('Ben', s);
  assert.ok(frist(s), 'jetzt läuft die Frist');
  assert.match((await u.Gast.req(`/teacher/klassen/${ablage}`)).body, /am \d\d\.\d\d\.\d{4}/);
  assert.equal(zahl('SELECT COUNT(*) AS c FROM halbjahr_endnoten WHERE schueler_id = ?', s), 2, 'Noten bleiben bis zum Ablauf');
  loescheAbgelaufenePersonenInAblage(inTagen(29));
  assert.equal(da(s), true);
  assert.deepEqual(loescheAbgelaufenePersonenInAblage(inTagen(31)), [s]);
  assert.equal(da(s), false);
});

test('Zwei Lehrkräfte in einem Fach: beide müssen entfernen', async () => {
  const { s, f } = aufbau({ Sport: ['Mia', 'Ben'] });
  await nachOhneKlasse(s);
  await entferne('Mia', s);
  assert.deepEqual(namen(s), ['Sport:Ben']);
  assert.equal(imFach(f.Sport, s), true);
  await entferne('Ben', s);
  assert.equal(imFach(f.Sport, s), false);
  assert.ok(frist(s));
});

test('Die Klassenleitung kann den Schutz nicht umgehen, indem sie die Person vorher aus dem Fach nimmt', async () => {
  const { s, f } = aufbau({ Mathe: ['Mia'] });
  await u.Leitung.req(`/teacher/fach/${f.Mathe}/teilnehmer/entfernen`, { schueler_id: String(s) });
  assert.equal(imFach(f.Mathe, s), false);
  await nachOhneKlasse(s);
  assert.deepEqual(namen(s), ['Mathe:Mia'], 'die Noten halten die Frist auf');
  await entferne('Mia', s);
  assert.ok(frist(s));
});

test('Noten in Fächern ohne (aktive) Lehrkraft: nur der Admin entscheidet; ohne Noten hält das Fach nichts auf', async () => {
  const a = aufbau({ Mathe: ['Mia'] });
  db.prepare('DELETE FROM fach_zuweisungen WHERE fach_id = ?').run(a.f.Mathe);
  await nachOhneKlasse(a.s);
  assert.deepEqual(namen(a.s), ['Mathe:admin']);
  assert.equal(frist(a.s), null);
  assert.match((await admin('/start')).body, /Fächern ohne Lehrkraft/);

  const b = aufbau({ Bio: ['Ben'] });
  await nachOhneKlasse(b.s);
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(u.Ben.id);
  assert.deepEqual(namen(b.s), ['Bio:admin'], 'gesperrtes Konto');
  db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(u.Ben.id);
  assert.deepEqual(namen(b.s), ['Bio:Ben']);

  const c = aufbau({ Kunst: [] }, { noten: false });
  await nachOhneKlasse(c.s);
  assert.deepEqual(namen(c.s), []);
  assert.ok(frist(c.s));
});

test('Zurückholen verwirft Frist und Zustimmungen; Aufnahme in ein Fach stoppt die Frist', async () => {
  const { k, s, f } = aufbau({ Mathe: ['Mia'] });
  await nachOhneKlasse(s); await entferne('Mia', s);
  assert.ok(frist(s));
  await u.Leitung.req(`/teacher/klassen/${k}/schueler/aus-ablage`, { schueler_id: String(s) });
  assert.equal(frist(s), null);
  assert.equal(zahl('SELECT COUNT(*) AS c FROM ablage_freigaben WHERE schueler_id = ?', s), 0);
  await nachOhneKlasse(s);
  assert.deepEqual(namen(s), ['Mathe:Mia'], 'muss neu zustimmen');
  await entferne('Mia', s);
  assert.ok(frist(s));
  const fach = db.prepare("SELECT f.*, k.schuljahr_id, k.notenschluessel FROM faecher f JOIN klassen k ON k.id = f.klasse_id WHERE f.id = ?").get(f.Mathe);
  assert.equal(fuegeTeilnehmerHinzu(fach, s).ok, true);
  assert.deepEqual(loescheAbgelaufenePersonenInAblage(inTagen(31)).includes(s), false);
  assert.equal(frist(s), null);
});

test('Klasse gelöscht: Noten im Kurs einer anderen Lehrkraft bleiben geschützt', async () => {
  const { k, s } = aufbau({ Mathe: ['Mia'] });
  const huelle = id("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, ist_kurs_huelle) VALUES (?, '__kurs_x', 'IHK', '', 1)", sj);
  const kurs = id("INSERT INTO faecher (klasse_id, name, ist_kurs) VALUES (?, 'Religion', 1)", huelle);
  id('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)', u.Ben.id, kurs);
  id('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)', kurs, s);
  id('INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, ?, 1)', kurs, s, HJ);
  await admin(`/teacher/klassen/${k}/loeschen`, {});
  assert.deepEqual(namen(s), ['Religion:Ben']);
  assert.match((await u.Ben.req('/teacher/ohne-klasse')).body, /Religion<\/a> \(Kurs, mit Noten\)/);
  loescheAbgelaufenePersonenInAblage(inTagen(400));
  assert.equal(da(s), true);
  // Entfernt die Kurslehrkraft die Person auf der Teilnehmerseite des Kurses, zählt das als Zustimmung
  await u.Ben.req(`/teacher/fach/${kurs}/teilnehmer/entfernen`, { schueler_id: String(s) });
  assert.ok(frist(s));
});

test('Admin darf immer sofort löschen, aber nur nach der Warnseite mit Verweis auf die 30-Tage-Regel', async () => {
  const a = aufbau({ Mathe: ['Mia'] }); const b = aufbau({ Mathe: ['Mia'] }); const c = aufbau({ Mathe: ['Mia'] });
  await nachOhneKlasse(a.s);
  for (const [pfad, s] of [['/teacher', a.s], ['/admin', b.s]]) {
    const r = await admin(`${pfad}/schueler/${s}/loeschen`, {});
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /30-Tage-Regel/);
    assert.match(r.body, /name="bestaetigt" value="1"/);
    assert.equal(da(s), true, 'ohne Bestätigung passiert nichts');
  }
  assert.match((await admin(`/teacher/schueler/${a.s}/loeschen`, {})).body, /Mathe \(K\d+\): Mia/);
  assert.equal((await admin(`/teacher/schueler/${a.s}/loeschen`, { bestaetigt: '1' })).statusCode, 302);
  assert.equal((await admin(`/admin/schueler/${b.s}/loeschen`, { bestaetigt: '1' })).statusCode, 302);
  assert.equal(da(a.s) || da(b.s), false);

  await nachOhneKlasse(c.s);
  const ablage = db.prepare('SELECT klasse_id FROM schueler WHERE id = ?').get(c.s).klasse_id;
  for (const url of [`/teacher/klassen/${ablage}/loeschen`, `/admin/klassen/${ablage}/loeschen`, `/admin/schuljahre/${sj}/loeschen`]) {
    const r = await admin(url, {});
    assert.equal(r.statusCode, 200, url);
    assert.match(r.body, /30-Tage-Regel/, url);
  }
  assert.equal(da(c.s), true);
  // Lehrkräfte können sich die Bestätigung nicht selbst geben
  assert.equal((await u.Mia.req(`/teacher/schueler/${c.s}/loeschen`, { bestaetigt: '1' })).statusCode, 403);
  assert.equal(da(c.s), true);
});

test('API: versetzen und löschen nennen, auf wen gewartet wird; endgültig löschen verlangt auch vom Admin die Bestätigung', async () => {
  const schluessel = (uid) => erzeugeSchluessel(uid, { name: 'T', scope: 'schreiben' }).key;
  const api = async (key, method, url, body) => {
    const r = await app.inject({ method, url: `/api/v1${url}`, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body ? { payload: JSON.stringify(body) } : {}) });
    return { status: r.statusCode, json: r.json() };
  };
  const leitung = schluessel(u.Leitung.id); const mia = schluessel(u.Mia.id);
  const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  const { s, f } = aufbau({ Mathe: ['Mia'] });
  let r = await api(leitung, 'POST', `/schueler/${s}/versetzen`, { ziel_klasse_id: 'ohne-klasse' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.endgueltig_geloescht_am, null);
  assert.deepEqual(r.json.wartet_auf.map((w) => [w.fach, w.lehrkraefte]), [['Mathe', ['Mia']]]);
  r = await api(leitung, 'DELETE', `/faecher/${f.Mathe}/teilnehmer/${s}`);
  assert.equal(r.status, 200);
  assert.equal(frist(s), null, 'Klassenleitung ersetzt die Zustimmung nicht');
  assert.ok(mia);

  db.prepare("UPDATE users SET auth_source = 'ldap' WHERE id = ?").run(adminId);
  const adminKey = schluessel(adminId);
  r = await api(adminKey, 'DELETE', `/schueler/${s}?dry_run=true`);
  assert.match(r.json.warnung, /30-Tage-Regel/);
  r = await api(adminKey, 'DELETE', `/schueler/${s}`);
  assert.equal(r.status, 409, JSON.stringify(r.json)); assert.equal(r.json.error, 'bestaetigung_noetig');
  assert.equal(da(s), true);
  r = await api(adminKey, 'DELETE', `/schueler/${s}?bestaetigt=true`);
  assert.equal(r.status, 200); assert.match(r.json.warnung, /30-Tage-Regel/);
  assert.equal(da(s), false);

  // Admin löscht ohne endgueltig: Person bleibt bei der Lehrkraft mit Noten, bis diese sie entfernt
  const t = aufbau({ Mathe: ['Mia'], Kunst: ['Ben'] });
  db.prepare('DELETE FROM halbjahr_endnoten WHERE fach_id = ?').run(t.f.Kunst);
  r = await api(adminKey, 'DELETE', `/schueler/${t.s}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.wartet_auf.map((w) => w.fach), ['Mathe']);
  assert.equal(imFach(t.f.Mathe, t.s), true); assert.equal(imFach(t.f.Kunst, t.s), false);
});
