/**
 * Anfragen von außen: Nicht lesbare Adressen beenden die Anwendung nicht, Eingaben von fremden Seiten werden abgewiesen und fremde Seiten
 * dürfen die App nicht einbetten.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noten-test-herkunft-'));
process.env.DB_PFAD = path.join(tempDir, 'test.sqlite3');
process.env.SECRET = 'test-secret-fuer-herkunft-bitte-lang-genug-12345';
process.env.NODE_ENV = 'test';
delete process.env.LEHRERKALENDER_URL;
delete process.env.PUBLIC_URL;

const { buildApp } = await import('../app.js');
const { getDb } = await import('../src/db.js');
const { istFremdeEingabe, einbettungsRegel } = await import('../src/herkunft.js');

let app; let port; let basis; let cookie;
const form = (url, daten, headers = {}) => fetch(basis + url, {
  method: 'POST', redirect: 'manual', body: new URLSearchParams(daten),
  headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}), ...headers },
});
/** Statuszeile einer Anfrage mit unveränderter Adresse (fetch würde sie vorher bereinigen). */
const roh = (zeile) => new Promise((fertig, fehler) => {
  const s = net.connect(port, '127.0.0.1', () => s.write(`${zeile} HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n`));
  let text = '';
  s.setTimeout(3000, () => s.destroy(new Error(`keine Antwort auf ${zeile}`)));
  s.on('data', (d) => { text += d; }).on('end', () => fertig(text)).on('error', fehler);
});
const einladungen = () => getDb().prepare('SELECT COUNT(*) AS c FROM invitations').get().c;

before(async () => {
  app = await buildApp({ logger: false });
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = app.server.address().port;
  basis = `http://127.0.0.1:${port}`;
  const r = await form('/setup', { username: 'admin', display_name: 'Admin', password: 'geheim123456', password2: 'geheim123456' });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(async () => { await app.close(); fs.rmSync(tempDir, { recursive: true, force: true }); });

test('Nicht lesbare Adressen werden mit 400 beantwortet, danach läuft die App weiter', async () => {
  for (const methode of ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PROPFIND', 'TRACE']) {
    for (const pfad of ['/%ff', '/%zz', '/admin/%ff', '/api/v1/%ff', '/static/%ff']) {
      assert.match(await roh(`${methode} ${pfad}`), /^HTTP\/1\.1 400 /, `${methode} ${pfad}`);
    }
  }
  assert.equal((await fetch(`${basis}/login`)).status, 200);
});

test('Unbekannte, aber lesbare Adressen zeigen weiter die Fehlerseite', async () => {
  const r = await fetch(`${basis}/gibt-es-nicht`);
  assert.equal(r.status, 404);
  assert.match(await r.text(), /Seite nicht gefunden/);
});

test('Eingaben von fremden Seiten werden abgewiesen und nicht ausgeführt', async () => {
  const daten = { email: 'x@example.org', display_name: 'Fremd', ttl_days: '7' };
  for (const headers of [
    { 'sec-fetch-site': 'same-site', origin: 'https://andere.example.org' },
    { 'sec-fetch-site': 'cross-site', origin: 'null' },
    { origin: 'https://andere.example.org' },
    { origin: 'null' },
  ]) {
    const r = await form('/admin/einladungen/neu', daten, headers);
    assert.equal(r.status, 403, JSON.stringify(headers));
    assert.match(await r.text(), /nicht von der Notenverwaltung selbst/);
  }
  assert.equal(einladungen(), 0);
});

test('Eigene Seiten und Skripte ohne Browser-Angaben funktionieren unverändert', async () => {
  const daten = { email: 'x@example.org', display_name: 'Eigen', ttl_days: '7' };
  let n = 0;
  for (const headers of [{ 'sec-fetch-site': 'same-origin', origin: basis }, { 'sec-fetch-site': 'none' }, { origin: basis }, {}]) {
    assert.equal((await form('/admin/einladungen/neu', daten, headers)).status, 302, JSON.stringify(headers));
    n += 1;
    assert.equal(einladungen(), n);
  }
});

test('Auch die Anmeldung nimmt nur das eigene Formular an', async () => {
  const r = await form('/login', { username: 'admin', password: 'geheim123456' }, { 'sec-fetch-site': 'cross-site', cookie: '' });
  assert.equal(r.status, 403);
  assert.ok(!(r.headers.get('set-cookie') || '').includes('noten_session'));
});

test('istFremdeEingabe: Proxy, PUBLIC_URL, API und Lesezugriffe', () => {
  const f = (headers, extra = {}, publicUrl) => istFremdeEingabe({ method: 'POST', url: '/teacher', headers, ...extra }, publicUrl);
  // Der vorgeschaltete Server reicht einen anderen Host weiter: Die Angabe des Browsers entscheidet.
  assert.equal(f({ host: '127.0.0.1', 'sec-fetch-site': 'same-origin', origin: 'https://noten.example.org' }), false);
  assert.equal(f({ host: '127.0.0.1', 'x-forwarded-host': 'noten.example.org', origin: 'https://noten.example.org' }), false);
  assert.equal(f({ host: '127.0.0.1', origin: 'https://noten.example.org' }, {}, 'https://noten.example.org/'), false);
  assert.equal(f({ host: '127.0.0.1', origin: 'https://noten.example.org.boese.example' }, {}, 'https://noten.example.org'), true);
  assert.equal(f({ 'sec-fetch-site': 'cross-site' }, { url: '/api/v1/klassen' }), false);
  assert.equal(f({ 'sec-fetch-site': 'cross-site' }, { method: 'GET' }), false);
});

test('Einbetten dürfen nur die App selbst und der eingerichtete Lehrerkalender', async () => {
  for (const pfad of ['/login', '/hilfe', '/gibt-es-nicht', '/static/css/app.css']) {
    assert.equal((await fetch(basis + pfad)).headers.get('content-security-policy'), "frame-ancestors 'self'", pfad);
  }
  assert.equal(einbettungsRegel('https://kalender.example.org'), "frame-ancestors 'self' https://kalender.example.org");
});
