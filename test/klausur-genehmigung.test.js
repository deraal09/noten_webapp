/**
 * Hinweis „Klausur muss genehmigt werden“: ab einem Drittel der Personen mit Punkten schlechter als 4 (static/js/klausur-genehmigung.js).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-genehmigung-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-genehmigung-bitte-lang-genug-12';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const fenster = {};
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'static/js/klausur-genehmigung.js'), 'utf8'), { window: fenster });
const { pruefe, liesNote } = fenster.klausurGenehmigung;
const erg = (noten, typ) => ({ ...pruefe(noten, typ) });

test('IHK: Note 5 oder 6 (gerundet, ab 4,5) zählt; bei einem Drittel oder mehr ist eine Genehmigung nötig', () => {
  const e = erg([1, 2, 3, 3, 4, 4, 5, 6, 2], 'IHK');
  assert.deepEqual([e.n, e.schlecht, e.genehmigung], [9, 2, false], '2 von 9: weniger als ein Drittel');
  assert.equal(erg([1, 2, 3, 5, 5, 6], 'IHK').genehmigung, true, '3 von 6');
  assert.equal(erg([1, 2, 3, 4, 5, 6], 'IHK').genehmigung, true, '2 von 6 = genau ein Drittel');
  assert.equal(erg([1, 2, 3, 4, 4, 5, 3, 2], 'IHK').genehmigung, false, '1 von 8');
  assert.equal(erg([4, 4, 4, 4], 'IHK').genehmigung, false, 'Note 4 ist nicht schlechter als 4');
  assert.equal(erg([4.4, 4.4, 4.4], 'IHK').genehmigung, false, '4,4 rundet auf 4');
  assert.equal(erg([4.5, 4.6, 3], 'IHK').schlecht, 2, '4,5 rundet auf 5');
});

test('BG: weniger als 4 Notenpunkte (0 bis 3) zählt', () => {
  assert.equal(erg([15, 12, 9, 3, 7, 8], 'BG').genehmigung, false, '1 von 6');
  assert.equal(erg([15, 12, 3, 2, 7, 8], 'BG').genehmigung, true, '2 von 6 = ein Drittel');
  assert.equal(erg([4, 4, 4], 'BG').genehmigung, false, '4 Punkte sind nicht schlechter als 4');
  assert.deepEqual(erg([0, 1, 2, 3], 'BG').schlecht, 4);
  assert.equal(erg([0, 5, 6, 7, 8, 9, 10, 11], 'BG').genehmigung, false, '1 von 8');
});

test('Nur Personen mit eingetragenen Punkten zählen; leere und ungültige Eingaben', () => {
  assert.deepEqual(erg([], 'IHK'), { n: 0, schlecht: 0, anteil: 0, genehmigung: false });
  assert.equal(erg([NaN, undefined, 5], 'IHK').n, 1);
  assert.equal(erg([5], 'IHK').genehmigung, true, 'eine einzige Person mit Note 5: 100 %');
  assert.equal(liesNote('5,0'), 5);
  assert.equal(liesNote('4,5 ▲ 1,0'), 4.5);
  assert.equal(liesNote('–'), null);
});

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { HALBJAHRE } = await import('../src/grade-calc.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
const HJ = HALBJAHRE[0];
const cookies = new Map();
async function req(url, opts = {}) {
  const headers = { ...opts.headers };
  if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(base + url, { ...opts, headers, redirect: 'manual' });
  for (const raw of r.headers.getSetCookie()) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
  return r;
}
const post = (url, body) => req(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });

test('Fachseite: Hinweisfeld je Klausur mit Schlüsselart (IHK/BG), anfangs verborgen; Skript eingebunden; Hilfe', async () => {
  await post('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  getDb().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'admin'").run();
  await post('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  const faecher = {};
  for (const [name, ns] of [['9B', 'IHK'], ['11B', 'BG']]) {
    await post('/teacher/klassen/neu', { schuljahr_id: String(sj), name, notenschluessel: ns });
    const kid = getDb().prepare('SELECT id FROM klassen WHERE name = ?').get(name).id;
    await post(`/teacher/klassen/${kid}/klassenlehrer/eintragen`, {});
    await post(`/teacher/klassen/${kid}/faecher/neu`, { name: 'Deutsch' });
    faecher[ns] = getDb().prepare('SELECT id FROM faecher WHERE klasse_id = ?').get(kid).id;
    await post(`/teacher/fach/${faecher[ns]}/klausuren/neu`, { name: 'K1', aufgaben: '2', halbjahr: HJ });
  }
  for (const ns of ['IHK', 'BG']) {
    const html = await (await req(`/teacher/fach/${faecher[ns]}?hj=${encodeURIComponent(HJ)}`)).text();
    assert.match(html, new RegExp(`<div class="klausur-genehmigung" data-genehmigung data-klausur="\\d+" data-ns="${ns}" role="status" aria-live="polite" hidden></div>`));
    assert.match(html, /\/static\/js\/klausur-genehmigung\.js\?v=/);
  }
  assert.equal((await req('/static/js/klausur-genehmigung.js')).status, 200);
  const hilfe = await (await fetch(`${base}/hilfe/klausuren`)).text();
  assert.match(hilfe, /Klausur muss genehmigt werden/);
});

test.after(async () => { await fastify.close(); });
