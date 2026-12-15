/**
 * Halbjahresübersicht: Die Klassenleitung holt mit „Alle Fächer synchronisieren“ die Noten aller Fächer ein – ohne Zustimmung der Fachlehrkräfte.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-sync-alle-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-sync-alle-bitte-lang-genug-xxxxxxxx';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { HALBJAHRE } = await import('../src/grade-calc.js');
const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
test.after(() => fastify.close());
const HJ = HALBJAHRE[0];

function client() {
  const cookies = new Map();
  return async (url, body) => {
    const headers = {};
    if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
    const opts = { headers, redirect: 'manual' };
    if (body) { opts.method = 'POST'; headers['content-type'] = 'application/x-www-form-urlencoded'; opts.body = new URLSearchParams(body); }
    const r = await fetch(base + url, opts);
    for (const raw of r.headers.getSetCookie?.() ?? []) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
    return r;
  };
}
const admin = client(); const fremd = client();
const db = () => getDb();
let kid; let f1; let f2; let s1;

test('Aufbau: Klasse mit Klassenleitung, zwei Fächer von anderen Lehrkräften mit Klausurnoten, niemand hat synchronisiert', async () => {
  await admin('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  db().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'admin'").run();
  await admin('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = db().prepare('SELECT id FROM schuljahre').get().id;
  await admin('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '9B', notenschluessel: 'IHK' });
  kid = db().prepare('SELECT id FROM klassen').get().id;
  await admin(`/teacher/klassen/${kid}/klassenlehrer/eintragen`, {});
  s1 = db().prepare('INSERT INTO schueler (klasse_id, nachname, vorname) VALUES (?, ?, ?)').run(kid, 'Adler', 'Anna').lastInsertRowid;
  const lehrer = db().prepare("INSERT INTO users (username, display_name, password_hash, role, auth_source) VALUES ('fachlehrer', 'Fachlehrer', 'x', 'teacher', 'ldap')").run().lastInsertRowid;
  const fach = (name) => {
    const id = db().prepare('INSERT INTO faecher (klasse_id, name) VALUES (?, ?)').run(kid, name).lastInsertRowid;
    db().prepare('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(lehrer, id);
    db().prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(id, s1);
    const k = db().prepare("INSERT INTO klausuren (fach_id, halbjahr, name, max_punkte_pro_aufgabe, gewichtung) VALUES (?, ?, 'K1', '[10]', 100)").run(id, HJ).lastInsertRowid;
    db().prepare("INSERT INTO klausur_ergebnisse (klausur_id, schueler_id, punkte) VALUES (?, ?, '[8]')").run(k, s1);
    return id;
  };
  f1 = fach('Deutsch'); f2 = fach('Mathe');
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM fach_sync_stand').get().c, 0, 'noch nichts synchronisiert');
});

test('Die Halbjahresübersicht hat den Knopf; die Klassenleitung holt alle Fächer ohne Zustimmung ein', async () => {
  const html = await (await admin(`/teacher/klassen/${kid}/uebersicht?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(html, /<form method="post" action="\/teacher\/klassen\/\d+\/uebersicht\/sync"[^>]*>[\s\S]*?🔄 Alle Fächer synchronisieren/);
  const tab = await (await admin(`/klassenlehrer/klasse/${kid}?tab=halbjahr&hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(tab, /uebersicht\/sync[\s\S]*?name="zurueck" value="klassenleitung"/, 'auch im Reiter der Klassenleitungsseite');

  const r = await admin(`/teacher/klassen/${kid}/uebersicht/sync`, { hj: HJ });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), new RegExp(`/teacher/klassen/${kid}/uebersicht\\?hj=`));
  const stand = db().prepare('SELECT fach_id, note, synced_by_id FROM fach_sync_stand WHERE schueler_id = ?').all(s1);
  assert.deepEqual(stand.map((x) => x.fach_id).sort(), [f1, f2].sort(), 'beide Fächer synchronisiert');
  assert.ok(stand.every((x) => x.note !== null), 'Noten übernommen');
  const adminId = db().prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  assert.ok(stand.every((x) => x.synced_by_id === adminId), 'vermerkt, dass die Klassenleitung synchronisiert hat');
  const seite = await (await admin(`/teacher/klassen/${kid}/uebersicht?hj=${encodeURIComponent(HJ)}`)).text();
  assert.ok(!/noch nie synchronisiert/.test(seite), 'alle Spalten zeigen jetzt einen Zeitpunkt');
});

test('Konferenznoten bleiben erhalten, neue Noten werden beim erneuten Synchronisieren übernommen; Rückleitung zur Klassenleitungsseite', async () => {
  db().prepare('UPDATE fach_sync_stand SET konferenz_note = 1.0 WHERE fach_id = ? AND schueler_id = ?').run(f1, s1);
  db().prepare("UPDATE klausur_ergebnisse SET punkte = '[3]' WHERE schueler_id = ?").run(s1);
  const r = await admin(`/teacher/klassen/${kid}/uebersicht/sync`, { hj: HJ, zurueck: 'klassenleitung' });
  assert.match(r.headers.get('location'), new RegExp(`/klassenlehrer/klasse/${kid}\\?tab=halbjahr&hj=`));
  const zeile = db().prepare('SELECT note, konferenz_note FROM fach_sync_stand WHERE fach_id = ? AND schueler_id = ?').get(f1, s1);
  assert.equal(zeile.konferenz_note, 1, 'Konferenznote unangetastet');
  assert.ok(zeile.note > 4, `neue (schlechtere) Klausurnote übernommen: ${zeile.note}`);
});

test('Nur Klassenleitung/Admin: andere Lehrkräfte bekommen 403, es wird nichts synchronisiert', async () => {
  await admin('/admin/einladungen/neu', { display_name: 'Fremd', ttl_days: '14' });
  const inv = db().prepare('SELECT token FROM invitations ORDER BY id DESC').get();
  await fremd(`/einladung/${inv.token}`, { username: 'fremd', display_name: 'Fremd', password: 'passwortF1', password2: 'passwortF1' });
  db().prepare('DELETE FROM fach_sync_stand').run();
  const r = await fremd(`/teacher/klassen/${kid}/uebersicht/sync`, { hj: HJ });
  assert.equal(r.status, 403);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM fach_sync_stand').get().c, 0);
});
