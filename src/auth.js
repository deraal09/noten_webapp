/**
 * Auth-Helfer: Session-basierte Authentifizierung, Passwort-Hashing,
 * Rollen-/Berechtigungs-Checks.
 */

import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { getDb } from './db.js';
import { fremdeNotenImFach } from './loeschschutz.js';
import { LdapAuthenticator } from './auth/ldap.js';
import {
  isLdapConfigured as isLdapConfiguredIntern,
  isAutoProvisionEnabled as isAutoProvisionEnabledIntern,
  resolveLdapConfig,
} from './auth/ldap-settings.js';

export const SESSION_COOKIE = 'noten_session';

export function isLdapConfigured() {
  return isLdapConfiguredIntern();
}

export function isAutoProvisionEnabled() {
  return isAutoProvisionEnabledIntern();
}

let _ldapConfigOverride;

/**
 * Baut bei jedem Aufruf einen neuen LDAP-Authenticator aus der aktuellen
 * Konfiguration (DB-Einstellungen haben Vorrang vor ENV-Variablen, siehe
 * ldap-settings.js). Kein Caching über Requests hinweg, weil sich die
 * DB-Einstellungen zur Laufzeit ändern können (Admin-Oberfläche) — der
 * LDAP-Client selbst verbindet erst beim tatsächlichen Bind, das Bauen ist
 * also günstig.
 *
 * Gibt `null` zurück, wenn LDAP nicht konfiguriert ist. Wirft, wenn LDAP
 * konfiguriert, aber unvollständig ist (z. B. Base-DN fehlt) — der Aufrufer
 * entscheidet, wie er das dem Nutzer meldet.
 */
export function getLdapAuthenticator() {
  if (_ldapConfigOverride !== undefined) return _ldapConfigOverride;
  if (!isLdapConfigured()) return null;
  return new LdapAuthenticator(resolveLdapConfig());
}

/** Nur für Tests: injiziert einen Fake-Authenticator (oder setzt zurück mit `undefined`). */
export function setLdapAuthenticatorForTests(authenticator) {
  _ldapConfigOverride = authenticator;
}

/**
 * Legt bei erfolgreicher LDAP-Anmeldung eines noch unbekannten Nutzers
 * automatisch ein Konto an (nur wenn auto_provision aktiv ist, siehe
 * routes/auth.js). Bei einem Wettlauf zweier gleichzeitiger Erst-Logins
 * derselben Person wird die bereits angelegte Zeile verwendet statt ein
 * zweites Mal anzulegen.
 */
export function provisionLdapUser(ergebnis, eingegebenerName) {
  const db = getDb();
  const loginSub = ergebnis.loginSub || eingegebenerName;
  const username = loginSub;
  try {
    const info = db.prepare(`INSERT INTO users
      (username, display_name, password_hash, role, active, auth_source, login_sub)
      VALUES (?, ?, ?, 'teacher', 1, 'ldap', ?)`)
      .run(username, ergebnis.name || username, hashPassword(makeToken()), loginSub);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  } catch (e) {
    const existing = db.prepare("SELECT * FROM users WHERE login_sub = ? AND auth_source = 'ldap'").get(loginSub);
    if (existing) return existing;
    throw new Error(
      `Automatische Kontoerstellung fehlgeschlagen: Benutzername "${username}" ist bereits vergeben. ` +
      'Bitte den Admin bitten, das Konto manuell mit abweichendem Benutzernamen anzulegen (Admin → LDAP-Import).',
    );
  }
}

