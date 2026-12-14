/**
 * Beratungszettel zur mündlichen Prüfung (SPA): routes/teacher.js
 * GET /teacher/klassen/:id/beratungszettel -> src/beratungszettel.js.
 *
 * Geprüft wird das, was im Alltag schiefgehen kann:
 *  - Zugriff: nur Klassenleitung/Admin UND nur SPA (IHK/BG bekommen 404).
 *  - Inhalt: ein Blatt je Prüfling, Vornote aus den Zeugnispositionen,
 *    schriftliche Prüfung aus dem Prüfungsblock, und zwar in der richtigen
 *    Zelle der Fachtabelle (Zuordnung über den WinSchool-Code, nicht über
 *    die Spaltennummer).
 *  - Kein Platzhalter bleibt stehen; fehlende Noten bleiben leer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-beratungszettel-test-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-beratungszettel-bitte-lang-genug';
process.env.NODE_ENV = 'test';
delete process.env.LDAP_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const JSZip = (await import('jszip')).default;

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

/** Zelltexte aller Tabellen eines document.xml (je Blatt eine Tabelle). */
async function tabellenAusDocx(puffer) {
  const zip = await JSZip.loadAsync(puffer);
  const xml = await zip.file('word/document.xml').async('string');
  const tabellen = [...xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)].map((t) => t[0]);
  const fusszeilen = {};
  for (const name of Object.keys(zip.files)) {
    if (/^word\/footer\d*\.xml$/.test(name)) fusszeilen[name] = await zip.file(name).async('string');
  }
  return {
    xml,
    fusszeilen,
    tabellen: tabellen.map((tabelle) => [...tabelle.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)].map((zeile) => (
      [...zeile[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((zelle) => (
        [...zelle[0].matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('').trim()
      ))
    ))),
  };
}

/** Zellinhalt nach Zeilenbeschriftung (Spalte 1) und Fach-Code (Kopfzeile). */
function zelle(tabelle, zeilenLabel, fachCode) {
  const kopf = tabelle[0];
  const spalte = kopf.findIndex((text) => text.startsWith(fachCode));
  const zeile = tabelle.find((z) => z[0] === zeilenLabel);
  assert.ok(spalte > 0, `Fach-Code ${fachCode} nicht in der Kopfzeile`);
  assert.ok(zeile, `Zeile ${zeilenLabel} nicht gefunden`);
  return zeile[spalte];
}

const admin = client();
let spaKlasseId;
let ihkKlasseId;
let bgKlasseId;
let leereSpaKlasseId;
let schuelerIds = {};

test('Vorbereitung: SPA-Klasse mit zwei Personen, Noten über die echte Eingabemaske, dazu IHK- und BG-Klasse', async () => {
  let r = await form(admin, '/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123', password2: 'adminpass123' });
  assert.equal(r.status, 302);
  await form(admin, '/admin/schuljahre/neu', { bezeichnung: '2026/27' });
  const sj = getDb().prepare('SELECT id FROM schuljahre').get();

  r = await form(admin, '/teacher/klassen/neu', {
    schuljahr_id: String(sj.id), name: 'SPA24b', notenschluessel: 'SPA', spa_bildungsgang: 'SPA_REGULAR', offen_fuer_beitritt: '1',
  });
  assert.equal(r.status, 302);
  spaKlasseId = getDb().prepare("SELECT id FROM klassen WHERE name = 'SPA24b'").get().id;

  r = await form(admin, '/teacher/klassen/neu', {
    schuljahr_id: String(sj.id), name: '13BFI1', notenschluessel: 'IHK', offen_fuer_beitritt: '1',
  });
  assert.equal(r.status, 302);
  ihkKlasseId = getDb().prepare("SELECT id FROM klassen WHERE name = '13BFI1'").get().id;

  r = await form(admin, '/teacher/klassen/neu', {
    schuljahr_id: String(sj.id), name: 'BG26a', notenschluessel: 'BG', offen_fuer_beitritt: '1',
  });
  assert.equal(r.status, 302);
  bgKlasseId = getDb().prepare("SELECT id FROM klassen WHERE name = 'BG26a'").get().id;

  r = await form(admin, '/teacher/klassen/neu', {
    schuljahr_id: String(sj.id), name: 'SPA26a', notenschluessel: 'SPA', spa_bildungsgang: 'SPA_REGULAR', offen_fuer_beitritt: '1',
  });
  assert.equal(r.status, 302);
  leereSpaKlasseId = getDb().prepare("SELECT id FROM klassen WHERE name = 'SPA26a'").get().id;

  const fach = (key) => getDb().prepare('SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = ?').get(spaKlasseId, key).id;
  const lf2 = fach('LF2');
  const lf3 = fach('LF3');
  const deutsch = fach('DEUTSCH');

  for (const [nachname, vorname] of [['Musterfrau', 'Maxi'], ['Beispiel', 'Bert']]) {
    r = await form(admin, `/teacher/klassen/${spaKlasseId}/schueler/neu`, { nachname, vorname });
    assert.equal(r.status, 302);
    schuelerIds[nachname] = getDb().prepare('SELECT id FROM schueler WHERE nachname = ?').get(nachname).id;
  }

  // Person 1: LF1 4. Hj. 12 Punkte, LF2-Komponenten im 4. Hj. (0,4/0,3/0,3) + Prüfung 9,
  // Deutsch 15 Punkte. Person 2: nur Deutsch 15 Punkte.
  const maxi = schuelerIds.Musterfrau;
  const lf1 = fach('LF1');
  const eingabe = (fachId, schuelerId, halbjahr, feld, wert) => form(admin, `/teacher/fach/${fachId}/spa/eingabe`, {
    schueler_id: String(schuelerId), halbjahr: String(halbjahr), feld, wert: String(wert),
  });
  await eingabe(lf1, maxi, 4, 'direktwert', 12);
  await eingabe(lf2, maxi, 4, 'komponente:gesundheit', 10);
  await eingabe(lf2, maxi, 4, 'komponente:erziehung', 13);
  await eingabe(lf2, maxi, 4, 'komponente:entwicklung', 12);
  await eingabe(lf2, maxi, 4, 'pruefungswert', 9);
  await eingabe(deutsch, maxi, 4, 'direktwert', 15);
  await eingabe(lf3, maxi, 4, 'pruefungswert', 6);
  await eingabe(deutsch, schuelerIds.Beispiel, 4, 'direktwert', 15);
});

