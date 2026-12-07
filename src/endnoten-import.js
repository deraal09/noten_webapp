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
import { spaSchemaFuerFach, ladeEingabeAnzeige } from './spa-noten-service.js';
import { KOMPONENTEN_NAMEN } from './spa-schema.js';
import { speichereSpaFeld, parseSpaPunkte } from './spa-eingabe.js';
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


/** Spalten „Nachname“/„Vorname“ (oder „Name“) in der Kopfzeile finden. */
function kopfIndizes(kopf) {
  const kopfKey = kopf.map(namenSchluessel);
  const nIdx = kopfKey.findIndex((k) => NACHNAME.some((x) => namenSchluessel(x) === k));
  const vIdx = kopfKey.findIndex((k) => VORNAME.some((x) => namenSchluessel(x) === k));
  const gIdx = nIdx === -1 ? kopfKey.findIndex((k) => NAME.some((x) => namenSchluessel(x) === k)) : -1;
  if ((nIdx === -1 || vIdx === -1) && gIdx === -1) {
    return { fehler: 'Die erste Zeile muss die Spalten „Nachname“ und „Vorname“ enthalten (oder eine Spalte „Name“ mit „Nachname, Vorname“), dazu die Spalten mit den Noten.' };
  }
  return { nIdx, vIdx, gIdx, personenSpalten: new Set([nIdx, vIdx, gIdx].filter((i) => i !== -1)) };
}

/** Nachname/Vorname einer Datenzeile. */
function namenAusZeile(felder, { nIdx, vIdx, gIdx }) {
  if (gIdx !== -1) {
    const t = String(felder[gIdx] ?? '').trim();
    if (t.includes(',')) { const [a, ...b] = t.split(','); return { nachname: a, vorname: b.join(',') }; }
    const w = t.split(/\s+/);
    return { nachname: w.slice(1).join(' '), vorname: w[0] };
  }
  return { nachname: felder[nIdx], vorname: felder[vIdx] };
}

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

  const k = kopfIndizes(kopf);
  if (k.fehler) return { ok: false, fehler: k.fehler, ...leer };
  const { nIdx, vIdx, gIdx, personenSpalten } = k;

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
    const { nachname, vorname } = namenAusZeile(felder, { nIdx, vIdx, gIdx });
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

// ---------------------------------------------------------------- SPA-Fächer (eigene Eingabemaske mit Punkten 0–15)

const SPA_PUNKTE = ['punkte', 'direktwert', 'endpunkte', 'gesamtpunkte', 'note', 'endnote'];
const SPA_PRUEFUNG = ['pruefung', 'pruefungswert', 'pruefungspunkte'];
const SPA_NA = ['n a', 'na', 'n/a', 'nicht bewertet'];
const JA = ['1', 'ja', 'j', 'x', 'true', 'wahr', 'n/a', 'na', 'n.a.'];
const NEIN = ['0', 'nein', 'n', 'false', 'falsch'];

/** Die Spalten der SPA-Eingabemaske eines Halbjahrs: { feld, name, art: 'punkte'|'na', aliase }. */
export function spaSpalten(schemaHj) {
  const spalten = [];
  if (schemaHj.halbjahrModus === 'komponenten_gewichtet') {
    for (const k of schemaHj.komponenten) {
      const name = KOMPONENTEN_NAMEN[k.schluessel] || k.schluessel;
      spalten.push({ feld: `komponente:${k.schluessel}`, name, art: 'punkte', aliase: [name, k.schluessel] });
    }
  } else {
    spalten.push({ feld: 'direktwert', name: 'Punkte', art: 'punkte', aliase: ['Punkte', ...SPA_PUNKTE] });
  }
  if (schemaHj.pruefung) spalten.push({ feld: 'pruefungswert', name: 'Prüfung', art: 'punkte', aliase: ['Prüfung', ...SPA_PRUEFUNG] });
  if (schemaHj.deaktivierbar) spalten.push({ feld: 'ist_na', name: 'n/a', art: 'na', aliase: SPA_NA });
  return spalten;
}

/**
 * Wie planeEndnotenImport, aber für ein SPA-Fach und ein Halbjahr (Zahl 1–4): Die Spalten sind die der Eingabemaske (je Komponente bzw.
 * „Punkte“, „Prüfung“, „n/a“). Punkte 0–15; leere Zellen ändern nichts. Eintrag: { schueler_id, feld, person, fach (= Spalte), … }.
 */
