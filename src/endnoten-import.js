/**
 * Endnoten aus einer Tabelle einlesen (Klassenleitung, Reiter „Endnoten (Direkteingabe)“): Text aus Excel/LibreOffice/Google Sheets
 * (Zellen kopieren und einfügen) oder eine CSV-Datei. Erste Zeile = Kopfzeile mit „Nachname“ und „Vorname“ (oder „Name“ als
 * „Nachname, Vorname“) und je Fach eine Spalte mit dem Fachnamen; darunter eine Zeile je Person.
 *
 * Zwei Quellen für das „Raster“ (Personen × Fächer mit den Regeln je Zelle): die ganze Klasse für die Klassenleitung (ladeEndnotenRaster,
 * src/endnoten-raster.js) und ein einzelnes Fach für die Fachlehrkraft (rasterFuerFach; dort genügt als Spaltenüberschrift auch „Endnote“ bzw.
 * „Note“). Es gelten dieselben Regeln wie bei der Direkteingabe im Raster: nur Fächer, die im Halbjahr gelten und die
 * die Klassenleitung dort direkt eintragen darf (vergangenes Halbjahr oder Fach ohne Lehrkraft), nur Personen, die am Fach
 * teilnehmen, keine Personen, die durch die Notenkonferenz gesperrt sind. Leere Zellen ändern nichts (sie löschen keine Endnote).
 */

import { getDb } from './db.js';
import { ladeEndnoten } from './halbjahr-endnoten.js';
import { istSchuelerGesperrtInFach } from './noten-sperre.js';
import { ladeTeilnehmerMitHerkunft } from './fach-teilnehmer.js';
import { erkenneTrennzeichen, parseZeile } from './csv-import.js';
import { parseEndnoteEingabe, setzeEndnote, notenBereich } from './halbjahr-endnoten.js';

export const MAX_ZEICHEN = 200000;
const MAX_ZEILEN = 500;

