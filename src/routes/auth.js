/**
 * Auth-Routen: Login, Logout, /setup (erster Admin), /einladung/<token>
 */

import { registriereAnmeldung } from '../aktivitaet.js';
import { getDb } from '../db.js';
import {
  hashPassword, checkPassword, makeToken, SESSION_COOKIE, requireAuth, destroySession,
  getLdapAuthenticator, isLdapConfigured, isAutoProvisionEnabled, provisionLdapUser,
  findeBenutzerFuerLogin,
} from '../auth.js';
import { NichtInGruppeError } from '../auth/ldap.js';
import { pruefeSperre, vermerkeFehlversuch, setzeZurueck, nacheinander } from '../auth/login-ratelimit.js';
import { sicheresZiel } from '../weiterleitung.js';

const MIN_PW_LEN = 8;

const nichtInGruppeText = (e) => `Anmeldung nicht möglich: Dein Konto gehört nicht zur Gruppe „${e.gruppe}“. Bitte an den Admin wenden.`;
const MIN_USER_LEN = 3;

// Ohne Haken "Angemeldet bleiben": deckt sich mit der Cookie-Voreinstellung
// in app.js. Mit Haken: deutlich länger, damit sich Lehrkräfte nicht bei
// jedem Besuch neu anmelden müssen (siehe zugehöriges Kontrollkästchen in
// views/auth/login.ejs).
const MAXAGE_STANDARD = 1000 * 60 * 60 * 12; // 12 h
const MAXAGE_ANGEMELDET_BLEIBEN = 1000 * 60 * 60 * 24 * 30; // 30 Tage

/** Setzt die Sitzungsdauer je nach Haken "Angemeldet bleiben" im Login-Formular. */
function wendeSessionDauerAn(request) {
  const bleibenAngemeldet = Boolean(request.body?.angemeldet_bleiben);
  request.session.cookie.maxAge = bleibenAngemeldet ? MAXAGE_ANGEMELDET_BLEIBEN : MAXAGE_STANDARD;
}

/**
 * Meldet die Person in einer NEUEN Sitzung an (neue Sitzungs-ID). Sonst könnte jemand, der einem Browser vorab eine
 * ihm bekannte Sitzungs-ID untergeschoben hat, nach dem Login dieselbe Sitzung mitbenutzen (Session-Fixation).
 */
async function meldeAn(request, userId) {
  const alteId = request.session.sessionId;
  await request.session.regenerate();
  request.session.userId = userId;
  registriereAnmeldung(userId);
  // Die bisherige Sitzung verwerfen (z. B. bei erneuter Anmeldung im selben Browser).
  await new Promise((resolve) => request.sessionStore.destroy(alteId, () => resolve()));
}

/** Der Einladungslink wurde in der Zwischenzeit schon verwendet oder ist abgelaufen. */
class EinladungVergeben extends Error {}

