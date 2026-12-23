/**
 * „+ Heute“ (Fachkarte und Fachseite), neueste Spalte zuerst, Tagesliste am Handy und das Menü „⋯ Mehr“.
 * In Tests ist „heute“ der 01.10.2025 (1. Halbjahr des Schuljahres 2025/26, siehe jetzt() in src/klassen-jahre.js).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-heute-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-heute-eintragen-lang-genug-123';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { anzuzeigenderTermin } = await import('../src/heute-eintragen.js');
const app = await buildApp({ logger: false });
test.after(async () => { await app.close(); fs.rmSync(tempDir, { recursive: true, force: true }); });
const db = getDb();
function client() {
  const cookies = new Map();
  return async (url, body) => {
    const headers = { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
    const o = { method: body ? 'POST' : 'GET', url, headers };
    if (body) { headers['content-type'] = 'application/x-www-form-urlencoded'; o.payload = new URLSearchParams(body).toString(); }
    const r = await app.inject(o);
    for (const roh of [].concat(r.headers['set-cookie'] || [])) { const [k, ...v] = roh.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
    return r;
  };
}
const id = (sql, ...w) => Number(db.prepare(sql).run(...w).lastInsertRowid);
const [admin, lehrer, fremd, zweites] = [client(), client(), client(), client()];
const HJ = '1. Halbjahr';
const HEUTE = '2025-10-01';
const u = {};
let klasse; let fach; let person;
const termine = (f = fach) => db.prepare('SELECT * FROM unterricht_termine WHERE fach_id = ? ORDER BY id').all(f);
const heute = (wer, f = fach) => wer(`/teacher/fach/${f}/unterricht/heute`, { x: '1' });
const neuesFach = (name, k = klasse, extra = {}) => {
  const f = id('INSERT INTO faecher (klasse_id, name, halbjahre, parent_fach_id) VALUES (?, ?, ?, ?)', k, name, extra.halbjahre ?? null, extra.parent ?? null);
  id('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)', u.lehrer, f);
  return f;
};
const karte = (html, f) => html.includes(`action="/teacher/fach/${f}/unterricht/heute"`);

test('Aufbau', async () => {
  await admin('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  const hash = db.prepare('SELECT password_hash FROM users').get().password_hash;
  for (const [name, c] of [['lehrer', lehrer], ['fremd', fremd], ['zweites', zweites]]) {
    u[name] = id("INSERT INTO users (username, display_name, password_hash, role, auth_source) VALUES (?, ?, ?, 'teacher', 'ldap')", name, name, hash);
    db.prepare("UPDATE users SET auth_source = 'lokal' WHERE id = ?").run(u[name]);
    await c('/login', { username: name, password: 'adminpass123' });
  }
  const sj = id("INSERT INTO schuljahre (bezeichnung) VALUES ('2025/26')");
  klasse = id("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv) VALUES (?, '11A', 'IHK', '')", sj);
  fach = neuesFach('Mathe');
  id("INSERT INTO fach_zuweisungen (user_id, fach_id, halbjahre) VALUES (?, ?, '[2]')", u.zweites, fach);
  person = id("INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, 'Adler', 'Kim')", klasse);
  db.prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(fach, person);
});

test('+ Heute legt die Spalte an, der zweite Klick öffnet dieselbe', async () => {
  for (let i = 0; i < 2; i++) {
    const r = await heute(lehrer);
    assert.equal(r.statusCode, 302);
    assert.deepEqual(termine().map((t) => [t.datum, t.halbjahr]), [[HEUTE, HJ]]);
    assert.equal(r.headers.location, `/teacher/fach/${fach}?hj=${encodeURIComponent(HJ)}&tab=uls&open=ul-panel-datumstabelle&termin=${termine()[0].id}`);
  }
});

test('Eine Korrektur-Spalte von heute zählt nicht als heutige Unterrichtsspalte', async () => {
  const f = neuesFach('Physik');
  id('INSERT INTO unterricht_termine (fach_id, halbjahr, datum, korrektur) VALUES (?, ?, ?, 1)', f, HJ, HEUTE);
  await heute(lehrer, f);
  assert.deepEqual(termine(f).map((t) => t.korrektur), [1, 0]);
});

test('+ Heute nur mit Zugriff im laufenden Halbjahr; sonst wird nichts angelegt', async () => {
  const vorher = db.prepare('SELECT COUNT(*) AS c FROM unterricht_termine').get().c;
  assert.equal((await heute(fremd)).statusCode, 403);
  assert.equal((await heute(client())).statusCode, 401, 'ohne Anmeldung');
  assert.equal((await heute(zweites)).statusCode, 302, 'nur für das 2. Halbjahr eingetragen');
  assert.equal((await heute(lehrer, 99999)).statusCode, 404);
  // Fach gilt nur im 2. Halbjahr, Klasse schon fertig, Fach mit Unterfächern
  const spaeter = neuesFach('Später', klasse, { halbjahre: '[2]' });
  const alt = id("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, einschulung_jahr, abschluss_jahr) VALUES ((SELECT id FROM schuljahre), 'Alt', 'IHK', '', 2020, 2022)");
  const fertig = neuesFach('Fertig', alt);
  const haupt = neuesFach('Haupt');
  const unter = neuesFach('Haupt – Teil', klasse, { parent: haupt });
  const html = (await lehrer('/teacher')).body;
  for (const f of [spaeter, fertig, haupt]) {
    await heute(lehrer, f);
    assert.equal(termine(f).length, 0);
    assert.equal(karte(html, f), false, 'kein Knopf auf der Fachkarte');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM unterricht_termine').get().c, vorher);
  assert.ok(karte(html, fach) && karte(html, unter), 'Knopf auf den übrigen Fachkarten');
  assert.equal(karte((await zweites(`/teacher/fach/${fach}?hj=2`)).body, fach), false);
  assert.ok(karte((await lehrer(`/teacher/fach/${fach}?hj=2`)).body, fach), 'auch bei anderem angezeigten Halbjahr');
});

test('+ Datum hinzufügen springt in die neue Spalte', async () => {
  const r = await lehrer(`/teacher/fach/${fach}/unterricht/termine/neu`, { datum: '2025-09-10', halbjahr: HJ });
  assert.match(r.headers.location, new RegExp(`&termin=${termine().at(-1).id}$`));
  await lehrer(`/teacher/fach/${fach}/unterricht/termine/neu`, { datum: '2025-09-24', halbjahr: HJ });
});

test('Datumstabelle: neueste Spalte zuerst, jede Note bleibt in ihrer Spalte; auch mit Abschnitten', async () => {
  const wert = { '2025-10-01': 1, '2025-09-24': 2, '2025-09-10': 3 };
  for (const t of termine()) id('INSERT INTO unterricht_noten (termin_id, schueler_id, wert) VALUES (?, ?, ?)', t.id, person, wert[t.datum]);
  const pruefe = async () => {
    const html = (await lehrer(`/teacher/fach/${fach}?hj=1`)).body;
    const tabelle = html.slice(html.indexOf('id="datumstabelle"'), html.indexOf('id="unterricht-notiz-dialog"'));
    assert.deepEqual([...tabelle.matchAll(/<th class="datum-head[^>]*>\s*([\d.]+)/g)].map((m) => m[1]), ['01.10.2025', '24.09.2025', '10.09.2025']);
    assert.deepEqual([...tabelle.matchAll(/class="note-datum"[^>]*aria-label="Note von Kim Adler am ([\d.]+)"\s*value="(\d)"/g)].map((m) => [m[1], m[2]]), [['01.10.2025', '1'], ['24.09.2025', '2'], ['10.09.2025', '3']]);
    return tabelle;
  };
  await pruefe();
  await lehrer(`/teacher/fach/${fach}/unterricht/abschnitte/neu`, { datum: '2025-09-01', titel: 'Alt', halbjahr: HJ });
  await lehrer(`/teacher/fach/${fach}/unterricht/abschnitte/neu`, { datum: '2025-09-20', titel: 'Neu', halbjahr: HJ });
  const tabelle = await pruefe();
  assert.ok(tabelle.indexOf('value="Neu"') < tabelle.indexOf('value="Alt"'), 'neuester Abschnitt zuerst');
  // Zwischennoten stehen hinter ihrem Abschnitt: (1 + 2) / 2 und 3
  assert.deepEqual([...tabelle.matchAll(/abschnitt-note"[^>]*>([\d,]+)</g)].map((m) => m[1]), ['1,5', '3,0']);
});

test('Tagesliste am Handy: gewünschter Tag, sonst heute, sonst der letzte vergangene', async () => {
  const [a, b, c, d] = [{ id: 1, datum: '2025-09-10' }, { id: 2, datum: '2025-09-24' }, { id: 3, datum: HEUTE }, { id: 4, datum: '2025-11-05' }];
  assert.equal(anzuzeigenderTermin([a, b, c, d], '1'), 1);
  assert.equal(anzuzeigenderTermin([a, b, c, d], 'quatsch'), 3);
  assert.equal(anzuzeigenderTermin([a, b, d]), 2);
  assert.equal(anzuzeigenderTermin([d]), 4);
  assert.equal(anzuzeigenderTermin([]), null);
  const html = (await lehrer(`/teacher/fach/${fach}?hj=1&termin=${termine()[1].id}`)).body;
  assert.match(html, new RegExp(`<option value="${termine()[1].id}" selected>10\\.09\\.2025<`));
  assert.match(html, new RegExp(`<td class="tag-aktiv" data-tag="${termine()[1].id}">`));
});

test('„⋯ Mehr“ zeigt Teilnehmer und Einstellungen nur, wem sie offenstehen', async () => {
  const menue = async (wer) => { const h = (await wer(`/teacher/fach/${fach}?hj=1`)).body; const a = h.indexOf('id="kopf-menue-fach"'); return h.slice(a, h.indexOf('</details>', a)); };
  id('INSERT INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)', u.fremd, klasse);
  const ohne = await menue(lehrer);
  assert.match(ohne, /Notenbesprechung starten/);
  assert.match(ohne, /data-zeige="gewichtung"/);
  for (const [wer, m] of [[lehrer, ohne], [admin, await menue(admin)]]) {
    for (const [text, url] of [['Teilnehmer', `/teacher/fach/${fach}/teilnehmer`], ['Einstellungen', `/teacher/faecher/${fach}/einstellungen`]]) {
      assert.equal(m.includes(`href="${url}"`), (await wer(url)).statusCode === 200, text);
    }
  }
  assert.doesNotMatch(ohne, /einstellungen"/, 'Klasse hat eine Klassenleitung: Fachlehrkraft stellt nichts ein');
});
