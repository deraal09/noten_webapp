/**
 * "Neue Klasse anlegen" auf "Klassen-Verwaltung": ohne im System bereits
 * verwendete Klassennamen gibt es nur das Register "Neue Klasse anlegen"
 * (kein Select ohne Auswahlmöglichkeiten) -- siehe klassen-liste-reiter.test.js
 * für den Fall mit bereits bekannten Namen.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-klassen-anlegen-leer-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-klassen-anlegen-leer-bitte-lang-genug';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');

const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });

function client() {
  const cookies = new Map();
  function setCookie(setCookieHeader) {
    if (!setCookieHeader) return;
    const arr = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    for (const raw of arr) {
      const [pair] = raw.split(';');
      const [k, ...v] = pair.split('=');
      cookies.set(k.trim(), v.join('=').trim());
    }
  }
  return async function req(url, opts = {}) {
    const headers = { ...opts.headers };
    if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(base + url, { ...opts, headers, redirect: 'manual' });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : r.headers.get('set-cookie');
    if (sc) setCookie(sc);
    return r;
  };
}

async function form(req, url, body) {
  return req(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
}

const admin = client();

test('Ohne vorhandene Klassen entfällt die Suche; der Assistent beginnt direkt mit dem Kürzel', async () => {
  await form(admin, '/setup', {
    username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123',
  });
  await form(admin, '/admin/schuljahre/neu', { bezeichnung: '2025/26' });

  const html = await (await admin('/teacher/klassen')).text();
  const anlegenBlock = html.slice(html.indexOf('id="panel-klasse-anlegen"'), html.indexOf('<h2>Vorhandene Klassen</h2>'));

  assert.doesNotMatch(anlegenBlock, /Vorhandene Klasse wählen/, 'keine Reiter mehr');
  assert.match(anlegenBlock, /data-klassen="\[\]"/, 'keine vorhandenen Klassen: die Suche wird übersprungen');
  assert.match(anlegenBlock, /data-klassen-assistent/);
  assert.match(anlegenBlock, /<input type="hidden" name="name"/);
  // Assistent: sechs erklärte Schritte in der gewünschten Reihenfolge, SPA-Hinweis auf regulär/PiA, Zusammenfassung mit „Klasse anlegen“
  const titel = [...anlegenBlock.matchAll(/<h3><span class="assistent-nr"><\/span> ([^<]+)<\/h3>/g)].map((m) => m[1]);
  assert.deepEqual(titel, ['Gibt es die Klasse schon?', 'Bildungsgang / Beruf (Kürzel)', 'Einschulungsjahr', 'Klasseneinteilung (optional)', 'Notenschlüssel', 'Anzahl der Schuljahre', 'Alles noch einmal prüfen']);
  assert.match(anlegenBlock, /Diese Klasse gibt es noch nicht\./, 'Rückfrage vor dem Anlegen');
  assert.match(anlegenBlock, /data-anlegen hidden disabled/, 'Anlegen erst nach der Bestätigung');
  assert.match(anlegenBlock, /regulär oder PiA\?/);
  assert.match(anlegenBlock, /\+ Klasse anlegen/);
  for (const ns of ['IHK', 'BG', 'SPA']) assert.match(anlegenBlock, new RegExp(`name="notenschluessel" value="${ns}"`), `${ns} immer wählbar`);
});

test.after(async () => {
  await fastify.close();
});