export function planeSpaImport(fach, halbjahrNr, text) {
  const leer = { eintraege: [], probleme: [], zaehler: { neu: 0, gleich: 0, fehler: 0 } };
  if (String(text || '').length > MAX_ZEICHEN) return { ok: false, fehler: 'Die Tabelle ist zu groß.', ...leer };
  const { kopf, daten } = parseTabelle(text);
  if (!kopf.length) return { ok: false, fehler: 'Bitte zuerst eine Tabelle einfügen oder eine CSV-Datei wählen.', ...leer };
  if (daten.length > MAX_ZEILEN) return { ok: false, fehler: `Zu viele Zeilen (höchstens ${MAX_ZEILEN}).`, ...leer };
  const k = kopfIndizes(kopf);
  if (k.fehler) return { ok: false, fehler: k.fehler, ...leer };

  const db = getDb();
  const { schema } = spaSchemaFuerFach(db, fach.id);
  const schemaHj = schema.find((s) => s.halbjahr === halbjahrNr);
  if (!schemaHj) return { ok: false, fehler: 'Dieses Halbjahr gibt es im Bewertungsschema des Fachs nicht.', ...leer };
  const spalten = spaSpalten(schemaHj);
  const probleme = [];
  const zuordnung = []; // { idx, spalte }
  kopf.forEach((titel, idx) => {
    if (k.personenSpalten.has(idx) || !String(titel).trim()) return;
    const t = namenSchluessel(titel);
    const sp = spalten.find((x) => x.aliase.some((a) => namenSchluessel(a) === t));
    if (sp) zuordnung.push({ idx, spalte: sp });
    else probleme.push(`Spalte „${titel}“ passt zu keiner Spalte der Eingabemaske (${spalten.map((x) => x.name).join(', ')}) und wird ignoriert.`);
  });
  if (!zuordnung.length) return { ok: false, fehler: `Keine Spalte passt zur Eingabemaske dieses Halbjahrs (${spalten.map((x) => x.name).join(', ')}).`, ...leer, probleme };

  const teilnehmer = ladeTeilnehmerMitHerkunft(fach);
  const personen = new Map();
  teilnehmer.forEach((t, i) => {
    const key = `${namenSchluessel(t.nachname)}|${namenSchluessel(t.vorname)}`;
    personen.set(key, personen.has(key) ? null : i);
  });
  const eintraege = [];
  const zaehler = { neu: 0, gleich: 0, fehler: 0 };
  daten.forEach((felder, zeilenNr) => {
    const { nachname, vorname } = namenAusZeile(felder, k);
    if (!String(nachname ?? '').trim() && !String(vorname ?? '').trim()) return;
    const anzeige = `${String(nachname ?? '').trim()}, ${String(vorname ?? '').trim()}`;
    const pi = personen.get(`${namenSchluessel(nachname)}|${namenSchluessel(vorname)}`);
    if (pi === undefined) { probleme.push(`Zeile ${zeilenNr + 2}: „${anzeige}“ steht nicht in diesem Fach.`); return; }
    if (pi === null) { probleme.push(`Zeile ${zeilenNr + 2}: „${anzeige}“ gibt es mehrfach (nicht eindeutig).`); return; }
    const person = teilnehmer[pi];
    const gesperrt = Boolean(istSchuelerGesperrtInFach(fach.id, person.id, String(halbjahrNr)));
    const alt = ladeEingabeAnzeige(db, fach.id, person.id, halbjahrNr, schemaHj);
    for (const z of zuordnung) {
      const roh = String(felder[z.idx] ?? '').trim();
      if (roh === '') continue;
      const e = { schueler_id: person.id, feld: z.spalte.feld, person: `${person.nachname}, ${person.vorname}`, fach: z.spalte.name, roh };
      let grund = null;
      let neu = '';
      let bisher = '';
      if (z.spalte.art === 'na') {
        const t = roh.toLowerCase();
        const an = JA.includes(t);
        if (!an && !NEIN.includes(t)) grund = `„${roh}“ ist kein gültiger Wert (erlaubt: ja/nein, 1/0)`;
        else { e.roh = an ? '1' : '0'; neu = an ? 'ja' : 'nein'; bisher = alt.istNa ? 'ja' : 'nein'; }
      } else {
        const wert = parseSpaPunkte(roh.replace(',', '.'));
        if (wert === undefined || wert === null) grund = `„${roh}“ ist kein gültiger Punktwert (0 bis 15)`;
        else {
          e.roh = String(wert);
          neu = String(wert).replace('.', ',');
          const vorher = z.spalte.feld.startsWith('komponente:') ? alt.komponenten?.[z.spalte.feld.slice(11)] : (z.spalte.feld === 'pruefungswert' ? alt.pruefungswert : alt.direktwert);
          bisher = vorher === null || vorher === undefined ? '' : String(vorher).replace('.', ',');
        }
      }
      e.alt = bisher;
      if (!grund && gesperrt) grund = 'gesperrt (Notenkonferenz) – zuerst entsperren';
      if (grund) { e.status = 'fehler'; e.grund = grund; zaehler.fehler += 1; }
      else { e.neu = neu; e.status = neu === bisher ? 'gleich' : 'neu'; zaehler[e.status] += 1; }
      eintraege.push(e);
    }
  });
  if (!eintraege.length && !probleme.length) probleme.push('Die Tabelle enthält keine Werte.');
  return { ok: true, eintraege, probleme, zaehler, schemaHj };
}

/** Speichert die gültigen, geänderten Einträge eines SPA-Imports (eine Transaktion). */
export function wendeSpaImportAn(fach, halbjahrNr, text) {
  const plan = planeSpaImport(fach, halbjahrNr, text);
  if (!plan.ok) return { ok: false, fehler: plan.fehler, gespeichert: 0, uebersprungen: 0 };
  const db = getDb();
  const { schema } = spaSchemaFuerFach(db, fach.id);
  const zuSpeichern = plan.eintraege.filter((e) => e.status === 'neu');
  let gespeichert = 0;
  db.transaction(() => {
    for (const e of zuSpeichern) {
      const r = speichereSpaFeld({ db, fach, schema, schuelerId: e.schueler_id, halbjahr: halbjahrNr, feld: e.feld, roh: e.roh });
      if (r.ok) gespeichert += 1;
    }
  })();
  return { ok: true, gespeichert, uebersprungen: plan.eintraege.length - gespeichert, probleme: plan.probleme };
}
