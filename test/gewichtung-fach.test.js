/**
 * Gewichtung Unterrichtsleistung / schriftliche Leistung je Fach/Kurs
 * (POST /teacher/fach/:id/gewichtung, faecher.gewichtung_muendlich): verändert
 * nur die Gesamtnote, nicht die Teilnoten; Klausur-Gewichtungen werden mitskaliert
 * und passen sich gegenseitig an (Summe = schriftlicher Anteil).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-gewichtung-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-gewichtung-fach-bitte-lang-genug';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { HALBJAHRE } = await import('../src/grade-calc.js');
const { ladeNotenuebersicht, ladeFachMitUmfeld } = await import('../src/noten-service.js');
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
  for (const raw of r.headers.getSetCookie()) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
  return r;
}
const db = () => getDb();
let fachId; let fach2Id; let kid; let sid;
const zeile = () => ladeNotenuebersicht(ladeFachMitUmfeld(fachId), HJ).rows[0];
const gewichte = () => db().prepare('SELECT gewichtung FROM klausuren WHERE fach_id = ? AND halbjahr = ? ORDER BY id').all(fachId, HJ).map((r) => r.gewichtung);

test('Aufbau: Fach mit zwei Klausuren und einer Zusatzleistung', async () => {
  await req('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  db().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'admin'").run();
  await req('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = db().prepare('SELECT id FROM schuljahre').get().id;
  await req('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11A', notenschluessel: 'IHK' });
  kid = db().prepare('SELECT id FROM klassen').get().id;
  await req(`/teacher/klassen/${kid}/klassenlehrer/eintragen`, {});
  sid = db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(kid, 'Muster', 'Max').lastInsertRowid;
  await req(`/teacher/klassen/${kid}/faecher/neu`, { name: 'Deutsch' });
  await req(`/teacher/klassen/${kid}/faecher/neu`, { name: 'Mathe' });
  [fachId, fach2Id] = db().prepare('SELECT id FROM faecher ORDER BY id').all().map((f) => f.id);
  for (const n of ['K1', 'K2']) await req(`/teacher/fach/${fachId}/klausuren/neu`, { name: n, aufgaben: '1', halbjahr: HJ });
  const ks = db().prepare('SELECT id FROM klausuren WHERE fach_id = ? ORDER BY id').all(fachId);
  db().prepare("UPDATE klausuren SET max_punkte_pro_aufgabe = '[100]'").run();
  db().prepare('INSERT INTO klausur_ergebnisse (klausur_id, schueler_id, punkte) VALUES (?, ?, ?)').run(ks[0].id, sid, '[92]');
  db().prepare('INSERT INTO klausur_ergebnisse (klausur_id, schueler_id, punkte) VALUES (?, ?, ?)').run(ks[1].id, sid, '[50]');
  await req(`/teacher/fach/${fachId}/uls/neu`, { name: 'Test', aufgaben: '1', halbjahr: HJ });
  const ul = db().prepare('SELECT id FROM unterrichtsleistungen').get();
  db().prepare("UPDATE unterrichtsleistungen SET max_punkte_pro_aufgabe = '[100]', gewichtung = 100").run();
  db().prepare('INSERT INTO ul_ergebnisse (ul_id, schueler_id, punkte) VALUES (?, ?, ?)').run(ul.id, sid, '[80]');
  const z = zeile();
  assert.ok(z.schriftlicheNote !== null && z.muendlicheNote !== null && z.gesamt !== null);
  assert.equal(ladeNotenuebersicht(ladeFachMitUmfeld(fachId), HJ).ulPct, 60, 'Vorgabe 60 %');
  assert.deepEqual(gewichte(), [20, 20], 'Klausuren teilen sich die 40 % schriftlich');
});

test('65 % / 35 %: ändert nur die Gesamtnote, nicht Unterrichtsleistungs- und schriftliche Note; Klausur-Gewichte werden mitskaliert', async () => {
  const vorher = zeile();
  const r = await req(`/teacher/fach/${fachId}/gewichtung`, { halbjahr: HJ, muendlich: '65' });
  assert.equal(r.status, 302);
  const u = ladeNotenuebersicht(ladeFachMitUmfeld(fachId), HJ);
  assert.equal(u.ulPct, 65);
  assert.equal(u.schriftlichPct, 35);
  const nachher = u.rows[0];
  assert.equal(nachher.muendlicheNote, vorher.muendlicheNote);
  assert.equal(nachher.schriftlicheNote, vorher.schriftlicheNote);
  const erwartet = Math.round((vorher.schriftlicheNote * 0.35 + vorher.muendlicheNote * 0.65) * 100) / 100;
  assert.equal(nachher.gesamt, erwartet);
  assert.notEqual(nachher.gesamt, vorher.gesamt);
  assert.deepEqual(gewichte(), [17.5, 17.5], 'Summe = schriftlicher Anteil');
  const seite = await (await req(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(seite, /Unterrichtsleistung <strong>65 %<\/strong> · schriftliche Leistung <strong>35 %<\/strong>/);
  assert.match(seite, /Standard wiederherstellen/);
  assert.match(seite, /Ist nur <strong>eine Klausur<\/strong> eingetragen,\s+zählt sie 100 %/);
  assert.match(seite, /Gewichtung \(Anteil an der schriftlichen Leistung\)[\s\S]*?value="50"/, 'Anteil im Bereich statt Anteil an der Gesamtnote');
});

test('Eine Klausur ändern: die andere passt sich automatisch an (Summe bleibt der schriftliche Anteil)', async () => {
  const ks = db().prepare('SELECT id FROM klausuren WHERE fach_id = ? ORDER BY id').all(fachId);
  await req(`/teacher/klausuren/${ks[0].id}/gewichtung`, { gewichtung: '10', halbjahr: HJ });
  assert.deepEqual(gewichte(), [3.5, 31.5], 'Eingabe = Anteil an der schriftlichen Leistung: 10 % von 35 %');
  await req(`/teacher/klausuren/${ks[1].id}/gewichtung`, { gewichtung: '150', halbjahr: HJ });
  assert.deepEqual(gewichte(), [0, 35], 'höchstens 100 % der schriftlichen Leistung');
});

test('Standard wiederherstellen, ungültige Eingaben, Rechte, „in allen Fächern“', async () => {
  await req(`/teacher/fach/${fachId}/gewichtung`, { halbjahr: HJ, standard: '1' });
  assert.equal(db().prepare('SELECT gewichtung_muendlich AS g FROM faecher WHERE id = ?').get(fachId).g, null);
  assert.equal(ladeNotenuebersicht(ladeFachMitUmfeld(fachId), HJ).ulPct, 60);
  assert.equal(gewichte().reduce((a, b) => a + b, 0), 40);

  await req(`/teacher/fach/${fachId}/gewichtung`, { halbjahr: HJ, muendlich: '140' });
  await req(`/teacher/fach/${fachId}/gewichtung`, { halbjahr: HJ, muendlich: 'abc' });
  assert.equal(db().prepare('SELECT gewichtung_muendlich AS g FROM faecher WHERE id = ?').get(fachId).g, null, 'ungültig wird ignoriert');

  await req(`/teacher/fach/${fachId}/gewichtung`, { halbjahr: HJ, muendlich: '70', fuer_alle: '1' });
  assert.equal(db().prepare('SELECT gewichtung_muendlich AS g FROM faecher WHERE id = ?').get(fach2Id).g, 70, 'auch Mathe');
  assert.equal(ladeNotenuebersicht(ladeFachMitUmfeld(fach2Id), HJ).ulPct, 70);

  // ohne Anmeldung kein Zugriff
  const anon = await fetch(`${base}/teacher/fach/${fachId}/gewichtung`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ muendlich: '10' }) });
  assert.notEqual(anon.status, 200);
  assert.equal(db().prepare('SELECT gewichtung_muendlich AS g FROM faecher WHERE id = ?').get(fachId).g, 70);
});

test('Kurs: Gewichtung einstellbar', async () => {
  const sj = db().prepare('SELECT id FROM schuljahre').get().id;
  await req('/teacher/kurse/neu', { schuljahr_id: String(sj), name: 'Robotik', notenschluessel: 'IHK' });
  const kurs = db().prepare('SELECT id FROM faecher WHERE ist_kurs = 1').get().id;
  const html = await (await req(`/teacher/fach/${kurs}?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(html, /id="gewichtung"/);
  assert.doesNotMatch(html, /name="fuer_alle"[^>]*> Auch in meinen anderen Fächern/);
  await req(`/teacher/fach/${kurs}/gewichtung`, { halbjahr: HJ, muendlich: '65' });
  assert.equal(ladeNotenuebersicht(ladeFachMitUmfeld(kurs), HJ).ulPct, 65);
});

test('Sichtbare Einteilung: Klausuren und Unterrichtsleistung gleich gestaltet, Datumstabelle bekommt den Rest', async () => {
  await req(`/teacher/fach/${fach2Id}/uls/neu`, { name: 'Referat', aufgaben: '1', halbjahr: HJ, gewichtung: '30' });
  await req(`/teacher/fach/${fach2Id}/klausuren/neu`, { name: 'K1', aufgaben: '1', halbjahr: HJ });
  const html = await (await req(`/teacher/fach/${fach2Id}?hj=${encodeURIComponent(HJ)}`)).text();
  const ul = html.slice(html.indexOf('Einteilung der Unterrichtsleistung'));
  assert.match(ul, /Datumstabelle(?: <small[^>]*>[^<]*<\/small>)?<\/td>\s*<td>70 %<\/td>\s*<td>49 %<\/td>/, '70 % im Bereich, 49 % der Gesamtnote bei 70 % UL');
  assert.match(ul, /Referat<\/td>\s*<td>30 %<\/td>\s*<td>21 %<\/td>/);
  assert.match(html, /Wie wird die Unterrichtsleistung gewichtet\?/);
  assert.match(html, /Datumstabelle <small>\(70%\)<\/small>/);
  const kl = html.slice(html.indexOf('Einteilung der schriftlichen Leistung'));
  assert.equal((html.match(/<details class="gewichtung-einteilung">/g) || []).length, 2, 'beide Einteilungen sind einklappbar (standardmäßig zu, unter der Tabelle)');
  assert.match(kl, /K1<\/td>\s*<td>100 %<\/td>\s*<td>30 %<\/td>/, 'eine Klausur = 100 % im Bereich, 30 % der Gesamtnote');
});
