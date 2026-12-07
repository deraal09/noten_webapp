/**
 * Fächer der Klasse auf der Klassenseite (Knopf "Weitere Fächer" klappt sie unter den eigenen auf; die Klassenleitung sieht alle dauerhaft),
 * mit den Lehrkräften; Fächer ohne Lehrkraft können sich andere Lehrkräfte selbst eintragen und wieder austragen.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-selbst-eintragen-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-selbst-eintragen-bitte-lang-genug-xxxxxx';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const U = await import('../src/unterfaecher.js');

const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });

function client() {
  const cookies = new Map();
  return async function req(url, opts = {}) {
    const headers = { ...opts.headers };
    if (cookies.size) headers.cookie = Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(base + url, { ...opts, headers, redirect: 'manual' });
    for (const raw of r.headers.getSetCookie?.() ?? []) {
      const [k, ...v] = raw.split(';')[0].split('=');
      cookies.set(k.trim(), v.join('=').trim());
    }
    return r;
  };
}
const form = (req, url, body = {}) => req(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });

const admin = client();
const [anna, bernd, carla, dora] = [client(), client(), client(), client()];
const db = () => getDb();
const uid = (n) => db().prepare('SELECT id FROM users WHERE username = ?').get(n).id;
let klasseId, mathe, sport, deutsch;
const zuw = (fachId) => db().prepare('SELECT fz.*, u.username FROM fach_zuweisungen fz JOIN users u ON u.id = fz.user_id WHERE fz.fach_id = ? ORDER BY fz.id').all(fachId);
const fachRow = (id) => db().prepare('SELECT * FROM faecher WHERE id = ?').get(id);

test('Vorbereitung: Anna legt 10K an (Mathe, Sport, Deutsch); Bernd hat nur Deutsch; Carla hat keinen Zugriff', async () => {
  await form(admin, '/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  await form(admin, '/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  const sj = db().prepare('SELECT id FROM schuljahre').get().id;
  for (const [c, name] of [[anna, 'anna'], [bernd, 'bernd'], [carla, 'carla'], [dora, 'dora']]) {
    await form(admin, '/admin/einladungen/neu', { display_name: name, ttl_days: '14' });
    const inv = db().prepare('SELECT token FROM invitations ORDER BY id DESC').get();
    await form(c, `/einladung/${inv.token}`, { username: name, display_name: name, password: 'passwort123', password2: 'passwort123' });
    db().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = ?").run(name);
  }
  await form(anna, '/teacher/klassen/neu', { schuljahr_id: String(sj), name: '10K', notenschluessel: 'IHK', einschulung_jahr: '2023' });
  klasseId = db().prepare("SELECT id FROM klassen WHERE name = '10K'").get().id;
  for (const n of ['Mathe', 'Sport', 'Deutsch']) await form(anna, `/teacher/klassen/${klasseId}/faecher/neu`, { name: n });
  const id = (n) => db().prepare('SELECT id FROM faecher WHERE klasse_id = ? AND name = ?').get(klasseId, n).id;
  [mathe, sport, deutsch] = [id('Mathe'), id('Sport'), id('Deutsch')];
  // Sport und Deutsch haben keine Lehrkraft; Bernd bekommt Zugriff auf die Klasse über Deutsch (von der Klassenleitung vergeben)
  db().prepare('DELETE FROM fach_zuweisungen WHERE fach_id IN (?, ?)').run(sport, deutsch);
  db().prepare('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(uid('bernd'), deutsch);
  assert.deepEqual(zuw(mathe).map((z) => z.username), ['anna']);
});

test('Klassenseite: Bernd sieht seine Fächer und darunter aufklappbar die übrigen ("Weitere Fächer") mit Lehrkräften und Eintragen-Knopf; weder Klassen-Verwaltung noch Noteneingabe zeigen Fächer', async () => {
  const html = await (await bernd(`/teacher/klassen/${klasseId}`)).text();
  assert.doesNotMatch(html, /data-target="faecher-/, 'keine Reiter mehr');
  assert.match(html, /<details class="weitere-aufklappbar" id="weitere-faecher"[^>]*>\s*<summary>Weitere Fächer \(2\)<\/summary>/);
  assert.doesNotMatch(html, /<details class="weitere-aufklappbar"[^>]* open>/, 'standardmäßig zugeklappt (er hat ein eigenes Fach)');
  const marke = html.indexOf('<details class="weitere-aufklappbar"');
  const eigene = html.slice(html.indexOf('class="faecher-baum"'), marke);
  const weitere = html.slice(marke);
  assert.match(eigene, /Deutsch/);
  assert.doesNotMatch(eigene, />Mathe</);
  assert.match(weitere, /Mathe[\s\S]*?🎓 anna/);
  assert.match(weitere, /Sport/);
  // Sport ist frei (Eintragen), Mathe hat eine Lehrkraft (kein Knopf)
  assert.match(weitere, new RegExp(`/teacher/faecher/${sport}/selbst-eintragen`));
  assert.doesNotMatch(weitere, new RegExp(`/teacher/faecher/${mathe}/selbst-eintragen`));
  // Klassen-Verwaltung: nur die Klassenkacheln, keine Fächer
  const uebersicht = await (await bernd('/teacher/klassen')).text();
  assert.match(uebersicht, new RegExp(`href="/teacher/klassen/${klasseId}"`));
  assert.doesNotMatch(uebersicht, /weitere-faecher|Weitere Fächer|selbst-eintragen|>Sport</);
  // Noteneingabe: nur das eigene Fach (Deutsch)
  const noten = await (await bernd('/teacher')).text();
  assert.doesNotMatch(noten, /weitere-faecher|Weitere Fächer|selbst-eintragen"/);
  assert.match(noten, /kachel-titel-klein">Deutsch</);
  assert.doesNotMatch(noten, /kachel-titel-klein">(Mathe|Sport)</);
  assert.doesNotMatch(noten, /lehrkraefte-schalter|Lehrkräfte der Fächer anzeigen/, 'kein Schalter mehr');
  assert.doesNotMatch(noten, /🎓 Du/, 'bin nur ich im Fach eingetragen, ist der Hinweis überflüssig');
  // Carla (kein Zugriff) sieht die Klasse nicht
  assert.doesNotMatch(await (await carla('/teacher/klassen')).text(), new RegExp(`href="/teacher/klassen/${klasseId}"`));
});

test('Frei = ohne Lehrkraft in noch nicht vergangenen Halbjahren', () => {
  // 10K läuft seit 2023: im Testzeitraum (Okt. 2025) ist das 5. Halbjahr aktuell
  assert.deepEqual(U.freieHalbjahre(fachRow(sport)), [5, 6]);
  assert.deepEqual(U.freieHalbjahre(fachRow(mathe)), []);
});

test('Sich eintragen (ohne Zugriff verboten), nur freie Fächer, danach wieder austragen -- Fach ist wieder frei', async () => {
  assert.equal((await form(carla, `/teacher/faecher/${sport}/selbst-eintragen`)).status, 403);
  assert.equal(zuw(sport).length, 0);
  // belegtes Fach: keine Eintragung
  await form(bernd, `/teacher/faecher/${mathe}/selbst-eintragen`);
  assert.deepEqual(zuw(mathe).map((z) => z.username), ['anna']);
  // freies Fach
  let r = await form(bernd, `/teacher/faecher/${sport}/selbst-eintragen`);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/teacher/klassen/${klasseId}#faecher-lehrkraefte`, 'Rücksprung auf die Klassenseite');
  await form(bernd, `/teacher/zuweisungen/${zuw(sport)[0].id}/selbst-austragen`);
  r = await form(bernd, `/teacher/faecher/${sport}/selbst-eintragen`, { zurueck: 'noteneingabe' });
  assert.equal(r.headers.get('location'), `/teacher#klasse-${klasseId}`);
  assert.deepEqual(zuw(sport).map((z) => [z.username, z.selbst_eingetragen]), [['bernd', 1]]);
  // jetzt vergeben: Dora (mit Zugriff) kann es nicht auch noch nehmen
  db().prepare('INSERT INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(uid('dora'), deutsch);
  await form(dora, `/teacher/faecher/${sport}/selbst-eintragen`);
  assert.deepEqual(zuw(sport).map((z) => z.username), ['bernd']);
  assert.match(await (await bernd('/teacher')).text(), /Austragen/);
  // Bernd darf Sport jetzt bearbeiten
  assert.equal((await bernd(`/teacher/fach/${sport}`)).status, 200);
  // Austragen: nur die eigene
  const z = zuw(sport)[0];
  assert.equal((await form(dora, `/teacher/zuweisungen/${z.id}/selbst-austragen`)).status, 403);
  assert.equal(zuw(sport).length, 1);
  await form(bernd, `/teacher/zuweisungen/${z.id}/selbst-austragen`);
  assert.equal(zuw(sport).length, 0);
  assert.deepEqual(U.freieHalbjahre(fachRow(sport)), [5, 6]);
  assert.match(await (await bernd(`/teacher/fach/${sport}`)).text(), /Noch keine Lehrkraft eingetragen/, 'kein Zugriff mehr auf die Noten, nur das Angebot zum Eintragen');
  // Danach kann Dora übernehmen
  await form(dora, `/teacher/faecher/${sport}/selbst-eintragen`);
  assert.deepEqual(zuw(sport).map((x) => x.username), ['dora']);
  await form(dora, `/teacher/zuweisungen/${zuw(sport)[0].id}/selbst-austragen`);
});

test('Eine von der Klassenleitung vergebene Zuordnung kann man nicht selbst aufheben; Teil-Halbjahre werden ergänzt', async () => {
  // Anna wurde beim Anlegen von Mathe eingetragen: nicht selbst eingetragen -> Austragen wirkungslos
  const ann = zuw(mathe)[0];
  await form(anna, `/teacher/zuweisungen/${ann.id}/selbst-austragen`);
  assert.equal(zuw(mathe).length, 1);
  // Sport nur im 5. Halbjahr vergeben (von der Klassenleitung): Bernd bekommt das freie 6. dazu, bleibt aber "nicht selbst"
  db().prepare('INSERT INTO fach_zuweisungen (user_id, fach_id, halbjahre) VALUES (?, ?, ?)').run(uid('bernd'), sport, '[5]');
  assert.deepEqual(U.freieHalbjahre(fachRow(sport)), [6]);
  await form(bernd, `/teacher/faecher/${sport}/selbst-eintragen`);
  const z = zuw(sport)[0];
  assert.deepEqual(JSON.parse(z.halbjahre ?? 'null') ?? 'alle', [5, 6]);
  assert.equal(z.selbst_eingetragen, 0);
  await form(bernd, `/teacher/zuweisungen/${z.id}/selbst-austragen`);
  assert.equal(zuw(sport).length, 1, 'Klassenleitungs-Zuordnung bleibt');
});

test('Fach öffnen: ohne Lehrkraft bietet es das Eintragen an (statt 403), danach nur noch die eingetragene Lehrkraft', async () => {
  db().prepare('DELETE FROM fach_zuweisungen WHERE fach_id = ?').run(sport);
  // Bernd (Zugriff auf die Klasse über Deutsch) öffnet das freie Fach Sport
  let r = await bernd(`/teacher/fach/${sport}`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Noch keine Lehrkraft eingetragen/);
  assert.match(html, new RegExp(`action="/teacher/faecher/${sport}/selbst-eintragen"`));
  // Eintragen führt zurück ins Fach
  r = await form(bernd, `/teacher/faecher/${sport}/selbst-eintragen`, { zurueck: 'fach' });
  assert.equal(r.headers.get('location'), `/teacher/fach/${sport}`);
  assert.equal((await bernd(`/teacher/fach/${sport}`)).status, 200);
  // Jetzt ist es vergeben: andere Lehrkräfte mit Klassenzugriff werden abgewiesen, ohne Klassenzugriff erst recht
  db().prepare('INSERT OR IGNORE INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(uid('dora'), deutsch);
  r = await dora(`/teacher/fach/${sport}`);
  assert.equal(r.status, 403);
  assert.match(await r.text(), /bereits eine Lehrkraft eingetragen/);
  assert.equal((await carla(`/teacher/fach/${sport}`)).status, 403);
  // Wieder freigeben (Austragen) -> wieder angeboten
  await form(bernd, `/teacher/zuweisungen/${zuw(sport)[0].id}/selbst-austragen`);
  assert.equal((await dora(`/teacher/fach/${sport}`)).status, 200);
  db().prepare('DELETE FROM fach_zuweisungen WHERE user_id = ? AND fach_id = ?').run(uid('dora'), deutsch);
});

test('Klassenleitung hat den Knopf "Weitere Fächer" nicht und sieht alle Fächer der Klasse immer -- auch ohne eigenes Fach', async () => {
  db().prepare('DELETE FROM fach_zuweisungen WHERE user_id = ?').run(uid('dora'));
  db().prepare('INSERT INTO klassenleitung (klasse_id, user_id) VALUES (?, ?)').run(klasseId, uid('dora'));
  const html = await (await dora(`/teacher/klassen/${klasseId}`)).text();
  assert.doesNotMatch(html, /weitere-aufklappbar|Weitere Fächer/);
  for (const n of ['Mathe', 'Sport', 'Deutsch']) assert.match(html, new RegExp(`class="fach-name"[^>]*>${n}<`));
  assert.match(html, /🎓 anna/);
  // weder Klassen-Verwaltung noch die Noteneingabe zeigen ihr Fächer dieser Klasse
  assert.doesNotMatch(await (await dora('/teacher/klassen')).text(), /class="fach-name"|>Sport</);
  assert.doesNotMatch(await (await dora('/teacher')).text(), /10K/);
  // Bernd (keine Klassenleitung) hat den Knopf weiter
  assert.match(await (await bernd(`/teacher/klassen/${klasseId}`)).text(), /weitere-aufklappbar/);
});

test('Klassenseite: Eintragen-Knopf bei freien Fächern, Austragen bei der eigenen Selbst-Eintragung; Zuordnen anderer nur durch die Klassenleitung', async () => {
  db().prepare('DELETE FROM fach_zuweisungen WHERE fach_id = ?').run(sport);
  let html = await (await bernd(`/teacher/klassen/${klasseId}`)).text();
  assert.match(html, new RegExp(`/teacher/faecher/${sport}/selbst-eintragen`));
  await form(bernd, `/teacher/faecher/${sport}/selbst-eintragen`);
  html = await (await bernd(`/teacher/klassen/${klasseId}`)).text();
  assert.match(html, /selbst-austragen/);
  assert.doesNotMatch(html, /\/teacher\/zuweisungen\/\d+\/loeschen/, 'Bernd entfernt keine anderen');
  // andere eintragen/entfernen: nur Klassenleitung
  assert.equal((await form(bernd, `/teacher/klassen/${klasseId}/zuweisungen/neu`, { user_id: String(uid('carla')), fach_id: String(mathe) })).status, 403);
  assert.equal((await form(bernd, `/teacher/zuweisungen/${zuw(mathe)[0].id}/loeschen`)).status, 403);
  assert.equal((await form(dora, `/teacher/zuweisungen/${zuw(sport)[0].id}/loeschen`)).status, 302, 'Klassenleitung darf entfernen');
  assert.equal(zuw(sport).length, 0);
});

test('Zahnrad (Fach einstellen) nur für die Klassenleitung bzw. -- ohne Klassenleitung -- die erstellende Lehrkraft', async () => {
  const STIFT = /\/teacher\/faecher\/\d+\/einstellungen/; // Zahnrad (Halbjahre, Unterfächer, Verrechnung)
  // dora ist Klassenleitung (aus dem vorigen Test), anna hat die Klasse erstellt, bernd hat nur ein Fach
  assert.match(await (await dora(`/teacher/klassen/${klasseId}`)).text(), STIFT);
  assert.doesNotMatch(await (await anna(`/teacher/klassen/${klasseId}`)).text(), STIFT, 'Erstellerin verliert es mit einer Klassenleitung');
  assert.doesNotMatch(await (await bernd(`/teacher/klassen/${klasseId}`)).text(), STIFT);
  assert.equal((await form(bernd, `/teacher/faecher/${deutsch}/halbjahre`, { halbjahre: ['1', '2'] })).status, 403, 'auch nicht per Direktaufruf');
  assert.equal((await form(anna, `/teacher/faecher/${deutsch}/halbjahre`, { halbjahre: ['1', '2'] })).status, 403);
  // ohne Klassenleitung: die erstellende Lehrkraft sieht und darf es, andere weiterhin nicht
  db().prepare('DELETE FROM klassenleitung WHERE klasse_id = ?').run(klasseId);
  assert.match(await (await anna(`/teacher/klassen/${klasseId}`)).text(), STIFT);
  assert.doesNotMatch(await (await bernd(`/teacher/klassen/${klasseId}`)).text(), STIFT);
  assert.equal((await form(anna, `/teacher/faecher/${deutsch}/halbjahre`, { halbjahre: ['1', '2'] })).status, 302);
  assert.equal((await form(anna, `/teacher/faecher/${deutsch}/halbjahre`, { halbjahre: ['1', '2', '3', '4', '5', '6'] })).status, 302);
  db().prepare('INSERT INTO klassenleitung (klasse_id, user_id) VALUES (?, ?)').run(klasseId, uid('dora'));
});

test('Beitritt zu einer freigegebenen Klasse: Fach ohne Lehrkraft übernehmen statt abgewiesen zu werden', async () => {
  db().prepare('UPDATE klassen SET offen_fuer_beitritt = 1 WHERE id = ?').run(klasseId);
  db().prepare('DELETE FROM fach_zuweisungen WHERE fach_id = ?').run(sport);
  const [emil, finn] = [client(), client()];
  for (const [c, name] of [[emil, 'emil'], [finn, 'finn']]) {
    await form(admin, '/admin/einladungen/neu', { display_name: name, ttl_days: '14' });
    const inv = db().prepare('SELECT token FROM invitations ORDER BY id DESC').get();
    await form(c, `/einladung/${inv.token}`, { username: name, display_name: name, password: 'passwort123', password2: 'passwort123' });
    db().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = ?").run(name);
  }
  // Die Beitrittsseite bietet die Fächer ohne Lehrkraft direkt an
  const seite = await (await emil(`/teacher/klassen/${klasseId}/verknuepfen`)).text();
  assert.match(seite, /Fächer ohne Lehrkraft/);
  assert.match(seite, /Sport übernehmen/);
  assert.doesNotMatch(seite, /Mathe übernehmen/, 'Mathe hat eine Lehrkraft');
  // Fach mit Lehrkraft: weiterhin abgewiesen
  await form(finn, `/teacher/klassen/${klasseId}/verknuepfen`, { fach: 'Mathe' });
  assert.equal(zuw(mathe).some((z) => z.username === 'finn'), false);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM fach_zuweisungen WHERE user_id = ?').get(uid('finn')).c, 0);
  // freies Fach: übernommen, als selbst eingetragen (wieder austragbar), Zugriff auf die Klasse
  const r = await form(emil, `/teacher/klassen/${klasseId}/verknuepfen`, { fach: 'Sport' });
  assert.equal(r.status, 302);
  assert.deepEqual(zuw(sport).map((z) => [z.username, z.selbst_eingetragen]), [['emil', 1]]);
  assert.equal((await emil(`/teacher/klassen/${klasseId}`)).status, 200);
  // ein neues, noch nicht vorhandenes Fach geht weiterhin
  await form(finn, `/teacher/klassen/${klasseId}/verknuepfen`, { fach: 'Physik' });
  assert.ok(db().prepare("SELECT 1 FROM faecher f JOIN fach_zuweisungen fz ON fz.fach_id = f.id WHERE f.name = 'Physik' AND fz.user_id = ?").get(uid('finn')));
});

test('Fach mit Unterfächern: kein Eintragen-Knopf beim Fach selbst (auch nicht serverseitig), bei den Unterfächern schon', async () => {
  db().prepare('DELETE FROM fach_zuweisungen WHERE fach_id = ?').run(deutsch);
  db().prepare('UPDATE faecher SET halbjahre = NULL WHERE id = ?').run(deutsch);
  assert.deepEqual(U.freieHalbjahre(fachRow(deutsch)), [5, 6], 'ohne Unterfächer frei');
  await form(dora, `/teacher/faecher/${deutsch}/unterfaecher`, { name: 'Grammatik', halbjahre: ['5'] });
  const grammatik = db().prepare('SELECT id FROM faecher WHERE parent_fach_id = ?').get(deutsch).id;
  assert.deepEqual(U.freieHalbjahre(fachRow(deutsch)), [], 'mit Unterfach nicht mehr beim Fach');
  assert.deepEqual(U.freieHalbjahre(fachRow(grammatik)), [5]);
  const klasseSeite = await (await anna(`/teacher/klassen/${klasseId}`)).text();
  assert.doesNotMatch(klasseSeite, new RegExp(`/teacher/faecher/${deutsch}/selbst-eintragen`));
  assert.match(klasseSeite, new RegExp(`/teacher/faecher/${grammatik}/selbst-eintragen`));
  const dashboard = await (await dora('/teacher')).text();
  assert.doesNotMatch(dashboard, /selbst-eintragen"/, 'die Noteneingabe zeigt keine fremden Fächer mehr');
  // direkter Aufruf wird ebenfalls abgewiesen
  await form(anna, `/teacher/faecher/${deutsch}/selbst-eintragen`);
  assert.equal(zuw(deutsch).length, 0);
});

test('SPA-Fach mit Komponenten (Unterfächer): kein Eintragen beim Fach, nur bei den Komponenten', async () => {
  const sj = db().prepare('SELECT id FROM schuljahre').get().id;
  await form(anna, '/teacher/klassen/neu', { schuljahr_id: String(sj), name: '11SPA', notenschluessel: 'SPA', spa_bildungsgang: 'SPA_REGULAR', einschulung_jahr: '2025' });
  const spaId = db().prepare("SELECT id FROM klassen WHERE name = '11SPA'").get().id;
  const lf3 = db().prepare("SELECT * FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF3'").get(spaId);
  const lf1 = db().prepare("SELECT * FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF1'").get(spaId);
  db().prepare('DELETE FROM fach_zuweisungen WHERE fach_id IN (SELECT id FROM faecher WHERE klasse_id = ?)').run(spaId);
  assert.deepEqual(U.freieHalbjahre(lf3), [], 'LF3 hat Komponenten-Unterfächer');
  assert.ok(U.freieHalbjahre(lf1).length, 'LF1 ohne Unterfächer bleibt frei');
  const kind = db().prepare('SELECT * FROM faecher WHERE parent_fach_id = ? ORDER BY id').get(lf3.id);
  assert.ok(U.freieHalbjahre(kind).length, 'eine Komponente lässt sich übernehmen');
  const html = await (await anna(`/teacher/klassen/${spaId}`)).text();
  assert.doesNotMatch(html, new RegExp(`/teacher/faecher/${lf3.id}/selbst-eintragen`));
  assert.match(html, new RegExp(`/teacher/faecher/${lf1.id}/selbst-eintragen`));
  assert.match(html, new RegExp(`/teacher/faecher/${kind.id}/selbst-eintragen`));
});

test.after(async () => {
  await fastify.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});
