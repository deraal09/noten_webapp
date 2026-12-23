/**
 * Neugestaltete Noteneingabe: Notenübersicht (schriftliche/mündliche Note),
 * Notenbesprechungsmodus (Navigation + Notizen), und Fehlzeiten mit
 * optionaler zweiter Schule.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-redesign-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-redesign-test-bitte-lang-genug';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { HALBJAHRE } = await import('../src/grade-calc.js');

const fastify = await buildApp({ logger: false });
const base = await fastify.listen({ port: 0, host: '127.0.0.1' });
const HJ = HALBJAHRE[0];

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
const lehrerA = client();
const lehrerB = client();
let sjId, klasseId, fachId, s1, s2;

test('Vorbereitung: Admin, Klasse, Fach, zwei Schüler/innen, zwei Klausuren', async () => {
  let r = await form(admin, '/setup', {
    username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123',
  });
  assert.equal(r.status, 302);
  await form(admin, '/admin/schuljahre/neu', { bezeichnung: '2025/26' });
  sjId = getDb().prepare("SELECT id FROM schuljahre WHERE bezeichnung = '2025/26'").get().id;

  for (const name of ['Lehrer A', 'Lehrer B']) {
    await form(admin, '/admin/einladungen/neu', { display_name: name, ttl_days: '14' });
  }
  const invs = getDb().prepare('SELECT token FROM invitations ORDER BY id').all();
  await form(lehrerA, `/einladung/${invs[0].token}`, {
    username: 'lehrera', display_name: 'Lehrer A', password: 'passwortA1', password2: 'passwortA1',
  });
  await form(lehrerB, `/einladung/${invs[1].token}`, {
    username: 'lehrerb', display_name: 'Lehrer B', password: 'passwortB1', password2: 'passwortB1',
  });
  getDb().prepare("UPDATE users SET auth_source = 'ldap' WHERE username = 'lehrera'").run();

  await form(lehrerA, '/teacher/klassen/neu', { schuljahr_id: String(sjId), name: '11A', notenschluessel: 'IHK' });
  klasseId = getDb().prepare("SELECT id FROM klassen WHERE name = '11A'").get().id;
  // Klassenleitung direkt setzen: der Knopf "Als Klassenleitung eintragen" verlangt ein eigenes Fach
  // in der Klasse (siehe klassenleitung-eintragen.test.js) -- hier geht es um etwas anderes.
  getDb().prepare("INSERT OR IGNORE INTO klassenleitung (klasse_id, user_id) SELECT ?, id FROM users WHERE username = 'lehrera'").run(klasseId);
  await form(lehrerA, `/teacher/klassen/${klasseId}/faecher/neu`, { name: 'Physik' });
  fachId = getDb().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND name = 'Physik'").get(klasseId).id;

  await form(lehrerA, `/teacher/klassen/${klasseId}/schueler/neu`, { nachname: 'Adler', vorname: 'Anna' });
  await form(lehrerA, `/teacher/klassen/${klasseId}/schueler/neu`, { nachname: 'Berger', vorname: 'Ben' });
  const schueler = getDb().prepare('SELECT id, nachname FROM schueler WHERE klasse_id = ? ORDER BY nachname').all(klasseId);
  s1 = schueler[0].id; // Adler
  s2 = schueler[1].id; // Berger

  // Eine Klausur (schriftlich) mit Punkten für beide Schüler/innen
  await form(lehrerA, `/teacher/fach/${fachId}/klausuren/neu`, { name: 'K1', aufgaben: '1', halbjahr: HJ });
  const klausurId = getDb().prepare('SELECT id FROM klausuren WHERE fach_id = ?').get(fachId).id;
  await form(lehrerA, `/teacher/klausuren/${klausurId}/gewichtung`, { gewichtung: '100', halbjahr: HJ });
  await form(lehrerA, `/teacher/klausuren/${klausurId}/maxpunkte`, { anzahl_aufgaben: '1', mp_0: '10', halbjahr: HJ });
  await lehrerA(`/teacher/klausuren/${klausurId}/punkte`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ schueler_id: String(s1), aufgabe_idx: '0', wert: '9' }),
  });

  // Eine UL (mündlich) mit Punkten nur für s1
  await form(lehrerA, `/teacher/fach/${fachId}/uls/neu`, { name: 'UL1', aufgaben: '1', halbjahr: HJ });
  const ulId = getDb().prepare('SELECT id FROM unterrichtsleistungen WHERE fach_id = ?').get(fachId).id;
  await form(lehrerA, `/teacher/uls/${ulId}/gewichtung`, { gewichtung: '100', halbjahr: HJ });
  await form(lehrerA, `/teacher/uls/${ulId}/maxpunkte`, { anzahl_aufgaben: '1', mp_0: '10', halbjahr: HJ });
  await lehrerA(`/teacher/uls/${ulId}/punkte`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ schueler_id: String(s1), aufgabe_idx: '0', wert: '5' }),
  });
});

test('Regression: Punkte-Eingabe funktioniert mit der Kodierung, die der Browser tatsächlich sendet', async () => {
  // fetch() mit einem FormData-Body setzt automatisch
  // Content-Type: multipart/form-data — das versteht der Server
  // (@fastify/formbody) nicht und lehnt die Anfrage mit 415 ab, OHNE dass
  // die Punkte gespeichert werden. Das war der eigentliche Grund, warum
  // live weder Note noch Gesamtnote berechnet wurden: die vorherige
  // fach_detail.ejs schickte ihre AJAX-Punkteingabe genau so. Dieser Test
  // bildet exakt nach, was ein echter Browser sendet (nicht den
  // vereinfachten, direkt url-kodierten POST der übrigen Tests).
  const klausurId = getDb().prepare('SELECT id FROM klausuren WHERE fach_id = ?').get(fachId).id;

  const multipartBody = new FormData();
  multipartBody.append('schueler_id', String(s2));
  multipartBody.append('aufgabe_idx', '0');
  multipartBody.append('wert', '7');
  const multipartRes = await lehrerA(`/teacher/klausuren/${klausurId}/punkte`, {
    method: 'POST', body: multipartBody,
  });
  assert.equal(multipartRes.status, 415, 'multipart/form-data wird vom Server nicht akzeptiert (erwartetes Verhalten)');

  // Sicherstellen, dass fach_detail.ejs NICHT mehr FormData für die
  // Punkt-Inputs verwendet (das genaue Muster, das den Bug verursacht hat).
  const template = fs.readFileSync(
    path.join(process.cwd(), 'views/teacher/fach_detail.ejs'), 'utf8',
  );
  const punktListenerBlock = template.slice(template.indexOf('async function speichereFeld'));
  assert.doesNotMatch(punktListenerBlock, /new FormData\(\)/,
    'Die Punkt-Eingabe darf keine FormData mehr verwenden (führt zu 415 statt gespeicherten Punkten)');
  assert.match(punktListenerBlock, /new URLSearchParams\(\)/);
});

test('Regression: neu angelegte Klausur bekommt automatisch eine Gewichtung > 0, eine neue Zusatzleistung (UL) bewusst nicht', async () => {
  // Eigenes, frisches Fach — die K1/UL1 aus der Vorbereitung haben ihre
  // Gewichtung bereits manuell überschrieben und würden den Bug verdecken.
  await form(lehrerA, `/teacher/klassen/${klasseId}/faecher/neu`, { name: 'Chemie' });
  const chemieId = getDb().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND name = 'Chemie'").get(klasseId).id;

  await form(lehrerA, `/teacher/fach/${chemieId}/klausuren/neu`, { name: 'K1', aufgaben: '1', halbjahr: HJ });
  const klausur = getDb().prepare('SELECT * FROM klausuren WHERE fach_id = ?').get(chemieId);
  assert.notEqual(klausur.gewichtung, 0, 'Gewichtung sollte automatisch verteilt werden, nicht bei 0 bleiben');

  // Zusatzleistungen (ehem. "Unterrichtsleistungen") werden NICHT mehr
  // automatisch verteilt: sie zählen erst, wenn die Lehrkraft ihnen
  // ausdrücklich einen Anteil am Unterrichtsleistungs-Topf gibt — sonst
  // entfällt der volle Anteil auf die Datumstabelle (siehe
  // unterrichtsleistungNote() in grade-calc.js).
  await form(lehrerA, `/teacher/fach/${chemieId}/uls/neu`, { name: 'UL1', aufgaben: '1', halbjahr: HJ });
  const ul = getDb().prepare('SELECT * FROM unterrichtsleistungen WHERE fach_id = ?').get(chemieId);
  assert.equal(ul.gewichtung, 0, 'eine neu angelegte Zusatzleistung startet ungewichtet (uncounted), keine Auto-Verteilung mehr');

  // Mit einer Gewichtung > 0 muss ein eingetragener Punktwert auch in der
  // Notenübersicht (schriftliche/mündliche Note, Gesamtnote) ankommen.
  await lehrerA(`/teacher/klausuren/${klausur.id}/punkte`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ schueler_id: String(s1), aufgabe_idx: '0', wert: '1' }),
  });
  const r = await lehrerA(`/teacher/fach/${chemieId}/noten?hj=${encodeURIComponent(HJ)}`);
  const data = await r.json();
  const zeile = data.schueler.find((s) => s.schueler_id === s1);
  assert.notEqual(zeile.schriftlicheNote, null);
  assert.notEqual(zeile.gesamt, null);

  // Regression: eine ZWEITE Klausur, angelegt nachdem K1 schon eine
  // Gewichtung > 0 hat, muss ebenfalls eine Gewichtung > 0 bekommen (nicht
  // komplett übersprungen werden, nur weil K1 nicht mehr bei 0 steht).
  await form(lehrerA, `/teacher/fach/${chemieId}/klausuren/neu`, { name: 'K2', aufgaben: '1', halbjahr: HJ });
  const klausuren = getDb().prepare('SELECT * FROM klausuren WHERE fach_id = ? ORDER BY id').all(chemieId);
  assert.equal(klausuren.length, 2);
  assert.notEqual(klausuren[0].gewichtung, 0);
  assert.notEqual(klausuren[1].gewichtung, 0, 'Zweite Klausur darf nicht bei Gewichtung 0 hängen bleiben');
});

test('Mehrere Klausuren/Zusatzleistungen erscheinen als Unter-Reiter, nicht gestapelt untereinander', async () => {
  // "Chemie" hat aus der vorigen Vorbereitung bereits zwei Klausuren (K1, K2).
  const chemieId = getDb().prepare("SELECT id FROM faecher WHERE name = 'Chemie'").get().id;
  await form(lehrerA, `/teacher/fach/${chemieId}/uls/neu`, { name: 'Präsentation', aufgaben: '1', halbjahr: HJ });
  await form(lehrerA, `/teacher/fach/${chemieId}/uls/neu`, { name: 'Referat', aufgaben: '1', halbjahr: HJ });
  const uls = getDb().prepare('SELECT * FROM unterrichtsleistungen WHERE fach_id = ? ORDER BY id').all(chemieId);

  const html = await (await lehrerA(`/teacher/fach/${chemieId}?hj=${encodeURIComponent(HJ)}`)).text();

  // Ein Unter-Reiter mit einem Button je Klausur, jeweils mit eigenem Panel.
  // "+ Klausur anlegen" ist dabei immer die letzte Registerkarte (nicht mehr
  // ein separates <details>-Formular oberhalb der Liste).
  assert.match(html, /class="reiter unter-reiter card" data-storage-key="noteneingabe-subreiter-klausuren-\d+"/);
  const klausurReiterHtml = html.slice(html.indexOf('data-storage-key="noteneingabe-subreiter-klausuren-'), html.indexOf('</div>', html.indexOf('data-storage-key="noteneingabe-subreiter-klausuren-')));
  const klausurButtonZiele = Array.from(klausurReiterHtml.matchAll(/data-target="([^"]+)"/g)).map((m) => m[1]);
  assert.equal(klausurButtonZiele[klausurButtonZiele.length - 1], 'klausur-panel-anlegen',
    '"+ Klausur anlegen" muss immer die letzte Registerkarte sein');
  assert.match(html, /data-target="klausur-panel-\d+">K1/);
  assert.match(html, /data-target="klausur-panel-\d+">K2/);
  assert.match(html, /id="klausur-panel-\d+" class="reiter-panel unter-panel card active"/,
    'genau ein Klausur-Panel startet aktiv (das erste)');
  assert.match(html, /id="klausur-panel-anlegen" class="reiter-panel unter-panel card"/);
  assert.doesNotMatch(html, /<summary>\+ Klausur anlegen<\/summary>/,
    'Klausur-Anlegen darf nicht mehr als <details>-Formular oberhalb der Liste stehen');

  // Dasselbe für die Zusatzleistungen (ULs): Datumstabelle und jede
  // Zusatzleistung sind eigene Register, "+ Zusatzleistung anlegen" bleibt
  // dabei immer die letzte Registerkarte (nicht mehr ein separates
  // <details>-Formular oberhalb der Liste).
  assert.match(html, /class="reiter unter-reiter card" data-storage-key="noteneingabe-subreiter-uls-\d+"/);
  const ulReiterHtml = html.slice(html.indexOf('data-storage-key="noteneingabe-subreiter-uls-'), html.indexOf('</div>', html.indexOf('data-storage-key="noteneingabe-subreiter-uls-')));
  const ulButtonZiele = Array.from(ulReiterHtml.matchAll(/data-target="([^"]+)"/g)).map((m) => m[1]);
  assert.equal(ulButtonZiele[0], 'ul-panel-datumstabelle', 'Datumstabelle ist das erste Register');
  assert.equal(ulButtonZiele[ulButtonZiele.length - 1], 'ul-panel-anlegen',
    '"+ Zusatzleistung anlegen" muss immer die letzte Registerkarte sein');
  assert.match(html, /data-target="ul-panel-\d+">Präsentation/);
  assert.match(html, /data-target="ul-panel-\d+">Referat/);
  assert.match(html, /id="ul-panel-datumstabelle" class="reiter-panel unter-panel card active"/,
    'die Datumstabelle startet als aktives Register, nicht die erste Zusatzleistung');
  assert.match(html, /id="ul-panel-anlegen" class="reiter-panel unter-panel card"/);

  // Nicht mehr als altes <details>-Stapel-Markup für einzelne Klausuren/ULs.
  const klausurenPanel = html.slice(html.indexOf('id="panel-klausuren"'), html.indexOf('id="panel-uls"'));
  assert.doesNotMatch(klausurenPanel, /<details class="card" open>\s*<summary>K1/,
    'Klausuren dürfen nicht mehr als gestapelte <details>-Karten gerendert werden');

  // Nur EIN Panel je Gruppe ist beim ersten Laden aktiv (server-seitig).
  const klausurAktivTreffer = klausurenPanel.match(/reiter-panel unter-panel card active/g) || [];
  assert.equal(klausurAktivTreffer.length, 1, 'nur die erste Klausur ist initial aktiv, nicht alle');

  const ulPanelStart = html.indexOf('id="panel-uls"');
  const ulPanel = html.slice(ulPanelStart, html.indexOf('<script src="/static/js/punkte-rechnen.js', ulPanelStart));
  const ulAktivTreffer = ulPanel.match(/reiter-panel unter-panel card active/g) || [];
  assert.equal(ulAktivTreffer.length, 1, 'nur ein UL-Register ist initial aktiv, nicht mehrere');

  // UL1 stammt schon aus der vorigen Vorbereitung, plus die zwei neuen hier.
  assert.equal(uls.length, 3);
});

test('Notenübersicht (JSON-API): schriftliche/mündliche Note getrennt berechnet', async () => {
  const r = await lehrerA(`/teacher/fach/${fachId}/noten?hj=${encodeURIComponent(HJ)}`);
  assert.equal(r.status, 200);
  const data = await r.json();
  const zeileS1 = data.schueler.find((s) => s.schueler_id === s1);
  const zeileS2 = data.schueler.find((s) => s.schueler_id === s2);

  // s1: Klausur 9/10 (90% -> Note 1.6), UL 5/10 (50% -> Note 4.4)
  assert.ok(zeileS1.schriftlicheNote !== null);
  assert.ok(zeileS1.muendlicheNote !== null);
  assert.notEqual(zeileS1.schriftlicheNote, zeileS1.muendlicheNote);
  assert.ok(zeileS1.gesamt !== null);

  // s2: keine Punkte irgendwo -> alles null
  assert.equal(zeileS2.schriftlicheNote, null);
  assert.equal(zeileS2.muendlicheNote, null);
  assert.equal(zeileS2.gesamt, null);
});

test('Fach-Detail-Seite (SSR) rendert Notenübersicht mit denselben Werten', async () => {
  const r = await lehrerA(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /data-target="panel-uebersicht">Übersicht</);
  assert.match(html, /Adler/);
  assert.match(html, /Berger/);
  assert.match(html, /Klausuren/);
  assert.match(html, /Unterrichtsleistung/);
});

test('Noteneingabe: Notenübersicht (Standard) und Menü „Noteneingabe“ mit Unterrichtsleistung, Klausuren und Endnoteneingabe', async () => {
  const r = await lehrerA(`/teacher/fach/${fachId}?hj=${encodeURIComponent(HJ)}`);
  const html = await r.text();
  assert.match(html, /data-target="panel-uebersicht"/);
  assert.match(html, /data-target="panel-uls"/);
  assert.match(html, /data-target="panel-klausuren"/);
  // Der Notenübersicht-Reiter ist beim ersten Laden aktiv (Notentabelle +
  // manuelle Noteneingabe direkt sichtbar), Klausuren/ULs erst nach Klick.
  assert.match(html, /<div id="panel-uebersicht" class="reiter-panel active">/);
  assert.match(html, /<div id="panel-klausuren" class="reiter-panel">/);
  assert.match(html, /<div id="panel-uls" class="reiter-panel">/);
  // Reihenfolge: Notenübersicht, Menü „Noteneingabe ▾“ (Unterrichtsleistung, Klausuren, Endnoteneingabe)
  const p = (t) => html.indexOf(t);
  assert.ok(p('data-target="panel-uebersicht"') < p('Noteneingabe ▾'));
  assert.ok(p('Noteneingabe ▾') < p('data-target="panel-uls"'));
  assert.ok(p('data-target="panel-uls"') < p('data-target="panel-klausuren"'));
  assert.ok(p('data-target="panel-klausuren"') < p('data-target="panel-endnoten"'));
  // Der Menüeintrag heißt „Schriftliche Leistung“ (nicht mehr „Klausuren“)
  assert.match(html, /<button type="button" data-target="panel-klausuren">Schriftliche Leistung<\/button>/);
  assert.doesNotMatch(html, /data-target="panel-klausuren">Klausuren</);
});

test('Punkte gesamt: erreichte/maximale Punktsumme wird bei Klausur und UL angezeigt (auch bei unvollständiger Eingabe)', async () => {
  // Eigenes, frisches Fach mit einer Klausur (2 Aufgaben) und einer UL (2 Aufgaben).
  await form(lehrerA, `/teacher/klassen/${klasseId}/faecher/neu`, { name: 'Biologie' });
  const bioId = getDb().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND name = 'Biologie'").get(klasseId).id;

  await form(lehrerA, `/teacher/fach/${bioId}/klausuren/neu`, { name: 'K1', aufgaben: '2', halbjahr: HJ });
  const klausur = getDb().prepare('SELECT * FROM klausuren WHERE fach_id = ?').get(bioId);
  await form(lehrerA, `/teacher/klausuren/${klausur.id}/maxpunkte`, {
    anzahl_aufgaben: '2', mp_0: '20', mp_1: '30', halbjahr: HJ,
  });

  await form(lehrerA, `/teacher/fach/${bioId}/uls/neu`, { name: 'UL1', aufgaben: '2', halbjahr: HJ });
  const ul = getDb().prepare('SELECT * FROM unterrichtsleistungen WHERE fach_id = ?').get(bioId);
  await form(lehrerA, `/teacher/uls/${ul.id}/maxpunkte`, {
    anzahl_aufgaben: '2', mp_0: '10', mp_1: '10', halbjahr: HJ,
  });

  // s1 bekommt eine vollständige Eingabe (beide Aufgaben), s2 nur eine
  // Teilaufgabe -> muss trotzdem eine Punktsumme (kein "-") zeigen.
  await lehrerA(`/teacher/klausuren/${klausur.id}/punkte`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ schueler_id: String(s1), aufgabe_idx: '0', wert: '10' }),
  });
  await lehrerA(`/teacher/klausuren/${klausur.id}/punkte`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ schueler_id: String(s1), aufgabe_idx: '1', wert: '20' }),
  });
  await lehrerA(`/teacher/klausuren/${klausur.id}/punkte`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ schueler_id: String(s2), aufgabe_idx: '0', wert: '5' }),
  });

  const r = await lehrerA(`/teacher/fach/${bioId}/noten?hj=${encodeURIComponent(HJ)}`);
  const data = await r.json();
  const zeileS1 = data.schueler.find((s) => s.schueler_id === s1);
  const zeileS2 = data.schueler.find((s) => s.schueler_id === s2);
  const kS1 = zeileS1.klausuren.find((k) => k.id === klausur.id);
  const kS2 = zeileS2.klausuren.find((k) => k.id === klausur.id);

  // s1: vollständig (10+20=30/50) -> Note bereits berechnet
  assert.deepEqual(kS1.punkte, [10, 20]);
  assert.notEqual(kS1.note, null);
  // s2: unvollständig (nur 5 von 2 Aufgaben) -> Note noch null, aber die
  // erreichte Punktsumme muss trotzdem aus den vorhandenen Werten
  // berechenbar sein (5 + 0, da Aufgabe 2 noch fehlt).
  assert.equal(kS2.punkte[0], 5);
  assert.equal(kS2.note, null, 'Note erst vollständig, wenn alle Teilaufgaben ausgefüllt sind');

  const html = await (await lehrerA(`/teacher/fach/${bioId}?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(html, /Punkte gesamt/);
  assert.match(html, /30 \/ 50/, 'vollständige Klausur-Punktsumme (10+20 von 20+30) muss angezeigt werden');
  assert.match(html, /5 \/ 50/, 'unvollständige Klausur-Punktsumme (nur Aufgabe 1) muss trotzdem angezeigt werden');
  assert.match(html, /0 \/ 20/, 'UL ohne jede Eingabe zeigt Punktsumme 0');
  // Der Prozentwert steht immer dabei (auch ohne Extrapunkte; Klausur und Zusatzleistung)
  assert.match(html, /30 \/ 50 <small>\(60 %\)<\/small>/, 'Klausur: 30 von 50 = 60 %');
  assert.match(html, /5 \/ 50 <small>\(10 %\)<\/small>/, 'unvollständig: 5 von 50 = 10 %');
  assert.match(html, /0 \/ 20 <small>\(0 %\)<\/small>/, 'Zusatzleistung ohne Eingabe: 0 %');
});

test('Notenbesprechungsmodus: Navigation, Zugriffsschutz, Notizen (Besprechung + Konferenz)', async () => {
  // Nur die zugewiesene Lehrkraft darf besprechen
  let r = await lehrerB(`/teacher/fach/${fachId}/besprechung/${s1}`);
  assert.equal(r.status, 403);

  r = await lehrerA(`/teacher/fach/${fachId}/besprechung/${s1}?hj=${encodeURIComponent(HJ)}`);
  assert.equal(r.status, 200);
  let html = await r.text();
  assert.match(html, /Adler, Anna/);
  assert.match(html, /1 \/ 2/);
  assert.match(html, /Weiter/);

  // Klausuren-Tabelle: K1 (aus der Vorbereitung, Gewichtung 100%, s1 mit
  // 9/10 Punkten -> Note 1,6) muss korrekt in der Notenbesprechung erscheinen,
  // nicht nur in der normalen Notentafel.
  assert.match(html, /<h3>Klausuren<\/h3>/);
  const klausurBlock = html.slice(html.indexOf('<h3>Klausuren</h3>'), html.indexOf('<h3>Datumstabelle'));
  assert.match(klausurBlock, /K1/, 'Name der Klausur muss in der Notenbesprechung angezeigt werden');
  assert.match(klausurBlock, /100%/, 'Gewichtung der Klausur muss angezeigt werden');
  assert.match(klausurBlock, />9</, 'eingetragene Punkte müssen angezeigt werden');
  assert.match(klausurBlock, /1,6/, 'aus 9\/10 Punkten berechnete Note muss angezeigt werden');

  // Notiz (Notenbesprechung, an dieses Fach gebunden) hinzufügen
  r = await form(lehrerA, `/teacher/fach/${fachId}/besprechung/${s1}/notiz`, {
    halbjahr: HJ, typ: 'besprechung', text: 'Gute mündliche Mitarbeit, schriftlich ausbaufähig.',
  });
  assert.equal(r.status, 302);

  // Notiz (Notenkonferenz-Entscheidung, klassenweit) hinzufügen
  r = await form(lehrerA, `/teacher/fach/${fachId}/besprechung/${s1}/notiz`, {
    halbjahr: HJ, typ: 'konferenz', text: 'Konferenzbeschluss: Nachprüfung in Mathematik.',
  });
  assert.equal(r.status, 302);

  const notizen = getDb().prepare('SELECT * FROM notenbesprechung_notizen WHERE schueler_id = ?').all(s1);
  assert.equal(notizen.length, 2);
  assert.ok(notizen.some((n) => n.typ === 'besprechung' && n.fach_id === fachId));
  assert.ok(notizen.some((n) => n.typ === 'konferenz' && n.fach_id === null));

  r = await lehrerA(`/teacher/fach/${fachId}/besprechung/${s1}?hj=${encodeURIComponent(HJ)}`);
  html = await r.text();
  assert.match(html, /Gute mündliche Mitarbeit/);
  assert.match(html, /Konferenzbeschluss/);

  // Weiter zu s2 (2/2, kein "Weiter"-Link mehr, "Zurück" vorhanden)
  r = await lehrerA(`/teacher/fach/${fachId}/besprechung/${s2}?hj=${encodeURIComponent(HJ)}`);
  assert.equal(r.status, 200);
  html = await r.text();
  assert.match(html, /2 \/ 2/);
  assert.match(html, /btn disabled">Weiter/);
});

test('Halbjahresübersicht zeigt die Notizen der Klassenleitung', async () => {
  await form(lehrerA, `/teacher/fach/${fachId}/sync`, { halbjahr: HJ });
  const r = await lehrerA(`/teacher/klassen/${klasseId}/uebersicht?hj=${encodeURIComponent(HJ)}`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /📝 2/); // zwei Notizen für Adler, Anna
});

test('Fehlzeiten: optionale zweite Schule mit zwei Spalten + Summe', async () => {
  // Zunächst deaktiviert: normales Verhalten
  let r = await lehrerA(`/klassenlehrer/klasse/${klasseId}?hj=${encodeURIComponent(HJ)}`);
  assert.equal(r.status, 200);
  let html = await r.text();
  assert.doesNotMatch(html, /Schule 1 \(h\)/);

  // Aktivieren
  r = await form(lehrerA, `/klassenlehrer/klasse/${klasseId}/zwei-schulen`, { aktiv: '1' });
  assert.equal(r.status, 302);
  assert.equal(getDb().prepare('SELECT zwei_schulen FROM klassen WHERE id = ?').get(klasseId).zwei_schulen, 1);

  r = await lehrerA(`/klassenlehrer/klasse/${klasseId}?hj=${encodeURIComponent(HJ)}`);
  html = await r.text();
  assert.match(html, /Schule 1 \(h\)/);
  assert.match(html, /Schule 2 \(h\)/);

  // Stunden für beide Schulen speichern
  r = await form(lehrerA, `/klassenlehrer/klasse/${klasseId}/speichern`, {
    hj: HJ,
    ['stunden_' + s1 + '_entschuldigt']: '3',
    ['stunden2_' + s1 + '_entschuldigt']: '2',
    ['notiz_' + s1 + '_entschuldigt']: 'Attest',
  });
  assert.equal(r.status, 302);

  const fz1 = getDb().prepare('SELECT stunden FROM fehlzeiten WHERE schueler_id = ? AND halbjahr = ? AND typ = ?')
    .get(s1, HJ, 'entschuldigt');
  const fz2 = getDb().prepare('SELECT stunden FROM fehlzeiten_schule2 WHERE schueler_id = ? AND halbjahr = ? AND typ = ?')
    .get(s1, HJ, 'entschuldigt');
  assert.equal(fz1.stunden, 3);
  assert.equal(fz2.stunden, 2);

  r = await lehrerA(`/klassenlehrer/klasse/${klasseId}?hj=${encodeURIComponent(HJ)}`);
  html = await r.text();
  assert.match(html, /value="3"/);
  assert.match(html, /value="2"/);
});

test('Klausuren/Zusatzleistungen: Datum ist nachweisbar hinterlegbar und wird im Register angezeigt', async () => {
  await form(lehrerA, `/teacher/klassen/${klasseId}/faecher/neu`, { name: 'Erdkunde' });
  const bioId = getDb().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND name = 'Erdkunde'").get(klasseId).id;

  // Datum direkt beim Anlegen mitgeben.
  await form(lehrerA, `/teacher/fach/${bioId}/klausuren/neu`, { name: 'Klausur 1', aufgaben: '1', halbjahr: HJ, datum: '2026-03-12' });
  const klausur = getDb().prepare("SELECT * FROM klausuren WHERE fach_id = ? AND name = 'Klausur 1'").get(bioId);
  assert.equal(klausur.datum, '2026-03-12');

  await form(lehrerA, `/teacher/fach/${bioId}/uls/neu`, { name: 'Referat', aufgaben: '1', halbjahr: HJ, datum: '2026-04-01' });
  const ul = getDb().prepare("SELECT * FROM unterrichtsleistungen WHERE fach_id = ? AND name = 'Referat'").get(bioId);
  assert.equal(ul.datum, '2026-04-01');

  // Ungültiges/leeres Datum wird nicht übernommen, führt aber nicht zum Absturz.
  await form(lehrerA, `/teacher/fach/${bioId}/klausuren/neu`, { name: 'Klausur 2', aufgaben: '1', halbjahr: HJ, datum: 'keine-datumsangabe' });
  const klausur2 = getDb().prepare("SELECT * FROM klausuren WHERE fach_id = ? AND name = 'Klausur 2'").get(bioId);
  assert.equal(klausur2.datum, null);

  // Nachträgliches Setzen/Ändern über eigene Routen.
  let r = await form(lehrerA, `/teacher/klausuren/${klausur2.id}/datum`, { datum: '2026-05-20' });
  assert.equal(r.status, 302);
  assert.equal(getDb().prepare('SELECT datum FROM klausuren WHERE id = ?').get(klausur2.id).datum, '2026-05-20');

  r = await form(lehrerA, `/teacher/uls/${ul.id}/datum`, { datum: '2026-06-01' });
  assert.equal(r.status, 302);
  assert.equal(getDb().prepare('SELECT datum FROM unterrichtsleistungen WHERE id = ?').get(ul.id).datum, '2026-06-01');

  // Leeres Datum löscht ein zuvor gesetztes wieder (statt es unverändert zu lassen).
  await form(lehrerA, `/teacher/klausuren/${klausur2.id}/datum`, { datum: '' });
  assert.equal(getDb().prepare('SELECT datum FROM klausuren WHERE id = ?').get(klausur2.id).datum, null);

  // Fremde Lehrkraft ohne Fachzugriff darf das Datum nicht ändern.
  r = await form(lehrerB, `/teacher/klausuren/${klausur.id}/datum`, { datum: '2026-01-01' });
  assert.equal(r.status, 403);

  // Das Datum erscheint im Register-Button (Anzeige im Format TT.MM.JJJJ).
  const html = await (await lehrerA(`/teacher/fach/${bioId}?hj=${encodeURIComponent(HJ)}`)).text();
  assert.match(html, /Klausur 1 <small>\(\d+(\.\d+)?%, 12\.03\.2026\)<\/small>/);
  assert.match(html, /Referat <small>\(\d+(\.\d+)?%, 01\.06\.2026\)<\/small>/);
  // Editierbares Datumsfeld je Klausur/Zusatzleistung im Formular vorhanden.
  assert.match(html, /name="datum" value="2026-03-12"/);
  assert.match(html, /name="datum" value="2026-06-01"/);
});

test.after(async () => {
  await fastify.close();
});
