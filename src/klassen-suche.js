/**
 * Klassennamen vergleichen und suchen (Assistent „Unterricht oder Klasse anlegen“, API): Es darf jede Klasse nur einmal geben. Damit „spa 25 B“,
 * „SPA-25b“ und „SPA25b“ als dieselbe Klasse erkannt werden, wird ohne Leer- und Trennzeichen und ohne Groß-/Kleinschreibung verglichen; ähnliche
 * Namen (ein Tippfehler, ein vertauschter Buchstabe) werden mit der Levenshtein-Distanz gefunden.
 * Dieselbe Logik steht für die Anzeige im Browser in views/partials/klassen-assistent.ejs (bitte gemeinsam ändern).
 */

import { getDb } from './db.js';

/** Vergleichsschlüssel: Großbuchstaben, ohne Leerzeichen, Bindestriche, Unterstriche und Punkte. */
export function klassenSchluessel(name) {
  return String(name ?? '').toLocaleUpperCase('de-DE').replace(/[\s\-_.]+/g, '');
}

/** Levenshtein-Distanz (Einfügen, Löschen, Ersetzen je 1). */
export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let vorher = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const jetzt = [i];
    for (let j = 1; j <= b.length; j++) {
      jetzt[j] = Math.min(vorher[j] + 1, jetzt[j - 1] + 1, vorher[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    vorher = jetzt;
  }
  return vorher[b.length];
}

/** Alle echten Klassen (keine Kurs-Hüllen, keine Sammelklasse, nicht im Papierkorb aller Lehrkräfte). */
function alleKlassenZeilen() {
  return getDb().prepare(`
    SELECT k.id, k.name, k.notenschluessel, k.schuljahr_id FROM klassen k
    WHERE k.ist_kurs_huelle = 0 AND k.ist_ablage = 0 AND k.papierkorb_ab IS NULL ORDER BY k.name
  `).all();
}

/** Eine Klasse mit demselben (normalisierten) Namen, egal in welchem Schuljahr; sonst null. */
export function findeKlasseMitName(name) {
  const key = klassenSchluessel(name);
  if (!key) return null;
  return alleKlassenZeilen().find((k) => klassenSchluessel(k.name) === key) ?? null;
}

/**
 * Klassen mit gleichem oder ähnlichem Namen. `art`: 'gleich' (nur anders geschrieben), 'aehnlich' (Distanz höchstens 2, bei kurzen Namen höchstens 1).
 * @returns {Array<{id: number, name: string, notenschluessel: string, distanz: number, art: 'gleich'|'aehnlich'}>}
 */
export function aehnlicheKlassen(name, { maxAbstand = 2, limit = 10 } = {}) {
  const key = klassenSchluessel(name);
  if (!key) return [];
  const erlaubt = key.length <= 5 ? Math.min(maxAbstand, 1) : maxAbstand;
  return alleKlassenZeilen()
    .map((k) => ({ id: k.id, name: k.name, notenschluessel: k.notenschluessel, distanz: levenshtein(key, klassenSchluessel(k.name)) }))
    .filter((k) => k.distanz <= erlaubt)
    .map((k) => ({ ...k, art: k.distanz === 0 ? 'gleich' : 'aehnlich' }))
    .sort((a, b) => a.distanz - b.distanz || a.name.localeCompare(b.name, 'de'))
    .slice(0, limit);
}
