/**
 * Beratungszettel zur Wahl der mündlichen Prüfung (SPA, Abschlusszeugnis).
 *
 * Erzeugt aus den Daten der App ein Word-Dokument mit einem Blatt je Prüfling
 * (amtliches Formular "Notenbekanntgabe und Erklärung des Prüflings zur
 * mündlichen Prüfung", Fassung mit dem BBZ-Hauskopf). Die Werte sind dieselben,
 * die das Abschlusszeugnis zeigt: Zeugnispositionen (Vornote) und Prüfungsblock
 * (schriftliche Prüfung) aus `zeugnisMitQuellen()` -- also keine zweite
 * Rechenlogik und keine Excel-Formeln.
 *
 * Die Fachtabelle des Formulars wird über den WinSchool-Code in der Kopfzelle
 * (BFSDE, SA21, …) angesprochen, nicht über Spaltennummern: eine geänderte
 * Spaltenreihenfolge im Formular ändert nichts an der Zuordnung.
 *
 * Bewusst NICHT gefüllt: "mündlich" und "Abschl." (entstehen erst nach der
 * mündlichen Prüfung) und "Aktuell" (Zwischenstand gibt es in diesem Blatt
 * nicht). Für andere Notenschlüssel als SPA gibt es keinen Beratungszettel.
 */

import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { zeugnisMitQuellen } from './spa-zeugnis-quellen.js';

const VORLAGE = new URL('../assets/beratungszettel-vorlage.docx', import.meta.url);

/** Seiten des Formulars je Prüfling: Vorderseite, Rückseite (§ 19 BS-PrüVO), Erklärung nach § 20 (5). */
export const SEITEN_JE_BLATT = 3;

/** SPA-Fachschlüssel der App -> WinSchool-Code der Fachtabelle im Formular. */
export const FORMULAR_FACH = {
  DEUTSCH: 'BFSDE',
  ENGLISCH: 'BFSEN',
  MATHEMATIK: 'BFSMA',
  RELIGION: 'BFSRE',
  WIPO: 'BFSWP',
  LF1: 'SA21',
  LF2: 'SA22',
  LF3: 'SA23',
  LF4: 'SA24',
  WPK: 'SA25',
  PRAXIS: 'SA26',
};

const WOCHENTAGE = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

/**
 * Abgabefrist für Seite 3 des Formulars („Dieses Blatt ist bis spätestens zum <Frist> bei Frau … abzugeben“): Datum (YYYY-MM-DD, echtes
 * Kalenderdatum) und Uhrzeit (HH:MM, Vorgabe 12:00) -> „Montag, 07.07.2027, 12.00 Uhr“ (Wochentag wird berechnet).
 * @returns {string|null} Text oder null, wenn Datum/Uhrzeit ungültig sind
 */
export function formatiereAbgabe(datum, uhrzeit = '12:00') {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(datum || '').trim());
  const t = /^(\d{1,2}):(\d{2})$/.exec(String(uhrzeit || '12:00').trim());
  if (!d || !t) return null;
  const [jahr, monat, tag] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const stunde = Number(t[1]); const minute = Number(t[2]);
  const datumUtc = new Date(Date.UTC(jahr, monat - 1, tag));
  if (datumUtc.getUTCFullYear() !== jahr || datumUtc.getUTCMonth() !== monat - 1 || datumUtc.getUTCDate() !== tag) return null;
  if (stunde > 23 || minute > 59) return null;
  const zwei = (n) => String(n).padStart(2, '0');
  return `${WOCHENTAGE[datumUtc.getUTCDay()]}, ${zwei(tag)}.${zwei(monat)}.${jahr}, ${zwei(stunde)}.${zwei(minute)} Uhr`;
}

