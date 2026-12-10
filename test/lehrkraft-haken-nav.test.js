/**
 * 1) Lehrkraft-Leiste: Je Seite ist genau der passende Bereich markiert (Fach-Einstellungen gehören zur Klassen-Verwaltung, nicht zur Noteneingabe).
 * 2) „Mich als Lehrkraft eintragen“: Fächer (manuell, aus einer SPA-Vorlage) bekommen die Lehrkraft nur mit gesetztem Haken.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-haken-nav-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-haken-nav-bitte-lang-genug-123';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');

const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });

function client() {
  const cookies = new Map();
  return async function req(url, body) {
    const headers = {};
    if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
    const opts = { headers, redirect: 'manual' };
    if (body) { opts.method = 'POST'; headers['content-type'] = 'application/x-www-form-urlencoded'; opts.body = new URLSearchParams(body); }
    const r = await fetch(base + url, opts);
    for (const raw of r.headers.getSetCookie?.() ?? []) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
    return r;
  };
}
const admin = client();
const lehrer = client();
const db = () => getDb();
let uid; let klasseId; let fachId; let sid;

const aktiveLeiste = async (url) => {
  const html = await (await lehrer(url)).text();
  const leiste = /<nav class="topnav"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
  return [...leiste.matchAll(/<a href="[^"]*" aria-current="page">([^<]+)<\/a>/g)].map((m) => m[1]);
};

test('Vorbereitung: Lehrkraft mit Klasse, Fach und Person', async () => {
  await admin('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  await admin('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = db().prepare('SELECT id FROM schuljahre').get().id;
  await admin('/admin/einladungen/neu', { display_name: 'lehrer', ttl_days: '14' });
  const token = db().prepare('SELECT token FROM invitations').get().token;
  await lehrer(`/einladung/${token}`, { username: 'lehrer', display_name: 'lehrer', password: 'passwort123', password2: 'passwort123' });
  db().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'lehrer'").run();
  uid = db().prepare("SELECT id FROM users WHERE username = 'lehrer'").get().id;
  await lehrer('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11A', notenschluessel: 'IHK' });
  klasseId = db().prepare('SELECT id FROM klassen').get().id;
  await lehrer(`/teacher/klassen/${klasseId}/faecher/neu`, { name: 'Deutsch' });
  fachId = db().prepare("SELECT id FROM faecher WHERE name = 'Deutsch'").get().id;
  await lehrer(`/teacher/klassen/${klasseId}/schueler/neu`, { nachname: 'Adler', vorname: 'Anna' });
  sid = db().prepare('SELECT id FROM schueler').get().id;
  db().prepare('INSERT OR IGNORE INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)').run(uid, klasseId);
});

test('Leiste: Fach-Einstellungen, Teilnehmerliste und Klassenseiten zählen zur Klassen-Verwaltung; Noteneingabe nur für die Noteneingabe', async () => {
  assert.deepEqual(await aktiveLeiste('/teacher'), ['Noteneingabe']);
  assert.deepEqual(await aktiveLeiste(`/teacher/fach/${fachId}`), ['Noteneingabe']);
  assert.deepEqual(await aktiveLeiste(`/teacher/fach/${fachId}/besprechung/${sid}`), ['Noteneingabe']);
  assert.deepEqual(await aktiveLeiste('/teacher/klassen'), ['Klassen-Verwaltung']);
  assert.deepEqual(await aktiveLeiste(`/teacher/klassen/${klasseId}`), ['Klassen-Verwaltung']);
  assert.deepEqual(await aktiveLeiste(`/teacher/faecher/${fachId}/einstellungen`), ['Klassen-Verwaltung'], 'Fach einstellen');
  assert.deepEqual(await aktiveLeiste(`/teacher/fach/${fachId}/teilnehmer`), ['Klassen-Verwaltung'], 'Teilnehmerliste');
  assert.deepEqual(await aktiveLeiste('/teacher/papierkorb'), ['Klassen-Verwaltung']);
  assert.deepEqual(await aktiveLeiste('/teacher/spa-vorlagen'), ['Klassen-Verwaltung']);
  assert.deepEqual(await aktiveLeiste(`/teacher/klassen/${klasseId}/sitzplan`), ['Sitzpläne']);
  assert.deepEqual(await aktiveLeiste('/teacher/sitzplaene'), ['Sitzpläne']);
  assert.deepEqual(await aktiveLeiste('/klassenlehrer'), ['Klassenleitung']);
  assert.deepEqual(await aktiveLeiste(`/klassenlehrer/klasse/${klasseId}`), ['Klassenleitung']);
  assert.deepEqual(await aktiveLeiste(`/teacher/klassen/${klasseId}/konferenz/${sid}`), ['Klassenleitung']);
  assert.deepEqual(await aktiveLeiste('/hilfe'), ['Hilfe']);
});

test('Fach anlegen: Haken „Mich als Lehrkraft eintragen“ im Formular; ohne Haken keine Zuweisung, mit Haken schon, ohne Formular-Marker wie bisher', async () => {
  const html = await (await lehrer(`/teacher/klassen/${klasseId}`)).text();
  assert.match(html, /<input type="hidden" name="lehrkraft_wahl" value="1">\s*<label class="hj-check"><input type="checkbox" name="mich_eintragen" value="1"> Mich als Lehrkraft in diesem Fach eintragen<\/label>/);
  assert.doesNotMatch(html, /name="mich_eintragen" value="1" checked/, 'standardmäßig kein Haken');
  const zugewiesen = (name) => db().prepare('SELECT COUNT(*) AS c FROM fach_zuweisungen fz JOIN faecher f ON f.id = fz.fach_id WHERE f.name = ?').get(name).c;
  await lehrer(`/teacher/klassen/${klasseId}/faecher/neu`, { name: 'OhneHaken', lehrkraft_wahl: '1' });
  assert.equal(zugewiesen('OhneHaken'), 0, 'ohne Haken: keine Lehrkraft');
  assert.ok(db().prepare("SELECT 1 FROM faecher WHERE name = 'OhneHaken'").get(), 'das Fach ist trotzdem angelegt');
  await lehrer(`/teacher/klassen/${klasseId}/faecher/neu`, { name: 'MitHaken', lehrkraft_wahl: '1', mich_eintragen: '1' });
  assert.equal(zugewiesen('MitHaken'), 1);
  await lehrer(`/teacher/klassen/${klasseId}/faecher/neu`, { name: 'Alt' });
  assert.equal(zugewiesen('Alt'), 1, 'ohne Formular-Marker wie bisher');
});

test('SPA-Klasse anlegen und Vorlage laden: Lehrkraft nur mit Haken in allen Fächern', async () => {
  const sj = db().prepare('SELECT id FROM schuljahre').get().id;
  const form = await (await lehrer('/teacher/klassen')).text();
  assert.match(form, /name="spa_mich_eintragen" value="1"> Mich in allen Fächern als Lehrkraft eintragen/);
  const zahl = (kid) => db().prepare('SELECT COUNT(*) AS c FROM faecher WHERE klasse_id = ? AND parent_fach_id IS NULL').get(kid).c;
  const zuw = (kid) => db().prepare('SELECT COUNT(*) AS c FROM fach_zuweisungen fz JOIN faecher f ON f.id = fz.fach_id WHERE f.klasse_id = ?').get(kid).c;
  await lehrer('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '13SPA1', notenschluessel: 'SPA', spa_bildungsgang: 'SPA_PIA', spa_vorlage: 'standard', lehrkraft_wahl: '1' });
  const k1 = db().prepare("SELECT id FROM klassen WHERE name = '13SPA1'").get().id;
  assert.ok(zahl(k1) > 3, 'Fächer der Vorlage sind angelegt');
  assert.equal(zuw(k1), 0, 'ohne Haken keine Lehrkraft');
  await lehrer('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '13SPA2', notenschluessel: 'SPA', spa_bildungsgang: 'SPA_PIA', spa_vorlage: 'standard', lehrkraft_wahl: '1', spa_mich_eintragen: '1' });
  const k2 = db().prepare("SELECT id FROM klassen WHERE name = '13SPA2'").get().id;
  assert.equal(zuw(k2), zahl(k2), 'mit Haken in allen Fächern');
  // Vorlage nachträglich laden (Klassenleitung): Fächer löschen geht nicht einfach -- neue Klasse ohne Vorlage, dann laden
  await lehrer('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '13SPA3', notenschluessel: 'SPA', spa_bildungsgang: 'SPA_PIA', spa_vorlage: 'keine', lehrkraft_wahl: '1' });
  const k3 = db().prepare("SELECT id FROM klassen WHERE name = '13SPA3'").get().id;
  db().prepare('INSERT OR IGNORE INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)').run(uid, k3);
  assert.equal(zahl(k3), 0);
  const detail = await (await lehrer(`/teacher/klassen/${k3}`)).text();
  assert.match(detail, /name="mich_eintragen" value="1"> Mich in allen neuen Fächern als Lehrkraft eintragen/);
  await lehrer(`/teacher/klassen/${k3}/spa-vorlage/laden`, { quelle: 'standard', lehrkraft_wahl: '1' });
  assert.ok(zahl(k3) > 3);
  assert.equal(zuw(k3), 0, 'Vorlage laden ohne Haken: keine Lehrkraft');
});

test.after(async () => { await fastify.close(); });
