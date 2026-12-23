/**
 * Hinweise auf unsichere Einstellungen des Servers: beim Start im Log und für den Admin auf dem Dashboard. Bewusst nur Warnungen -- ein harter
 * Abbruch würde die laufende App bzw. die Anmeldung aller Lehrkräfte lahmlegen. Schlüssel und Passwörter stehen nie in einem Hinweis.
 */

import { DB_ENCRYPTION_KEY } from './db.js';
import { getLdapSettingsRow } from './auth/ldap-settings.js';

const MIN_SCHLUESSEL = 32;
/** Beispielwert aus .env.example: steht öffentlich im Repository, schützt also nichts. */
const PLATZHALTER = 'bitte-einen-weiteren-langen-zufallswert-eintragen';

/** Nur ldaps:// verschlüsselt die Schulpasswörter; ldap:// ist nur auf demselben Rechner unbedenklich. */
export function istSichereLdapUrl(roh) {
  let url;
  try { url = new URL(String(roh)); } catch { return false; }
  if (url.protocol === 'ldaps:') return true;
  return url.protocol === 'ldap:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function schluesselHinweis(schluessel) {
  const warnung = schluessel === PLATZHALTER ? 'ist der öffentlich bekannte Beispielwert aus .env.example'
    : schluessel.length < MIN_SCHLUESSEL ? `ist kürzer als ${MIN_SCHLUESSEL} Zeichen` : null;
  return warnung && {
    text: `Der Datenbankschlüssel (DB_ENCRYPTION_KEY) ${warnung}. Die Verschlüsselung der Noten schützt damit kaum. `
      + 'Bitte NICHT einfach in Plesk ändern – die Datenbank wäre danach nicht mehr lesbar. Sie muss erst auf einen neuen Schlüssel umgestellt werden.',
  };
}

/** @returns {{text: string, link?: string}[]} */
export function sicherheitsHinweise(env = process.env) {
  const hinweise = [];
  const db = schluesselHinweis(DB_ENCRYPTION_KEY);
  if (db) hinweise.push(db);
  // Wie resolveLdapConfig(): Eine in der App gespeicherte Adresse hat Vorrang vor der Umgebung, ohne Mischen der Felder.
  const zeile = getLdapSettingsRow();
  const url = zeile?.url || env.LDAP_URL;
  const link = '/admin/ldap/einstellungen';
  if (url && !istSichereLdapUrl(url)) {
    hinweise.push({ link, text: 'Die Verbindung zum Schulverzeichnis (LDAP) ist unverschlüsselt: Bei jeder Anmeldung gehen Schulpasswörter im Klartext durchs Netz. Bitte die Adresse auf ldaps:// umstellen.' });
  } else if (url?.toLowerCase().startsWith('ldaps:') && (zeile?.url ? zeile.tls_reject_unauthorized === 0 : env.LDAP_TLS_REJECT_UNAUTHORIZED === 'false')) {
    hinweise.push({ link, text: 'Die Zertifikatsprüfung für LDAP ist ausgeschaltet: Ein fremder Rechner könnte sich als Schulverzeichnis ausgeben und Passwörter abgreifen. Bitte stattdessen das CA-Zertifikat hinterlegen.' });
  }
  return hinweise;
}