/** Vergleichsform für Namen: Groß-/Kleinschreibung, Umlaute, ß und Leerraum egal. */
export function namenSchluessel(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

const NACHNAME = ['nachname', 'familienname', 'surname', 'lastname', 'last name'];
const VORNAME = ['vorname', 'forename', 'firstname', 'first name'];
const EINZELFACH_SPALTEN = ['endnote', 'endnoten', 'note', 'noten', 'gesamtnote', 'halbjahresnote', 'gesamtpunkte', 'punkte'];
const NAME = ['name', 'schueler', 'schüler', 'schueler in', 'schüler in', 'schueler innen', 'schüler/in', 'schüler/innen'];

/** Zerlegt den Text in Kopfzeile und Datenzeilen (Trennzeichen Tab/Semikolon/Komma wird erkannt). */
export function parseTabelle(text) {
  const zeilen = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter((z) => z.trim().length > 0);
  if (!zeilen.length) return { kopf: [], daten: [] };
  const trenner = erkenneTrennzeichen(zeilen[0]);
  const alle = zeilen.map((z) => parseZeile(z, trenner));
  return { kopf: alle[0], daten: alle.slice(1) };
}

/**
 * Prüft die Tabelle gegen das Raster und liefert alles, was passieren würde -- ohne zu speichern.
 * @returns {{ ok: boolean, fehler?: string, eintraege: object[], probleme: string[], zaehler: {neu: number, gleich: number, fehler: number} }}
 */
export function planeEndnotenImport(raster, text) {
  const leer = { eintraege: [], probleme: [], zaehler: { neu: 0, gleich: 0, fehler: 0 } };
  if (String(text || '').length > MAX_ZEICHEN) return { ok: false, fehler: 'Die Tabelle ist zu groß.', ...leer };
  const { kopf, daten } = parseTabelle(text);
  if (!kopf.length) return { ok: false, fehler: 'Bitte zuerst eine Tabelle einfügen oder eine CSV-Datei wählen.', ...leer };
  if (daten.length > MAX_ZEILEN) return { ok: false, fehler: `Zu viele Zeilen (höchstens ${MAX_ZEILEN}).`, ...leer };

  const kopfKey = kopf.map(namenSchluessel);
  const nIdx = kopfKey.findIndex((k) => NACHNAME.some((x) => namenSchluessel(x) === k));
  const vIdx = kopfKey.findIndex((k) => VORNAME.some((x) => namenSchluessel(x) === k));
  const gIdx = nIdx === -1 ? kopfKey.findIndex((k) => NAME.some((x) => namenSchluessel(x) === k)) : -1;
  if ((nIdx === -1 || vIdx === -1) && gIdx === -1) {
    return { ok: false, fehler: 'Die erste Zeile muss die Spalten „Nachname“ und „Vorname“ enthalten (oder eine Spalte „Name“ mit „Nachname, Vorname“), dazu eine Spalte je Fach.', ...leer };
  }
  const personenSpalten = new Set([nIdx, vIdx, gIdx].filter((i) => i !== -1));

  if (!raster.faecher.length) return { ok: false, fehler: 'Für dieses Halbjahr gibt es noch keine Fächer.', ...leer };
  const probleme = [];
  // Fach-Spalten
  const faecherNachName = new Map();
  raster.faecher.forEach((f, i) => { const k = namenSchluessel(f.name); faecherNachName.set(k, faecherNachName.has(k) ? null : i); });
  const spalten = []; // { idx, fachIndex }
  kopf.forEach((titel, idx) => {
    if (personenSpalten.has(idx) || !String(titel).trim()) return;
    let fi = faecherNachName.get(namenSchluessel(titel));
    // Bei einem einzelnen Fach genügt „Endnote“/„Note“ als Überschrift
    if (fi === undefined && raster.faecher.length === 1 && EINZELFACH_SPALTEN.includes(namenSchluessel(titel))) fi = 0;
    if (fi === undefined) probleme.push(`Spalte „${titel}“ passt zu keinem Fach dieses Halbjahrs und wird ignoriert.`);
    else if (fi === null) probleme.push(`Spalte „${titel}“ passt zu mehreren Fächern und wird ignoriert.`);
    else spalten.push({ idx, fachIndex: fi });
  });
  if (!spalten.length) return { ok: false, fehler: 'Keine Spalte passt zu einem Fach dieses Halbjahrs (die Spaltenüberschrift muss dem Fachnamen entsprechen).', ...leer, probleme };

  // Personen
  const personenNachName = new Map();
  raster.zeilen.forEach((z, i) => {
    const k = `${namenSchluessel(z.schueler.nachname)}|${namenSchluessel(z.schueler.vorname)}`;
    personenNachName.set(k, personenNachName.has(k) ? null : i);
  });
  const eintraege = [];
  const zaehler = { neu: 0, gleich: 0, fehler: 0 };
  daten.forEach((felder, zeilenNr) => {
    let nachname; let vorname;
    if (gIdx !== -1) {
      const t = String(felder[gIdx] ?? '').trim();
      if (t.includes(',')) { const [a, ...b] = t.split(','); nachname = a; vorname = b.join(','); } else { const w = t.split(/\s+/); nachname = w.slice(1).join(' '); vorname = w[0]; }
    } else {
      nachname = felder[nIdx]; vorname = felder[vIdx];
    }
    if (!String(nachname ?? '').trim() && !String(vorname ?? '').trim()) return;
    const anzeige = `${String(nachname ?? '').trim()}, ${String(vorname ?? '').trim()}`;
    const zi = personenNachName.get(`${namenSchluessel(nachname)}|${namenSchluessel(vorname)}`);
    if (zi === undefined) { probleme.push(`Zeile ${zeilenNr + 2}: „${anzeige}“ steht nicht in dieser Klasse.`); return; }
    if (zi === null) { probleme.push(`Zeile ${zeilenNr + 2}: „${anzeige}“ gibt es in der Klasse mehrfach (nicht eindeutig).`); return; }
    const zeile = raster.zeilen[zi];
    for (const sp of spalten) {
      const roh = String(felder[sp.idx] ?? '').trim();
      if (roh === '') continue; // leer = nichts ändern
      const zelle = zeile.zellen[sp.fachIndex];
      const fach = zelle.fach;
      const e = { schueler_id: zeile.schueler.id, fach_id: fach.id, person: `${zeile.schueler.nachname}, ${zeile.schueler.vorname}`, fach: fach.name, roh };
      const bereich = notenBereich(fach.notenschluessel);
      const geparst = parseEndnoteEingabe(roh, bereich);
      const alt = zelle.direkt ? (zelle.direkt.ntg ? 'ntg' : String(zelle.direkt.note).replace('.', ',')) : '';
      e.alt = alt;
      let grund = null;
      if (geparst === null) grund = `„${roh}“ ist keine gültige Endnote (erlaubt: ${bereich[0]} bis ${bereich[1]} oder ntg)`;
      else if (!zelle.teilnimmt) grund = 'nimmt an diesem Fach nicht teil';
      else if (zeile.gesperrt) grund = 'gesperrt (Notenkonferenz) – zuerst entsperren';
      else if (!zelle.bearbeitbar) grund = 'für dieses Fach hat die Klassenleitung in diesem Halbjahr keine Direkteingabe (Lehrkraft zugeordnet, Halbjahr läuft noch)';
      if (grund) { e.status = 'fehler'; e.grund = grund; zaehler.fehler += 1; }
      else {
        e.neu = geparst.ntg ? 'ntg' : String(geparst.note).replace('.', ',');
        e.status = e.neu === alt ? 'gleich' : 'neu';
        zaehler[e.status] += 1;
      }
      eintraege.push(e);
    }
  });
  if (!eintraege.length && !probleme.length) probleme.push('Die Tabelle enthält keine Noten.');
  return { ok: true, eintraege, probleme, zaehler };
}

/**
 * Speichert die gültigen, geänderten Einträge (alles in einer Transaktion).
 * @returns {{ ok: boolean, fehler?: string, gespeichert: number, uebersprungen: number, betroffen: Array<{fach_id: number, schueler_id: number}> }}
 */
export function wendeEndnotenImportAn(raster, halbjahr, text, userId) {
  const plan = planeEndnotenImport(raster, text);
  if (!plan.ok) return { ok: false, fehler: plan.fehler, gespeichert: 0, uebersprungen: 0, betroffen: [] };
  const fachNachId = new Map(raster.faecher.map((f) => [f.id, f]));
  const zuSpeichern = plan.eintraege.filter((e) => e.status === 'neu');
  const betroffen = [];
  getDb().transaction(() => {
    for (const e of zuSpeichern) {
      const fach = fachNachId.get(e.fach_id);
      const r = setzeEndnote(fach.id, e.schueler_id, halbjahr, e.roh, notenBereich(fach.notenschluessel), userId);
      if (r.ok) betroffen.push({ fach_id: fach.id, schueler_id: e.schueler_id });
    }
  })();
  return { ok: true, gespeichert: betroffen.length, uebersprungen: plan.eintraege.length - betroffen.length, betroffen, probleme: plan.probleme };
}

/**
 * Raster für ein einzelnes Fach (Direkte Endnoteneingabe der Fachlehrkraft): alle Teilnehmenden, gesperrte Personen und die bisherigen
 * Endnoten; die Zugriffsprüfung (Fach, Halbjahr) macht die Route.
 */
export function rasterFuerFach(fach, halbjahr) {
  const direkt = ladeEndnoten(fach.id, halbjahr);
  const zeilen = ladeTeilnehmerMitHerkunft(fach).map((t) => ({
    schueler: { id: t.id, nachname: t.nachname, vorname: t.vorname },
    gesperrt: Boolean(istSchuelerGesperrtInFach(fach.id, t.id, halbjahr)),
    zellen: [{ fach, teilnimmt: true, bearbeitbar: true, direkt: direkt.get(t.id) ?? null }],
  }));
  return { faecher: [fach], zeilen };
}
