/**
 * Strikte Vorgabe für Klassennamen: <Schulart/Beruf><Einschulungsjahr zweistellig><optionaler Buchstabe>
 *   BG25      Berufliches Gymnasium, Einschulung 2025/26, nur eine Klasse
 *   SPA25b    Sozialpädagogische Assistenz, Einschulung 2025/26, Klasse b
 * Die Schulart bzw. der Beruf besteht aus 2 bis 6 Großbuchstaben (BG, SPA, BFI, FIAE …), das Jahr steht für den Beginn des Einschulungs-
 * Schuljahres (25 = 2025/26) und muss zum Einschulungsjahr der Klasse passen; die Einteilung in Parallelklassen ist ein Kleinbuchstabe (a, b, c …)
 * oder entfällt, wenn es nur eine Klasse gibt. Eingaben werden vereinheitlicht („spa 25B“ -> „SPA25b“). Für KURSE gilt das nicht (frei wählbar).
 *
 * Gilt beim Anlegen und Umbenennen. Bereits bestehende Klassen mit anderen Namen bleiben unverändert (sie lassen sich nur mit einem
 * regelkonformen Namen umbenennen). Nur in Tests (NODE_ENV=test) ist die Prüfung aus, damit die vielen Beispielklassen der Testsuite
 * („10A“ …) nicht umgeschrieben werden müssen; test/klassennamen-regel.test.js schaltet sie mit KLASSENNAMEN_STRIKT_TEST=1 ein.
 */

export const KLASSENNAMEN_BEISPIEL = 'SPA25b';
export const KLASSENNAMEN_HINWEIS = 'Schulart/Beruf (z. B. BG, SPA), Einschulungsjahr zweistellig (25 für 2025/26) und optional ein Buchstabe für die Einteilung – z. B. BG25, SPA25b.';

/** Ist die strikte Prüfung aktiv? (in Tests nur mit KLASSENNAMEN_STRIKT_TEST=1) */
export function klassennamenStrikt() {
  return process.env.NODE_ENV !== 'test' || process.env.KLASSENNAMEN_STRIKT_TEST === '1';
}

/** „spa 25B“ / „SPA-25b“ -> „SPA25b“ (Schulart groß, Einteilung klein, ohne Leer- und Trennzeichen). */
export function vereinheitlicheKlassenname(roh) {
  const t = String(roh ?? '').trim().replace(/[\s\-_.]+/g, '');
  const m = /^([A-Za-zÄÖÜäöü]{2,6})(\d{2})([A-Za-z])?$/.exec(t);
  if (!m) return String(roh ?? '').trim();
  return `${m[1].toLocaleUpperCase('de-DE')}${m[2]}${(m[3] || '').toLowerCase()}`;
}

const REGEL = /^[A-ZÄÖÜ]{2,6}\d{2}[a-z]?$/;

/**
 * @param {unknown} roh Eingabe
 * @param {{ einschulungJahr?: number|null }} [o] Startjahr des Einschulungs-Schuljahres (2025 für 2025/26); null = nicht prüfen
 * @returns {{ok: true, name: string} | {ok: false, fehler: string}}
 */
export function pruefeKlassenname(roh, { einschulungJahr = null } = {}) {
  const eingabe = String(roh ?? '').trim();
  if (!klassenNamenStriktAktiv()) return { ok: true, name: eingabe };
  const name = vereinheitlicheKlassenname(eingabe);
  if (!REGEL.test(name)) {
    return { ok: false, fehler: `„${eingabe}“ entspricht nicht der Namensvorgabe für Klassen: ${KLASSENNAMEN_HINWEIS}` };
  }
  if (Number.isInteger(einschulungJahr)) {
    const jahr = Number(name.match(/(\d{2})[a-z]?$/)[1]);
    if (jahr !== einschulungJahr % 100) {
      return { ok: false, fehler: `Das Jahr im Namen („${String(jahr).padStart(2, '0')}“) passt nicht zum Einschulungsjahr der Klasse (${einschulungJahr}/${String((einschulungJahr + 1) % 100).padStart(2, '0')}): erwartet wird z. B. ${name.replace(/\d{2}/, String(einschulungJahr % 100).padStart(2, '0'))}.` };
    }
  }
  return { ok: true, name };
}

function klassenNamenStriktAktiv() { return klassennamenStrikt(); }
