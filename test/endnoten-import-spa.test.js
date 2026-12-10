/**
 * Excel/CSV-Import für die Direkte Endnoteneingabe von SPA-Fächern (Spalten der Eingabemaske, Punkte 0-15).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-endimport-spa-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-endimport-spa-bitte-lang-genug-1';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { spaSpalten } = await import('../src/endnoten-import.js');
const { spaSchemaFuerFach } = await import('../src/spa-noten-service.js');

const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
const cookies = new Map();
async function req(url, opts = {}) {
  const headers = { ...opts.headers };
  if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(base + url, { ...opts, headers, redirect: 'manual' });
  for (const raw of r.headers.getSetCookie()) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
  return r;
}
const post = (url, body) => req(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
let klasseId; let lf1; let lf2; let ids;

test('Vorbereitung: SPA-Klasse mit Personen', async () => {
  await post('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  await post('/admin/schuljahre/neu', { bezeichnung: '2026/27' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  await post('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '13SPA1', notenschluessel: 'SPA', spa_bildungsgang: 'SPA_PIA', offen_fuer_beitritt: '1' });
  klasseId = getDb().prepare("SELECT id FROM klassen WHERE name = '13SPA1'").get().id;
  lf1 = getDb().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF1'").get(klasseId).id;
  lf2 = getDb().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF2'").get(klasseId).id;
  for (const [n, v] of [['Musterfrau', 'Maxi'], ['Beispiel', 'Ben']]) await post(`/teacher/klassen/${klasseId}/schueler/neu`, { nachname: n, vorname: v });
  ids = Object.fromEntries(getDb().prepare('SELECT id, nachname FROM schueler').all().map((r) => [r.nachname, r.id]));
});

const imp = (fach, aktion, text, hj = '1') => post(`/teacher/fach/${fach}/spa/endnoten/import`, { halbjahr: hj, aktion, text });

test('Direktwert-Fach (LF1): Spalte „Punkte“, Vorschau und Übernehmen', async () => {
  const tabelle = 'Nachname;Vorname;Punkte\nMusterfrau;Maxi;12,5\nBeispiel;Ben;16\nUnbekannt;Uwe;3';
  let d = await (await imp(lf1, 'vorschau', tabelle)).json();
  assert.equal(d.ok, true);
  assert.deepEqual(d.zaehler, { neu: 1, gleich: 0, fehler: 1 });
  assert.equal(d.eintraege.find((e) => e.person.startsWith('Musterfrau')).neu, '12,5');
  assert.match(d.eintraege.find((e) => e.person.startsWith('Beispiel')).grund, /kein gültiger Punktwert/);
  assert.ok(d.probleme.some((p) => /Unbekannt, Uwe/.test(p)));
  assert.equal(getDb().prepare('SELECT COUNT(*) AS c FROM spa_eingaben').get().c, 0, 'Vorschau speichert nichts');
  const r = await (await imp(lf1, 'uebernehmen', tabelle)).json();
  assert.equal(r.gespeichert, 1);
  assert.equal(getDb().prepare('SELECT direktwert FROM spa_eingaben WHERE fach_id = ? AND schueler_id = ? AND halbjahr = 1').get(lf1, ids.Musterfrau).direktwert, 12.5);
  // berechnet wie bei der Eingabe per Feld
  const daten = await (await req(`/teacher/fach/${lf1}/spa/daten?hj=1`)).json();
  assert.equal(daten.schueler.find((s) => s.schueler_id === ids.Musterfrau).endpunkte, 12.5);
  d = await (await imp(lf1, 'vorschau', tabelle)).json();
  assert.equal(d.zaehler.gleich, 1, 'zweiter Durchlauf: unverändert');
});

test('Komponenten-Fach (LF2): eine Spalte je Komponente, leere Zellen ändern nichts', async () => {
  const { schema } = spaSchemaFuerFach(getDb(), lf2);
  const schemaHj = schema.find((s) => s.halbjahr === 1);
  const spalten = spaSpalten(schemaHj);
  assert.ok(spalten.length >= 1);
  const kopf = ['Nachname', 'Vorname', ...spalten.map((s) => s.name)].join('\t');
  const werte = spalten.map((s, i) => (s.art === 'na' ? 'nein' : (i === 0 ? '11' : ''))).join('\t');
  const r = await (await imp(lf2, 'uebernehmen', `${kopf}\nMusterfrau\tMaxi\t${werte}`)).json();
  assert.equal(r.ok, true);
  assert.ok(r.gespeichert >= 1);
  const erste = spalten[0];
  const gespeichert = erste.feld.startsWith('komponente:')
    ? getDb().prepare('SELECT punkte FROM spa_komponenten_noten WHERE fach_id = ? AND schueler_id = ? AND halbjahr = 1 AND komponente_schluessel = ?').get(lf2, ids.Musterfrau, erste.feld.slice(11))?.punkte
    : getDb().prepare('SELECT direktwert FROM spa_eingaben WHERE fach_id = ? AND schueler_id = ? AND halbjahr = 1').get(lf2, ids.Musterfrau)?.direktwert;
  assert.equal(gespeichert, 11);
});

test('Regeln: gesperrte Personen, unbekannte Spalten, Fehlerfälle, Rechte', async () => {
  const { sperren } = await import('../src/noten-sperre.js');
  sperren(klasseId, [ids.Beispiel], '1', 1);
  let d = await (await imp(lf1, 'vorschau', 'Nachname;Vorname;Punkte\nBeispiel;Ben;9')).json();
  assert.equal(d.eintraege[0].status, 'fehler');
  assert.match(d.eintraege[0].grund, /gesperrt/);
  d = await (await imp(lf1, 'vorschau', 'Nachname;Vorname;Punkte;Bemerkung\nMusterfrau;Maxi;10')).json();
  assert.ok(d.probleme.some((p) => /Spalte „Bemerkung“/.test(p)));
  assert.equal((await imp(lf1, 'vorschau', 'Nachname;Vorname;Latein\nMusterfrau;Maxi;10')).status, 400);
  assert.equal((await imp(lf1, 'vorschau', '')).status, 400);
  assert.equal((await imp(lf1, 'vorschau', 'Nachname;Vorname;Punkte\nMusterfrau;Maxi;10', '9')).status, 400, 'Halbjahr ohne Schema');
  assert.equal((await imp(99999, 'vorschau', 'a')).status, 404);
  const anonym = await fetch(`${base}/teacher/fach/${lf1}/spa/endnoten/import`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ aktion: 'vorschau', text: 'a', halbjahr: '1' }) });
  assert.notEqual(anonym.status, 200);
});

test('Oberfläche: Einlese-Bereich auf der SPA-Endnotenseite mit den Spalten der Tabelle', async () => {
  const html = await (await req(`/teacher/fach/${lf1}?ansicht=endnoten&hj=1`)).text();
  assert.match(html, /id="endnoten-import"/);
  assert.match(html, new RegExp(`/teacher/fach/${lf1}/spa/endnoten/import`));
  assert.match(html, /die Spalten der Tabelle unten \(<strong>Punkte<\/strong>/);
  assert.doesNotMatch(html, /&amp;#10;/, 'Platzhalter ohne maskierte Zeilenumbrüche');
});

test('SPA: Pfeiltasten/Enter-Navigation, Synchronisation und Sprung zur Klassen-Verwaltung', async () => {
  const html = await (await req(`/teacher/fach/${lf1}?ansicht=endnoten&hj=1`)).text();
  assert.match(html, /Tastaturnavigation in den Tabellen|Tastaturnavigation wie in einer Tabellenkalkulation/);
  assert.match(html, /taste === 'ArrowUp'/);
  assert.match(html, /taste !== 'Enter'/);
  assert.match(html, /tab=sync">🔄 Mit Klassenleitung synchronisieren/, 'Link zur Synchronisation in der Endnotentabelle');
  const fach = await (await req(`/teacher/fach/${lf1}?hj=1`)).text();
  assert.match(fach, /data-target="panel-sync"/, 'Synchronisation auch bei SPA-Fächern');
  assert.match(fach, /id="panel-sync"/);
  const r = await post(`/teacher/fach/${lf1}/sync`, { halbjahr: '1. Halbjahr' });
  assert.equal(r.status, 302);
  assert.ok(getDb().prepare('SELECT 1 FROM fach_sync_meta WHERE fach_id = ?').get(lf1), 'Sync gespeichert');
  // Klassenleitung: Knopf direkt zur Klassen-Verwaltung dieser Klasse
  const leitung = await (await req(`/klassenlehrer/klasse/${klasseId}`)).text();
  assert.match(leitung, new RegExp(`<a class="btn" href="/teacher/klassen/${klasseId}"[^>]*>🏫 Klassen-Verwaltung dieser Klasse</a>`));
});

test.after(async () => { await fastify.close(); });
