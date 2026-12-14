/**
 * Notenübersicht: Haken "Gesamtnote auf ganze Note runden" -- nur die Anzeige; der genaue Wert steht in data-roh.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-runden-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-runden-bitte-lang-genug-xxxxxxxxxxxx';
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
let fachId;

test('Vorbereitung: Klasse, Fach, Person mit Klausur 25/30 (IHK 2,2)', async () => {
  await req('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  await req('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  await req('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11A', notenschluessel: 'IHK' });
  const k = getDb().prepare('SELECT id FROM klassen').get().id;
  await req(`/teacher/klassen/${k}/faecher/neu`, { name: 'Physik' });
  fachId = getDb().prepare('SELECT id FROM faecher').get().id;
  await req(`/teacher/klassen/${k}/schueler/neu`, { nachname: 'Adler', vorname: 'Anna' });
  const sid = getDb().prepare('SELECT id FROM schueler').get().id;
  await req(`/teacher/fach/${fachId}/klausuren/neu`, { name: 'K1', aufgaben: '3', halbjahr: HJ });
  const kid = getDb().prepare('SELECT id FROM klausuren').get().id;
  await req(`/teacher/klausuren/${kid}/gewichtung`, { gewichtung: '100', halbjahr: HJ });
  await req(`/teacher/klausuren/${kid}/maxpunkte`, { anzahl_aufgaben: '3', mp_0: '10', mp_1: '10', mp_2: '10', halbjahr: HJ });
  for (const [i, w] of [[0, 10], [1, 10], [2, 5]]) await req(`/teacher/klausuren/${kid}/punkte`, { schueler_id: String(sid), aufgabe_idx: String(i), wert: String(w) });
});

test('Notenübersicht hat den Haken; die Zelle trägt den genauen Wert, angezeigt wird er ungerundet', async () => {
  const html = await (await req(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(html, /<th>Gesamtnote\s*<label class="runden-schalter"[^>]*>\s*<input type="checkbox" id="gesamt-runden" data-key="fach-\d+"> ganze Note\s*<\/label>/);
  assert.match(html, /class="gesamt-cell" data-roh="2\.2">2,2<\/td>/);
  assert.match(html, /window\.gesamtRundenAnwenden = function/);
  assert.doesNotMatch(html, /id="gesamt-runden"[^>]* checked/, 'standardmäßig nicht gerundet');
});

test('Das Skript wendet die gemerkte Wahl erst nach dem Laden der Tabelle an (DOMContentLoaded)', async () => {
  const html = await (await req(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(html, /addEventListener\('DOMContentLoaded', anwenden\)/);
});

test('Auch Unterrichtsleistung und Klausur (schriftliche Note) haben den Haken in der Kopfzelle; Zellen tragen den genauen Wert', async () => {
  const html = await (await req(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(html, /<th>Unterrichtsleistung\s*<label class="runden-schalter"[^>]*>\s*<input type="checkbox" id="ul-runden"/);
  assert.match(html, /<th>Schriftliche Note\s*<label class="runden-schalter"[^>]*>\s*<input type="checkbox" id="schriftlich-runden"/);
  assert.match(html, /class="note-cell schriftliche-note"><span class="schriftlich-wert" data-roh="2\.2">2,2<\/span><\/td>/, 'eine Klausur: keine Teilnoten');
  assert.match(html, /class="note-cell muendliche-note" data-roh="">–<\/td>/, 'ohne Note kein Wert');
});

test('Teilnoten: bei zwei schriftlichen Noten stehen beide hinter der Gesamtnote, einschaltbar (Standard: an)', async () => {
  const db = getDb();
  const k = db.prepare('SELECT klasse_id FROM faecher WHERE id = ?').get(fachId).klasse_id;
  const sid = db.prepare('SELECT id FROM schueler WHERE klasse_id = ?').get(k).id;
  const url = `/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`;
  let html = await (await req(url)).text();
  assert.doesNotMatch(html, /id="teilnoten-schalter"/, 'mit nur einer Klausur kein Schalter');
  await req(`/teacher/fach/${fachId}/klausuren/neu`, { name: 'K2', aufgaben: '1', halbjahr: HJ });
  const kid2 = db.prepare("SELECT id FROM klausuren WHERE name = 'K2'").get().id;
  await req(`/teacher/klausuren/${kid2}/maxpunkte`, { anzahl_aufgaben: '1', mp_0: '10', halbjahr: HJ });
  await req(`/teacher/klausuren/${kid2}/punkte`, { schueler_id: String(sid), aufgabe_idx: '0', wert: '5' });
  html = await (await req(url)).text();
  assert.match(html, /<input type="checkbox" id="teilnoten-schalter" checked> Teilnoten/, 'Schalter, standardmäßig an');
  const zelle = html.match(/class="note-cell schriftliche-note">([\s\S]*?)<\/td>/)[1];
  assert.match(zelle, /<small class="teilnoten" title="K1: 2,2 · K2: [^"]+">\(2,2 · [\d,]+\)<\/small>/, zelle);
  assert.match(html, /localStorage\.getItem\('noten-teilnoten'\) !== '0'/, 'Standard an, Wahl wird im Browser gemerkt');
});