test('Beratungszettel: ein Blatt je Prüfling, Noten in der richtigen Zelle', async () => {
  const r = await admin(`/teacher/klassen/${spaKlasseId}/beratungszettel?abgabe=2027-07-05&abgabestelle=Frau%20Jess`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /wordprocessingml\.document/);
  assert.match(r.headers.get('content-disposition'), /Beratungszettel_SPA24b_2026_27\.docx/);
  const puffer = Buffer.from(await r.arrayBuffer());
  assert.equal(puffer.subarray(0, 2).toString(), 'PK');

  const { xml, tabellen, fusszeilen } = await tabellenAusDocx(puffer);
  assert.equal(tabellen.length, 2, 'ein Blatt (Formular) je Prüfling');
  assert.ok(!xml.includes('«'), 'kein Platzhalter darf stehen bleiben');

  // Fußzeile: Seitenzahl je Blatt ("1/3"), keine Feldrechnung über das ganze Dokument.
  const alleFusszeilen = Object.values(fusszeilen).join('');
  assert.ok(!alleFusszeilen.includes('NUMPAGES'), 'NUMPAGES würde alle Blätter zusammenzählen');
  assert.match(alleFusszeilen, />3</, 'Seitenzahl je Blatt (3 Seiten Formular)');
  assert.match(alleFusszeilen, /PAGE/, 'Seitenzähler bleibt ein Feld und beginnt je Blatt bei 1');

  // Person 1 (alphabetisch zuerst: Beispiel, Bert) hat nur Deutsch; alles andere bleibt leer.
  const bert = tabellen[0];
  assert.equal(zelle(bert, 'Vornote', 'BFSDE'), '1+'); // 15 Punkte
  assert.equal(zelle(bert, 'Vornote', 'SA21'), ''); // LF1 nichts eingetragen
  assert.equal(zelle(bert, 'schriftlich', 'SA22'), '');

  // Person 2 (Musterfrau, Maxi): LF1 12 Punkte -> 2+, LF2-Komponenten 11,5 -> 2+,
  // Prüfungen: LF2 9 -> 3+, LF3 6 -> 4+, Deutsch 15 -> 1+.
  const maxi = tabellen[1];
  assert.equal(zelle(maxi, 'Vornote', 'SA21'), '2+');
  assert.equal(zelle(maxi, 'Vornote', 'SA22'), '2+');
  assert.equal(zelle(maxi, 'Vornote', 'BFSDE'), '1+');
  assert.equal(zelle(maxi, 'schriftlich', 'SA22'), '3+');
  assert.equal(zelle(maxi, 'schriftlich', 'SA23'), '4+');
  assert.equal(zelle(maxi, 'schriftlich', 'BFSDE'), '');
  // Spalten, die erst nach der mündlichen Prüfung gefüllt werden, bleiben leer.
  assert.equal(zelle(maxi, 'mündlich', 'SA21'), '');
  assert.equal(zelle(maxi, 'Abschl.', 'SA21'), '');

  // Kopfzeile je Blatt: Name, Vorname und Klasse stehen auf beiden Seiten.
  for (const name of ['Beispiel', 'Bert', 'Musterfrau', 'Maxi', 'SPA24b']) {
    assert.ok(xml.includes(name), `${name} fehlt im Dokument`);
  }
});

