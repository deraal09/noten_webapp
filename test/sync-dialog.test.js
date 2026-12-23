/**
 * Synchronisieren: Eintrag im Menü ☰ der Fachseite öffnet einen Dialog (Erklärung, Haken „automatisch“, Knopf); kein „Mehr“-Reiter mehr.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-sync-dialog-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-sync-dialog-bitte-lang-genug-12';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { HALBJAHRE } = await import('../src/grade-calc.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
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
const hole = () => getDb().prepare('SELECT auto_sync FROM fach_zuweisungen').get().auto_sync;
let fachId;

test('Menü ☰ enthält „An Klassenleitung übertragen“ mit Dialog; kein „⋮ Mehr“, kein Sync-Reiter', async () => {
  await req('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  getDb().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'admin'").run();
  await req('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get().id;
  await req('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '9B', notenschluessel: 'IHK' });
  const kid = getDb().prepare('SELECT id FROM klassen').get().id;
  await req(`/teacher/klassen/${kid}/klassenlehrer/eintragen`, {});
  await req(`/teacher/klassen/${kid}/faecher/neu`, { name: 'Deutsch' });
  fachId = getDb().prepare('SELECT id FROM faecher').get().id;
  const html = await (await req(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`)).text();
  const kopf = html.slice(html.indexOf('id="kopf-menue-fach"'), html.indexOf('</details>', html.indexOf('id="kopf-menue-fach"')));
  assert.match(kopf, /<button type="button" class="menue-eintrag" role="menuitem" data-dialog="sync-dialog"[^>]*>🔄 An Klassenleitung übertragen<\/button>/);
  assert.doesNotMatch(html, />⋮ Mehr</);
  assert.doesNotMatch(html, /id="panel-sync"|data-target="panel-sync"/);
  const dialog = html.slice(html.indexOf('<dialog id="sync-dialog"'), html.indexOf('</dialog>', html.indexOf('<dialog id="sync-dialog"')));
  assert.match(dialog, /zuletzt übertragenen Stand/);
  assert.match(dialog, /Noch nicht übertragen/);
  assert.match(dialog, /<input type="checkbox" name="auto" value="1" > Künftig bei jeder Änderung automatisch übertragen/);
  assert.match(dialog, new RegExp(`action="/teacher/fach/${fachId}/sync"`));
  assert.match(dialog, /name="auto_wahl" value="1"/);
  assert.match(dialog, /data-dialog-zu>Abbrechen/);
  const js = await (await fetch(`${base}/static/js/ui-menues.js`)).text();
  assert.match(js, /data-dialog/);
});

test('Dialog speichern: synchronisiert und setzt/entfernt den Haken „automatisch“ (Dialog ist auch der Weg zum Ausschalten)', async () => {
  assert.equal(hole(), 0);
  let r = await req(`/teacher/fach/${fachId}/sync`, { halbjahr: HJ, auto_wahl: '1', auto: '1' });
  assert.equal(r.status, 302);
  assert.equal(hole(), 1, 'automatisch an');
  assert.ok(getDb().prepare('SELECT 1 FROM fach_sync_meta WHERE fach_id = ?').get(fachId), 'zugleich einmal synchronisiert');
  const html = await (await req(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(html, /<input type="checkbox" name="auto" value="1" checked> Künftig bei jeder Änderung/);
  assert.match(html, /Zuletzt übertragen:/);
  // Haken entfernen und speichern: automatisch aus
  r = await req(`/teacher/fach/${fachId}/sync`, { halbjahr: HJ, auto_wahl: '1' });
  assert.equal(r.status, 302);
  assert.equal(hole(), 0, 'automatisch aus');
  // Alter Aufruf ohne Dialogfeld ändert den Haken nicht
  await req(`/teacher/fach/${fachId}/auto-sync`, { halbjahr: HJ, aktiv: '1' });
  await req(`/teacher/fach/${fachId}/sync`, { halbjahr: HJ });
  assert.equal(hole(), 1, 'ohne auto_wahl bleibt der Haken, wie er war');
  // ?sync=1 öffnet den Dialog gleich
  const mitSync = await (await req(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}&sync=1`)).text();
  assert.match(mitSync, /sync=1\(&\|\$\)/);
});

test.after(async () => { await fastify.close(); });
