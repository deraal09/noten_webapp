/**
 * CSV-Export: pro Klasse oder pro Schuljahr.
 * Excel-freundlich (UTF-8 BOM, ; als Trennzeichen).
 */

import { csvZelle } from '../export-halbjahresuebersicht.js';
import { csvRechner } from '../notenschluessel.js';
import { sortiereNachName } from '../format.js';
import { klassenLaufzeit, halbjahrNr, schuljahrDesHalbjahrs, muendlichProzentFuerFach } from '../klassen-jahre.js';
import { getDb } from '../db.js';
import { ladeEndnoten } from '../halbjahr-endnoten.js';
import { ladeUnterrichtTermine, datumsAuswertung, berechneGesamtnoten, unterfaecherDesHalbjahrs } from '../noten-service.js';
import {
  requireAuth, userDarfKlasseExportieren, userHatFachZgriff, userIstKlassenlehrer, klasseHatKlassenleitung, istErstellerDerKlasse,
} from '../auth.js';
import {
  noteAusPunkten, klausurNote, parseKlausurTeile, gesamtnoteHj, gesamtnoteJahr, unterrichtsleistungNote, formatNote, neWert,
} from '../grade-calc.js';

export default async function exportRoutes(fastify) {
  fastify.addHook('preHandler', requireAuth);

  fastify.get('/klasse/:id.csv', async (request, reply) => {
    const klasse = ladeKlasse(request.params.id);
    if (!klasse) return reply.code(404).send('Klasse nicht gefunden');
    if (!userDarfKlasseExportieren(request.user, klasse.id)) return reply.code(403).send('Keine Berechtigung');

    const csv = '\ufeff' + [HEADER.join(';'), ...baueKlasseCsv(klasse, request.user)].join('\n');
    const filename = `Noten_${klasse.schuljahr_bezeichnung}_${klasse.name}.csv`.replace(/[^\w.-]/g, '_');
    return bauReply(reply, csv, filename);
  });

  fastify.get('/schuljahr/:id.csv', async (request, reply) => {
    const sj = getDb().prepare('SELECT * FROM schuljahre WHERE id = ?').get(request.params.id);
    if (!sj) return reply.code(404).send('Schuljahr nicht gefunden');

    // Dieselbe Regel wie beim Einzel-Export oben: userDarfKlasseExportieren()
    // ist die einzige Quelle dafür, wer eine Klasse exportieren darf.
    // Vorher stand hier eine eigene Abfrage, die zusätzlich
    // `klassen_lehrkraefte` einschloss — damit konnte die Klassenleitung über
    // den Schuljahres-Export genau die Live-Noten herausziehen, die ihr der
    // Einzel-Export bewusst verweigert (sie soll nur den Sync-Stand sehen,
    // siehe src/noten-sync.js). Umgekehrt fehlte dort `created_by_id`, sodass
    // die Ersteller/in ihrer eigenen Klasse hier leer ausging.
    const alleKlassen = getDb().prepare(`
      SELECT k.*, s.bezeichnung AS schuljahr_bezeichnung
      FROM klassen k JOIN schuljahre s ON s.id = k.schuljahr_id
      WHERE s.id = ? AND k.ist_kurs_huelle = 0 ORDER BY k.name
    `).all(sj.id);
    const klassen = alleKlassen.filter((k) => userDarfKlasseExportieren(request.user, k.id));
    if (!klassen.length) return reply.code(403).send('Keine Berechtigung');

    const bufs = ['\ufeff'];
    bufs.push(HEADER.join(';'));
    for (const klasse of klassen) {
      bufs.push(...baueKlasseCsv(klasse, request.user));
    }
    const filename = `Noten_${sj.bezeichnung}_komplett.csv`.replace(/[^\w.-]/g, '_');
    return bauReply(reply, bufs.join('\n'), filename);
  });
}

const HEADER = [
  'Schuljahr', 'Klasse', 'Notenschlüssel',
  'Fach', 'Nachname', 'Vorname', 'Halbjahr',
  'Unterrichtsleistung (bewertet)', 'Klausuren',
  'Gesamtnote Halbjahr',
  'Fehlzeiten entschuldigt (h)', 'Fehlzeiten unentschuldigt (h)',
  'Fehlzeiten betrieblich (h)',
];

function ladeKlasse(id) {
  return getDb().prepare(`
    SELECT k.*, s.bezeichnung AS schuljahr_bezeichnung
    FROM klassen k JOIN schuljahre s ON s.id = k.schuljahr_id
    WHERE k.id = ?
  `).get(id);
}

// Dieselbe Entschärfung wie in der Halbjahresübersicht (ein Name wie "=HYPERLINK(…)" darf in Excel keine Formel werden);
// "-" allein steht hier für "keine Note" und bleibt.
const escapeCell = (v) => (v === '-' ? v : csvZelle(v));

