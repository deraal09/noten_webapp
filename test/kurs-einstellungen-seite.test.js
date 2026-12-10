/**
 * Kurs-Einstellungen: „⚙ Einstellungen“ an einem Kurs öffnete auf iOS einen
 * Datei-Download „einstellungen“ (0 KB). Ursache: /teacher/faecher/:id/einstellungen
 * lieferte für Kurse eine leere 404-Antwort ohne Content-Type (der Hilfsladehandler
 * gab undefined zurück, bevor die Fehlerseite gesendet war). Jetzt: eigene
 * Kurs-Einstellungsseite, Weiterleitung von der alten Adresse, und Fehlerseiten
 * kommen immer als HTML.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-kurs-einst-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-kurs-einstellungen-lang-genug-12';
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
  for (const raw of r.headers.getSetCookie()) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
  return r;
}

test('Kurs: Einstellungsseite (HTML), alte Adresse leitet weiter, Fehlerseiten haben Content-Type', async () => {
  await req('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  getDb().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'admin'").run();
  await req('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  await req('/teacher/kurse/neu', { schuljahr_id: String(sj), name: 'Robotik-AG', notenschluessel: 'IHK' });
  const kurs = getDb().prepare('SELECT id FROM faecher WHERE ist_kurs = 1').get();
  assert.ok(kurs, 'Kurs angelegt');

  const liste = await (await req('/teacher/klassen')).text();
  assert.match(liste, new RegExp(`href="/teacher/kurse/${kurs.id}/einstellungen"[^>]*>⚙ Einstellungen`));

  const alt = await req(`/teacher/faecher/${kurs.id}/einstellungen`);
  assert.equal(alt.status, 302);
  assert.equal(alt.headers.get('location'), `/teacher/kurse/${kurs.id}/einstellungen`);

  const seite = await req(`/teacher/kurse/${kurs.id}/einstellungen`);
  assert.equal(seite.status, 200);
  assert.match(seite.headers.get('content-type'), /text\/html/);
  const html = await seite.text();
  assert.match(html, /Kurs einstellen/);
  assert.match(html, new RegExp(`/teacher/kurse/${kurs.id}/umbenennen`));

  for (const url of ['/teacher/faecher/9999/einstellungen', '/teacher/faecher/9999/lehrkraefte', '/teacher/kurse/9999/einstellungen']) {
    const r = await req(url);
    assert.equal(r.status, 404, url);
    assert.match(r.headers.get('content-type') || '', /text\/html/, `${url} liefert HTML statt leerer Antwort`);
    assert.ok((await r.text()).length > 50, `${url} nicht leer`);
  }
});