test('Nummerierung beginnt je Blatt neu (1., 2. … bzw. 2., 3. auf der Rückseite), nicht durchgehend über alle Blätter', async () => {
  const r = await admin(`/teacher/klassen/${spaKlasseId}/beratungszettel?abgabe=2027-07-05&abgabestelle=Frau%20Jess`);
  const zip = await JSZip.loadAsync(Buffer.from(await r.arrayBuffer()));
  const doc = await zip.file('word/document.xml').async('string');
  const numbering = await zip.file('word/numbering.xml').async('string');
  const bloecke = doc.split(/<w:pgNumType w:start="1"\/>/); // je Blatt endet eine Section mit eigenem pgNumType
  const numIdsJeBlatt = bloecke.slice(0, -1).map((b) => [...new Set([...b.matchAll(/<w:numId w:val="(\d+)"\s*\/>/g)].map((m) => m[1]))]);
  assert.ok(numIdsJeBlatt.length >= 2, 'mindestens zwei Blätter');
  const alle = numIdsJeBlatt.flat();
  assert.equal(new Set(alle).size, alle.length, 'jedes Blatt hat eigene Listen (keine gemeinsame numId)');
  for (const ids of numIdsJeBlatt.slice(1)) {
    for (const id of ids) {
      const num = new RegExp(`<w:num w:numId="${id}"[^>]*>[\\s\\S]*?</w:num>`).exec(numbering);
      assert.ok(num, `w:num ${id} fehlt in numbering.xml`);
      assert.match(num[0], /<w:startOverride w:val="\d+"\/>/, 'Startwert wird je Blatt neu gesetzt');
    }
  }
  // Die Liste der Rückseite beginnt wie im Formular bei 2 (Punkt 1 steht dort als Text)
  const starts = [...numbering.matchAll(/<w:startOverride w:val="(\d+)"\/>/g)].map((m) => Number(m[1]));
  assert.ok(starts.includes(2), 'Rückseiten-Liste startet je Blatt wieder bei 2');
});