/** Wem das Blatt abzugeben ist („bei Frau Jess“): freier Text, höchstens 60 Zeichen, ohne Steuerzeichen; leer -> null. */
export function bereinigeAbgabestelle(roh) {
  const t = String(roh ?? '').replace(/[\u0000-\u001f\u007f«»]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return t || null;
}

/** Gibt es für diese Klasse überhaupt einen Beratungszettel? (nur SPA) */
export function hatBeratungszettel(klasse) {
  return Boolean(klasse && klasse.notenschluessel === 'SPA');
}

/**
 * Serienbrief-Felder je Prüfling: Name, Vorname, Klasse sowie je Fach die
 * Vornote (<CODE>_VORNOTE) und die Note der schriftlichen Prüfung
 * (<CODE>_SCHRIFTLICH). Mehrfachpositionen (Praxis im 2. und 4. Hj.) liefern
 * die letzte Position mit Wert; leere Werte bleiben leer.
 *
 * @returns {{ Name: string, Vorname: string, Klasse: string, [feld: string]: string }[]}
 */
export function beratungszettelDaten(db, klasse) {
  if (!hatBeratungszettel(klasse)) {
    throw new Error('Beratungszettel gibt es nur für SPA-Klassen.');
  }
  const zeilen = zeugnisMitQuellen(db, klasse, 4);
  return zeilen.map((zeile) => {
    const felder = { Name: zeile.nachname, Vorname: zeile.vorname, Klasse: klasse.name };
    const setze = (fach, suffix, wert) => {
      const code = FORMULAR_FACH[fach];
      if (!code || wert === null || wert === undefined || wert === '') return;
      felder[`${code}_${suffix}`] = String(wert);
    };
    for (const position of zeile.faecher) {
      // Positions-Schlüssel ist "<FACHSCHLÜSSEL>:<Halbjahr>"; bei mehreren
      // Positionen überschreibt die spätere -- das ist die, die im Zeugnis
      // unten steht, also die maßgebliche.
      setze(position.fach.split(':')[0], 'VORNOTE', position.tendenz);
    }
    for (const pruefung of zeile.pruefungen) {
      setze(pruefung.fach.split(':')[1], 'SCHRIFTLICH', pruefung.tendenz);
    }
    return felder;
  });
}

function xmlEsc(wert) {
  return String(wert).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Ersetzt alle «Platzhalter» des Formulars; unbekannte werden zu Leertext. */
function ersetzePlatzhalter(xml, felder) {
  return xml.replace(/«([^»]+)»/g, (_m, name) => {
    const wert = felder[name];
    return wert === undefined || wert === null ? '' : xmlEsc(wert);
  });
}

/**
 * Ersetzt in einer Fußzeile das NUMPAGES-Feld durch eine feste Zahl. Das Feld
 * selbst muss dabei verschwinden (nicht nur sein gespeicherter Wert), sonst
 * rechnet Word/LibreOffice beim Drucken wieder die Seitenzahl des ganzen
 * Dokuments hinein. Die Formatierung des bisherigen Ergebnis-Runs bleibt.
 */
function ersetzeNumpagesFeld(xml, zahl) {
  const alsText = (treffer) => {
    const runs = treffer.match(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g) || [];
    const letzter = runs.length ? runs[runs.length - 1] : '';
    const rpr = (letzter.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
    return `<w:r>${rpr}<w:t>${zahl}</w:t></w:r>`;
  };
  // Einfaches Feld (<w:fldSimple w:instr=" NUMPAGES …">Wert</w:fldSimple>)
  let out = xml.replace(/<w:fldSimple\b[^>]*NUMPAGES[^>]*>[\s\S]*?<\/w:fldSimple>/g, alsText);
  // Zusammengesetztes Feld: begin-Run, Feldfunktion (instrText NUMPAGES),
  // Trenn-Run, Ergebnis-Run, end-Run. Der ganze Block wird durch den reinen
  // Zahl-Run ersetzt.
  const komplex = /<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:fldChar w:fldCharType="begin"\s*\/>[\s\S]*?<\/w:r>([\s\S]*?)<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:fldChar w:fldCharType="end"\s*\/>[\s\S]*?<\/w:r>/g;
  out = out.replace(komplex, (treffer, innen) => (/NUMPAGES/.test(innen) ? alsText(innen) : treffer));
  return out;
}

/**
 * Word-Dokument (DOCX) mit einem Blatt je Prüfling. Das Formular wird dabei je
 * Person einmal eingesetzt (eine Section pro Blatt, Seitenzählung beginnt je
 * Blatt bei 1), sodass sich alle Blätter einzeln drucken und abheften lassen.
 */
export async function beratungszettelDocx(db, klasse, records = beratungszettelDaten(db, klasse), { abgabe = '', abgabestelle = '' } = {}) {
  // „Abgabe“ (Frist auf Seite 3) ist für alle Blätter gleich und kommt von der Klassenleitung (siehe formatiereAbgabe)
  records = records.map((r) => ({ ...r, Abgabe: abgabe, Abgabestelle: abgabestelle }));
  if (!records.length) throw new Error('Diese Klasse hat keine Prüflinge.');
  const zip = await JSZip.loadAsync(readFileSync(VORLAGE));
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('Vorlage ungültig (word/document.xml fehlt)');
  const docXml = await docFile.async('string');

  const bodyStart = docXml.indexOf('<w:body>') + '<w:body>'.length;
  const bodyEnd = docXml.lastIndexOf('</w:body>');
  if (bodyStart <= 0 || bodyEnd <= bodyStart) throw new Error('Vorlage ungültig (kein <w:body>)');
  const prefix = docXml.slice(0, bodyStart);
  const suffix = docXml.slice(bodyEnd);
  const body = docXml.slice(bodyStart, bodyEnd);

  // Letztes <w:sectPr> = Section-Eigenschaften des Blattes; davor der Inhalt.
  const sectStart = body.lastIndexOf('<w:sectPr');
  if (sectStart < 0) throw new Error('Vorlage ungültig (kein <w:sectPr>)');
  const recordInner = body.slice(0, sectStart);
  const finalSect = body
    .slice(sectStart)
    .replace(/^<w:sectPr\b[^>]*>/, (tag) => `${tag}<w:pgNumType w:start="1"/>`);
  const sectBreak = `<w:p><w:pPr>${finalSect}</w:pPr></w:p>`;

  // Nummerierte Absätze (1., 2., 3. …) laufen in Word über das ganze Dokument weiter ("3.", "4." auf Blatt 2). Damit sie je Blatt
  // wieder bei 1 beginnen, bekommt jedes weitere Blatt eigene Listen (w:num mit startOverride) in word/numbering.xml.
  let numberingXml = zip.file('word/numbering.xml') ? await zip.file('word/numbering.xml').async('string') : null;
  const abstractVon = new Map([...(numberingXml || '').matchAll(/<w:num w:numId="(\d+)"[^>]*>\s*<w:abstractNumId w:val="(\d+)"\s*\/>/g)].map((m) => [m[1], m[2]]));
  let naechsteNumId = Math.max(0, ...abstractVon.keys().map(Number)) + 1;
  const benutzteNumIds = [...new Set([...recordInner.matchAll(/<w:numId w:val="(\d+)"\s*\/>/g)].map((m) => m[1]))].filter((id) => abstractVon.has(id));
  // Startwert der Liste laut Vorlage (die Liste der Rückseite beginnt bei 2, weil Punkt 1 als Text davorsteht), nicht pauschal 1
  const startVon = (numId) => {
    const abstract = new RegExp(`<w:abstractNum w:abstractNumId="${abstractVon.get(numId)}"[\\s\\S]*?</w:abstractNum>`).exec(numberingXml || '');
    const m = abstract && /<w:lvl w:ilvl="0"[^>]*>\s*<w:start w:val="(\d+)"/.exec(abstract[0]);
    return m ? m[1] : '1';
  };
  let neueNums = '';

  const merged = records
    .map((felder, index) => {
      let inhalt = recordInner;
      if (index > 0 && numberingXml && benutzteNumIds.length) {
        const neu = new Map();
        for (const id of benutzteNumIds) {
          neu.set(id, String(naechsteNumId++));
          neueNums += `<w:num w:numId="${neu.get(id)}"><w:abstractNumId w:val="${abstractVon.get(id)}"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${startVon(id)}"/></w:lvlOverride></w:num>`;
        }
        inhalt = inhalt.replace(/<w:numId w:val="(\d+)"\s*\/>/g, (m, id) => (neu.has(id) ? `<w:numId w:val="${neu.get(id)}"/>` : m));
      }
      const blatt = ersetzePlatzhalter(inhalt, felder);
      return index < records.length - 1 ? blatt + sectBreak : blatt;
    })
    .join('') + finalSect;

  if (neueNums) {
    // <w:num>-Einträge stehen nach allen <w:abstractNum> (und vor einem evtl. numIdMacAtCleanup)
    const letztes = numberingXml.lastIndexOf('</w:num>') + '</w:num>'.length;
    numberingXml = numberingXml.slice(0, letztes) + neueNums + numberingXml.slice(letztes);
    zip.file('word/numbering.xml', numberingXml);
  }

  zip.file('word/document.xml', prefix + merged + suffix);

  // Fußzeile: NUMPAGES zählt alle Blätter des Dokuments ("1/9"), gemeint ist die
  // Seitenzahl INNERHALB eines Blattes. Das Feld wird deshalb durch die feste
  // Zahl SEITEN_JE_BLATT ersetzt -- ein Feld würde von Word bzw. LibreOffice
  // unterschiedlich (und jeweils falsch) gerechnet. Die Zahl ist bewusst fest und wird
  // nicht aus der Vorlage abgeleitet (lastRenderedPageBreak-Markierungen verschwinden,
  // sobald jemand die Vorlage neu speichert); der Test prüft sie gegen die Vorlage.
  const seitenJeBlatt = SEITEN_JE_BLATT;
  for (const name of Object.keys(zip.files)) {
    if (!/^word\/footer\d*\.xml$/.test(name)) continue;
    const datei = zip.file(name);
    const xml = await datei.async('string');
    if (!xml.includes('NUMPAGES')) continue;
    zip.file(name, ersetzeNumpagesFeld(xml, seitenJeBlatt));
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
