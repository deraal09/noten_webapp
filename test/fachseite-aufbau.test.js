/**
 * Fachseite: Die Eingabetabellen stehen oben, Gewichtung, Einteilung und Erklärungen zugeklappt darunter. Dazu eindeutige Namen
 * (Übersicht, Endnoten, Noten der Klasse, An Klassenleitung übertragen), die alten Wörter finden weiter hin, und überall „du“.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-fachseite-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-fachseite-aufbau-lang-genug-123';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { suche } = await import('../src/suche.js');
const { sucheHilfe } = await import('../src/hilfe.js');
const app = await buildApp({ logger: false });
test.after(async () => { await app.close(); fs.rmSync(tempDir, { recursive: true, force: true }); });
const db = getDb();
const cookies = new Map();
async function req(url, body) {
  const headers = { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
  const o = { method: body ? 'POST' : 'GET', url, headers };
  if (body) { headers['content-type'] = 'application/x-www-form-urlencoded'; o.payload = new URLSearchParams(body).toString(); }
  const r = await app.inject(o);
  for (const roh of [].concat(r.headers['set-cookie'] || [])) { const [k, ...v] = roh.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
  return r;
}
const id = (sql, ...w) => Number(db.prepare(sql).run(...w).lastInsertRowid);
const HJ = '1. Halbjahr';
let sj; let klasse; let fach; let person; let klausur; let ul;
const seite = async (f = fach) => (await req(`/teacher/fach/${f}?hj=${encodeURIComponent(HJ)}`)).body;
/** Prüft, dass die Textstellen in dieser Reihenfolge vorkommen. */
function reihenfolge(html, ...stellen) {
  let pos = -1;
  for (const s of stellen) { const p = html.indexOf(s, pos + 1); assert.ok(p > pos, `„${s}“ fehlt oder steht zu weit oben`); pos = p; }
}

test('Aufbau', async () => {
  await req('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  sj = id("INSERT INTO schuljahre (bezeichnung) VALUES ('2025/26')");
  klasse = id("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv) VALUES (?, '11A', 'IHK', '')", sj);
  fach = id("INSERT INTO faecher (klasse_id, name) VALUES (?, 'Mathe')", klasse);
  person = id("INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, 'Adler', 'Kim')", klasse);
  db.prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(fach, person);
  await req(`/teacher/fach/${fach}/unterricht/termine/neu`, { datum: '2025-09-10', halbjahr: HJ });
  await req(`/teacher/fach/${fach}/klausuren/neu`, { name: 'K1', halbjahr: HJ });
  await req(`/teacher/fach/${fach}/uls/neu`, { name: 'Referat', aufgaben: '1', gewichtung: '20', halbjahr: HJ });
  klausur = db.prepare('SELECT id FROM klausuren').get().id;
  ul = db.prepare('SELECT id FROM unterrichtsleistungen').get().id;
});

test('Eingabetabellen stehen vor Gewichtung, Einteilung und Erklärungen; diese sind zugeklappt', async () => {
  const html = await seite();
  reihenfolge(html, 'id="panel-endnoten"', 'id="endnoten-tabelle"', 'id="endnoten-import"', 'Was bewirkt eine eingetragene Endnote?', 'id="panel-klausuren"');
  reihenfolge(html, 'id="panel-klausuren"', `id="klausur-panel-${klausur}"`, 'class="tafel"', 'Einteilung der schriftlichen Leistung', 'id="klausur-gewichtung-hinweis"', 'id="panel-uls"');
  reihenfolge(html, 'id="panel-uls"', '+ Datum hinzufügen', 'id="datumstabelle"', 'id="abschnitte-hinweis"', 'id="datumstabelle-hinweis"', `id="ul-panel-${ul}"`, 'Einteilung der Unterrichtsleistung', 'id="ul-gewichtung-hinweis"');
  for (const box of ['klausur-gewichtung-hinweis', 'ul-gewichtung-hinweis', 'abschnitte-hinweis', 'datumstabelle-hinweis']) assert.match(html, new RegExp(`id="${box}">`), `${box} ist zu`);
  assert.doesNotMatch(html, /class="gewichtung-einteilung" open/);
});

test('Zusatzleistung: Einstellungen offen, bis Punkte eingetragen sind – wie bei der Klausur', async () => {
  const panel = async () => { const h = await seite(); return h.slice(h.indexOf(`id="ul-panel-${ul}"`), h.indexOf('id="ul-panel-anlegen"')); };
  assert.match(await panel(), /<details class="klausur-einstellungen" open>\s*<summary>⚙ Zusatzleistung einstellen/);
  db.prepare("INSERT INTO ul_ergebnisse (ul_id, schueler_id, punkte) VALUES (?, ?, '[0]')").run(ul, person);
  assert.match(await panel(), /<details class="klausur-einstellungen">\s*<summary>⚙ Zusatzleistung einstellen/, 'auch 0 Punkte zählen als eingetragen');
});

test('Kurs umbenennen steckt im Menü ☰', async () => {
  const huelle = id("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv, ist_kurs_huelle) VALUES (?, '__k', 'IHK', '', 1)", sj);
  const html = await seite(id("INSERT INTO faecher (klasse_id, name, ist_kurs) VALUES (?, 'AG', 1)", huelle));
  assert.match(html, /data-zeige="kurs-umbenennen">✏️ Kurs umbenennen</);
  assert.match(html, /<details class="umbenennen" id="kurs-umbenennen" data-menue-abschnitt hidden>/);
  assert.doesNotMatch(await seite(), /kurs-umbenennen/, 'nicht bei normalen Fächern');
});

test('Namen: Klassenleitung sieht „Noten der Klasse“ und „Endnoten“, die alten Bezeichnungen sind weg', async () => {
  const fachHtml = await seite();
  const leitung = (await req(`/klassenlehrer/klasse/${klasse}?tab=halbjahr`)).body;
  const uebersicht = (await req(`/teacher/klassen/${klasse}/uebersicht`)).body;
  assert.match(leitung, /data-target="panel-halbjahr">Noten der Klasse</);
  assert.match(leitung, /data-target="panel-endnoten">Endnoten</);
  assert.match(uebersicht, /<h1>Noten der Klasse 11A/);
  for (const html of [leitung, uebersicht]) { assert.match(html, /🔄 Noten aller Fächer holen/); assert.match(html, /noch nicht übertragen/); }
  for (const html of [fachHtml, leitung, uebersicht]) assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ''), /Notenübersicht|Halbjahresübersicht|Endnoteneingabe|[Ss]ynchronisier/);
});

