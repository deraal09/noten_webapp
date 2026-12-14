/**
 * 1) Eintragen in Fächer ohne Lehrkraft (nur Lehrkräfte mit LDAP-Zugang, keine externen).
 * 2) Anfrage, sich zu einem Fach mit Lehrkräften zu setzen: Bestätigung durch eine eingetragene Lehrkraft oder die Klassenleitung,
 *    Benachrichtigung auf der Startseite beider, bis eine(r) entschieden hat.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-fach-anfragen-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-fach-anfragen-bitte-lang-genug-1';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');

const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });

function client() {
  const cookies = new Map();
  return async function req(url, body) {
    const headers = {};
    if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
    const opts = { headers, redirect: 'manual' };
    if (body) { opts.method = 'POST'; headers['content-type'] = 'application/x-www-form-urlencoded'; opts.body = new URLSearchParams(body); }
    const r = await fetch(base + url, opts);
    for (const raw of r.headers.getSetCookie?.() ?? []) { const [k, ...v] = raw.split(';')[0].split('='); cookies.set(k.trim(), v.join('=').trim()); }
    return r;
  };
}
const db = () => getDb();
const admin = client();
const nutzer = {}; // name -> { c, id }
let sj; let offen; let zu; let deutsch; let mathe;

async function neueLehrkraft(name, ldap = true) {
  await admin('/admin/einladungen/neu', { display_name: name, ttl_days: '14' });
  const token = db().prepare('SELECT token FROM invitations ORDER BY id DESC').get().token;
  const c = client();
  await c(`/einladung/${token}`, { username: name, display_name: name, password: 'passwort123', password2: 'passwort123' });
  if (ldap) db().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = ?").run(name);
  nutzer[name] = { c, id: db().prepare('SELECT id FROM users WHERE username = ?').get(name).id };
}
const start = async (name) => (await nutzer[name].c('/start')).text();
const zuw = (fach, name) => db().prepare('SELECT * FROM fach_zuweisungen WHERE fach_id = ? AND user_id = ?').get(fach, nutzer[name].id);

test('Vorbereitung: Lehrkräfte Anna (legt Klassen an), Ben, Cora, Dora (alle LDAP), Extern (eingeladen), Klassenleitung Karl', async () => {
  await admin('/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  await admin('/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  sj = db().prepare('SELECT id FROM schuljahre').get().id;
  for (const n of ['anna', 'ben', 'cora', 'dora', 'karl']) await neueLehrkraft(n);
  await neueLehrkraft('extern', false);
  const a = nutzer.anna.c;
  await a('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11A', notenschluessel: 'IHK', offen_fuer_beitritt: '1' });
  await a('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11Z', notenschluessel: 'IHK' });
  offen = db().prepare("SELECT id FROM klassen WHERE name = '11A'").get().id;
  zu = db().prepare("SELECT id FROM klassen WHERE name = '11Z'").get().id;
  assert.equal(db().prepare('SELECT offen_fuer_beitritt FROM klassen WHERE id = ?').get(zu).offen_fuer_beitritt, 0);
  // Anna ist in beiden Klassen mit Deutsch eingetragen; Mathe/Englisch bleiben ohne Lehrkraft
  await a(`/teacher/klassen/${offen}/faecher/neu`, { name: 'Deutsch', lehrkraft_wahl: '1', mich_eintragen: '1' });
  await a(`/teacher/klassen/${offen}/faecher/neu`, { name: 'Mathe', lehrkraft_wahl: '1' });
  await a(`/teacher/klassen/${zu}/faecher/neu`, { name: 'Deutsch', lehrkraft_wahl: '1', mich_eintragen: '1' });
  await a(`/teacher/klassen/${zu}/faecher/neu`, { name: 'Englisch', lehrkraft_wahl: '1' });
  deutsch = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND name = 'Deutsch'").get(offen).id;
  mathe = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND name = 'Mathe'").get(offen).id;
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM fach_zuweisungen WHERE fach_id = ?').get(mathe).c, 0);
  // Karl ist Klassenleitung der offenen Klasse
  db().prepare('INSERT INTO klassenleitung (user_id, klasse_id) VALUES (?, ?)').run(nutzer.karl.id, offen);
});

test('Fach ohne Lehrkraft: jede Lehrkraft mit LDAP-Zugang kann sich eintragen (über „Klasse anlegen“ mit gleichem Namen → Fächer ohne Lehrkraft), Externe nicht', async () => {
  // Ben legt „11A“ an: die Klasse gibt es, sie ist offen -> Beitrittsseite mit dem freien Fach
  let r = await nutzer.ben.c('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11A', notenschluessel: 'IHK' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/teacher/klassen/${offen}/verknuepfen`);
  const seite = await (await nutzer.ben.c(`/teacher/klassen/${offen}/verknuepfen`)).text();
  assert.match(seite, /Fächer ohne Lehrkraft/);
  assert.match(seite, /Mathe übernehmen/);
  assert.doesNotMatch(seite, /Deutsch übernehmen/, 'Fach mit Lehrkraft lässt sich nicht einfach übernehmen');
  r = await nutzer.ben.c(`/teacher/klassen/${offen}/verknuepfen`, { fach: 'Mathe' });
  assert.equal(r.headers.get('location'), `/teacher/klassen/${offen}`);
  assert.ok(zuw(mathe, 'ben'), 'Ben ist in Mathe eingetragen');
  // Ein bestehendes Fach MIT Lehrkraft lässt sich so nicht übernehmen
  await nutzer.cora.c(`/teacher/klassen/${offen}/verknuepfen`, { fach: 'Deutsch' });
  assert.equal(zuw(deutsch, 'cora'), undefined);
  // Externe: keine Selbstbedienung
  assert.equal((await nutzer.extern.c(`/teacher/klassen/${offen}/verknuepfen`)).status, 403);
  assert.equal((await nutzer.extern.c(`/teacher/klassen/${offen}/verknuepfen`, { fach: 'Englisch' })).status, 403);
  assert.equal((await nutzer.extern.c(`/teacher/faecher/${mathe}/selbst-eintragen`, {})).status, 403, 'ohne Klassenzugriff erst recht nicht');
  // Auch eine nie „freigegebene“ Klasse wird einfach übernommen: freie Fächer lassen sich direkt eintragen, ohne Rückfrage
  await nutzer.dora.c('/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11Z', notenschluessel: 'IHK' });
  const zuSeite = await (await nutzer.dora.c(`/teacher/klassen/${zu}/verknuepfen`)).text();
  assert.doesNotMatch(zuSeite, /nicht für automatischen Beitritt freigegeben/);
  assert.match(zuSeite, /übernehmen/);
  const englisch = db().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND name = 'Englisch'").get(zu).id;
  await nutzer.dora.c(`/teacher/klassen/${zu}/verknuepfen`, { fach: 'Englisch' });
  assert.ok(zuw(englisch, 'dora'), 'Dora übernimmt das freie Fach in der bisher „geschlossenen“ Klasse ohne Rückfrage');
});

test('Anfrage für ein Fach mit Lehrkraft: Knopf, Benachrichtigung bei Lehrkraft und Klassenleitung, Antwort an die Anfragende', async () => {
  // Cora (nicht in der Klasse) sieht auf der Beitrittsseite „Mitarbeit anfragen“; Ben (in der Klasse) auf der Klassenseite bei Deutsch
  const seite = await (await nutzer.cora.c(`/teacher/klassen/${offen}/verknuepfen`)).text();
  assert.match(seite, /Mitarbeit anfragen/);
  const klassenseite = await (await nutzer.ben.c(`/teacher/klassen/${offen}`)).text();
  assert.match(klassenseite, new RegExp(`/teacher/faecher/${deutsch}/anfrage`));
  assert.doesNotMatch(klassenseite, new RegExp(`/teacher/faecher/${mathe}/anfrage`), 'Mathe: Ben ist selbst eingetragen');

  let r = await nutzer.cora.c(`/teacher/faecher/${deutsch}/anfrage`, {});
  assert.equal(r.status, 302);
  const a = db().prepare('SELECT * FROM fach_anfragen').get();
  assert.deepEqual([a.fach_id, a.user_id, a.status], [deutsch, nutzer.cora.id, 'offen']);
  // doppelt: keine zweite Anfrage
  await nutzer.cora.c(`/teacher/faecher/${deutsch}/anfrage`, {});
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM fach_anfragen').get().c, 1);

  // Benachrichtigung: Anna (Lehrkraft im Fach) und Karl (Klassenleitung), nicht Ben/Dora/Cora
  for (const n of ['anna', 'karl']) {
    const html = await start(n);
    assert.match(html, /🔔 Benachrichtigungen/, n);
    assert.match(html, /<strong>cora<\/strong> möchte sich für das Fach <strong>Deutsch<\/strong> \(11A, 2025\/26\)/, n);
    assert.match(html, new RegExp(`/teacher/fach-anfragen/${a.id}/bestaetigen`));
    assert.match(html, new RegExp(`/teacher/fach-anfragen/${a.id}/ablehnen`));
  }
  for (const n of ['ben', 'dora']) assert.doesNotMatch(await start(n), /möchte sich für das Fach/, n);
  const coraStart = await start('cora');
  assert.match(coraStart, /⏳ Deine Anfrage für <strong>Deutsch<\/strong> \(11A\) wartet auf Bestätigung/);
  assert.doesNotMatch(coraStart, /anfrage-zu-entscheiden/);

  // Ben darf nicht entscheiden
  assert.equal((await nutzer.ben.c(`/teacher/fach-anfragen/${a.id}/bestaetigen`, {})).status, 403);
  assert.equal(db().prepare('SELECT status FROM fach_anfragen WHERE id = ?').get(a.id).status, 'offen');

  // Karl (Klassenleitung) bestätigt -> Cora ist eingetragen, bei Anna verschwindet die Benachrichtigung
  r = await nutzer.karl.c(`/teacher/fach-anfragen/${a.id}/bestaetigen`, {});
  assert.equal(r.status, 302);
  assert.ok(zuw(deutsch, 'cora'), 'Cora ist jetzt im Fach eingetragen');
  assert.equal(zuw(deutsch, 'cora').halbjahre, null, 'alle Halbjahre');
  const row = db().prepare('SELECT * FROM fach_anfragen WHERE id = ?').get(a.id);
  assert.deepEqual([row.status, row.entschieden_von_id], ['bestaetigt', nutzer.karl.id]);
  for (const n of ['anna', 'karl']) assert.doesNotMatch(await start(n), /möchte sich für das Fach/, `${n}: erledigt`);
  // zweite Entscheidung: schon beantwortet, nichts ändert sich
  await nutzer.anna.c(`/teacher/fach-anfragen/${a.id}/ablehnen`, {});
  assert.equal(db().prepare('SELECT status FROM fach_anfragen WHERE id = ?').get(a.id).status, 'bestaetigt');
  // Cora sieht die Antwort, bis sie sie wegklickt
  assert.match(await start('cora'), /✔ Du bist jetzt für <strong>Deutsch<\/strong> \(11A\) eingetragen/);
  await nutzer.cora.c(`/teacher/fach-anfragen/${a.id}/schliessen`, {});
  assert.doesNotMatch(await start('cora'), /Benachrichtigungen/);
  // Cora kann sich nicht noch einmal anfragen
  await nutzer.cora.c(`/teacher/faecher/${deutsch}/anfrage`, {});
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM fach_anfragen').get().c, 1);
});

test('Ablehnen durch die eingetragene Lehrkraft; Zurückziehen; keine Anfrage für Fächer ohne Lehrkraft und für Externe', async () => {
  await nutzer.dora.c(`/teacher/klassen/neu`, { schuljahr_id: String(sj), name: '11A', notenschluessel: 'IHK' });
  await nutzer.dora.c(`/teacher/faecher/${deutsch}/anfrage`, {});
  const a = db().prepare("SELECT * FROM fach_anfragen WHERE user_id = ? AND status = 'offen'").get(nutzer.dora.id);
  assert.ok(a);
  // Anna (Lehrkraft) lehnt ab -> Karl sieht nichts mehr, Dora sieht die Ablehnung, kein Eintrag
  await nutzer.anna.c(`/teacher/fach-anfragen/${a.id}/ablehnen`, {});
  assert.equal(db().prepare('SELECT status FROM fach_anfragen WHERE id = ?').get(a.id).status, 'abgelehnt');
  assert.equal(zuw(deutsch, 'dora'), undefined);
  assert.doesNotMatch(await start('karl'), /möchte sich für das Fach/);
  assert.match(await start('dora'), /✖ Deine Anfrage für <strong>Deutsch<\/strong> \(11A\) wurde abgelehnt/);
  // Dora fragt erneut an und zieht zurück
  await nutzer.dora.c(`/teacher/faecher/${deutsch}/anfrage`, {});
  const b = db().prepare("SELECT * FROM fach_anfragen WHERE user_id = ? AND status = 'offen'").get(nutzer.dora.id);
  assert.ok(b);
  await nutzer.dora.c(`/teacher/fach-anfragen/${b.id}/schliessen`, {});
  assert.equal(db().prepare('SELECT 1 FROM fach_anfragen WHERE id = ?').get(b.id), undefined);
  assert.equal((await nutzer.ben.c(`/teacher/fach-anfragen/${b.id}/schliessen`, {})).status, 302, 'fremde/gelöschte Anfragen: nichts passiert');
  // freies Fach: keine Anfrage, sondern direkt eintragen
  const vorher = db().prepare('SELECT COUNT(*) AS c FROM fach_anfragen').get().c;
  const frei = db().prepare("INSERT INTO faecher (klasse_id, name) VALUES (?, 'Sport')").run(offen).lastInsertRowid;
  await nutzer.cora.c(`/teacher/faecher/${frei}/anfrage`, {});
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM fach_anfragen').get().c, vorher);
  // Externe dürfen nicht anfragen
  assert.equal((await nutzer.extern.c(`/teacher/faecher/${deutsch}/anfrage`, {})).status, 403);
  assert.equal((await nutzer.cora.c('/teacher/faecher/99999/anfrage', {})).status, 404);
});

test.after(async () => { await fastify.close(); });
