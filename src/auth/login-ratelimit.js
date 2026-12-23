/**
 * Ratelimit für Login-Versuche, keyed auf den eingegebenen Benutzernamen
 * (unabhängig davon, ob er tatsächlich existiert -- verhindert auch das
 * Durchprobieren von Passwörtern für nicht existierende oder erst später
 * angelegte Benutzernamen).
 *
 * Ab dem 3. Fehlversuch in Folge wird eine Sperre mit fester Basisdauer
 * (30 s) verhängt. Jeder weitere Fehlversuch NACH Ablauf der vorherigen
 * Sperre verdoppelt die Sperrdauer (30s, 60s, 120s, 240s, ...) -- klassischer
 * exponentieller Backoff gegen automatisiertes Durchprobieren. Höchstens
 * MAX_SPERRE_MS: Der Benutzername genügt, um Fehlversuche auszulösen -- ohne
 * Obergrenze ließe sich ein fremdes Konto von außen dauerhaft aussperren.
 *
 * Ein Login-Versuch WÄHREND einer aktiven Sperre wird bewusst nicht als
 * weiterer Fehlversuch gezählt und verlängert die Sperre nicht zusätzlich --
 * sonst könnte man ein fremdes Konto durch bloßes Weiter-Versuchen beliebig
 * lange sperren (Denial-of-Service gegen die eigentliche Kontoinhaberin).
 *
 * Persistiert in SQLite (Tabelle `login_ratelimit`, siehe db.js) statt im
 * Arbeitsspeicher, damit die Sperre auch einen App-Neustart übersteht.
 */
import { getDb } from '../db.js';

const SCHWELLE = 3;
const BASIS_SPERRE_MS = 30 * 1000;
export const MAX_SPERRE_MS = 15 * 60 * 1000;

function normiere(schluessel) {
  return String(schluessel || '').trim().toLowerCase();
}

/**
 * Prüft, ob für den Schlüssel aktuell eine Sperre läuft. Löst KEINE
 * Anmeldeprüfung aus und verändert den Zustand nicht.
 */
export function pruefeSperre(schluessel) {
  const key = normiere(schluessel);
  if (!key) return { gesperrt: false };
  const row = getDb().prepare('SELECT gesperrt_bis FROM login_ratelimit WHERE schluessel = ?').get(key);
  // Eine Sperre, die über das Maximum hinausreicht, stammt aus der Zeit ohne Obergrenze -- sie gilt nicht mehr.
  if (!row || !row.gesperrt_bis || row.gesperrt_bis <= Date.now() || row.gesperrt_bis > Date.now() + MAX_SPERRE_MS) {
    return { gesperrt: false };
  }
  return { gesperrt: true, restSekunden: Math.ceil((row.gesperrt_bis - Date.now()) / 1000) };
}

/** Vermerkt einen Fehlversuch; ab dem 3. in Folge wird (erneut) gesperrt. */
export function vermerkeFehlversuch(schluessel) {
  const key = normiere(schluessel);
  if (!key || pruefeSperre(key).gesperrt) return; // während einer Sperre zählt nichts (siehe oben)
  const db = getDb();
  const bestehend = db.prepare('SELECT fehlversuche FROM login_ratelimit WHERE schluessel = ?').get(key);
  const fehlversuche = (bestehend?.fehlversuche || 0) + 1;
  let gesperrtBis = null;
  if (fehlversuche >= SCHWELLE) {
    const dauerMs = Math.min(BASIS_SPERRE_MS * 2 ** (fehlversuche - SCHWELLE), MAX_SPERRE_MS);
    gesperrtBis = Date.now() + dauerMs;
  }
  db.prepare(`
    INSERT INTO login_ratelimit (schluessel, fehlversuche, gesperrt_bis) VALUES (?, ?, ?)
    ON CONFLICT(schluessel) DO UPDATE SET fehlversuche = excluded.fehlversuche, gesperrt_bis = excluded.gesperrt_bis
  `).run(key, fehlversuche, gesperrtBis);
}

/** Setzt den Fehlversuchs-Zähler nach einer erfolgreichen Anmeldung zurück. */
export function setzeZurueck(schluessel) {
  const key = normiere(schluessel);
  if (!key) return;
  getDb().prepare('DELETE FROM login_ratelimit WHERE schluessel = ?').run(key);
}

/**
 * Führt Anmeldeversuche für denselben Benutzernamen nacheinander aus. Die LDAP-Prüfung dauert; ohne Warteschlange kämen viele gleichzeitige
 * Versuche alle an der Sperre vorbei, bevor der erste Fehlversuch vermerkt ist. `fn` muss die Sperre selbst (erneut) prüfen.
 */
const warteschlangen = new Map();
export async function nacheinander(schluessel, fn) {
  const key = normiere(schluessel);
  const vorher = warteschlangen.get(key) ?? Promise.resolve();
  const lauf = vorher.then(fn, fn);
  const ende = lauf.catch(() => {});
  warteschlangen.set(key, ende);
  try {
    return await lauf;
  } finally {
    if (warteschlangen.get(key) === ende) warteschlangen.delete(key);
  }
}
