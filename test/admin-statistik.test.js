/**
 * Admin-Dashboard: Die Kennzahl „Schüler/innen“ zählt nur Personen, die in mindestens ein Fach eingetragen sind.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-admin-statistik-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-admin-statistik-bitte-lang-genug-xx';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
test.after(() => fastify.close());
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
const kennzahl = async (beschriftung) => {
  const html = await (await req('/admin')).text();
  const m = html.match(new RegExp(`<div class="kpi-val">(\\d+)</div><div class="kpi-lbl">${beschriftung}</div>`));
  assert.ok(m, `Kennzahl ${beschriftung} gefunden`);
  return Number(m[1]);
};

test('Nur Personen mit mindestens einem Fach zählen; mehrere Fächer zählen nicht mehrfach', async () => {
  await req('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  const db = getDb();
  db.prepare("INSERT INTO schuljahre (bezeichnung) VALUES ('2025/26')").run();
  const sj = db.prepare('SELECT id FROM schuljahre').get().id;
  const klasse = db.prepare("INSERT INTO klassen (schuljahr_id, name, notenschluessel, notenschluessel_csv) VALUES (?, 'BG25', 'BG', '')").run(sj).lastInsertRowid;
  const person = (n) => db.prepare("INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, 'X')").run(klasse, n).lastInsertRowid;
  const fach = (n) => db.prepare('INSERT INTO faecher (klasse_id, name) VALUES (?, ?)').run(klasse, n).lastInsertRowid;
  const a = person('Mitfach'); const b = person('Zweifach'); person('Ohnefach');
  assert.equal(await kennzahl('Schüler/innen'), 0, 'noch niemand in einem Fach');
  const mathe = fach('Mathe'); const deutsch = fach('Deutsch');
  const teil = (f, s) => db.prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(f, s);
  teil(mathe, a); teil(mathe, b); teil(deutsch, b);
  assert.equal(await kennzahl('Schüler/innen'), 2, 'Zweifach zählt nur einmal, Ohnefach gar nicht');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schueler').get().c, 3, 'in der Datenbank sind es drei');
});