export default async function authRoutes(fastify) {
  // ---------- /setup (nur solange noch kein User existiert) ----------
  fastify.get('/setup', async (request, reply) => {
    const userCount = getDb().prepare('SELECT COUNT(*) AS c FROM users').get().c;
    if (userCount > 0) {
      return reply.redirect('/login?msg=exists');
    }
    return reply.viewEjs('auth/setup.ejs', { user: request.user, error: null });
  });

  fastify.post('/setup', async (request, reply) => {
    const { username = '', display_name = '', password = '', password2 = '' } = request.body || {};
    const userCount = getDb().prepare('SELECT COUNT(*) AS c FROM users').get().c;
    if (userCount > 0) return reply.redirect('/login');

    const u = String(username).trim();
    if (u.length < MIN_USER_LEN) {
      return reply.viewEjs('auth/setup.ejs', {
        user: null, error: 'Benutzername muss mindestens 3 Zeichen haben.',
      });
    }
    if (password !== password2) {
      return reply.viewEjs('auth/setup.ejs', { user: null, error: 'Passwörter stimmen nicht überein.' });
    }
    if (password.length < MIN_PW_LEN) {
      return reply.viewEjs('auth/setup.ejs', {
        user: null, error: 'Passwort muss mindestens 8 Zeichen haben.',
      });
    }
    try {
      const info = getDb()
        .prepare(`INSERT INTO users (username, display_name, password_hash, role, active)
                  VALUES (?, ?, ?, 'admin', 1)`)
        .run(u, String(display_name).trim() || u, hashPassword(password));
      await meldeAn(request, info.lastInsertRowid);
      return reply.redirect('/admin');
    } catch (e) {
      return reply.viewEjs('auth/setup.ejs', {
        user: null, error: 'Benutzername ist bereits vergeben.',
      });
    }
  });

  // ---------- /login ----------
  fastify.get('/login', async (request, reply) => {
    if (request.user) return reply.redirect('/');
    const userCount = getDb().prepare('SELECT COUNT(*) AS c FROM users').get().c;
    if (userCount === 0) return reply.redirect('/setup');
    return reply.viewEjs('auth/login.ejs', { user: request.user, error: null, next: request.query.next || '' });
  });

  // Versuche für denselben Namen laufen nacheinander, damit die Sperre auch bei gleichzeitigen Anfragen greift.
  fastify.post('/login', (request, reply) => nacheinander(request.body?.username, () => anmelden(request, reply)));

  const anmelden = async (request, reply) => {
    const { username = '', password = '' } = request.body || {};
    const next = request.body?.next || '';
    const uname = String(username).trim();

    const sperre = pruefeSperre(uname);
    if (sperre.gesperrt) {
      const einheit = sperre.restSekunden === 1 ? 'Sekunde' : 'Sekunden';
      return reply.viewEjs('auth/login.ejs', {
        user: null,
        error: `Zu viele Fehlversuche. Bitte in ${sperre.restSekunden} ${einheit} erneut versuchen.`,
        next,
      });
    }

    // Benutzername unabhängig von Groß-/Kleinschreibung finden (das AD ist
    // bei sAMAccountName ebenfalls nicht case-sensitiv). Details und der
    // Sonderfall zweier nur in der Schreibweise verschiedener Altkonten:
    // findeBenutzerFuerLogin() in src/auth.js.
    const { row: gefunden, mehrdeutig } = findeBenutzerFuerLogin(uname);
    if (mehrdeutig) {
      request.log.error({ username: uname }, 'Login abgelehnt: Benutzername existiert mehrfach in abweichender Schreibweise');
      return reply.viewEjs('auth/login.ejs', {
        user: null,
        error: 'Dieser Benutzername existiert mehrfach in unterschiedlicher Schreibweise. '
          + 'Bitte an den Admin wenden — die Konten müssen eindeutig benannt werden.',
        next: '',
      });
    }
    let row = gefunden;

    // Kein lokales/importiertes Konto bekannt: Ist Auto-Provisioning aktiv,
    // bei erfolgreicher LDAP-Anmeldung automatisch ein Konto anlegen statt
    // den Login abzulehnen (siehe Admin → LDAP-Einstellungen).
    if (!row && isLdapConfigured() && isAutoProvisionEnabled() && uname && password) {
      let ergebnis;
      let technischerFehler = false;
      try {
        const ldap = getLdapAuthenticator();
        ergebnis = ldap ? await ldap.authenticate(uname, password) : null;
      } catch (e) {
        if (e instanceof NichtInGruppeError) {
          request.log.warn({ username: uname, gruppe: e.gruppe }, 'Auto-Provisioning abgelehnt: nicht in der erforderlichen AD-Gruppe');
          return reply.viewEjs('auth/login.ejs', { user: null, error: nichtInGruppeText(e), next: '' });
        }
        technischerFehler = true;
        request.log.error({ err: e }, 'Auto-Provisioning: LDAP-Anmeldung fehlgeschlagen (technischer Fehler)');
      }
      if (technischerFehler) {
        return reply.viewEjs('auth/login.ejs', {
          user: null,
          error: 'LDAP-Anmeldung ist gerade nicht verfügbar. Bitte später erneut versuchen oder an den Admin wenden.',
          next: '',
        });
      }
      if (ergebnis) {
        try {
          const neu = provisionLdapUser(ergebnis, uname);
          await meldeAn(request, neu.id);
          setzeZurueck(uname);
          wendeSessionDauerAn(request);
          const safeNext = sicheresZiel(next);
          return reply.redirect(safeNext);
        } catch (e) {
          request.log.error({ err: e }, 'Auto-Provisioning: Kontoerstellung fehlgeschlagen');
          return reply.viewEjs('auth/login.ejs', { user: null, error: e.message, next: '' });
        }
      }
    }

    if (!row) {
      vermerkeFehlversuch(uname);
      return reply.viewEjs('auth/login.ejs', {
        user: null, error: 'Benutzername oder Passwort ist falsch.', next,
      });
    }
    if (!row.active) {
      return reply.viewEjs('auth/login.ejs', {
        user: null, error: 'Konto ist deaktiviert. Bitte an den Admin wenden.', next: '',
      });
    }

    if (row.auth_source === 'ldap') {
      let ergebnis;
      try {
        const ldap = getLdapAuthenticator();
        if (!ldap) throw new Error('LDAP_URL fehlt');
        ergebnis = await ldap.authenticate(row.login_sub || row.username, password);
      } catch (e) {
        if (e instanceof NichtInGruppeError) {
          request.log.warn({ username: uname, gruppe: e.gruppe }, 'LDAP-Login abgelehnt: nicht in der erforderlichen AD-Gruppe');
          return reply.viewEjs('auth/login.ejs', { user: null, error: nichtInGruppeText(e), next: '' });
        }
        request.log.error({ err: e }, 'LDAP-Login fehlgeschlagen (technischer Fehler)');
        return reply.viewEjs('auth/login.ejs', {
          user: null,
          error: 'LDAP-Anmeldung ist gerade nicht verfügbar. Bitte später erneut versuchen oder an den Admin wenden.',
          next: '',
        });
      }
      if (!ergebnis) {
        vermerkeFehlversuch(uname);
        return reply.viewEjs('auth/login.ejs', {
          user: null, error: 'Benutzername oder Passwort ist falsch.', next,
        });
      }
    } else if (!checkPassword(password, row.password_hash)) {
      vermerkeFehlversuch(uname);
      return reply.viewEjs('auth/login.ejs', {
        user: null, error: 'Benutzername oder Passwort ist falsch.', next,
      });
    }

    await meldeAn(request, row.id);
    setzeZurueck(uname);
    wendeSessionDauerAn(request);
    // Nur Pfade dieser Anwendung erlauben (Open-Redirect-Schutz, siehe src/weiterleitung.js).
    const safeNext = sicheresZiel(next);
    return reply.redirect(safeNext);
  };

  // ---------- /konto/passwort: eigenes Passwort ändern (lokale Konten, z. B. der Admin) ----------
  // LDAP-Konten haben kein lokales Passwort -- es wird im Verzeichnis geändert. Das aktuelle Passwort muss
  // stimmen (Fehlversuche zählen wie beim Login, eigener Zähler je Konto). Nach der Änderung bekommt der Browser eine
  // neue Sitzung, alle anderen Sitzungen des Kontos (andere Geräte, ein möglicher Angreifer) werden beendet.
  const zeigePasswortSeite = (request, reply, extra = {}) => reply.viewEjs('auth/passwort_aendern.ejs', {
    user: request.user, error: null, ldap: request.user.authSource === 'ldap', minLaenge: MIN_PW_LEN, ...extra,
  });

  fastify.get('/konto/passwort', { preHandler: requireAuth }, async (request, reply) => zeigePasswortSeite(request, reply));

  fastify.post('/konto/passwort', { preHandler: requireAuth }, async (request, reply) => {
    if (request.user.authSource === 'ldap') return reply.code(400).send({ ok: false, error: 'LDAP-Konten ändern ihr Passwort im Verzeichnis.' });
    const zaehler = `passwort-aendern:${request.user.id}`;
    const sperre = pruefeSperre(zaehler);
    if (sperre.gesperrt) {
      return zeigePasswortSeite(request, reply.code(429), { error: `Zu viele Fehlversuche. Bitte in ${Math.ceil(sperre.restSekunden / 60)} Minute(n) erneut versuchen.` });
    }
    const aktuell = String(request.body?.aktuell ?? '');
    const neu = String(request.body?.neu ?? '');
    const neu2 = String(request.body?.neu2 ?? '');
    const row = getDb().prepare('SELECT password_hash FROM users WHERE id = ?').get(request.user.id);
    if (!row || !checkPassword(aktuell, row.password_hash)) {
      vermerkeFehlversuch(zaehler);
      return zeigePasswortSeite(request, reply.code(400), { error: 'Das aktuelle Passwort stimmt nicht.' });
    }
    let fehler = null;
    if (neu.length < MIN_PW_LEN) fehler = `Das neue Passwort muss mindestens ${MIN_PW_LEN} Zeichen haben.`;
    else if (neu !== neu2) fehler = 'Die beiden neuen Passwörter stimmen nicht überein.';
    else if (neu === aktuell) fehler = 'Das neue Passwort muss sich vom bisherigen unterscheiden.';
    if (fehler) return zeigePasswortSeite(request, reply.code(400), { error: fehler });

    getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(neu), request.user.id);
    setzeZurueck(zaehler);
    const maxAge = request.session.cookie.maxAge;
    await meldeAn(request, request.user.id);
    request.session.cookie.maxAge = maxAge; // "Angemeldet bleiben" bleibt, wie es war
    getDb().prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ? AND sid != ?")
      .run(request.user.id, request.session.sessionId);
    request.flash?.('success', 'Passwort geändert. Auf anderen Geräten musst du dich neu anmelden.');
    return reply.redirect('/konto/passwort');
  });

  // ---------- /logout ----------
  fastify.get('/logout', { preHandler: requireAuth }, async (request, reply) => {
    await destroySession(request);
    return reply.redirect('/login');
  });

  // ---------- /einladung/<token> ----------
  fastify.get('/einladung/:token', async (request, reply) => {
    const inv = getDb()
      .prepare(`SELECT id, token, email, display_name, name_generiert, role, created_by_id, expires_at, used_at
                FROM invitations WHERE token = ?`)
      .get(request.params.token);
    if (!inv) {
      return reply.viewEjs('auth/accept_invitation.ejs', {
        user: request.user, invitation: null, error: 'Einladung nicht gefunden.',
      });
    }
    if (inv.name_generiert) inv.display_name = null; // zufälliges Etikett der Einladung: weder anzeigen noch vorbelegen
    const valid =
      !inv.used_at && (!inv.expires_at || new Date(inv.expires_at) > new Date());
    if (!valid) {
      return reply.viewEjs('auth/accept_invitation.ejs', {
        user: request.user, invitation: null,
        error: 'Dieser Einladungslink ist abgelaufen oder bereits eingelöst.',
      });
    }
    return reply.viewEjs('auth/accept_invitation.ejs', {
      user: request.user, invitation: inv, error: null,
    });
  });

  fastify.post('/einladung/:token', async (request, reply) => {
    const inv = getDb()
      .prepare(`SELECT id, token, email, display_name, name_generiert, role, created_by_id, expires_at, used_at
                FROM invitations WHERE token = ?`)
      .get(request.params.token);
    if (!inv) return reply.code(404).viewEjs('error.ejs', { code: 404, message: 'Einladung nicht gefunden.' });
    if (inv.name_generiert) inv.display_name = null; // zufälliges Etikett: nicht als Kontoname übernehmen
    const valid = !inv.used_at && (!inv.expires_at || new Date(inv.expires_at) > new Date());
    if (!valid) return reply.redirect('/login?msg=invite_expired');

    const { username = '', display_name = '', password = '', password2 = '' } = request.body || {};
    const u = String(username).trim();
    if (u.length < MIN_USER_LEN) {
      return reply.viewEjs('auth/accept_invitation.ejs', {
        user: request.user, invitation: inv, error: 'Benutzername muss mindestens 3 Zeichen haben.',
      });
    }
    if (password !== password2) {
      return reply.viewEjs('auth/accept_invitation.ejs', {
        user: request.user, invitation: inv, error: 'Passwörter stimmen nicht überein.',
      });
    }
    if (password.length < MIN_PW_LEN) {
      return reply.viewEjs('auth/accept_invitation.ejs', {
        user: request.user, invitation: inv, error: 'Passwort muss mindestens 8 Zeichen haben.',
      });
    }
    try {
      // Einmal verwendbar: Die Einladung wird zuerst in derselben Transaktion "eingelöst" (UPDATE nur, solange
      // sie noch unbenutzt ist; Ablauf und Gültigkeit sind oben geprüft). Schlägt das fehl -- etwa weil ein zweiter Aufruf mit
      // demselben Link schneller war --, entsteht kein Konto. Scheitert das Anlegen (z. B. Benutzername
      // vergeben), wird die Transaktion zurückgerollt und der Link bleibt für einen neuen Versuch gültig.
      const tx = getDb().transaction(() => {
        const eingeloest = getDb()
          .prepare("UPDATE invitations SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL")
          .run(inv.id);
        if (eingeloest.changes !== 1) throw new EinladungVergeben();
        const info = getDb()
          .prepare(`INSERT INTO users (username, display_name, email, password_hash, role, active, invited_by_id)
                    VALUES (?, ?, ?, ?, ?, 1, ?)`)
          .run(u, String(display_name).trim() || inv.display_name || u,
               inv.email, hashPassword(password), inv.role, inv.created_by_id);
        getDb().prepare('UPDATE invitations SET used_by_id = ? WHERE id = ?').run(info.lastInsertRowid, inv.id);
        return info.lastInsertRowid;
      });
      const newId = tx();
      await meldeAn(request, newId);
      return reply.redirect('/');
    } catch (e) {
      if (e instanceof EinladungVergeben) return reply.redirect('/login?msg=invite_expired');
      return reply.viewEjs('auth/accept_invitation.ejs', {
        user: request.user, invitation: inv, error: 'Benutzername ist bereits vergeben – bitte einen anderen wählen.',
      });
    }
  });
}