/**
 * Sucht das Konto zu einem eingegebenen Benutzernamen — unabhängig von
 * Groß-/Kleinschreibung, weil das AD bei sAMAccountName ebenfalls nicht
 * zwischen "mueller" und "Mueller" unterscheidet.
 *
 * Neu angelegte Datenbanken erzwingen diese Eindeutigkeit schon im Schema
 * (users.username COLLATE NOCASE, siehe db.js). In einer Bestandsdatenbank
 * können aber noch zwei Konten existieren, die sich nur in der Schreibweise
 * unterscheiden. Ein schlichtes `WHERE username = ? COLLATE NOCASE` mit
 * `.get()` griff sich dann eine beliebige der beiden Zeilen heraus — womit
 * ein per Einladungslink angelegtes Konto "Mueller" die LDAP-Lehrkraft
 * "mueller" dauerhaft aussperren konnte.
 *
 * Deshalb: Eine exakt passende Schreibweise gewinnt immer (dann können beide
 * Konten sich weiterhin mit ihrer eigenen Schreibweise anmelden). Bleibt es
 * ohne exakten Treffer mehrdeutig, wird die Anmeldung abgelehnt statt
 * geraten — der Aufrufer meldet das als Fall für den Admin.
 *
 * @returns {{ row: object|null, mehrdeutig: boolean }}
 */
export function findeBenutzerFuerLogin(username) {
  const treffer = getDb().prepare(`
    SELECT id, username, password_hash, active, auth_source, login_sub
    FROM users WHERE username = ? COLLATE NOCASE
  `).all(username);
  if (treffer.length <= 1) return { row: treffer[0] || null, mehrdeutig: false };
  const exakt = treffer.find((u) => u.username === username);
  return exakt ? { row: exakt, mehrdeutig: false } : { row: null, mehrdeutig: true };
}

export function hashPassword(plain) {
  return bcrypt.hashSync(plain, 12);
}

export function checkPassword(plain, hash) {
  try {
    return bcrypt.compareSync(plain, hash);
  } catch {
    return false;
  }
}

export function makeToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Fastify-Preload: Session-User in request.user ablegen,
 * Login-Pflicht auf bestimmte Routen.
 */
export async function authPreHandler(request, reply) {
  const session = request.session;
  if (!session?.userId) return; // anonymous OK
  const user = getDb()
    .prepare('SELECT id, username, email, role, display_name, active, auth_source FROM users WHERE id = ?')
    .get(session.userId);
  if (!user || !user.active) {
    await destroySession(request);
    return;
  }
  request.user = {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    displayName: user.display_name,
    isAdmin: user.role === 'admin',
    authSource: user.auth_source,
  };
}

// WICHTIG: Diese Funktionen werden als Fastify-preHandler eingesetzt und
// MÜSSEN async sein. Ein synchroner Hook mit Arität 2, der undefined
// zurückgibt (ohne done()), lässt Fastify v4 unendlich auf den Abschluss
// warten → jede geschützte Route hängt.
export async function requireAuth(request, reply) {
  if (!request.user) {
    // Hintergrund-Aufrufe (fetch aus der Noteneingabe, dem Sitzplan, der
    // SPA-Maske) bekommen 401 statt einer Umleitung: fetch() folgt einer
    // 302 stillschweigend, erhält die Login-Seite mit Status 200, und das
    // Skript hält `r.ok` für ein gelungenes Speichern -- nach Ablauf der
    // Sitzung zeigte der Sitzplan so "gespeichert ✓", obwohl nichts
    // gespeichert wurde.
    if (!istSeitenaufruf(request)) {
      return reply.code(401).send({ ok: false, error: 'nicht angemeldet' });
    }
    // Seitenaufruf: Bewusst OHNE vorheriges reply.code(401): Fastifys
    // redirect() übernimmt sonst den zuvor gesetzten Statuscode für die
    // Redirect-Antwort selbst (302 nur, wenn noch kein Code gesetzt wurde)
    // -- eine Antwort mit Statuscode 401 UND Location-Header wird von
    // Browsern bei normaler Navigation aber NICHT automatisch verfolgt (das
    // gilt nur für 3xx-Codes). Ergebnis war "HTTP ERROR 401" statt der
    // erwarteten Weiterleitung zur Login-Seite, z. B. wenn die Sitzung nach
    // einem Deploy/Neustart nicht mehr erkannt wird, während noch eine
    // /teacher/…-Seite offen ist.
    return reply.redirect('/login?next=' + encodeURIComponent(request.url));
  }
}