test('Suche und Hilfe: alte Wörter führen weiter ans Ziel', () => {
  const ctx = { user: { id: 1, role: 'teacher', isAdmin: false, auth_source: 'ldap' }, funktionen: {} };
  const treffer = (q) => JSON.stringify(suche(q, ctx));
  assert.match(treffer('synchronisieren'), /An Klassenleitung übertragen/);
  assert.match(treffer('Halbjahresübersicht'), /Klassenleitung/);
  assert.match(treffer('Notenübersicht'), /Noteneingabe/);
  assert.equal(sucheHilfe('synchronisieren')[0].slug, 'sync');
  assert.equal(sucheHilfe('An Klassenleitung übertragen')[0].slug, 'sync');
  assert.equal(sucheHilfe('Halbjahresübersicht')[0].slug, 'halbjahresuebersicht');
  assert.equal(sucheHilfe('Noten der Klasse')[0].slug, 'halbjahresuebersicht');
  assert.ok(sucheHilfe('Direkte Endnoteneingabe').some((t) => ['noteneingabe-ueberblick', 'verrechnung-endnoten'].includes(t.slug)));
});

test('Anrede: in allen Seiten und Hilfetexten „du“ (ausgenommen der Datenschutztext, er richtet sich auch an Außenstehende)', () => {
  const dateien = fs.readdirSync(new URL('../views', import.meta.url), { recursive: true }).filter((f) => f.endsWith('.ejs') && !f.startsWith('rechtliches')).map((f) => `../views/${f}`);
  for (const f of [...dateien, '../src/hilfe.js', '../src/suche.js', '../src/funktionen.js', '../src/erste-schritte.js', '../src/routes/teacher.js', '../src/routes/klassenlehrer.js']) {
    // „Sie“/„Ihr…“ mitten im Satz ist die Anrede; am Satzanfang meint es eine Sache oder Person
    const m = /[a-zäöüß,;–] (Sie|Ihnen|Ihre?[nmrs]?)\b.{0,40}/.exec(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
    assert.equal(m, null, `${f}: ${m?.[0]}`);
  }
});