function fmtNote(n) {
  if (n === null || n === undefined) return '-';
  return formatNote(n).replace('.', ',');
}

function bauReply(reply, csv, filename) {
  return reply
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="${filename}"`)
    .send(csv);
}

/**
 * Alles exportieren darf nur der Admin -- und wer die Klasse angelegt hat, solange es keine Klassenleitung gibt. Alle anderen bekommen dieselben
 * Noten wie auf ihren Fachseiten: nur eigene Fächer in den zugeordneten Halbjahren (sonst käme jede Lehrkraft über einen Beitritt an alle Noten).
 */
function darfAllesExportieren(user, klasseId) {
  return user.isAdmin || (!klasseHatKlassenleitung(klasseId) && istErstellerDerKlasse(user, klasseId));
}

/** Eigenes Fach im Halbjahr -- oder ein Unterfach davon, wenn sich die Note in diesem Halbjahr aus Unterfächern zusammensetzt (wie auf der Fachseite). */
function darfFachExportieren(user, fach, halbjahr) {
  return userHatFachZgriff(user, fach.id, halbjahr)
    || unterfaecherDesHalbjahrs(fach, halbjahr).some((u) => userHatFachZgriff(user, u.id, halbjahr));
}

function baueKlasseCsv(klasse, user) {
  const db = getDb();
  const alles = darfAllesExportieren(user, klasse.id);
  const mitFehlzeiten = alles || userIstKlassenlehrer(user, klasse.id);
  const darf = (fach, hj) => alles || darfFachExportieren(user, fach, hj);
  const schueler = db.prepare('SELECT * FROM schueler WHERE klasse_id = ? ORDER BY nachname, vorname').all(klasse.id);
  const faecher = sortiereNachName(db.prepare('SELECT * FROM faecher WHERE klasse_id = ? AND parent_fach_id IS NULL').all(klasse.id));
  // Notenschlüssel je Halbjahr (Fassung zum Ende des Halbjahrs bzw. zur Notensperre der Person).
  const rechner = new Map();
  const csvFuer = (hj, schuelerId) => {
    if (!rechner.has(hj)) rechner.set(hj, csvRechner(klasse, hj));
    return rechner.get(hj)(schuelerId);
  };
  // Halbjahresnote wie in der App (mit Verrechnung, Unterfächern und direkt eingetragenen Endnoten). In SPA-Klassen werden direkte Endnoten als
  // Punkte (0-15) geführt, die berechneten Noten als Note 1-6 -- deshalb dort als „12 Punkte“ gekennzeichnet und nie miteinander verrechnet.
  const istSpa = klasse.notenschluessel === 'SPA';
  const noten = new Map();
  const notenFuer = (fachId, hj) => {
    const key = `${fachId}|${hj}`;
    if (!noten.has(key)) noten.set(key, istSpa ? spaDirektPunkte(fachId, hj) : berechneGesamtnoten(fachId, hj));
    return noten.get(key);
  };
  const ergebnis = (f, s, hj) => {
    const zeile = zeileFuerSchuelerFachHj(klasse, csvFuer(hj, s.id), f, s, hj);
    const n = notenFuer(f.id, hj);
    if (!n.has(s.id)) return { ...zeile, text: fmtNote(zeile.gn) };
    if (istSpa) return { ...zeile, gn: null, punkte: true, text: n.get(s.id) === null ? '-' : `${String(n.get(s.id)).replace('.', ',')} Punkte` };
    return { ...zeile, gn: n.get(s.id), text: fmtNote(n.get(s.id)) };
  };
  const fzRows = !mitFehlzeiten ? [] : db.prepare(`
    SELECT fz.schueler_id, fz.halbjahr, fz.typ, fz.stunden
    FROM fehlzeiten fz JOIN schueler s ON s.id = fz.schueler_id
    WHERE s.klasse_id = ?
  `).all(klasse.id);
  const fzMap = {};
  for (const fz of fzRows) {
    fzMap[fz.schueler_id] ??= {};
    fzMap[fz.schueler_id][fz.halbjahr] ??= {};
    fzMap[fz.schueler_id][fz.halbjahr][fz.typ] = fz.stunden;
  }
  const lines = [];
  const laufzeit = klassenLaufzeit(klasse.id);
  const HALBJAHRE = laufzeit.halbjahre;
  for (const f of faecher) {
    for (const s of schueler) {
      for (const hj of HALBJAHRE) {
        if (!darf(f, hj)) continue;
        const zeile = ergebnis(f, s, hj);
        const fzHj = fzMap[s.id]?.[hj] || {};
        lines.push([
          schuljahrDesHalbjahrs(laufzeit, halbjahrNr(hj)) ?? klasse.schuljahr_bezeichnung, klasse.name, klasse.notenschluessel,
          f.name, s.nachname, s.vorname, hj,
          zeile.muendlich_bewertet, zeile.klausuren,
          zeile.text,
          fzHj.entschuldigt ?? '', fzHj.unentschuldigt ?? '', fzHj.betrieblich ?? '',
        ].map(escapeCell).join(';'));
      }
    }
  }
  // Jahresnoten
  lines.push('');
  lines.push('=== Jahresnoten ===');
  lines.push(['Schuljahr', 'Klasse', 'Fach', 'Nachname', 'Vorname', 'Jahresnote'].map(escapeCell).join(';'));
  for (const f of faecher) {
    if (!HALBJAHRE.every((hj) => darf(f, hj))) continue; // die Jahresnote verriete sonst auch die nicht zugeordneten Halbjahre
    for (const s of schueler) {
      const hjWerte = HALBJAHRE.map((hj) => ergebnis(f, s, hj));
      const jn = hjWerte.some((w) => w.punkte) ? null : gesamtnoteJahr(hjWerte.map((w) => w.gn));
      lines.push([
        klasse.schuljahr_bezeichnung, klasse.name, f.name, s.nachname, s.vorname, fmtNote(jn),
      ].map(escapeCell).join(';'));
    }
  }
  return lines;
}

/** SPA: von Hand eingetragene Punkte eines Halbjahrs (Klassenleitung vor Fachlehrkraft) als Map<schueler_id, Punkte|null>; null = ntg. */
function spaDirektPunkte(fachId, halbjahr) {
  const punkte = new Map(getDb().prepare('SELECT schueler_id, direktwert FROM spa_eingaben WHERE fach_id = ? AND halbjahr = ? AND direktwert IS NOT NULL')
    .all(fachId, halbjahrNr(halbjahr)).map((r) => [r.schueler_id, r.direktwert]));
  for (const [id, e] of ladeEndnoten(fachId, halbjahr)) punkte.set(id, e.ntg ? null : e.note);
  return punkte;
}

function zeileFuerSchuelerFachHj(klasse, csv, fach, schueler, halbjahr) {
  const db = getDb();
  const klausuren = db.prepare(
    'SELECT * FROM klausuren WHERE fach_id = ? AND halbjahr = ? ORDER BY id'
  ).all(fach.id, halbjahr);
  const uls = db.prepare(
    'SELECT * FROM unterrichtsleistungen WHERE fach_id = ? AND halbjahr = ? ORDER BY id'
  ).all(fach.id, halbjahr);
  const klausurData = klausuren.map((k) => {
    const row = db.prepare('SELECT punkte, extrapunkte FROM klausur_ergebnisse WHERE klausur_id = ? AND schueler_id = ?')
      .get(k.id, schueler.id);
    const punkte = row ? JSON.parse(row.punkte) : null;
    const note = punkte ? klausurNote(punkte, JSON.parse(k.max_punkte_pro_aufgabe), parseKlausurTeile(k.teile), csv, row.extrapunkte ?? 0) : null;
    return { note, gewichtung: k.gewichtung };
  });
  const zusatzleistungen = uls.map((u) => {
    const row = db.prepare('SELECT punkte FROM ul_ergebnisse WHERE ul_id = ? AND schueler_id = ?')
      .get(u.id, schueler.id);
    const punkte = row ? JSON.parse(row.punkte) : null;
    const note = punkte ? noteAusPunkten(punkte, JSON.parse(u.max_punkte_pro_aufgabe), csv) : null;
    return { note, gewichtung: u.gewichtung };
  });
  const da = datumsAuswertung(schueler.id, ladeUnterrichtTermine(fach.id, halbjahr), neWert(fach.notenschluessel || klasse.notenschluessel));
  const datumsWerte = da.werte;
  const { datumsDurchschnitt, note: muendlicheNote } = unterrichtsleistungNote(datumsWerte, zusatzleistungen, da.durchschnitt);
  const ulPct = muendlichProzentFuerFach({ ...fach, klasse_id: klasse.id }, halbjahr, 60);
  const schriftlichPct = 100 - ulPct;
  const gn = gesamtnoteHj(schriftlichPct, ulPct, klausurData, [{ note: muendlicheNote, gewichtung: 1 }], csv);
  const zusatzTeil = zusatzleistungen.filter((u) => u.note !== null)
    .map((u) => `${formatNote(u.note)}(${Math.round(u.gewichtung)}%)`).join(' | ');
  const datumsTeil = datumsDurchschnitt !== null ? `Datumstabelle-Ø ${formatNote(datumsDurchschnitt)} (${datumsWerte.length} Termine)` : '';
  return {
    muendlich_bewertet: [datumsTeil, zusatzTeil].filter(Boolean).join(' | '),
    klausuren: klausurData.filter((k) => k.note !== null).map((k) => `${formatNote(k.note)}(${Math.round(k.gewichtung)}%)`).join(' | '),
    gn,
  };
}
