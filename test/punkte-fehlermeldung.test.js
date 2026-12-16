/**
 * Beim Speichern von Punkten (Klausur, Zusatzleistung) zeigt die Seite eine verständliche Meldung statt „Fehler 400“:
 * zu hoher Wert, noch keine max. Punkte festgelegt, negativ, keine Zahl -- und das Skript der Speicher-Anzeige liest die Meldung auch bei Fehlerstatus.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-punktefehler-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-punktefehler-bitte-lang-genug-xxxxx';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { HALBJAHRE } = await import('../src/grade-calc.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
test.after(() => fastify.close());
const HJ = HALBJAHRE[0];
const cookies = new Map();
async function req(url, body) {
  const headers = {};
  if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  const opts = { headers, redirect: 'manual' };
  if (body) { opts.method = 'POST'; headers['content-type'] = 'application/x-www-form-urlencoded'; opts.body = new URLSearchParams(body); }
  const r = await fetch(base + url, opts);
  for (const raw of r.headers.getSetCookie?.() ?? []) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
  return r;
}
let fachId; let sid; let kid; let uid;

test('Vorbereitung: Klausur und Zusatzleistung ohne festgelegte Maximalpunkte', async () => {
  await req('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  await req('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  await req('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11A', notenschluessel: 'IHK' });
  const k = getDb().prepare('SELECT id FROM klassen').get().id;
  await req(`/teacher/klassen/${k}/faecher/neu`, { name: 'Physik' });
  fachId = getDb().prepare('SELECT id FROM faecher').get().id;
  await req(`/teacher/klassen/${k}/schueler/neu`, { nachname: 'Adler', vorname: 'Anna' });
  sid = getDb().prepare('SELECT id FROM schueler').get().id;
  await req(`/teacher/fach/${fachId}/klausuren/neu`, { name: 'K1', aufgaben: '2', halbjahr: HJ });
  kid = getDb().prepare('SELECT id FROM klausuren').get().id;
  await req(`/teacher/fach/${fachId}/uls/neu`, { name: 'U1', aufgaben: '1', halbjahr: HJ, gewichtung: '50' });
  uid = getDb().prepare('SELECT id FROM unterrichtsleistungen').get().id;
});

const speichern = async (pfad, idx, wert) => {
  const r = await req(pfad, { schueler_id: String(sid), aufgabe_idx: String(idx), wert: String(wert) });
  return { status: r.status, json: await r.json() };
};

test('Max. Punkte nicht festgelegt (Standard 1 je Aufgabe, der Alltagsfall): Meldung nennt das Maximum und den Grund, nichts wird gespeichert', async () => {
  for (const pfad of [`/teacher/klausuren/${kid}/punkte`, `/teacher/uls/${uid}/punkte`]) {
    const r = await speichern(pfad, 0, 5);
    assert.equal(r.status, 400);
    assert.equal(r.json.ok, false);
    assert.match(r.json.error, /Der eingetragene Wert \(5\) überschreitet den maximalen Punktwert für diese Aufgabe \(Aufgabe 1: höchstens 1\) – speichern nicht möglich\./);
    assert.match(r.json.error, /noch auf dem Standardwert 1 – bitte zuerst die max\. Punkte festlegen/);
  }
  assert.equal(getDb().prepare('SELECT COUNT(*) AS c FROM klausur_ergebnisse').get().c, 0, 'nichts gespeichert');
  // Sonderfall 0 Punkte als Maximum
  getDb().prepare("UPDATE klausuren SET max_punkte_pro_aufgabe = '[0,0]' WHERE id = ?").run(kid);
  const r0 = await speichern(`/teacher/klausuren/${kid}/punkte`, 0, 3);
  assert.match(r0.json.error, /noch keine maximalen Punkte festgelegt/);
});

test('Wert über dem Maximum, negativ, keine Zahl: je eine verständliche Meldung', async () => {
  await req(`/teacher/klausuren/${kid}/maxpunkte`, { anzahl_aufgaben: '2', mp_0: '10', mp_1: '4', halbjahr: HJ });
  await req(`/teacher/uls/${uid}/maxpunkte`, { anzahl_aufgaben: '1', mp_0: '10', halbjahr: HJ });
  let r = await speichern(`/teacher/klausuren/${kid}/punkte`, 1, 4.5);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Der eingetragene Wert \(4,5\) überschreitet den maximalen Punktwert für diese Aufgabe \(Aufgabe 2: höchstens 4\) – speichern nicht möglich\./);
  r = await speichern(`/teacher/uls/${uid}/punkte`, 0, 11);
  assert.match(r.json.error, /überschreitet den maximalen Punktwert .*höchstens 10/);
  r = await speichern(`/teacher/klausuren/${kid}/punkte`, 0, -1);
  assert.match(r.json.error, /nicht negativ/);
  r = await speichern(`/teacher/klausuren/${kid}/punkte`, 0, 'abc');
  assert.match(r.json.error, /keine gültige Zahl/);
  // gültige Werte (auch genau das Maximum) werden gespeichert
  assert.equal((await speichern(`/teacher/klausuren/${kid}/punkte`, 0, 10)).json.ok, true);
  assert.equal((await speichern(`/teacher/uls/${uid}/punkte`, 0, 7.5)).json.ok, true);
});

test('Die Speicher-Anzeige liest die Meldung auch aus Antworten mit Fehlerstatus (statt „Fehler 400“)', () => {
  const js = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../static/js/speicher-status.js'), 'utf8');
  assert.match(js, /d\.ok === false \|\| !gut/, 'JSON-Meldung wird auch bei Statuscodes ab 400 gelesen');
  assert.match(js, /400: 'Die Eingabe ist ungültig\.'/, 'Fallback-Text für Statuscodes ohne Meldung');
});

test('Punktetabellen heben die Zeile mit dem aktiven Eingabefeld hervor (CSS :focus-within, Hell und Dunkel über Farbvariablen)', () => {
  const css = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../static/css/app.css'), 'utf8');
  assert.match(css, /table\.tafel tbody tr:focus-within > td/, 'Klausur-, Zusatzleistungs- und Datumstabelle');
  assert.match(css, /table#spa-tabelle tbody tr:focus-within > td/, 'SPA-Eingabetabelle');
  assert.match(css, /table#endnoten-tabelle tbody tr:focus-within > td/, 'Endnoteneingabe');
  assert.match(css, /--zeile-fokus: color-mix\(in srgb, #f5b400 24%, var\(--bg-card\)\)/, 'folgt dem Farbschema über --bg-card');
});