test('Abgabefrist: ohne gültiges Datum wird nichts erzeugt; Datum und Uhrzeit landen mit berechnetem Wochentag auf Seite 3; Name/Klasse sind gefüllt', async () => {
  for (const q of ['', '?abgabe=', '?abgabe=2027-02-30&abgabestelle=Frau%20Jess', '?abgabe=05.07.2027&abgabestelle=Frau%20Jess', '?abgabe=2027-07-05&abgabestelle=Frau%20Jess&uhrzeit=25:00', '?abgabe=2027-07-05', '?abgabe=2027-07-05&abgabestelle=%20%20']) {
    const r = await admin(`/teacher/klassen/${spaKlasseId}/beratungszettel${q}`);
    assert.equal(r.status, 302, `kein Dokument ohne gültige Frist (${q || 'ohne Angabe'})`);
    assert.equal(r.headers.get('location'), `/teacher/klassen/${spaKlasseId}/zeugnis?hj=4`);
  }
  const r = await admin(`/teacher/klassen/${spaKlasseId}/beratungszettel?abgabe=2027-07-05&uhrzeit=14:30&abgabestelle=Herr%20M%C3%BCller%20%26%20Co.`);
  assert.equal(r.status, 200);
  const { xml } = await tabellenAusDocx(Buffer.from(await r.arrayBuffer()));
  const text = [...xml.matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
  assert.ok(text.includes('Montag, 05.07.2027, 14.30 Uhr'), 'Frist mit Wochentag');
  assert.ok(text.includes('bei Herr Müller &amp; Co. abzugeben'), 'Abgabestelle aus dem Eingabefeld (XML-maskiert)');
  assert.ok(!text.includes('bei Frau Jess abzugeben'), 'nicht mehr fest in der Vorlage');
  assert.ok(!text.includes('07.07.2025'), 'die alte feste Frist ist weg');
  assert.ok(!xml.includes('«'), 'kein Platzhalter bleibt stehen');
  assert.ok(/Name: [^<]*, Klasse: SPA24b/.test(text), 'Name und Klasse stehen auf Seite 3');
  assert.ok(!/Name:_|Klasse:_/.test(text), 'keine leeren Linien mehr bei Name/Klasse');
  const namen = text.match(/Name: ([^,]+), Klasse/g);
  assert.equal(namen.length, 2, 'je Prüfling einmal');
  assert.notEqual(namen[0], namen[1], 'verschiedene Personen');
});

test('formatiereAbgabe: Wochentag, Format, Ungültiges', async () => {
  const { formatiereAbgabe, bereinigeAbgabestelle } = await import('../src/beratungszettel.js');
  assert.equal(bereinigeAbgabestelle('  Frau   Jess \n'), 'Frau Jess');
  assert.equal(bereinigeAbgabestelle('«x»'), 'x');
  assert.equal(bereinigeAbgabestelle('a'.repeat(100)).length, 60);
  assert.equal(bereinigeAbgabestelle('   '), null);
  assert.equal(bereinigeAbgabestelle(undefined), null);
  assert.equal(formatiereAbgabe('2025-07-07'), 'Montag, 07.07.2025, 12.00 Uhr');
  assert.equal(formatiereAbgabe('2027-12-31', '8:05'), 'Freitag, 31.12.2027, 08.05 Uhr');
  assert.equal(formatiereAbgabe('2028-02-29'), 'Dienstag, 29.02.2028, 12.00 Uhr');
  for (const [d, u] of [['2027-02-29', '12:00'], ['', '12:00'], ['2027-13-01', '12:00'], ['2027-07-05', '24:00'], ['2027-07-05', 'abc'], [undefined, undefined]]) {
    assert.equal(formatiereAbgabe(d, u), null, `${d} ${u}`);
  }
});

test('Beratungszettel gibt es nicht für IHK- und BG-Klassen (auch nicht für den Admin)', async () => {
  for (const klasseId of [ihkKlasseId, bgKlasseId]) {
    const r = await admin(`/teacher/klassen/${klasseId}/beratungszettel`);
    assert.equal(r.status, 404, `Klasse ${klasseId} darf keinen Beratungszettel liefern`);
    const html = await r.text();
    assert.match(html, /nur für SPA-Klassen/);
  }
});

test('Leere SPA-Klasse: kein Beratungszettel, verständlicher Hinweis statt leerem Formular', async () => {
  const r = await admin(`/teacher/klassen/${leereSpaKlasseId}/beratungszettel?abgabe=2027-07-05&abgabestelle=Frau%20Jess`);
  assert.equal(r.status, 404);
  assert.match(await r.text(), /keine Schüler\/innen/);
});

test('Zugriffsschutz: Lehrkraft ohne Klassenleitung bekommt keinen Beratungszettel', async () => {
  await form(admin, '/admin/einladungen/neu', { display_name: 'Lehrer C', ttl_days: '14' });
  const inv = getDb().prepare('SELECT token FROM invitations ORDER BY id DESC').get();
  const lehrerC = client();
  await form(lehrerC, `/einladung/${inv.token}`, { username: 'lehrerc', display_name: 'Lehrer C', password: 'passwortC1', password2: 'passwortC1' });
  const r = await lehrerC(`/teacher/klassen/${spaKlasseId}/beratungszettel`);
  assert.equal(r.status, 403);
});

test('Knopf erscheint auf der Zeugnisübersicht der SPA-Klasse, aber nicht auf anderen Seiten', async () => {
  const r = await admin(`/teacher/klassen/${spaKlasseId}/zeugnis?hj=4`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, new RegExp(`/teacher/klassen/${spaKlasseId}/beratungszettel`));

  const ihk = await admin(`/teacher/klassen/${ihkKlasseId}/zeugnis?hj=4`);
  assert.equal(ihk.status, 404);
  assert.ok(!(await ihk.text()).includes('beratungszettel'));
});

test('Spalte "Kurs"/WPK: Zeugnisübersicht und Fachseite zeigen Kursname und Kurs-Note je Person', async () => {
  await form(admin, '/admin/schuljahre/neu', { bezeichnung: '2027/28' });
  const sj = getDb().prepare("SELECT id FROM schuljahre WHERE bezeichnung = '2027/28'").get().id;
  const adminId = getDb().prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  const { legeKursAn } = await import('../src/kurse.js');
  const kurs = legeKursAn({ userId: adminId, schuljahrId: sj, name: 'Tiergestützte Pädagogik', notenschluessel: 'SPA' });
  assert.ok(kurs.ok);
  const lf1 = getDb().prepare("SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = 'LF1'").get(spaKlasseId).id;
  const maxi = schuelerIds.Musterfrau;
  getDb().prepare('INSERT INTO fach_teilnehmer (fach_id, schueler_id) VALUES (?, ?)').run(kurs.fachId, maxi);
  getDb().prepare('INSERT INTO spa_fach_kurse (spa_fach_id, kurs_fach_id) VALUES (?, ?)').run(lf1, kurs.fachId);
  getDb().prepare("INSERT INTO halbjahr_endnoten (fach_id, schueler_id, halbjahr, note) VALUES (?, ?, '2. Halbjahr', 9)").run(kurs.fachId, maxi);

  let html = await (await admin(`/teacher/klassen/${spaKlasseId}/zeugnis?hj=4`)).text();
  assert.ok(html.includes('Tiergestützte Pädagogik: 9'), 'Kursname und Note stehen bei der Person im Kurs');
  assert.equal(html.split('Tiergestützte Pädagogik: 9').length, 2, 'nur bei Maxi, nicht bei Bert');

  html = await (await admin(`/teacher/fach/${lf1}?ansicht=endnoten&hj=4`)).text();
  assert.ok(html.includes('Kurs (Note)'), 'Spaltenkopf auf der Fachseite');
  assert.ok(html.includes('Tiergestützte Pädagogik: 9'), 'Kursname und Note auf der Fachseite');
});

test.after(async () => {
  await fastify.close();
});