/**
 * Ist das ein Seitenaufruf des Browsers (Link, Formular, Adresszeile) — oder
 * ein Hintergrund-Aufruf per fetch()/XHR aus einem Skript?
 *
 * Moderne Browser sagen das selbst über den Fetch-Metadata-Header
 * Sec-Fetch-Mode: "navigate" nur bei Seitenaufrufen, sonst "cors",
 * "same-origin" o. Ä. Ältere Browser ohne diesen Header verlangen bei einem
 * Seitenaufruf immer HTML (Accept: text/html,…), ein fetch() dagegen
 * standardmäßig nur den Platzhalter für beliebige Typen.
 */
export function istSeitenaufruf(request) {
  const modus = request.headers['sec-fetch-mode'];
  if (modus) return modus === 'navigate';
  return String(request.headers.accept || '').includes('text/html');
}

/**
 * Zerstört die Session zuverlässig (Callback-API von @fastify/session
 * promisifiziert).
 */
export function destroySession(request) {
  return new Promise((resolve, reject) => {
    request.session.destroy((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export async function requireAdmin(request, reply) {
  if (!request.user || !request.user.isAdmin) {
    return reply.code(403).viewEjs('error.ejs', { code: 403, message: 'Keine Berechtigung.' });
  }
}

/**
 * Berechtigungs-Check: Hat der User Zugriff auf die LIVE-Notentafel des
 * Fachs? Admins dürfen alles; sonst nur per FachZuweisung (eigenes oder
 * zugewiesenes Fach) — bewusst KEIN Blanket-Zugriff für die Klassenleitung:
 * Die soll nicht permanent live in fremde Notentafeln schauen können,
 * sondern nur über den Sync-Stand (siehe noten-sync.js, Halbjahresübersicht
 * unter /teacher/klassen/:id/uebersicht).
 *
 * Mit `halbjahr` (Text "N. Halbjahr" oder Nummer) zusätzlich strikt je
 * Halbjahr: eine auf bestimmte Halbjahre begrenzte Zuordnung
 * (fach_zuweisungen.halbjahre) gilt nur dort. Ohne Angabe zählt jede Zuordnung.
 */
// TMP-SPA-API (T1): Nur in API-Anfragen mit freigeschaltetem Schlüssel gesetzt (user.spaVollzugriff, siehe routes/api-v1.js), nie in Sitzungen.
// Gilt für Fächer, Lernfelder und Komponenten aller SPA-Klassen (keine Kurse); siehe docs/ABTEILUNGSLEITUNG.md.
export function gehoertZuSpaKlasse(fachId) {
  return Boolean(getDb().prepare(`
    SELECT 1 FROM faecher f JOIN klassen k ON k.id = f.klasse_id
    WHERE f.id = ? AND f.ist_kurs = 0 AND k.notenschluessel = 'SPA' AND k.ist_kurs_huelle = 0
  `).get(fachId));
}

export function userHatFachZgriff(user, fachId, halbjahr = null) {
  if (user.isAdmin) return true;
  if (user.spaVollzugriff && gehoertZuSpaKlasse(fachId)) return true; // TMP-SPA-API
  const row = getDb()
    .prepare('SELECT halbjahre FROM fach_zuweisungen WHERE user_id = ? AND fach_id = ?')
    .get(user.id, fachId);
  if (!row) return false;
  if (halbjahr === null || halbjahr === undefined || !row.halbjahre) return true;
  const nr = typeof halbjahr === 'number' ? halbjahr : parseInt(String(halbjahr), 10);
  if (!Number.isInteger(nr)) return true; // kein erkennbares Halbjahr: nur die Zuordnung zum Fach prüfen
  return halbjahrNummernDerZuordnung(row.halbjahre).includes(nr);
}

/** Halbjahr-Nummern einer Zuordnung (fach_zuweisungen.halbjahre, JSON-Array); leer bei defektem Wert. */
function halbjahrNummernDerZuordnung(roh) {
  try {
    const arr = JSON.parse(roh);
    return Array.isArray(arr) ? arr.filter((n) => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

/**
 * Halbjahre, in denen die Lehrkraft in diesem Fach arbeiten darf: null = alle
 * (Admin oder Zuordnung ohne Halbjahres-Einschränkung), sonst die Nummern der
 * Zuordnung; leer, wenn keine Zuordnung besteht.
 */
export function erlaubteHalbjahreImFach(user, fachId) {
  if (user.isAdmin) return null;
  if (user.spaVollzugriff && gehoertZuSpaKlasse(fachId)) return null; // TMP-SPA-API
  const row = getDb()
    .prepare('SELECT halbjahre FROM fach_zuweisungen WHERE user_id = ? AND fach_id = ?')
    .get(user.id, fachId);
  if (!row) return [];
  return row.halbjahre ? halbjahrNummernDerZuordnung(row.halbjahre) : null;
}

/**
 * Klassenleitung: entweder in `klassenleitung` (klassenweit, siehe
 * routes/teacher.js Selbstregistrierung) oder in `klassen_lehrkraefte`
 * (Admin-Zuweisung, historisch je Fach eine Zeile, aber als klassenweite
 * Rolle geprüft — der fach_id-Wert dort spielt für diesen Check keine Rolle).
 */
export function userIstKlassenlehrer(user, klasseId) {
  if (user.isAdmin) return true;
  const db = getDb();
  const neu = db.prepare('SELECT 1 FROM klassenleitung WHERE user_id = ? AND klasse_id = ?')
    .get(user.id, klasseId);
  if (neu) return true;
  const alt = db.prepare('SELECT 1 FROM klassen_lehrkraefte WHERE user_id = ? AND klasse_id = ?')
    .get(user.id, klasseId);
  return Boolean(alt);
}

/** Hat die Klasse (mindestens) eine eingetragene Klassenleitung? */
export function klasseHatKlassenleitung(klasseId) {
  const db = getDb();
  return Boolean(db.prepare('SELECT 1 FROM klassenleitung WHERE klasse_id = ?').get(klasseId)
    || db.prepare('SELECT 1 FROM klassen_lehrkraefte WHERE klasse_id = ?').get(klasseId));
}

/**
 * Darf die Teilnehmerliste eines Fachs (Personen aufnehmen/entfernen) verwalten?
 *  - Admin: immer.
 *  - Kurs (klassenübergreifend, ohne Klassenleitung): wer dem Kurs zugeordnet ist.
 *  - Fach einer Klasse: solange sich niemand als Klassenleitung eingetragen hat, jede
 *    Lehrkraft mit Zugriff auf die Klasse; danach nur noch die Klassenleitung.
 */
export function userDarfTeilnehmerVerwalten(user, fach) {
  if (user.isAdmin) return true;
  if (fach.ist_kurs) return userHatFachZgriff(user, fach.id);
  if (klasseHatKlassenleitung(fach.klasse_id)) return userIstKlassenlehrer(user, fach.klasse_id);
  return userHatKlassenZugriff(user, fach.klasse_id);
}

/**
 * Darf sich selbst eine neue Klasse anlegen (und wird damit automatisch
 * deren Ersteller/in mit vollem Zugriff)? Nur Admin und Lehrkräfte mit
 * LDAP-Zugang — also verifizierte, von der Schule verwaltete Konten.
 * Über einen Einladungslink registrierte ("extern angelegte") Konten
 * (auth_source 'lokal') haben dieses Selbstbedienungsrecht bewusst NICHT:
 * sie bekommen Zugriff ausschließlich über eine explizite Fach-Zuweisung
 * durch eine Klassenleitung oder den Admin (siehe routes/teacher.js,
 * POST /klassen/neu).
 */
export function userDarfSelbstKlasseAnlegen(user) {
  return user.isAdmin || user.authSource === 'ldap';
}

/** Externes Konto (Einladungslink, ohne Schulkonto): sieht nur Personen aus Klassen, in denen es ein Fach hat. */
export function istExternesKonto(user) {
  return !userDarfSelbstKlasseAnlegen(user);
}

/**
 * Ist der User irgendwo Klassenleitung (oder Admin)? Damit dürfen sie
 * Einladungslinks für externe Lehrkräfte erzeugen (siehe
 * routes/teacher.js, GET/POST /einladungen) — nicht mehr nur der Admin.
 */
export function istIrgendeineKlassenleitung(user) {
  if (user.isAdmin) return true;
  const db = getDb();
  const neu = db.prepare('SELECT 1 FROM klassenleitung WHERE user_id = ?').get(user.id);
  if (neu) return true;
  const alt = db.prepare('SELECT 1 FROM klassen_lehrkraefte WHERE user_id = ?').get(user.id);
  return Boolean(alt);
}

/**
 * Berechtigungs-Check fürs Selbstbedienungs-Klassenmanagement (Admin →
 * Klassenlisten können von allen selbst erstellt werden, siehe
 * routes/teacher.js): Ersteller/in einer Klasse behält immer Zugriff, auch
 * ohne separate Fach-Zuweisung; ebenso jede Lehrkraft mit Fach-Zuweisung
 * oder Klassenlehrer-Eintrag in dieser Klasse.
 */
export function userHatKlassenZugriff(user, klasseId) {
  if (user.isAdmin) return true;
  const db = getDb();
  const erstellt = db.prepare('SELECT 1 FROM klassen WHERE id = ? AND created_by_id = ?')
    .get(klasseId, user.id);
  if (erstellt) return true;
  const fach = db.prepare(`
    SELECT 1 FROM fach_zuweisungen fz JOIN faecher f ON f.id = fz.fach_id
    WHERE f.klasse_id = ? AND fz.user_id = ?
  `).get(klasseId, user.id);
  if (fach) return true;
  return userIstKlassenlehrer(user, klasseId);
}

/**
 * Klassen, auf die die Lehrkraft Zugriff hat (Ersteller/in, Fach-Zuweisung,
 * Klassenlehrkraft oder Klassenleitung) — die Listen-Variante von
 * userHatKlassenZugriff, für Übersichtsseiten wie "Klassen-Verwaltung" und die
 * Sitzplan-Übersicht. Zeigt auch bei Admin-Accounts (wie bisher bei "Meine
 * Klassen") nur die eigene Teilmenge, nicht automatisch alle Klassen der
 * Schule — ein Admin sieht die volle Liste weiterhin über /admin.
 */
export function ladeMeineKlassen(userId) {
  return getDb().prepare(`
    SELECT DISTINCT k.*, s.bezeichnung AS schuljahr_bezeichnung
    FROM klassen k
    JOIN schuljahre s ON s.id = k.schuljahr_id
    LEFT JOIN faecher f ON f.klasse_id = k.id
    LEFT JOIN fach_zuweisungen fz ON fz.fach_id = f.id AND fz.user_id = ?
    LEFT JOIN klassen_lehrkraefte kl ON kl.klasse_id = k.id AND kl.user_id = ?
    LEFT JOIN klassenleitung kls ON kls.klasse_id = k.id AND kls.user_id = ?
    WHERE k.ist_kurs_huelle = 0
      AND (k.created_by_id = ? OR fz.user_id IS NOT NULL OR kl.user_id IS NOT NULL OR kls.user_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM klassen_geloescht g WHERE g.klasse_id = k.id AND g.user_id = ?)
    ORDER BY s.bezeichnung DESC, k.name
  `).all(userId, userId, userId, userId, userId);
}

/**
 * Kurse (faecher.ist_kurs = 1), auf die die Lehrkraft über eine Fach-
 * Zuweisung Zugriff hat -- die Kurs-Variante von ladeMeineKlassen(), für
 * die eigene Rubrik "Kurse" in "Klassen-Verwaltung" (siehe views/teacher/
 * klassen_liste.ejs). Ein Kurs hat keine eigene Klassenleitung/kein
 * Klassenlehrer-Konzept, daher reicht hier die Fach-Zuweisung als einziger
 * Zugriffsweg (anders als bei ladeMeineKlassen).
 */
export function ladeMeineKurse(userId) {
  return getDb().prepare(`
    SELECT f.*, k.name AS klasse_name, k.ist_kurs_huelle AS klasse_ist_huelle,
      k.notenschluessel, s.id AS schuljahr_id, s.bezeichnung AS schuljahr_bezeichnung,
      (SELECT COUNT(*) FROM fach_teilnehmer ft WHERE ft.fach_id = f.id) AS teilnehmer_anzahl
    FROM faecher f
    JOIN klassen k ON k.id = f.klasse_id
    JOIN schuljahre s ON s.id = k.schuljahr_id
    JOIN fach_zuweisungen fz ON fz.fach_id = f.id AND fz.user_id = ?
    WHERE f.ist_kurs = 1
    ORDER BY s.bezeichnung DESC, f.name
  `).all(userId);
}

/**
 * Darf dieses Fach gelöscht werden? Löschen entfernt per ON DELETE CASCADE
 * alle Klausuren und Noten des Fachs — auch die anderer Lehrkräfte.
 *   - Admin: immer.
 *   - Kurs (ist_kurs=1): nur, wer die EINZIGE zugeordnete Lehrkraft ist
 *     (istEinzigeLehrkraftImFach), sonst nur der Admin. Ein Kurs hängt nur
 *     technisch an einer unsichtbaren Klassen-Hülle (klassen.ist_kurs_huelle)
 *     ohne Ersteller/in oder Klassenleitung, die Klassenrechte greifen dort
 *     also nicht.
 *   - Normales Fach: wer die Heimat-Klasse verwalten darf
 *     (userDarfKlasseVerwalten: Ersteller/in, Klassenleitung, Admin) -- und
 *     nur, solange darin keine Noten anderer Lehrkräfte stehen (siehe
 *     src/loeschschutz.js); sonst nur der Admin. Bloßer Zugriff auf die
 *     Klasse -- z. B. nach einem Beitritt -- reicht nicht.
 */
export function userDarfFachLoeschen(user, fach) {
  if (user.isAdmin) return true;
  if (fach.ist_kurs) return istEinzigeLehrkraftImFach(user, fach.id);
  return userDarfKlasseVerwalten(user, fach.klasse_id) && fremdeNotenImFach(user, fach.id).length === 0;
}

/**
 * Darf der User die Klasse als Ganzes verwalten — also Dinge tun, die über
 * das eigene Fach hinaus Daten anderer Lehrkräfte betreffen: Fächer oder
 * Schüler/innen löschen (samt aller Noten, per ON DELETE CASCADE), einen
 * Abgang eintragen/rückgängig machen, das Abgangszeugnis mit den Noten ALLER
 * Fächer einsehen? Nur Admin, Ersteller/in der Klasse und Klassenleitung.
 *
 * Bewusst enger als userHatKlassenZugriff(): Dafür reicht schon eine
 * einzige Fach-Zuweisung — und die bekommt seit dem Beitritt per
 * Freigabe-Flag (klassen.offen_fuer_beitritt, siehe
 * klassen-verknuepfung.js) jede LDAP-Lehrkraft ohne Rückfrage. Mit dem
 * weiteren Recht konnte so jemand, der einer Klasse gerade erst
 * beigetreten war, sofort Fächer und Schüler/innen anderer Lehrkräfte
 * samt aller Noten löschen.
 */
export function userDarfKlasseVerwalten(user, klasseId) {
  if (user.isAdmin) return true;
  // Sobald sich jemand als Klassenleitung eingetragen hat, übernimmt diese Person die Verwaltung --
  // die erstellende Lehrkraft verliert dann ihre Sonderrechte (und behält den normalen Zugriff).
  if (klasseHatKlassenleitung(klasseId)) return userIstKlassenlehrer(user, klasseId);
  return istErstellerDerKlasse(user, klasseId);
}

/** Hat der User die Klasse angelegt? */
export function istErstellerDerKlasse(user, klasseId) {
  return Boolean(getDb().prepare('SELECT 1 FROM klassen WHERE id = ? AND created_by_id = ?').get(klasseId, user.id));
}

/** Ist der User mindestens einem Fach dieser Klasse zugeordnet (egal, ob angelegt, beigetreten oder selbst eingetragen)? */
export function hatFachInKlasse(user, klasseId) {
  return Boolean(getDb().prepare(`
    SELECT 1 FROM fach_zuweisungen fz JOIN faecher f ON f.id = fz.fach_id WHERE f.klasse_id = ? AND fz.user_id = ?
  `).get(klasseId, user.id));
}

/**
 * Darf sich der User jetzt als Klassenleitung eintragen? Solange noch niemand eingetragen ist, kann das jede
 * Lehrkraft, die in der Klasse mindestens ein eigenes Fach hat (auch ohne die Klasse angelegt zu haben); danach
 * ist es Sache der Klassenleitung (Co-Klassenleitung eintragen) -- nur der Admin darf immer.
 *
 * Die Klassenleitung kann Noten anderer Lehrkräfte trotzdem nicht vernichten: Fächer, Schüler/innen und Klassen
 * mit fremden Noten löscht nur der Admin (siehe src/loeschschutz.js).
 */
export function userDarfSichAlsKlassenleitungEintragen(user, klasseId) {
  if (user.isAdmin) return true;
  if (klasseHatKlassenleitung(klasseId)) return false;
  return hatFachInKlasse(user, klasseId);
}

/**
 * Ist der User die einzige diesem Fach zugewiesene Lehrkraft? Maßstab fürs
 * Löschen eines Kurses: Ein Kurs hängt an einer unsichtbaren Klassen-Hülle
 * ohne Ersteller/in und Klassenleitung (siehe /kurse/neu), die übliche
 * Verwaltungsregel greift dort also nicht. Mit mehreren Lehrkräften würde
 * das Löschen durch eine von ihnen die Noten der anderen mitnehmen — dann
 * bleibt es beim Admin.
 */
export function istEinzigeLehrkraftImFach(user, fachId) {
  const zugewiesen = getDb().prepare('SELECT user_id FROM fach_zuweisungen WHERE fach_id = ?').all(fachId);
  return zugewiesen.length === 1 && zugewiesen[0].user_id === user.id;
}

/**
 * Darf der User die Klasse per CSV exportieren? CSV enthält Live-Werte —
 * bewusst KEIN Blanket-Export für die Klassenleitung (userIstKlassenlehrer):
 * die soll nur über den Sync-Stand Einblick bekommen (siehe noten-sync.js),
 * nicht per Export live auf fremde Notentafeln zugreifen können. Ersteller/in
 * der Klasse oder eine Fach-Zuweisung in dieser Klasse reichen aus.
 *
 * Einzige Quelle dieser Regel — wird sowohl von routes/export.js (harte
 * Durchsetzung) als auch von views/teacher/klasse_detail.ejs (Link nur
 * anzeigen, wenn er auch funktioniert) verwendet.
 */
export function userDarfKlasseExportieren(user, klasseId) {
  if (user.isAdmin) return true;
  const db = getDb();
  // Die erstellende Lehrkraft darf alles exportieren, bis sich eine Klassenleitung eingetragen hat.
  if (!klasseHatKlassenleitung(klasseId) && istErstellerDerKlasse(user, klasseId)) return true;
  const fach = db.prepare(`
    SELECT 1 FROM fach_zuweisungen fz JOIN faecher f ON f.id = fz.fach_id
    WHERE f.klasse_id = ? AND fz.user_id = ?
  `).get(klasseId, user.id);
  return Boolean(fach);
}
