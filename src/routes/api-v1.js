/**
 * API für KI-Agenten und Programme (/api/v1): Klassen, Fächer und Noten auslesen und verarbeiten, Noten eintragen.
 *
 * Authentisierung: Authorization: Bearer nk_… (persönlicher API-Schlüssel, siehe src/api-keys.js, Menü „API-Zugang“). Ein Schlüssel handelt
 * mit den Rechten seiner Lehrkraft -- es gelten dieselben Prüfungen wie in der Oberfläche (Fach- und Halbjahreszugriff, Teilnahme am Fach,
 * Notenkonferenz-Sperre). Berechtigung „lesen“ erlaubt nur Abfragen und Berechnungen, „schreiben“ zusätzlich das Eintragen.
 *
 * Eintragen ist „alles oder nichts“: werden mehrere Personen auf einmal geschickt und ein Eintrag ist ungültig, wird nichts gespeichert (422
 * mit der Liste der Fehler). Mit ?dry_run=true prüft die API nur und zeigt, was passieren würde. Löschen und Verschieben (Aufräumen) geht mit denselben Rechten wie in der App.
 *
 * Beschreibung der Endpunkte: src/api-docs.js (-> /api/v1/openapi.json, /api/v1/docs, docs/API.md).
 */

import { pfadOhneQuery } from '../format.js';
import { getDb } from '../db.js';
import {
  ladeMeineKlassen, ladeMeineKurse, userHatKlassenZugriff, userHatFachZgriff, userIstKlassenlehrer, userDarfTeilnehmerVerwalten, userDarfSelbstKlasseAnlegen, userDarfKlasseVerwalten, istEinzigeLehrkraftImFach,
} from '../auth.js';
import { pruefeSchluessel, rateLimitErreicht } from '../api-keys.js';
import { ladeFachMitUmfeld, ladeNotenuebersicht, getNotenschluesselCsv, unterfaecherDesHalbjahrs } from '../noten-service.js';
import { halbjahreFuerFach, halbjahrAusEingabeFuerFach, halbjahrNr } from '../klassen-jahre.js';
import {
  parseKlausurTeile, klausurNote, klausurTeilNoten, klausurProzent, MAX_KLAUSUR_TEILE, TEIL_ARTEN, noteAusPunkten,
} from '../grade-calc.js';
import { globalerSchluessel, tabelle, TYPEN } from '../notenschluessel.js';
import { pruefeKlassenname } from '../klassennamen-regel.js';
import { aehnlicheKlassen } from '../klassen-suche.js';
import { ladeTeilnehmerMitHerkunft, legeManuellenTeilnehmerAn, seedeTeilnehmerAusKlasse } from '../fach-teilnehmer.js';
import { istSchuelerGesperrtInFach, ladeSperrenFuerSchueler } from '../noten-sperre.js';
import { setzeEndnote, notenBereich, parseEndnoteEingabe } from '../halbjahr-endnoten.js';
import { syncFach, syncPerson, syncFallsAutoAktiv, holeSyncMeta } from '../noten-sync.js';
import { autoVerteileKlausuren, setzeFachGewichtung } from './teacher.js';
import { benenneKlasseUm, benenneKursUm, benenneFachUm } from '../umbenennen.js';
import { fremdeNotenImFach, fremdeNotenDerPerson, fremdeNotenInKlasse } from '../loeschschutz.js';
import { versetzeSchueler, loescheKlasseMitSchuelerUebernahme, findeOderLegeAblageKlasseAn } from '../klassenwechsel.js';
import { fuehreSchluesselWechselAus } from '../klassen-schluessel.js';
import { pruefeNotenschluesselWechsel, entferneTeilnehmer } from '../fach-teilnehmer.js';
import { legeKlassenZusammen } from '../klassen-zusammenlegen.js';
import { legeUnterfachAn } from '../unterfaecher.js';
import { wechsleSpaBildungsgang } from '../spa-bildungsgang.js';
import { ABLAGE_FRIST_TAGE, ablageStand, entferneAusMeinenFaechern, ladeAblageBlockierungen } from '../ablage-frist.js';
import { pruefeFachVerschieben, verschiebeFach } from '../fach-verschieben.js';
import { legeKursAn, kursNotenschluessel } from '../kurse.js';
import { legeKlasseAn, berechneLaufzeit, aendereLaufzeit, KLASSEN_NOTENSCHLUESSEL } from '../klasse-anlegen.js';
import { loescheFuerMich, stelleWiederHer, ladePapierkorb, loescheSofort, aktiveLehrkraefte, ablaufDatum } from '../papierkorb.js';
import { holeSchuelerId, findeOderLegeSchuelerAn, benenneSchuelerUm } from '../schueler-utils.js';
import { baueSchuljahrBezeichnung } from '../schuljahr-utils.js';
import { BILDUNGSGAENGE } from '../spa-schema.js';
import { ladeSpaVorlage, ladeSpaVorlageInKlasse } from '../spa-vorlagen.js';
import { spaSchemaFuerFach, berechneFachFuerSchueler as berechneSpaFach, setzeSpaSchemaAufStandard } from '../spa-noten-service.js';
import { speichereSpaFeld, parseSpaPunkte } from '../spa-eingabe.js';
import { KOMPONENTEN_NAMEN } from '../spa-schema.js';
import { parseJahrEingabe, MAX_SCHULJAHRE, findeLaufendeKlasse, klassenLaufzeit, parseHalbjahreEingabe } from '../klassen-jahre.js';
import { aktuellesSchuljahrBezeichnung, sorgeFuerAktuellesSchuljahr } from '../schuljahre-auto.js';
import { ladeUnterfaecher } from '../unterfaecher.js';
import { spaTendenz, spaTendenzAusNote } from '../spa-leistung.js';
import { punkteAusIhkNote, kursErgebnisFuerSpaFach } from '../spa-leistung.js';
import { ENDPOINTS, FEHLERCODES, baueOpenApi, API_BASIS } from '../api-docs.js';

const MAX_EINTRAEGE = 500;
const MAX_AUFGABEN = 40;

/** Stand der Synchronisation mit der Klassenleitung für Fach, Halbjahr und diese Lehrkraft. */
function syncStand(user, fachId, halbjahr) {
  const meta = holeSyncMeta(fachId, halbjahr);
  const z = getDb().prepare('SELECT auto_sync FROM fach_zuweisungen WHERE fach_id = ? AND user_id = ?').get(fachId, user.id);
  return {
    automatisch: z ? Boolean(z.auto_sync) : null, // null: dieser Schlüssel/Konto hat keine eigene Zuordnung zum Fach
    zuletzt_synchronisiert_am: meta ? meta.synced_at : null,
    zuletzt_synchronisiert_von: meta ? (meta.display_name || meta.username) : null,
  };
}

const NOTENEINHEIT = { IHK: 'Note (1–6)', BG: 'Notenpunkte (0–15)', SPA: 'Note (1–6), daraus Punkte und Tendenz' };

function senden(reply, status, code, message, details) {
  return reply.code(status).send({ error: code, message, ...(details ? { details } : {}) });
}

const istDatum = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const istZahl = (v) => typeof v === 'number' && Number.isFinite(v);
const alsBool = (v) => v === true || v === 'true' || v === '1';

/** Halbjahr aus der Anfrage: Ziffer oder „5. Halbjahr“; ohne Angabe das aktuelle. Ungültig -> null. */
function halbjahrVon(fach, roh) {
  if (roh === undefined || roh === null || roh === '') return halbjahrAusEingabeFuerFach(fach, undefined);
  const liste = halbjahreFuerFach(fach);
  const text = /^\d{1,2}$/.test(String(roh)) ? `${parseInt(roh, 10)}. Halbjahr` : String(roh);
  return liste.includes(text) ? text : null;
}

/** Art des Fachs: normales Fach, Lernfeld (SPA), Komponente eines Lernfelds (SPA), Unterfach eines Fachs, Kurs. */
function fachArt(fach) {
  if (fach.ist_kurs) return 'kurs';
  if (fach.spa_fach_key) return 'lernfeld';
  if (fach.spa_komponente) return 'komponente';
  if (fach.parent_fach_id) return 'unterfach';
  return 'fach';
}

function uebergeordnet(fach) {
  if (!fach.parent_fach_id) return null;
  const p = getDb().prepare('SELECT id, name FROM faecher WHERE id = ?').get(fach.parent_fach_id);
  return p ? { id: p.id, name: p.name } : null;
}

function fachMeta(fach, halbjahr) {
  return {
    id: fach.id, name: fach.name, art: fachArt(fach), uebergeordnet: uebergeordnet(fach),
    klasse: fach.klasse_name, klasse_id: fach.klasse_id, schuljahr: fach.schuljahr_bezeichnung,
    notenschluessel: fach.notenschluessel, halbjahr, halbjahre: halbjahreFuerFach(fach),
  };
}

/** Laufzeit als Antwortobjekt; ohne `abschluss` gilt der Standard (SPA zwei, sonst drei Schuljahre). */
function laufzeitInfo(einschulung, abschluss, notenschluessel) {
  if (einschulung === null || einschulung === undefined) return { einschulung_jahr: null, abschluss_jahr: null, anzahl_jahre: null, schuljahre: [], halbjahre: null, abschluss_ist_standard: abschluss === null || abschluss === undefined };
  const standard = einschulung + (notenschluessel === 'SPA' ? 1 : 2);
  const bis = abschluss ?? standard;
  const jahre = bis - einschulung + 1;
  return {
    einschulung_jahr: einschulung, abschluss_jahr: bis, anzahl_jahre: jahre,
    schuljahre: Array.from({ length: jahre }, (_, i) => baueSchuljahrBezeichnung(einschulung + i)),
    halbjahre: jahre * 2, abschluss_ist_standard: abschluss === null || abschluss === undefined,
  };
}

export default async function apiV1Routes(fastify) {
  // ---------- Öffentlich: Beschreibung ----------
  // Hinter einem Proxy (Plesk) ist PUBLIC_URL die verlässliche Basis-Adresse; sonst aus der Anfrage.
  const serverUrl = (request) => (process.env.PUBLIC_URL || `${request.protocol}://${request.headers.host}`).replace(/\/$/, '');
  fastify.get('/openapi.json', async (request) => baueOpenApi({ version: '1.0.0', serverUrl: serverUrl(request) }));
  fastify.get('/docs', async (request, reply) => reply.viewEjs('api-docs.ejs', {
    user: request.user, endpoints: ENDPOINTS, fehlercodes: FEHLERCODES, basis: `${serverUrl(request)}${API_BASIS}`,
  }));

  // ---------- Mit Schlüssel ----------
  await fastify.register(async (api) => {
    // Aktions-Endpunkte (z. B. „wiederherstellen“) brauchen keinen Body: ein leerer JSON-Body gilt als {} statt als Fehler.
    api.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
      if (!body || !body.trim()) return done(null, {});
      try { return done(null, JSON.parse(body)); } catch (e) { e.statusCode = 400; return done(e, undefined); }
    });
    api.addHook('preHandler', async (request, reply) => {
      const p = pruefeSchluessel(request.headers.authorization);
      if (!p.ok) return senden(reply, p.status, p.code, p.fehler);
      if (rateLimitErreicht(p.key.id)) return senden(reply, 429, 'rate_limit', FEHLERCODES[429]);
      // TMP-SPA-API (T1): freigeschalteter Schlüssel -> Vollzugriff auf alle SPA-Klassen (docs/ABTEILUNGSLEITUNG.md)
      if (p.key.spa_vollzugriff) {
        p.user = { ...p.user, spaVollzugriff: true };
        request.log.warn({ key: p.key.id, url: pfadOhneQuery(request.url), methode: request.method }, 'TMP-SPA-API: Anfrage mit SPA-Vollzugriff');
      }
      request.apiUser = p.user;
      request.apiKey = p.key;
      request.user = p.user; // nur für die Dauer dieser Anfrage; die Rechte-Helfer erwarten request.user
    });

    /** Route mit Berechtigungsprüfung des Schlüssels. */
    const route = (method, pfad, scope, handler) => api.route({
      method, url: pfad,
      preHandler: async (request, reply) => {
        if (scope === 'schreiben' && request.apiKey.scope !== 'schreiben') {
          return senden(reply, 403, 'forbidden_scope', 'Dieser Schlüssel darf nur lesen. Für das Eintragen einen Schlüssel mit der Berechtigung „schreiben“ anlegen.');
        }
        return undefined;
      },
      handler,
    });

    // Fach laden und Rechte prüfen. Bei Fehler wird geantwortet und null zurückgegeben.
    // Unterfächer (bzw. Komponenten eines Lernfelds) eines Fachs, auf die diese Lehrkraft Zugriff hat.
    const zugaenglicheUnterfaecher = (user, fach, halbjahr = null) => ladeUnterfaecher(fach.id).filter((u) => userHatFachZgriff(user, u.id, halbjahr));
    const unterfachListe = (fach) => ladeUnterfaecher(fach.id).map((u) => ({ id: u.id, name: u.kurzname || u.name, gewicht: u.gewicht > 0 ? u.gewicht : null, halbjahre: halbjahreFuerFach(u) }));

    // Lesen: auch wer nur einem Unterfach (z. B. der Komponente „DV-Unterricht“ eines Lernfelds) zugeordnet ist, sieht das übergeordnete Fach
    // (Zusammensetzung) -- wie die Zusammensetzungs-Seite der App. Eintragen geht immer nur dort, wo die Lehrkraft selbst zugeordnet ist.
    const fachFuer = (request, reply, { halbjahrRoh, schreiben = false } = {}) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach) { senden(reply, 404, 'not_found', 'Fach nicht gefunden.'); return null; }
      const user = request.apiUser;
      const eigenes = userHatFachZgriff(user, fach.id);
      const ueberUnterfach = !eigenes && !schreiben && zugaenglicheUnterfaecher(user, fach).length > 0;
      if (!eigenes && !ueberUnterfach) { senden(reply, 403, 'forbidden', 'Kein Zugriff auf dieses Fach.'); return null; }
      const halbjahr = halbjahrVon(fach, halbjahrRoh);
      if (!halbjahr) { senden(reply, 400, 'bad_halbjahr', `Ungültiges Halbjahr. Erlaubt: ${halbjahreFuerFach(fach).join(', ')}.`); return null; }
      if (eigenes ? !userHatFachZgriff(user, fach.id, halbjahr) : !zugaenglicheUnterfaecher(user, fach, halbjahr).length) {
        senden(reply, 403, 'forbidden', 'Keine Berechtigung für dieses Halbjahr.'); return null;
      }
      if (schreiben && (fach.spa_fach_key || unterfaecherDesHalbjahrs(fach, halbjahr).length)) {
        const kinder = unterfachListe(fach);
        senden(reply, 409, 'nicht_unterstuetzt', `${fach.spa_fach_key ? 'Ein Lernfeld (SPA)' : 'Ein Fach, das sich in diesem Halbjahr aus Unterfächern zusammensetzt,'} wird nicht direkt beschrieben -- bitte in einem seiner Unterfächer bzw. Komponenten eintragen (IDs unter details).`, kinder);
        return null;
      }
      return { fach, halbjahr };
    };

    // Darf die Lehrkraft des Schlüssels Fächer in dieser Klasse für andere anlegen bzw. andere Lehrkräfte Fächern zuordnen? Klassenleitung (solange keine
    // eingetragen ist: wer die Klasse angelegt hat) oder Admin. TMP-SPA-API (T1): mit SPA-Vollzugriff auch in allen SPA-Klassen.
    const darfFaecherVerwalten = (user, klasseId) => userDarfKlasseVerwalten(user, klasseId)
      || Boolean(user.spaVollzugriff && getDb().prepare("SELECT 1 FROM klassen WHERE id = ? AND notenschluessel = 'SPA' AND ist_kurs_huelle = 0").get(klasseId));

    // ---------- Lesen ----------
    route('GET', '/me', 'lesen', async (request) => ({
      nutzer: { id: request.apiUser.id, benutzername: request.apiUser.username, name: request.apiUser.displayName, admin: request.apiUser.isAdmin },
      schluessel: { name: request.apiKey.name, berechtigung: request.apiKey.scope, laeuft_ab: request.apiKey.expires_at },
      // TMP-SPA-API (T1): sichtbar, solange der Schlüssel den vorübergehenden SPA-Vollzugriff hat
      ...(request.apiKey.spa_vollzugriff ? { temporaer: { code: 'T1', spa_vollzugriff: true } } : {}),
    }));

    route('GET', '/klassen', 'lesen', async (request) => {
      const user = request.apiUser;
      let alle = user.isAdmin
        ? getDb().prepare('SELECT k.*, s.bezeichnung AS schuljahr_bezeichnung FROM klassen k JOIN schuljahre s ON s.id = k.schuljahr_id WHERE k.ist_kurs_huelle = 0 AND k.ist_ablage = 0 ORDER BY s.bezeichnung DESC, k.name').all()
        : ladeMeineKlassen(user.id);
      // TMP-SPA-API (T1): zusätzlich alle SPA-Klassen
      if (user.spaVollzugriff) {
        const schon = new Set(alle.map((k) => k.id));
        alle = [...alle, ...getDb().prepare("SELECT k.*, s.bezeichnung AS schuljahr_bezeichnung FROM klassen k JOIN schuljahre s ON s.id = k.schuljahr_id WHERE k.notenschluessel = 'SPA' AND k.ist_kurs_huelle = 0 AND k.ist_ablage = 0 ORDER BY s.bezeichnung DESC, k.name").all().filter((k) => !schon.has(k.id))];
      }
      const klassen = alle.map((k) => ({
        id: k.id, name: k.name, schuljahr: k.schuljahr_bezeichnung, notenschluessel: k.notenschluessel,
        klassenleitung: userIstKlassenlehrer(user, k.id),
        // Fächer, Lernfelder, Komponenten und Unterfächer, auf die die Lehrkraft Zugriff hat (ein Unterfach nennt sein übergeordnetes Fach)
        faecher: getDb().prepare('SELECT * FROM faecher WHERE klasse_id = ? AND ist_kurs = 0 ORDER BY name').all(k.id)
          .filter((f) => userHatFachZgriff(user, f.id))
          .map((f) => ({ id: f.id, name: f.name, art: fachArt(f), uebergeordnet: uebergeordnet(f), halbjahre: halbjahreFuerFach(f) })),
      }));
      const kurse = user.isAdmin ? [] : ladeMeineKurse(user.id).map((f) => ({
        id: f.id, name: f.name, art: 'kurs', schuljahr: f.schuljahr_bezeichnung, notenschluessel: f.notenschluessel, halbjahre: halbjahreFuerFach(f),
      }));
      return { klassen, kurse };
    });

    route('GET', '/klassen/:id/schueler', 'lesen', async (request, reply) => {
      const klasse = getDb().prepare('SELECT id, name FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      const spaLesen = request.apiUser.spaVollzugriff && getDb().prepare("SELECT 1 FROM klassen WHERE id = ? AND notenschluessel = 'SPA' AND ist_kurs_huelle = 0").get(klasse.id); // TMP-SPA-API
      if (!userHatKlassenZugriff(request.apiUser, klasse.id) && !spaLesen) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf diese Klasse.');
      const schueler = getDb().prepare('SELECT id, nachname, vorname, status FROM schueler WHERE klasse_id = ? ORDER BY nachname, vorname').all(klasse.id);
      return { klasse, schueler };
    });

    // Schuljahr aus dem Body: Bezeichnung („2025/26“) oder ID; ohne Angabe das aktuelle (wird bei Bedarf angelegt). null = unbekannt.
    const schuljahrAusBody = (b) => {
      const db = getDb();
      if (b.schuljahr === undefined || b.schuljahr === null || b.schuljahr === '') {
        sorgeFuerAktuellesSchuljahr();
        return db.prepare('SELECT * FROM schuljahre WHERE bezeichnung = ?').get(aktuellesSchuljahrBezeichnung()) || null;
      }
      return db.prepare(Number.isInteger(b.schuljahr) ? 'SELECT * FROM schuljahre WHERE id = ?' : 'SELECT * FROM schuljahre WHERE bezeichnung = ?').get(b.schuljahr) || null;
    };

    // Klasse anlegen: wie „+ Neue Klasse anlegen“ in der App; die Lehrkraft des Schlüssels ist die anlegende Person. Standard-Notenschlüssel IHK.
    route('POST', '/klassen', 'schreiben', async (request, reply) => {
      const user = request.apiUser;
      if (!userDarfSelbstKlasseAnlegen(user)) return senden(reply, 403, 'forbidden', 'Eigene Klassen können nur Lehrkräfte mit Schul-Zugang (LDAP) und der Admin anlegen.');
      const b = request.body || {};
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 100) return senden(reply, 422, 'invalid', 'name: Text mit 1 bis 100 Zeichen.');
      const ns = b.notenschluessel === undefined || b.notenschluessel === null ? 'IHK' : b.notenschluessel;
      if (!KLASSEN_NOTENSCHLUESSEL.includes(ns)) return senden(reply, 422, 'invalid', 'notenschluessel: IHK (Standard), BG oder SPA.');
      let spaBildungsgang = null;
      let spaVorlage = 'standard';
      if (ns === 'SPA') {
        spaBildungsgang = b.spa_bildungsgang;
        if (!BILDUNGSGAENGE.some((x) => x.schluessel === spaBildungsgang)) return senden(reply, 422, 'invalid', `spa_bildungsgang: ${BILDUNGSGAENGE.map((x) => x.schluessel).join(' oder ')} (bei notenschluessel SPA Pflicht).`);
        if (b.spa_vorlage !== undefined && b.spa_vorlage !== null) {
          spaVorlage = b.spa_vorlage;
          const ok = spaVorlage === 'standard' || spaVorlage === 'keine' || (Number.isInteger(spaVorlage) && ladeSpaVorlage(spaVorlage, user.id));
          if (!ok) return senden(reply, 422, 'invalid', 'spa_vorlage: "standard" (Vorgabe des Bildungsgangs), "keine" oder die ID einer eigenen Vorlage.');
          spaVorlage = String(spaVorlage);
        }
      } else if (b.spa_bildungsgang !== undefined && b.spa_bildungsgang !== null) {
        return senden(reply, 422, 'invalid', 'spa_bildungsgang gilt nur bei notenschluessel SPA.');
      }
      if (b.offen_fuer_beitritt !== undefined && typeof b.offen_fuer_beitritt !== 'boolean') return senden(reply, 422, 'invalid', 'offen_fuer_beitritt: true oder false.');
      const db = getDb();
      const sj = schuljahrAusBody(b);
      if (!sj) return senden(reply, 422, 'invalid', 'schuljahr: unbekannt (Bezeichnung wie „2025/26“ oder ID). Schuljahre legt sonst die Administration an.');
      // Laufzeit: Angaben müssen stimmen (die App würde Unsinn stillschweigend durch den Standard ersetzen -- für Programme ist ein Fehler hilfreicher).
      const hatJahr = (v) => v !== undefined && v !== null;
      if (hatJahr(b.einschulung_jahr) && parseJahrEingabe(b.einschulung_jahr) === null) return senden(reply, 422, 'invalid', 'einschulung_jahr: Startjahr des Einschulungs-Schuljahres als Zahl (z. B. 2025 für 2025/26).');
      if (hatJahr(b.anzahl_jahre) && !(Number.isInteger(b.anzahl_jahre) && b.anzahl_jahre >= 1 && b.anzahl_jahre <= MAX_SCHULJAHRE)) return senden(reply, 422, 'invalid', `anzahl_jahre: ganze Zahl von 1 bis ${MAX_SCHULJAHRE}.`);
      if (hatJahr(b.abschluss_jahr) && parseJahrEingabe(b.abschluss_jahr) === null) return senden(reply, 422, 'invalid', 'abschluss_jahr: Startjahr des Abschluss-Schuljahres als Zahl (z. B. 2027 für 2027/28).');
      const laufzeit = berechneLaufzeit({ schuljahrBezeichnung: sj.bezeichnung, einschulungJahr: b.einschulung_jahr, anzahlJahre: b.anzahl_jahre, abschlussJahr: b.abschluss_jahr });
      if ((hatJahr(b.anzahl_jahre) || hatJahr(b.abschluss_jahr)) && laufzeit.abschluss === null) return senden(reply, 422, 'invalid', `Das Abschlussschuljahr muss zwischen dem Einschulungsschuljahr und ${MAX_SCHULJAHRE - 1} Jahren danach liegen.`);
      // Strikte Namensvorgabe: Schulart + Einschulungsjahr (zweistellig) + optional Buchstabe, z. B. BG25, SPA25b
      const namePruefung = pruefeKlassenname(b.name, { einschulungJahr: laufzeit.einschulung });
      if (!namePruefung.ok) return senden(reply, 422, 'invalid', namePruefung.fehler);
      const name = namePruefung.name;
      const info = (id) => ({
        id, name, schuljahr: sj.bezeichnung, notenschluessel: ns, spa_bildungsgang: spaBildungsgang, offen_fuer_beitritt: b.offen_fuer_beitritt === true,
        ...laufzeitInfo(laufzeit.einschulung, laufzeit.abschluss, ns),
      });
      // Wiederholen ist gefahrlos: läuft die Klasse im Schuljahr schon, wird nichts doppelt angelegt.
      const laufende = findeLaufendeKlasse(name, sj.id);
      if (laufende) {
        return {
          gespeichert: false, bereits_vorhanden: true, zugriff: userHatKlassenZugriff(user, laufende.id),
          klasse: { id: laufende.id, name: laufende.name, notenschluessel: laufende.notenschluessel },
          hinweis: 'Die Klasse gibt es schon (jede Klasse gibt es nur einmal im System). Gehört sie dir noch nicht, tritt man ihr in der App über „Unterricht oder Klasse anlegen“ bei.',
        };
      }
      // Ähnlich geschriebene Klassen (Tippfehler, Leerzeichen): als Hinweis, damit nichts doppelt gemeint angelegt wird
      const aehnliche = aehnlicheKlassen(name).map((k) => ({ id: k.id, name: k.name, notenschluessel: k.notenschluessel, distanz: k.distanz }));
      if (!speichern(request)) return { gespeichert: false, dry_run: true, klasse: info(null), aehnliche_klassen: aehnliche };
      const r = legeKlasseAn({
        userId: user.id, schuljahrId: sj.id, name, notenschluessel: ns, spaBildungsgang, spaVorlage,
        offenFuerBeitritt: b.offen_fuer_beitritt === true, einschulungJahr: b.einschulung_jahr, anzahlJahre: b.anzahl_jahre, abschlussJahr: b.abschluss_jahr,
      });
      if (!r.ok) return senden(reply, 422, 'invalid', r.fehler || 'Die Klasse existiert in diesem Schuljahr bereits.');
      request.log.info({ key: request.apiKey.id, klasse: r.klasseId }, 'api: Klasse angelegt');
      return { gespeichert: true, klasse: info(r.klasseId), aehnliche_klassen: aehnliche, naechster_schritt: 'Schüler:innen und Fächer legst du in der App an (Klassen-Verwaltung → Klasse).' };
    });

    // Kurs anlegen: wie „+ Neuen Kurs anlegen“ in der App; die Lehrkraft des Schlüssels wird dem Kurs zugeordnet. Standard-Notenschlüssel BG.
    route('POST', '/kurse', 'schreiben', async (request, reply) => {
      const user = request.apiUser;
      if (!userDarfSelbstKlasseAnlegen(user)) return senden(reply, 403, 'forbidden', 'Eigene Kurse können nur Lehrkräfte mit Schul-Zugang (LDAP) und der Admin anlegen.');
      const b = request.body || {};
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 100) return senden(reply, 422, 'invalid', 'name: Text mit 1 bis 100 Zeichen.');
      if (b.notenschluessel !== undefined && !['IHK', 'BG', 'SPA'].includes(b.notenschluessel)) return senden(reply, 422, 'invalid', 'notenschluessel: IHK, BG oder SPA (Standard BG). SPA-Schüler:innen lassen sich nur in Kurse mit Notenschlüssel SPA aufnehmen.');
      const db = getDb();
      const sj = schuljahrAusBody(b);
      if (!sj) return senden(reply, 422, 'invalid', 'schuljahr: unbekannt (Bezeichnung wie „2025/26“ oder ID). Schuljahre legt sonst die Administration an.');
      const name = b.name.trim();
      // Wiederholen ist gefahrlos: gibt es den Kurs dieser Lehrkraft schon, wird er zurückgegeben statt doppelt angelegt.
      const vorhanden = db.prepare(`
        SELECT f.id, f.name, k.notenschluessel FROM faecher f JOIN klassen k ON k.id = f.klasse_id JOIN fach_zuweisungen fz ON fz.fach_id = f.id
        WHERE f.ist_kurs = 1 AND f.name = ? AND k.schuljahr_id = ? AND fz.user_id = ?
      `).get(name, sj.id, user.id);
      const kursInfo = (id, n, ns) => ({ id, name: n, schuljahr: sj.bezeichnung, notenschluessel: ns });
      if (vorhanden) return { gespeichert: false, bereits_vorhanden: true, kurs: kursInfo(vorhanden.id, vorhanden.name, vorhanden.notenschluessel) };
      const ns = kursNotenschluessel(b.notenschluessel);
      if (!speichern(request)) return { gespeichert: false, dry_run: true, kurs: kursInfo(null, name, ns) };
      const r = legeKursAn({ userId: user.id, schuljahrId: sj.id, name, notenschluessel: ns });
      if (!r.ok) return senden(reply, 422, 'invalid', r.fehler);
      request.log.info({ key: request.apiKey.id, fach: r.fachId }, 'api: Kurs angelegt');
      return { gespeichert: true, kurs: kursInfo(r.fachId, name, ns), naechster_schritt: `POST /faecher/${r.fachId}/teilnehmer, um die Teilnehmer aufzunehmen` };
    });

    // Laufzeit einer bestehenden Klasse ändern. Nicht angegebene Felder bleiben unverändert; `abschluss_jahr: null` bzw. `anzahl_jahre: null` = Standard.
    // Wer darf: Klassenleitung (sobald eine eingetragen ist), sonst die Person, die die Klasse angelegt hat; der Admin immer.
    route('PUT', '/klassen/:id/laufzeit', 'schreiben', async (request, reply) => {
      const klasse = getDb().prepare('SELECT * FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse || klasse.ist_kurs_huelle) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      if (klasse.ist_ablage) return senden(reply, 403, 'forbidden', 'Die Sammelklasse „Ohne Klasse“ hat keine Laufzeit.');
      if (!darfFaecherVerwalten(request.apiUser, klasse.id)) return senden(reply, 403, 'forbidden', 'Die Laufzeit ändert die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) oder der Admin.');
      const b = request.body || {};
      const hat = (k) => Object.prototype.hasOwnProperty.call(b, k);
      if (!hat('einschulung_jahr') && !hat('anzahl_jahre') && !hat('abschluss_jahr')) return senden(reply, 422, 'invalid', 'Mindestens eines von einschulung_jahr, anzahl_jahre oder abschluss_jahr angeben.');
      if (hat('einschulung_jahr') && parseJahrEingabe(b.einschulung_jahr) === null) return senden(reply, 422, 'invalid', 'einschulung_jahr: Startjahr des Einschulungs-Schuljahres als Zahl (z. B. 2025 für 2025/26).');
      if (hat('anzahl_jahre') && b.anzahl_jahre !== null && !(Number.isInteger(b.anzahl_jahre) && b.anzahl_jahre >= 1 && b.anzahl_jahre <= MAX_SCHULJAHRE)) return senden(reply, 422, 'invalid', `anzahl_jahre: ganze Zahl von 1 bis ${MAX_SCHULJAHRE} (null = Standard).`);
      if (hat('abschluss_jahr') && b.abschluss_jahr !== null && parseJahrEingabe(b.abschluss_jahr) === null) return senden(reply, 422, 'invalid', 'abschluss_jahr: Startjahr des Abschluss-Schuljahres als Zahl (z. B. 2027 für 2027/28), null = Standard.');
      const aktuell = klassenLaufzeit(klasse.id);
      const vorher = laufzeitInfo(aktuell.einschulungJahr, aktuell.abschlussIstStandard ? null : aktuell.abschlussJahr, klasse.notenschluessel);
      const einschulung = hat('einschulung_jahr') ? b.einschulung_jahr : aktuell.einschulungJahr;
      let abschluss;
      if (hat('anzahl_jahre')) abschluss = b.anzahl_jahre === null ? null : einschulung + b.anzahl_jahre - 1;
      else if (hat('abschluss_jahr')) abschluss = b.abschluss_jahr;
      else abschluss = aktuell.abschlussIstStandard ? null : aktuell.abschlussJahr;
      const r = aendereLaufzeit(klasse, { einschulung, abschluss }, { speichern: speichern(request) });
      if (!r.ok) return senden(reply, r.daten ? 409 : 422, r.daten ? 'conflict' : 'invalid', r.fehler);
      const info = laufzeitInfo(einschulung, abschluss, klasse.notenschluessel);
      const geaendert = JSON.stringify(info) !== JSON.stringify(vorher);
      if (speichern(request) && geaendert) request.log.info({ key: request.apiKey.id, klasse: klasse.id }, 'api: Laufzeit geändert');
      return { gespeichert: speichern(request) && geaendert, ...(speichern(request) ? {} : { dry_run: true }), klasse: { id: klasse.id, name: klasse.name, ...info }, vorher };
    });

    // Schüler:innen einer Klasse anlegen: wie „Mehrere auf einmal“ in der App (Doppelte werden übersprungen); alles oder nichts.
    route('POST', '/klassen/:id/schueler', 'schreiben', async (request, reply) => {
      const klasse = getDb().prepare('SELECT id, name, ist_ablage, ist_kurs_huelle FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse || klasse.ist_kurs_huelle) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      if (klasse.ist_ablage && !request.apiUser.isAdmin) return senden(reply, 403, 'forbidden', 'Die Sammelklasse „Ohne Klasse“ verwaltet nur der Admin.');
      if (!userHatKlassenZugriff(request.apiUser, klasse.id)) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf diese Klasse.');
      const liste = request.body?.schueler;
      if (!Array.isArray(liste) || !liste.length) return senden(reply, 422, 'invalid', 'schueler: Liste mit Einträgen { "nachname": "…", "vorname": "…" }.');
      if (liste.length > MAX_EINTRAEGE) return senden(reply, 422, 'invalid', `Höchstens ${MAX_EINTRAEGE} Personen je Aufruf.`);
      const fehler = [];
      const eintraege = liste.map((e, i) => {
        const n = typeof e?.nachname === 'string' ? e.nachname.trim() : '';
        const v = typeof e?.vorname === 'string' ? e.vorname.trim() : '';
        if (!n || !v || n.length > 100 || v.length > 100) fehler.push({ index: i, fehler: 'nachname und vorname: Text mit 1 bis 100 Zeichen.' });
        return { nachname: n, vorname: v };
      });
      if (fehler.length) return senden(reply, 422, 'invalid', 'Ungültige Einträge -- es wurde nichts angelegt.', fehler);
      const gesehen = new Map(); // gleiche Person mehrfach in einer Anfrage zählt einmal
      const schueler = [];
      const arbeite = () => {
        for (const e of eintraege) {
          const key = `${e.nachname.toLowerCase()}|${e.vorname.toLowerCase()}`;
          if (gesehen.has(key)) { schueler.push({ id: gesehen.get(key), ...e, status: 'vorhanden' }); continue; }
          const vorhanden = holeSchuelerId(klasse.id, e.nachname, e.vorname);
          if (vorhanden !== null) { gesehen.set(key, vorhanden); schueler.push({ id: vorhanden, ...e, status: 'vorhanden' }); continue; }
          if (speichern(request)) {
            const id = Number(findeOderLegeSchuelerAn(klasse.id, e.nachname, e.vorname));
            gesehen.set(key, id);
            schueler.push({ id, ...e, status: 'angelegt' });
          } else {
            gesehen.set(key, null);
            schueler.push({ id: null, ...e, status: 'wuerde_angelegt' });
          }
        }
      };
      getDb().transaction(arbeite)();
      const neu = schueler.filter((x) => x.status !== 'vorhanden').length;
      if (speichern(request) && neu) request.log.info({ key: request.apiKey.id, klasse: klasse.id, anzahl: neu }, 'api: Schüler angelegt');
      return { gespeichert: speichern(request) && neu > 0, ...(speichern(request) ? {} : { dry_run: true }), klasse: { id: klasse.id, name: klasse.name }, neu, vorhanden: schueler.length - neu, schueler };
    });

    // Schüler:in umbenennen (Schreibfehler korrigieren): wie in der App darf das jede Lehrkraft der Klasse; es gibt nur einen Datensatz je
    // Person, die Korrektur gilt also sofort für alle. Nicht angegebene Felder bleiben unverändert.
    route('PUT', '/schueler/:id/name', 'schreiben', async (request, reply) => {
      const person = getDb().prepare('SELECT s.id, s.klasse_id, k.ist_ablage, k.ist_kurs_huelle FROM schueler s JOIN klassen k ON k.id = s.klasse_id WHERE s.id = ?').get(parseInt(request.params.id, 10));
      if (!person || person.ist_kurs_huelle) return senden(reply, 404, 'not_found', 'Person nicht gefunden.');
      if (person.ist_ablage && !request.apiUser.isAdmin) return senden(reply, 403, 'forbidden', 'Die Sammelklasse „Ohne Klasse“ verwaltet nur der Admin.');
      if (!userHatKlassenZugriff(request.apiUser, person.klasse_id)) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf die Klasse dieser Person.');
      const b = request.body || {};
      if (b.nachname === undefined && b.vorname === undefined) return senden(reply, 422, 'invalid', 'nachname und/oder vorname angeben.');
      for (const feld of ['nachname', 'vorname']) {
        if (b[feld] !== undefined && typeof b[feld] !== 'string') return senden(reply, 422, 'invalid', `${feld}: Text mit 1 bis 100 Zeichen.`);
      }
      const r = benenneSchuelerUm(person.id, b.nachname, b.vorname, { speichern: speichern(request) });
      if (!r.ok) {
        const text = { leer: 'nachname und vorname dürfen nicht leer sein.', 'zu-lang': 'nachname und vorname: höchstens 100 Zeichen.', doppelt: 'In dieser Klasse gibt es schon eine Person mit diesem Namen.' }[r.fehler] || 'Person nicht gefunden.';
        return senden(reply, r.fehler === 'doppelt' ? 409 : r.fehler === 'nicht-gefunden' ? 404 : 422, r.fehler === 'doppelt' ? 'conflict' : r.fehler === 'nicht-gefunden' ? 'not_found' : 'invalid', text);
      }
      if (speichern(request) && r.geaendert) request.log.info({ key: request.apiKey.id, schueler: person.id }, 'api: Schüler umbenannt');
      return { gespeichert: speichern(request) && r.geaendert, ...(speichern(request) ? {} : { dry_run: true }), schueler: { id: person.id, klasse_id: person.klasse_id, ...r.neu, vorher: r.alt } };
    });

    // Fach in einer Klasse anlegen: wie „+ Neues Fach anlegen“ in der App; die Lehrkraft des Schlüssels wird dem Fach zugeordnet, die Teilnehmerliste startet mit der Klasse.
    /** Lehrkräfte aus der Anfrage: Liste von Benutzer-IDs oder Benutzernamen (aktive Konten). @returns {{liste: object[]} | {fehler: string}} */
    const lehrkraefteAufloesen = (roh) => {
      if (roh === undefined || roh === null) return { liste: [] };
      if (!Array.isArray(roh) || !roh.length || roh.length > 30) return { fehler: 'lehrkraefte: Liste mit 1 bis 30 Benutzer-IDs oder Benutzernamen.' };
      const db = getDb();
      const liste = []; const unbekannt = [];
      for (const e of roh) {
        const u = typeof e === 'number' && Number.isInteger(e)
          ? db.prepare('SELECT id, username, display_name FROM users WHERE id = ? AND active = 1').get(e)
          : (typeof e === 'string' && e.trim() ? db.prepare('SELECT id, username, display_name FROM users WHERE username = ? COLLATE NOCASE AND active = 1').get(e.trim()) : null);
        if (!u) unbekannt.push(String(e)); else if (!liste.some((x) => x.id === u.id)) liste.push(u);
      }
      return unbekannt.length ? { fehler: `lehrkraefte: unbekanntes oder inaktives Konto: ${unbekannt.join(', ')}.` } : { liste };
    };
    /** Unterfächer/Komponenten eines Fachs mit ihren Lehrkräften (SPA: Komponenten eines Lernfelds). */
    const unterfaecherMitLehrkraeften = (fachId) => getDb().prepare('SELECT id, name, kurzname, spa_komponente FROM faecher WHERE parent_fach_id = ? ORDER BY id').all(fachId)
      .map((u) => ({ id: u.id, name: u.kurzname || u.name, komponente: u.spa_komponente || null, lehrkraefte: lehrkraefteListe(u.id).map((x) => x.benutzername) }));
    const lehrkraefteListe = (fachId) => getDb().prepare(`
      SELECT u.id, u.username AS benutzername, u.display_name AS name FROM fach_zuweisungen fz JOIN users u ON u.id = fz.user_id WHERE fz.fach_id = ? ORDER BY u.display_name
    `).all(fachId);

    route('POST', '/klassen/:id/faecher', 'schreiben', async (request, reply) => {
      const klasse = getDb().prepare('SELECT id, name, ist_ablage, ist_kurs_huelle FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse || klasse.ist_kurs_huelle) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      if (klasse.ist_ablage) return senden(reply, 403, 'forbidden', 'In der Sammelklasse „Ohne Klasse“ gibt es keine Fächer.');
      if (!userHatKlassenZugriff(request.apiUser, klasse.id) && !darfFaecherVerwalten(request.apiUser, klasse.id)) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf diese Klasse.');
      const b = request.body || {};
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 100) return senden(reply, 422, 'invalid', 'name: Text mit 1 bis 100 Zeichen.');
      const name = b.name.trim();
      // Fächer für andere anlegen: `lehrkraefte` (IDs oder Benutzernamen) werden dem Fach zugeordnet; `mich_eintragen` (Vorgabe: ja, aber nein, sobald
      // `lehrkraefte` angegeben ist) steuert, ob auch die Lehrkraft des Schlüssels eingetragen wird. Nur Klassenleitung/Ersteller/Admin.
      const lk = lehrkraefteAufloesen(b.lehrkraefte);
      if (lk.fehler) return senden(reply, 422, 'invalid', lk.fehler);
      if (b.mich_eintragen !== undefined && typeof b.mich_eintragen !== 'boolean') return senden(reply, 422, 'invalid', 'mich_eintragen: true oder false.');
      if (lk.liste.length && !darfFaecherVerwalten(request.apiUser, klasse.id)) {
        return senden(reply, 403, 'forbidden', 'Fächer für andere Lehrkräfte anlegen darf die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) oder der Admin.');
      }
      const michEintragen = b.mich_eintragen ?? (lk.liste.length === 0);
      if (!michEintragen && !lk.liste.length) return senden(reply, 422, 'invalid', 'Mit mich_eintragen: false muss mindestens eine Lehrkraft in `lehrkraefte` stehen.');
      const laufzeit = klassenLaufzeit(klasse.id);
      // Halbjahre: Nummern (3) oder Texte („3. Halbjahr“); nicht angegeben = alle Halbjahre der Klasse.
      let halbjahreNr = null;
      if (b.halbjahre !== undefined && b.halbjahre !== null) {
        const roh = Array.isArray(b.halbjahre) ? b.halbjahre : [];
        const nummern = roh.map((h) => (typeof h === 'number' ? h : /^\d{1,2}(\. Halbjahr)?$/.test(String(h)) ? parseInt(h, 10) : NaN));
        if (!roh.length || nummern.some((n) => !Number.isInteger(n) || n < 1 || n > laufzeit.anzahlHalbjahre)) {
          return senden(reply, 422, 'invalid', `halbjahre: Liste von Halbjahren dieser Klasse (1 bis ${laufzeit.anzahlHalbjahre}, z. B. [3, 4] oder ["3. Halbjahr"]); weglassen = alle.`);
        }
        halbjahreNr = parseHalbjahreEingabe(nummern, laufzeit);
      }
      const faechInfo = (id) => {
        const f = id ? ladeFachMitUmfeld(id) : null;
        return {
          id, name, klasse_id: klasse.id, halbjahre: f ? halbjahreFuerFach(f) : (halbjahreNr ? halbjahreNr.map((n) => laufzeit.halbjahre[n - 1]) : laufzeit.halbjahre),
          lehrkraefte: id ? lehrkraefteListe(id) : [...lk.liste, ...(michEintragen ? [request.apiUser] : [])].map((u) => ({ id: u.id, benutzername: u.username })),
        };
      };
      const db = getDb();
      const vorhanden = db.prepare('SELECT id FROM faecher WHERE klasse_id = ? AND name = ?').get(klasse.id, name);
      if (vorhanden) {
        // Gibt es das Fach schon, werden die genannten Lehrkräfte (Klassenleitung/Admin) trotzdem noch zugeordnet -- ein Wiederholen ist gefahrlos.
        if (lk.liste.length && speichern(request)) {
          for (const u of lk.liste) db.prepare('INSERT OR IGNORE INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(u.id, vorhanden.id);
        }
        return { gespeichert: false, bereits_vorhanden: true, zugriff: userHatFachZgriff(request.apiUser, vorhanden.id), ...(lk.liste.length ? { lehrkraefte_zugeordnet: speichern(request) } : {}), fach: faechInfo(vorhanden.id) };
      }
      if (!speichern(request)) return { gespeichert: false, dry_run: true, fach: faechInfo(null) };
      const id = db.transaction(() => {
        const info = db.prepare('INSERT INTO faecher (klasse_id, name, halbjahre, verrechnung) VALUES (?, ?, ?, NULL)')
          .run(klasse.id, name, halbjahreNr ? JSON.stringify(halbjahreNr) : null);
        for (const u of [...lk.liste, ...(michEintragen ? [request.apiUser] : [])]) {
          db.prepare('INSERT OR IGNORE INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(u.id, info.lastInsertRowid);
        }
        seedeTeilnehmerAusKlasse(info.lastInsertRowid, klasse.id);
        return Number(info.lastInsertRowid);
      })();
      request.log.info({ key: request.apiKey.id, fach: id }, 'api: Fach angelegt');
      return { gespeichert: true, fach: faechInfo(id), naechster_schritt: `POST /faecher/${id}/klausuren oder /faecher/${id}/unterrichtsleistungen, um Leistungen anzulegen` };
    });

    // ---------- Papierkorb (Klassen) ----------
    const papierkorbEintrag = (k) => ({
      id: k.id, name: k.name, schuljahr: k.schuljahr_bezeichnung, notenschluessel: k.notenschluessel, geloescht_am: k.geloescht_at,
      noch_aktiv: k.nochAktiv, // Lehrkräfte, die die Klasse noch nutzen (0 = alle haben sie gelöscht)
      endgueltig_geloescht_am: k.ablauf ? k.ablauf.toISOString() : null, resttage: k.resttage,
      sofort_loeschbar: Boolean(k.ablauf) && !k.blockiert.length,
      // Fächer mit Noten ohne zugeordnete Lehrkraft: die Klasse wird nicht endgültig gelöscht (das entscheidet der Admin in der App).
      blockiert_durch_faecher: k.blockiert,
    });

    route('GET', '/papierkorb', 'lesen', async (request) => {
      const eintraege = ladePapierkorb(request.apiUser.id).map(papierkorbEintrag);
      return { anzahl: eintraege.length, frist_tage: 30, klassen: eintraege };
    });

    // „Klasse löschen“ = in den eigenen Papierkorb legen (wie in der App für Lehrkräfte); die anderen Lehrkräfte sehen die Klasse weiter.
    route('DELETE', '/klassen/:id', 'schreiben', async (request, reply) => {
      const klasse = getDb().prepare('SELECT id, name, ist_ablage, ist_kurs_huelle FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse || klasse.ist_kurs_huelle) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      if (klasse.ist_ablage) return senden(reply, 403, 'forbidden', 'Die Sammelklasse „Ohne Klasse“ verwaltet nur der Admin in der App.');
      if (alsBool(request.query?.endgueltig)) {
        // Sofort und ohne Umweg über den Papierkorb endgültig löschen (Fächer, Klausuren und Noten gehen verloren; die Personen landen in „Ohne Klasse“)
        if (!darfFaecherVerwalten(request.apiUser, klasse.id)) return senden(reply, 403, 'forbidden', 'Endgültig löschen darf nur die Klassenleitung (bzw. wer die Klasse angelegt hat) oder der Admin.');
        const fremd = request.apiUser.isAdmin ? [] : fremdeNotenInKlasse(request.apiUser, klasse.id);
        const sperre = fremdeNotenSperre(request, klasse.id, fremd);
        if (sperre) return senden(reply, sperre.status, sperre.code, sperre.message, fremd);
        const personen = getDb().prepare('SELECT COUNT(*) AS c FROM schueler WHERE klasse_id = ?').get(klasse.id).c;
        if (!speichern(request)) return { geloescht: false, dry_run: true, klasse: { id: klasse.id, name: klasse.name }, personen_in_ohne_klasse: personen, fremde_noten: fremd, braucht_bestaetigung: fremd.length > 0 };
        const r = loescheKlasseMitSchuelerUebernahme(klasse.id);
        request.log.info({ key: request.apiKey.id, klasse: klasse.id }, 'api: Klasse endgültig gelöscht');
        return { geloescht: true, klasse: { id: klasse.id, name: klasse.name }, personen_in_ohne_klasse: r.gerettet, fremde_noten: fremd };
      }
      if (!userHatKlassenZugriff(request.apiUser, klasse.id)) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf diese Klasse.');
      if (!speichern(request)) return { in_papierkorb: false, dry_run: true, klasse: { id: klasse.id, name: klasse.name } };
      const r = loescheFuerMich(request.apiUser.id, klasse.id);
      request.log.info({ key: request.apiKey.id, klasse: klasse.id }, 'api: Klasse in den Papierkorb gelegt');
      return {
        in_papierkorb: true, klasse: { id: klasse.id, name: klasse.name }, noch_aktiv: aktiveLehrkraefte(klasse.id).length,
        endgueltig_geloescht_am: r.ablauf ? r.ablauf.toISOString() : null, sofort_loeschbar: r.letzte,
        hinweis: r.letzte
          ? 'Alle Lehrkräfte haben die Klasse gelöscht: Sie wird nach der Frist endgültig gelöscht oder sofort mit DELETE /papierkorb/{id}.'
          : 'Nur für dich ausgeblendet; die anderen Lehrkräfte sehen sie weiter. Wiederherstellen: POST /papierkorb/{id}/wiederherstellen.',
      };
    });

    route('POST', '/papierkorb/:id/wiederherstellen', 'schreiben', async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const imKorb = ladePapierkorb(request.apiUser.id).some((k) => k.id === id);
      if (!imKorb) return senden(reply, 404, 'not_found', 'Diese Klasse liegt nicht in deinem Papierkorb.');
      if (!speichern(request)) return { wiederhergestellt: false, dry_run: true };
      stelleWiederHer(request.apiUser.id, id);
      const k = getDb().prepare('SELECT id, name FROM klassen WHERE id = ?').get(id);
      return { wiederhergestellt: true, klasse: { id: k.id, name: k.name } };
    });

    // Sofort endgültig löschen: nur, wenn die Klasse in MEINEM Papierkorb liegt und niemand sonst sie noch nutzt (alle Lehrkräfte haben sie gelöscht).
    // Fächer, Klausuren und Noten gehen verloren; die Personen (nur Name) landen in der Sammelklasse „Ohne Klasse“.
    route('DELETE', '/papierkorb/:id', 'schreiben', async (request, reply) => {
      const r = loescheSofort(request.apiUser.id, parseInt(request.params.id, 10), { speichern: speichern(request) });
      if (!r.ok && r.grund === 'nicht-im-papierkorb') return senden(reply, 404, 'not_found', 'Diese Klasse liegt nicht in deinem Papierkorb. Zuerst mit DELETE /klassen/{id} dorthin legen.');
      if (!r.ok && r.grund === 'fremde-noten') {
        return senden(reply, 409, 'fremde_noten', `Die Klasse enthält Noten in Fächern ohne zugeordnete Lehrkraft (${r.faecher.join(', ')}) -- endgültig löschen kann sie nur der Admin in der App.`, { faecher: r.faecher });
      }
      if (!r.ok) {
        return senden(reply, 409, 'noch_verbunden', `Die Klasse wird noch von ${r.nochAktiv} weiteren Lehrkraft${r.nochAktiv === 1 ? '' : 'en'} genutzt -- sofort löschen geht erst, wenn alle sie gelöscht haben.`, { noch_aktiv: r.nochAktiv });
      }
      if (speichern(request)) request.log.info({ key: request.apiKey.id, klasse: r.klasse.id }, 'api: Klasse sofort endgültig gelöscht');
      return { geloescht: speichern(request), ...(speichern(request) ? {} : { dry_run: true, loeschbar: true }), klasse: r.klasse, personen_in_ohne_klasse: r.gerettet };
    });

    // Klasse umbenennen: wie in der App darf das jede Lehrkraft der Klasse; der Name gilt für alle, die eingetragen sind.
    route('PUT', '/klassen/:id/name', 'schreiben', async (request, reply) => {
      const klasse = getDb().prepare('SELECT * FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse || klasse.ist_kurs_huelle) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      if (klasse.ist_ablage) return senden(reply, 403, 'forbidden', 'Die Sammelklasse „Ohne Klasse“ lässt sich nicht umbenennen.');
      if (!userHatKlassenZugriff(request.apiUser, klasse.id)) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf diese Klasse.');
      const r = benenneKlasseUm(klasse, request.body?.name, { speichern: speichern(request) });
      if (!r.ok) return senden(reply, 422, 'invalid', r.fehler);
      if (speichern(request) && r.geaendert) request.log.info({ key: request.apiKey.id, klasse: klasse.id }, 'api: Klasse umbenannt');
      return { gespeichert: speichern(request) && r.geaendert, ...(speichern(request) ? {} : { dry_run: true }), klasse: { id: klasse.id, name: r.neu, vorher: r.alt } };
    });

    // Fach/Kurs umbenennen. Kurs: jede Lehrkraft, die dem Kurs zugeordnet ist; der Name gilt für alle Lehrkräfte des Kurses.
    // Normales Fach oder Unterfach: Klassenleitung (bzw. wer die Klasse angelegt hat) oder Admin; vorgegebene SPA-Fächer lassen sich nicht umbenennen.
    route('PUT', '/faecher/:id/name', 'schreiben', async (request, reply) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach) return senden(reply, 404, 'not_found', 'Fach nicht gefunden.');
      if (fach.spa_fach_key || fach.spa_komponente) return senden(reply, 409, 'nicht_unterstuetzt', 'Vorgegebene SPA-Fächer und -Komponenten lassen sich nicht umbenennen.');
      if (fach.ist_kurs) {
        if (!userHatFachZgriff(request.apiUser, fach.id)) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf diesen Kurs.');
      } else if (!darfFaecherVerwalten(request.apiUser, fach.klasse_id)) {
        return senden(reply, 403, 'forbidden', 'Fächer einer Klasse benennt nur die Klassenleitung (bzw. wer die Klasse angelegt hat) oder der Admin um.');
      }
      const r = (fach.ist_kurs ? benenneKursUm : benenneFachUm)(fach, request.body?.name, { speichern: speichern(request) });
      if (!r.ok) return senden(reply, 422, 'invalid', r.fehler);
      if (speichern(request) && r.geaendert) request.log.info({ key: request.apiKey.id, fach: fach.id }, 'api: Fach umbenannt');
      return { gespeichert: speichern(request) && r.geaendert, ...(speichern(request) ? {} : { dry_run: true }), [fach.ist_kurs ? 'kurs' : 'fach']: { id: fach.id, name: r.neu, vorher: r.alt } };
    });

    route('GET', '/faecher/:id', 'lesen', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.query?.halbjahr });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      const db = getDb();
      return {
        fach: fachMeta(fach, halbjahr),
        klausuren: db.prepare('SELECT * FROM klausuren WHERE fach_id = ? AND halbjahr = ? ORDER BY id').all(fach.id, halbjahr).map((k) => ({
          id: k.id, name: k.name, datum: k.datum, max_punkte: JSON.parse(k.max_punkte_pro_aufgabe), gewichtung: k.gewichtung,
          teile: parseKlausurTeile(k.teile)?.teile ?? null, max_extrapunkte: k.max_extrapunkte ?? null,
        })),
        unterrichtsleistungen: db.prepare('SELECT * FROM unterrichtsleistungen WHERE fach_id = ? AND halbjahr = ? ORDER BY id').all(fach.id, halbjahr).map((u) => ({
          id: u.id, name: u.name, datum: u.datum, max_punkte: JSON.parse(u.max_punkte_pro_aufgabe), gewichtung: u.gewichtung,
        })),
        termine: db.prepare('SELECT id, datum FROM unterricht_termine WHERE fach_id = ? AND halbjahr = ? ORDER BY datum, id').all(fach.id, halbjahr),
        sync: syncStand(request.apiUser, fach.id, halbjahr),
        // Lernfeld bzw. Fach mit Unterfächern: deren IDs (Noten werden in den Unterfächern bzw. Komponenten eingetragen)
        unterfaecher: unterfachListe(fach).map((u) => ({ ...u, zugriff: userHatFachZgriff(request.apiUser, u.id) })),
      };
    });

    const notenZeilen = (fach, halbjahr) => {
      const uebersicht = ladeNotenuebersicht(fach, halbjahr);
      const sperren = ladeSperrenFuerSchueler(uebersicht.rows.map((r) => r.schueler_id), halbjahr);
      return { uebersicht, sperren };
    };

    route('GET', '/faecher/:id/teilnehmer', 'lesen', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.query?.halbjahr });
      if (!ctx) return undefined;
      const { fach } = ctx;
      const teilnehmer = ladeTeilnehmerMitHerkunft(fach).map((t) => ({
        id: t.id, nachname: t.nachname, vorname: t.vorname, klasse: t.klasse_name, aus_anderer_klasse: Boolean(t.fremd),
      }));
      return { fach: { id: fach.id, name: fach.name, kurs: Boolean(fach.ist_kurs) }, anzahl: teilnehmer.length, teilnehmer };
    });

    route('GET', '/faecher/:id/noten', 'lesen', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.query?.halbjahr });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      const { uebersicht, sperren } = notenZeilen(fach, halbjahr);
      return {
        fach: fachMeta(fach, halbjahr),
        anteil_schriftlich_prozent: uebersicht.schriftlichPct, anteil_unterrichtsleistung_prozent: uebersicht.ulPct,
        datumstabelle_abschnitte: (uebersicht.abschnitte || []).length ? uebersicht.abschnitte.map((a) => ({ id: a.id, titel: a.titel, ab_datum: a.ab_datum, gewichtung: a.gewichtung, notiz: a.notiz })) : undefined,
        zusammensetzung_aus_unterfaechern: Boolean(uebersicht.komposition),
        unterfaecher: uebersicht.komposition ? uebersicht.komposition.unterfaecher.map((u) => ({ id: u.id, name: u.kurzname, anteil_prozent: u.anteil })) : undefined,
        schueler: uebersicht.rows.map((r) => ({
          id: r.schueler_id, nachname: r.nachname, vorname: r.vorname, gesperrt: Boolean(sperren.get(r.schueler_id)),
          klausuren: (r.klausuren || []).map((k) => ({ id: k.id, name: k.name, punkte: k.punkte, extrapunkte: k.extrapunkte, note: k.note, teilnoten: k.teilNoten })),
          unterrichtsleistungen: (r.uls || []).map((u) => ({ id: u.id, name: u.name, punkte: u.punkte, note: u.note })),
          datumsnoten: (r.terminNoten || []).map((t) => ({ termin_id: t.termin_id, datum: t.datum, note: t.wert, nicht_anwesend: t.na, status: t.status ? ({ na: 'n.a.', e: 'e', ne: 'ne' })[t.status] : null })),
          datums_abschnittsnoten: (r.datumsAbschnitte || []).length ? r.datumsAbschnitte.map((a) => ({ abschnitt_id: a.id, note: a.note })) : undefined,
          unterfaecher_noten: r.unterfachNoten || undefined,
          note_schriftlich: r.schriftlicheNote, note_unterrichtsleistung: r.muendlicheNote, vorhalbjahr: r.vorhalbjahrNote,
          gesamtnote: r.gesamt, endnote: r.endnote ? { note: r.endnote.note, ntg: Boolean(r.endnote.ntg) } : null,
          nicht_bestanden: Boolean(r.nicht_bestanden),
          // SPA: Leistungspunkte (0-15) und Tendenznote -- aus der berechneten Note bzw. bei direkt eingetragenen Gesamtpunkten unverändert
          ...(fach.notenschluessel === 'SPA' && r.gesamt !== null && r.gesamt !== undefined ? {
            leistungspunkte: r.endnote ? r.gesamt : punkteAusIhkNote(r.gesamt),
            tendenz: r.endnote ? spaTendenz(r.gesamt) : spaTendenzAusNote(r.gesamt),
          } : {}),
        })),
      };
    });

    route('GET', '/faecher/:id/statistik', 'lesen', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.query?.halbjahr });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      const { uebersicht } = notenZeilen(fach, halbjahr);
      const mit = uebersicht.rows.filter((r) => r.gesamt !== null && r.gesamt !== undefined);
      const werte = mit.map((r) => r.gesamt);
      const verteilung = new Map();
      for (const w of werte) verteilung.set(Math.round(w), (verteilung.get(Math.round(w)) || 0) + 1);
      return {
        fach: { id: fach.id, name: fach.name, halbjahr, notenschluessel: fach.notenschluessel },
        anzahl_mit_note: mit.length, anzahl_ohne_note: uebersicht.rows.length - mit.length,
        durchschnitt: werte.length ? Math.round((werte.reduce((a, b) => a + b, 0) / werte.length) * 100) / 100 : null,
        beste: werte.length ? (fach.notenschluessel === 'BG' ? Math.max(...werte) : Math.min(...werte)) : null,
        schlechteste: werte.length ? (fach.notenschluessel === 'BG' ? Math.min(...werte) : Math.max(...werte)) : null,
        nicht_bestanden: mit.filter((r) => r.nicht_bestanden).length,
        verteilung: [...verteilung.entries()].sort((a, b) => a[0] - b[0]).map(([note, anzahl]) => ({ note, anzahl })),
      };
    });

    route('GET', '/notenschluessel', 'lesen', async () => ({
      notenschluessel: TYPEN.map((typ) => {
        const g = globalerSchluessel(typ);
        return { typ, einheit: NOTENEINHEIT[typ], angepasst: g.angepasst, tabelle: tabelle(g.csv).map((z) => ({ ab_prozent: z.ab, note: z.note })) };
      }),
    }));

    route('POST', '/berechnen/klausur', 'lesen', async (request, reply) => {
      const b = request.body || {};
      if (!TYPEN.includes(b.notenschluessel)) return senden(reply, 400, 'bad_request', `notenschluessel muss ${TYPEN.join(', ')} sein.`);
      const max = b.max_punkte;
      const punkte = b.punkte;
      if (!Array.isArray(max) || !max.length || max.length > MAX_AUFGABEN || !max.every((m) => istZahl(m) && m >= 0)) {
        return senden(reply, 400, 'bad_request', `max_punkte: Liste mit 1 bis ${MAX_AUFGABEN} Zahlen (≥ 0).`);
      }
      if (!Array.isArray(punkte) || punkte.length !== max.length || !punkte.every((p, i) => p === null || (istZahl(p) && p >= 0 && p <= max[i]))) {
        return senden(reply, 400, 'bad_request', 'punkte: Liste gleicher Länge wie max_punkte, je Aufgabe Zahl zwischen 0 und dem Maximum oder null.');
      }
      let teileInfo = null;
      if (b.teile !== undefined && b.teile !== null) {
        if (!Array.isArray(b.teile) || b.teile.length < 2 || b.teile.length > MAX_KLAUSUR_TEILE) return senden(reply, 400, 'bad_request', `teile: 2 bis ${MAX_KLAUSUR_TEILE} Teile.`);
        teileInfo = parseKlausurTeile({
          teile: b.teile.map((t) => ({ name: t.name, aufgaben: t.aufgaben, gewichtung: t.gewichtung, art: TEIL_ARTEN.includes(t.art) ? t.art : 'standard', inhaltAnteil: t.inhalt_anteil })),
          bestimmend: Number.isInteger(b.bestimmend) ? b.bestimmend : null,
        });
        if (!teileInfo || teileInfo.teile.reduce((a, t) => a + t.aufgaben, 0) !== max.length) {
          return senden(reply, 400, 'bad_request', 'teile: Summe der Aufgaben aller Teile muss der Länge von max_punkte entsprechen (Hörverstehen = 1, Inhalt & Sprache = 2 Aufgaben).');
        }
      }
      const csv = globalerSchluessel(b.notenschluessel).csv;
      const extra = istZahl(b.extrapunkte) && b.extrapunkte > 0 ? b.extrapunkte : 0;
      return {
        note: klausurNote(punkte, max, teileInfo, csv, teileInfo ? 0 : extra),
        teilnoten: teileInfo ? klausurTeilNoten(punkte, max, teileInfo, csv) : null,
        prozent: klausurProzent(punkte, max, teileInfo ? 0 : extra),
      };
    });

    // ---------- Eintragen ----------
    const speichern = (request) => !alsBool(request.query?.dry_run);

    route('POST', '/faecher/:id/klausuren', 'schreiben', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.body?.halbjahr, schreiben: true });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      const b = request.body || {};
      const f = pruefeNeueLeistung(b);
      if (f) return senden(reply, 422, 'invalid', f);
      const klausur = { name: b.name.trim(), datum: b.datum ?? null, max_punkte: b.max_punkte, gewichtung: b.gewichtung ?? null };
      if (!speichern(request)) return { gespeichert: false, dry_run: true, klausur };
      const info = getDb().prepare('INSERT INTO klausuren (fach_id, halbjahr, name, datum, max_punkte_pro_aufgabe, gewichtung) VALUES (?, ?, ?, ?, ?, ?)')
        .run(fach.id, halbjahr, klausur.name, klausur.datum, JSON.stringify(klausur.max_punkte), klausur.gewichtung ?? 0);
      if (klausur.gewichtung === null) autoVerteileKlausuren(fach.id, halbjahr, { erzwingen: true });
      syncFallsAutoAktiv(fach.id, halbjahr, request.apiUser.id);
      request.log.info({ key: request.apiKey.id, fach: fach.id }, 'api: Klausur angelegt');
      const row = getDb().prepare('SELECT id, gewichtung FROM klausuren WHERE id = ?').get(info.lastInsertRowid);
      return { gespeichert: true, klausur: { id: row.id, ...klausur, gewichtung: row.gewichtung } };
    });

    route('POST', '/faecher/:id/unterrichtsleistungen', 'schreiben', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.body?.halbjahr, schreiben: true });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      const b = request.body || {};
      const f = pruefeNeueLeistung(b);
      if (f) return senden(reply, 422, 'invalid', f);
      const ul = { name: b.name.trim(), datum: b.datum ?? null, max_punkte: b.max_punkte, gewichtung: b.gewichtung ?? 0 };
      if (!speichern(request)) return { gespeichert: false, dry_run: true, unterrichtsleistung: ul };
      const info = getDb().prepare('INSERT INTO unterrichtsleistungen (fach_id, halbjahr, name, datum, max_punkte_pro_aufgabe, gewichtung) VALUES (?, ?, ?, ?, ?, ?)')
        .run(fach.id, halbjahr, ul.name, ul.datum, JSON.stringify(ul.max_punkte), ul.gewichtung);
      syncFallsAutoAktiv(fach.id, halbjahr, request.apiUser.id);
      request.log.info({ key: request.apiKey.id, fach: fach.id }, 'api: Zusatzleistung angelegt');
      return { gespeichert: true, unterrichtsleistung: { id: Number(info.lastInsertRowid), ...ul } };
    });

    /** Gemeinsame Prüfung für neue Klausuren/Zusatzleistungen. @returns {string|null} Fehlertext */
    function pruefeNeueLeistung(b) {
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 120) return 'name: Text mit 1 bis 120 Zeichen.';
      if (!Array.isArray(b.max_punkte) || !b.max_punkte.length || b.max_punkte.length > MAX_AUFGABEN || !b.max_punkte.every((m) => istZahl(m) && m >= 0)) {
        return `max_punkte: Liste mit 1 bis ${MAX_AUFGABEN} Zahlen (≥ 0), eine je Aufgabe.`;
      }
      if (b.datum !== undefined && b.datum !== null && !istDatum(b.datum)) return 'datum: Format JJJJ-MM-TT oder null.';
      if (b.gewichtung !== undefined && b.gewichtung !== null && !(istZahl(b.gewichtung) && b.gewichtung >= 0 && b.gewichtung <= 100)) return 'gewichtung: Zahl von 0 bis 100.';
      return null;
    }

    // Ergebnisse (Punkte) einer Klausur bzw. Zusatzleistung. Alles oder nichts.
    const ergebnisseHandler = (art) => async (request, reply) => {
      const cfg = art === 'klausur'
        ? { tabelle: 'klausuren', ergebnisse: 'klausur_ergebnisse', fk: 'klausur_id', label: 'Klausur' }
        : { tabelle: 'unterrichtsleistungen', ergebnisse: 'ul_ergebnisse', fk: 'ul_id', label: 'Zusatzleistung' };
      const l = getDb().prepare(`SELECT * FROM ${cfg.tabelle} WHERE id = ?`).get(parseInt(request.params.id, 10));
      if (!l) return senden(reply, 404, 'not_found', `${cfg.label} nicht gefunden.`);
      if (!userHatFachZgriff(request.apiUser, l.fach_id, l.halbjahr)) return senden(reply, 403, 'forbidden', 'Keine Berechtigung für dieses Fach bzw. Halbjahr.');
      const fach = ladeFachMitUmfeld(l.fach_id);
      if (fach.spa_fach_key || unterfaecherDesHalbjahrs(fach, l.halbjahr).length) return senden(reply, 409, 'nicht_unterstuetzt', 'Für dieses Fach kann die API nicht eintragen.');
      const liste = request.body?.ergebnisse;
      if (!Array.isArray(liste) || !liste.length || liste.length > MAX_EINTRAEGE) return senden(reply, 400, 'bad_request', `ergebnisse: Liste mit 1 bis ${MAX_EINTRAEGE} Einträgen.`);

      const maxArr = JSON.parse(l.max_punkte_pro_aufgabe);
      const teileInfo = art === 'klausur' ? parseKlausurTeile(l.teile) : null;
      const csv = getNotenschluesselCsv(fach);
      const teilnehmer = new Set(ladeTeilnehmerMitHerkunft(fach).map((t) => t.id));
      const fehler = [];
      const geprueft = [];
      const gesehen = new Set();
      liste.forEach((e, i) => {
        const wo = `ergebnisse[${i}]`;
        const sid = e?.schueler_id;
        if (!Number.isInteger(sid)) return fehler.push({ stelle: wo, fehler: 'schueler_id fehlt oder ist keine ganze Zahl.' });
        if (gesehen.has(sid)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Person kommt mehrfach vor.' });
        gesehen.add(sid);
        if (!teilnehmer.has(sid)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Die Person nimmt nicht an diesem Fach teil.' });
        if (istSchuelerGesperrtInFach(l.fach_id, sid, l.halbjahr)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Die Noten dieser Person sind gesperrt (Notenkonferenz).' });
        const eintrag = { schueler_id: sid };
        if (e.punkte !== undefined) {
          if (!Array.isArray(e.punkte) || e.punkte.length !== maxArr.length) return fehler.push({ stelle: wo, schueler_id: sid, fehler: `punkte: Liste mit genau ${maxArr.length} Einträgen (eine je Aufgabe, null = nicht eingetragen).` });
          const schlecht = e.punkte.findIndex((p, j) => !(p === null || (istZahl(p) && p >= 0 && p <= maxArr[j])));
          if (schlecht >= 0) return fehler.push({ stelle: wo, schueler_id: sid, fehler: `punkte[${schlecht}]: Zahl von 0 bis ${maxArr[schlecht]} (Maximum der Aufgabe) oder null.` });
          eintrag.punkte = e.punkte;
        }
        if (e.extrapunkte !== undefined) {
          if (art !== 'klausur' || teileInfo) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Extrapunkte gibt es nur bei einteiligen Klausuren.' });
          const grenze = l.max_extrapunkte > 0 ? l.max_extrapunkte : Math.max(maxArr.reduce((a, b) => a + b, 0), 1);
          if (!(e.extrapunkte === null || (istZahl(e.extrapunkte) && e.extrapunkte >= 0 && e.extrapunkte <= grenze))) return fehler.push({ stelle: wo, schueler_id: sid, fehler: `extrapunkte: Zahl von 0 bis ${grenze} oder null.` });
          eintrag.extrapunkte = e.extrapunkte === 0 ? null : e.extrapunkte;
        }
        if (eintrag.punkte === undefined && eintrag.extrapunkte === undefined) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'punkte oder extrapunkte angeben.' });
        geprueft.push(eintrag);
      });
      if (fehler.length) return senden(reply, 422, 'invalid', 'Es wurde nichts gespeichert: mindestens ein Eintrag ist ungültig.', fehler);

      const db = getDb();
      const bestehend = (sid) => db.prepare(`SELECT * FROM ${cfg.ergebnisse} WHERE ${cfg.fk} = ? AND schueler_id = ?`).get(l.id, sid);
      const ergebnis = geprueft.map((e) => {
        const alt = bestehend(e.schueler_id);
        const punkte = e.punkte ?? (alt ? JSON.parse(alt.punkte) : new Array(maxArr.length).fill(null));
        const extra = e.extrapunkte !== undefined ? e.extrapunkte : (alt?.extrapunkte ?? null);
        const note = art === 'klausur'
          ? klausurNote(punkte, maxArr, teileInfo, csv, teileInfo ? 0 : (extra || 0))
          : noteAusPunkten(punkte, maxArr, csv);
        return { schueler_id: e.schueler_id, punkte, ...(art === 'klausur' && !teileInfo ? { extrapunkte: extra } : {}), note, teilnoten: teileInfo ? klausurTeilNoten(punkte, maxArr, teileInfo, csv) : undefined, _neu: e };
      });
      const antwort = ergebnis.map(({ _neu, ...rest }) => rest);
      if (!speichern(request)) return { gespeichert: false, dry_run: true, anzahl: antwort.length, ergebnisse: antwort };

      db.transaction(() => {
        for (const r of ergebnis) {
          const e = r._neu;
          const alt = bestehend(e.schueler_id);
          if (alt) {
            if (e.punkte !== undefined) db.prepare(`UPDATE ${cfg.ergebnisse} SET punkte = ? WHERE id = ?`).run(JSON.stringify(e.punkte), alt.id);
            if (e.extrapunkte !== undefined) db.prepare(`UPDATE ${cfg.ergebnisse} SET extrapunkte = ? WHERE id = ?`).run(e.extrapunkte, alt.id);
          } else if (art === 'klausur') {
            db.prepare('INSERT INTO klausur_ergebnisse (klausur_id, schueler_id, punkte, extrapunkte) VALUES (?, ?, ?, ?)')
              .run(l.id, e.schueler_id, JSON.stringify(r.punkte), e.extrapunkte ?? null);
          } else {
            db.prepare('INSERT INTO ul_ergebnisse (ul_id, schueler_id, punkte) VALUES (?, ?, ?)').run(l.id, e.schueler_id, JSON.stringify(r.punkte));
          }
        }
      })();
      syncFallsAutoAktiv(l.fach_id, l.halbjahr, request.apiUser.id);
      request.log.info({ key: request.apiKey.id, [art]: l.id, anzahl: antwort.length }, 'api: Ergebnisse eingetragen');
      return { gespeichert: true, anzahl: antwort.length, ergebnisse: antwort };
    };
    route('PUT', '/klausuren/:id/ergebnisse', 'schreiben', ergebnisseHandler('klausur'));
    route('PUT', '/unterrichtsleistungen/:id/ergebnisse', 'schreiben', ergebnisseHandler('ul'));

    route('POST', '/faecher/:id/termine', 'schreiben', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.body?.halbjahr, schreiben: true });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      if (!istDatum(request.body?.datum)) return senden(reply, 422, 'invalid', 'datum: Format JJJJ-MM-TT.');
      if (!speichern(request)) return { gespeichert: false, dry_run: true, termin: { datum: request.body.datum } };
      const info = getDb().prepare('INSERT INTO unterricht_termine (fach_id, halbjahr, datum) VALUES (?, ?, ?)').run(fach.id, halbjahr, request.body.datum);
      request.log.info({ key: request.apiKey.id, fach: fach.id }, 'api: Termin angelegt');
      return { gespeichert: true, termin: { id: Number(info.lastInsertRowid), datum: request.body.datum } };
    });

    route('PUT', '/termine/:id/noten', 'schreiben', async (request, reply) => {
      const t = getDb().prepare('SELECT * FROM unterricht_termine WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!t) return senden(reply, 404, 'not_found', 'Termin nicht gefunden.');
      if (!userHatFachZgriff(request.apiUser, t.fach_id, t.halbjahr)) return senden(reply, 403, 'forbidden', 'Keine Berechtigung für dieses Fach bzw. Halbjahr.');
      const fach = ladeFachMitUmfeld(t.fach_id);
      if (fach.spa_fach_key || unterfaecherDesHalbjahrs(fach, t.halbjahr).length) return senden(reply, 409, 'nicht_unterstuetzt', 'Für dieses Fach kann die API nicht eintragen.');
      const liste = request.body?.noten;
      if (!Array.isArray(liste) || !liste.length || liste.length > MAX_EINTRAEGE) return senden(reply, 400, 'bad_request', `noten: Liste mit 1 bis ${MAX_EINTRAEGE} Einträgen.`);
      const [min, max] = fach.notenschluessel === 'BG' ? [0, 15] : [1, 6];
      const teilnehmer = new Set(ladeTeilnehmerMitHerkunft(fach).map((x) => x.id));
      const fehler = [];
      const geprueft = [];
      const gesehen = new Set();
      liste.forEach((e, i) => {
        const wo = `noten[${i}]`;
        const sid = e?.schueler_id;
        if (!Number.isInteger(sid)) return fehler.push({ stelle: wo, fehler: 'schueler_id fehlt oder ist keine ganze Zahl.' });
        if (gesehen.has(sid)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Person kommt mehrfach vor.' });
        gesehen.add(sid);
        if (!teilnehmer.has(sid)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Die Person nimmt nicht an diesem Fach teil.' });
        if (istSchuelerGesperrtInFach(t.fach_id, sid, t.halbjahr)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Die Noten dieser Person sind gesperrt (Notenkonferenz).' });
        const n = e.note;
        if (n === 'n.a.') return geprueft.push({ sid, wert: null, status: 'na' });
        if (n === 'e' || n === 'ne') return geprueft.push({ sid, wert: null, status: n });
        if (n === null) return geprueft.push({ sid, wert: null, status: '' });
        if (!istZahl(n) || n < min || n > max) return fehler.push({ stelle: wo, schueler_id: sid, fehler: `note: Zahl von ${min} bis ${max}, "n.a.", "e", "ne" oder null.` });
        return geprueft.push({ sid, wert: n, status: '' });
      });
      if (fehler.length) return senden(reply, 422, 'invalid', 'Es wurde nichts gespeichert: mindestens ein Eintrag ist ungültig.', fehler);
      if (!speichern(request)) return { gespeichert: false, dry_run: true, anzahl: geprueft.length };
      const db = getDb();
      const upsert = db.prepare(`
        INSERT INTO unterricht_noten (termin_id, schueler_id, wert, nicht_anwesend, status) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(termin_id, schueler_id) DO UPDATE SET wert = excluded.wert, nicht_anwesend = excluded.nicht_anwesend, status = excluded.status
      `);
      db.transaction(() => { for (const g of geprueft) upsert.run(t.id, g.sid, g.wert, g.status === 'na' ? 1 : 0, g.status); })();
      syncFallsAutoAktiv(t.fach_id, t.halbjahr, request.apiUser.id);
      request.log.info({ key: request.apiKey.id, termin: t.id, anzahl: geprueft.length }, 'api: Datumsnoten eingetragen');
      return { gespeichert: true, anzahl: geprueft.length };
    });

    // Teilnehmerliste: Personen mit Name und Klasse aufnehmen (wie „Manuell anlegen“ bzw. CSV-Import in der App).
    route('POST', '/faecher/:id/teilnehmer', 'schreiben', async (request, reply) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach || fach.parent_fach_id || fach.spa_fach_key) return senden(reply, 404, 'not_found', 'Fach nicht gefunden (bei SPA-Fächern und Unterfächern gibt es keine eigene Teilnehmerliste).');
      if (!userDarfTeilnehmerVerwalten(request.apiUser, fach)) return senden(reply, 403, 'forbidden', 'Die Teilnehmer/innen kann nur die Klassenleitung (bzw. bei Kursen die Lehrkraft des Kurses) verwalten.');
      const liste = request.body?.teilnehmer;
      if (!Array.isArray(liste) || !liste.length || liste.length > MAX_EINTRAEGE) return senden(reply, 400, 'bad_request', `teilnehmer: Liste mit 1 bis ${MAX_EINTRAEGE} Einträgen { nachname, vorname, klasse }.`);
      const GRUND = {
        pflichtfelder: 'nachname, vorname und klasse sind erforderlich.',
        notenschluessel: 'Der Notenschlüssel der Klasse passt nicht zu diesem Fach (IHK/BG/SPA).',
        klassenname: 'Neue Klasse: Der Name entspricht nicht der Vorgabe (Schulart + Einschulungsjahr zweistellig + optional Buchstabe, z. B. SPA25b).',
      };
      const ergebnisse = [];
      const fehler = [];
      class Zuruecknehmen extends Error {}
      const probelauf = !speichern(request);
      try {
        getDb().transaction(() => {
          liste.forEach((e, i) => {
            const wo = `teilnehmer[${i}]`;
            if (!e || typeof e !== 'object') return fehler.push({ stelle: wo, fehler: 'Objekt { nachname, vorname, klasse } erwartet.' });
            const r = legeManuellenTeilnehmerAn(fach, { nachname: e.nachname, vorname: e.vorname, klassenName: e.klasse });
            const eintrag = { nachname: String(e.nachname ?? '').trim(), vorname: String(e.vorname ?? '').trim(), klasse: String(e.klasse ?? '').trim() };
            if (r.ok) ergebnisse.push({ ...eintrag, schueler_id: r.schuelerId, status: 'hinzugefuegt' });
            else if (r.fehler === 'bereits-teilnehmer') ergebnisse.push({ ...eintrag, status: 'uebersprungen' });
            else fehler.push({ stelle: wo, ...eintrag, fehler: GRUND[r.fehler] || 'Nicht übernommen.' });
          });
          // Alles oder nichts: bei Fehlern und im Probelauf wird alles zurückgenommen (auch neu angelegte Klassen und Personen).
          if (fehler.length || probelauf) throw new Zuruecknehmen();
        })();
      } catch (err) {
        if (!(err instanceof Zuruecknehmen)) throw err;
      }
      if (fehler.length) return senden(reply, 422, 'invalid', 'Es wurde nichts gespeichert: mindestens ein Eintrag ist ungültig.', fehler);
      const zaehler = (s) => ergebnisse.filter((x) => x.status === s).length;
      if (!probelauf) request.log.info({ key: request.apiKey.id, fach: fach.id, anzahl: zaehler('hinzugefuegt') }, 'api: Teilnehmer aufgenommen');
      return {
        gespeichert: !probelauf, ...(probelauf ? { dry_run: true } : {}),
        hinzugefuegt: zaehler('hinzugefuegt'), uebersprungen: zaehler('uebersprungen'), teilnehmer: ergebnisse,
      };
    });

    // ---------- Synchronisation mit der Klassenleitung ----------
    // Wie in der Oberfläche: Die Klassenleitung sieht nur den zuletzt synchronisierten Stand eines Fachs, nie die Live-Noten.
    route('POST', '/faecher/:id/sync', 'schreiben', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.body?.halbjahr });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      if (!speichern(request)) return { synchronisiert: false, dry_run: true, halbjahr };
      syncFach(fach.id, halbjahr, request.apiUser.id);
      request.log.info({ key: request.apiKey.id, fach: fach.id }, 'api: mit Klassenleitung synchronisiert');
      return { synchronisiert: true, halbjahr, sync: syncStand(request.apiUser, fach.id, halbjahr) };
    });

    route('PUT', '/faecher/:id/auto-sync', 'schreiben', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.body?.halbjahr });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      if (typeof request.body?.aktiv !== 'boolean') return senden(reply, 422, 'invalid', 'aktiv: true oder false.');
      const zuordnung = getDb().prepare('SELECT 1 FROM fach_zuweisungen WHERE fach_id = ? AND user_id = ?').get(fach.id, request.apiUser.id);
      if (!zuordnung) return senden(reply, 409, 'keine_zuordnung', 'Der automatische Sync gilt je Lehrkraft und Fach -- dieses Konto ist dem Fach nicht zugeordnet.');
      if (!speichern(request)) return { gespeichert: false, dry_run: true, aktiv: request.body.aktiv };
      getDb().prepare('UPDATE fach_zuweisungen SET auto_sync = ? WHERE fach_id = ? AND user_id = ?').run(request.body.aktiv ? 1 : 0, fach.id, request.apiUser.id);
      if (request.body.aktiv) syncFach(fach.id, halbjahr, request.apiUser.id); // sofort auf den aktuellen Stand bringen
      request.log.info({ key: request.apiKey.id, fach: fach.id, aktiv: request.body.aktiv }, 'api: Auto-Sync geändert');
      return { gespeichert: true, sync: syncStand(request.apiUser, fach.id, halbjahr) };
    });

    // ---------- Lehrkräfte eines Fachs: ansehen und für andere zuordnen ----------
    route('GET', '/faecher/:id/lehrkraefte', 'lesen', async (request, reply) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach) return senden(reply, 404, 'not_found', 'Fach nicht gefunden.');
      if (!userHatFachZgriff(request.apiUser, fach.id) && !darfFaecherVerwalten(request.apiUser, fach.klasse_id)) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf dieses Fach.');
      return { fach: { id: fach.id, name: fach.name, klasse_id: fach.klasse_id }, lehrkraefte: lehrkraefteListe(fach.id), unterfaecher: unterfaecherMitLehrkraeften(fach.id) };
    });

    route('POST', '/faecher/:id/lehrkraefte', 'schreiben', async (request, reply) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach) return senden(reply, 404, 'not_found', 'Fach nicht gefunden.');
      // Kurse haben keine Klassenleitung: dort dürfen die zugeordneten Lehrkräfte weitere eintragen; sonst Klassenleitung/Ersteller/Admin
      const erlaubt = fach.ist_kurs ? userHatFachZgriff(request.apiUser, fach.id) : darfFaecherVerwalten(request.apiUser, fach.klasse_id);
      if (!erlaubt) return senden(reply, 403, 'forbidden', fach.ist_kurs ? 'Nur Lehrkräfte, die dem Kurs zugeordnet sind, dürfen weitere eintragen.' : 'Lehrkräfte zuordnen darf die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) oder der Admin.');
      const lk = lehrkraefteAufloesen(request.body?.lehrkraefte);
      if (lk.fehler) return senden(reply, 422, 'invalid', lk.fehler);
      if (!lk.liste.length) return senden(reply, 422, 'invalid', 'lehrkraefte: Liste mit 1 bis 30 Benutzer-IDs oder Benutzernamen.');
      if (request.body?.mit_unterfaechern !== undefined && typeof request.body.mit_unterfaechern !== 'boolean') return senden(reply, 422, 'invalid', 'mit_unterfaechern: true oder false.');
      const bereits = new Set(lehrkraefteListe(fach.id).map((u) => u.id));
      const neu = lk.liste.filter((u) => !bereits.has(u.id));
      // mit_unterfaechern: dieselben Lehrkräfte auch allen Unterfächern/Komponenten des Fachs zuordnen (z. B. den Komponenten eines SPA-Lernfelds)
      const kinder = request.body?.mit_unterfaechern === true ? getDb().prepare('SELECT id FROM faecher WHERE parent_fach_id = ?').all(fach.id).map((k) => k.id) : [];
      if (!speichern(request)) return { gespeichert: false, dry_run: true, unterfaecher: kinder.length, wuerde_zuordnen: neu.map((u) => ({ id: u.id, benutzername: u.username })), bereits_zugeordnet: lk.liste.filter((u) => bereits.has(u.id)).map((u) => u.username) };
      for (const u of neu) getDb().prepare('INSERT OR IGNORE INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(u.id, fach.id);
      for (const kid of kinder) for (const u of lk.liste) getDb().prepare('INSERT OR IGNORE INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(u.id, kid);
      request.log.info({ key: request.apiKey.id, fach: fach.id, neu: neu.map((u) => u.id), unterfaecher: kinder.length }, 'api: Lehrkräfte zugeordnet');
      return { gespeichert: true, neu_zugeordnet: neu.map((u) => ({ id: u.id, benutzername: u.username })), bereits_zugeordnet: lk.liste.filter((u) => bereits.has(u.id)).map((u) => u.username), lehrkraefte: lehrkraefteListe(fach.id), unterfaecher: unterfaecherMitLehrkraeften(fach.id) };
    });

    // ---------- SPA: Lernfelder/Fächer mit eigenem Bewertungsmodell ----------
    // Eingaben je Person und Halbjahr: Direktpunkte, Prüfungspunkte, „n/a“ und Punkte je Komponente (0-15) -- wie die Endnoteneingabe eines SPA-Fachs in der App.
    const spaFachFuer = (request, reply, { halbjahrRoh, schreiben = false }) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach || !fach.spa_fach_key) { senden(reply, 404, 'not_found', 'SPA-Fach (Lernfeld) nicht gefunden.'); return null; }
      if (!userHatFachZgriff(request.apiUser, fach.id) && !userIstKlassenlehrer(request.apiUser, fach.klasse_id)) { senden(reply, 403, 'forbidden', 'Kein Zugriff auf dieses Fach.'); return null; }
      const { schema } = spaSchemaFuerFach(getDb(), fach.id);
      const aktive = schema.filter((x) => x.aktiv).map((x) => x.halbjahr);
      const roh = halbjahrRoh === undefined || halbjahrRoh === null || halbjahrRoh === '' ? aktive[0] : parseInt(halbjahrRoh, 10);
      const schemaHj = schema.find((x) => x.halbjahr === roh);
      if (!schemaHj) { senden(reply, 400, 'bad_halbjahr', `Ungültiges Halbjahr. Für dieses Fach gelten die Halbjahre: ${schema.map((x) => x.halbjahr).join(', ')} (aktiv: ${aktive.join(', ') || 'keines'}).`); return null; }
      if (!userHatFachZgriff(request.apiUser, fach.id, roh) && !(userIstKlassenlehrer(request.apiUser, fach.klasse_id) && !schreiben)) { senden(reply, 403, 'forbidden', 'Keine Berechtigung für dieses Halbjahr.'); return null; }
      return { fach, schema, schemaHj, halbjahr: roh, aktive };
    };

    route('GET', '/faecher/:id/spa', 'lesen', async (request, reply) => {
      const ctx = spaFachFuer(request, reply, { halbjahrRoh: request.query?.halbjahr });
      if (!ctx) return undefined;
      const { fach, schemaHj, halbjahr, aktive } = ctx;
      const db = getDb();
      const eingaben = new Map(db.prepare('SELECT * FROM spa_eingaben WHERE fach_id = ? AND halbjahr = ?').all(fach.id, halbjahr).map((e) => [e.schueler_id, e]));
      const komp = new Map();
      for (const k of db.prepare('SELECT schueler_id, komponente_schluessel, punkte FROM spa_komponenten_noten WHERE fach_id = ? AND halbjahr = ?').all(fach.id, halbjahr)) {
        if (!komp.has(k.schueler_id)) komp.set(k.schueler_id, {});
        komp.get(k.schueler_id)[k.komponente_schluessel] = k.punkte;
      }
      const sperren = ladeSperrenFuerSchueler(ladeTeilnehmerMitHerkunft(fach).map((t) => t.id), String(halbjahr));
      return {
        fach: { id: fach.id, name: fach.name, spa_fach_key: fach.spa_fach_key, klasse_id: fach.klasse_id, klasse: fach.klasse_name },
        halbjahr, aktive_halbjahre: aktive, aktiv: schemaHj.aktiv, modus: schemaHj.halbjahrModus,
        quellkurse: db.prepare('SELECT f.id, f.name FROM spa_fach_kurse sk JOIN faecher f ON f.id = sk.kurs_fach_id WHERE sk.spa_fach_id = ? ORDER BY f.id').all(fach.id),
        komponenten: schemaHj.komponenten.map((k) => ({ schluessel: k.schluessel, name: KOMPONENTEN_NAMEN[k.schluessel] || k.schluessel, gewicht_fix: k.gewichtFix ?? null, rest_anteil: Boolean(k.restAnteil) })),
        felder: ['direktwert', 'pruefungswert', 'ist_na', ...schemaHj.komponenten.map((k) => `komponenten.${k.schluessel}`)],
        schueler: ladeTeilnehmerMitHerkunft(fach).map((t) => {
          const e = eingaben.get(t.id);
          const ergebnis = berechneSpaFach(db, fach.id, t.id).find((r) => r.halbjahr === halbjahr) ?? null;
          return {
            id: t.id, nachname: t.nachname, vorname: t.vorname, gesperrt: Boolean(sperren.get(t.id)),
            eingaben: { direktwert: e?.direktwert ?? null, pruefungswert: e?.pruefungswert ?? null, ist_na: Boolean(e?.ist_na), komponenten: komp.get(t.id) || {} },
            berechnet: { zwischennote: ergebnis?.zwischennote ?? null, endpunkte: ergebnis?.endpunkte ?? null, tendenz: ergebnis?.tendenz ?? null },
            // Verknüpfter Kurs der Person (z. B. WPK "U3"): Name und Note/Punkte, wie sie im Kurs geführt werden. null = kein Kurs.
            kurs: (() => { const k = kursErgebnisFuerSpaFach(db, fach.id, halbjahr, t.id); return k ? { id: k.kursId, name: k.kursName, wert: k.wert, einheit: k.einheit, punkte: k.punkte } : null; })(),
          };
        }),
      };
    });

    // Eintragen/Ändern: je Person `direktwert`, `pruefungswert` (0-15 oder null = leeren), `ist_na` (true/false), `komponenten` ({ schluessel: 0-15 | null }).
    // Alles oder nichts; mit ?dry_run=true wird nur geprüft. Nur für Personen, die am Fach teilnehmen und deren Noten nicht gesperrt sind.
    route('PUT', '/faecher/:id/spa/eingaben', 'schreiben', async (request, reply) => {
      const ctx = spaFachFuer(request, reply, { halbjahrRoh: request.body?.halbjahr, schreiben: true });
      if (!ctx) return undefined;
      const { fach, schema, halbjahr } = ctx;
      const liste = request.body?.schueler;
      if (!Array.isArray(liste) || !liste.length || liste.length > 300) return senden(reply, 422, 'invalid', 'schueler: Liste mit 1 bis 300 Einträgen { schueler_id, direktwert?, pruefungswert?, ist_na?, komponenten? }.');
      const db = getDb();
      const teilnehmer = new Set(ladeTeilnehmerMitHerkunft(fach).map((t) => t.id));
      const fehler = []; const felder = [];
      const punkt = (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 15);
      liste.forEach((e, i) => {
        const wo = `schueler[${i}]`;
        if (!e || typeof e !== 'object' || !Number.isInteger(e.schueler_id)) return fehler.push({ stelle: wo, fehler: 'Objekt mit ganzzahliger schueler_id erwartet.' });
        if (!teilnehmer.has(e.schueler_id)) return fehler.push({ stelle: wo, fehler: 'Die Person nimmt an diesem Fach nicht teil.' });
        if (istSchuelerGesperrtInFach(fach.id, e.schueler_id, String(halbjahr))) return fehler.push({ stelle: wo, fehler: 'Die Noten dieser Person sind für das Halbjahr gesperrt.' });
        for (const f of ['direktwert', 'pruefungswert']) {
          if (e[f] === undefined) continue;
          if (!punkt(e[f])) fehler.push({ stelle: `${wo}.${f}`, fehler: 'Zahl von 0 bis 15 oder null (leeren).' });
          else felder.push({ schuelerId: e.schueler_id, feld: f, roh: e[f] });
        }
        if (e.ist_na !== undefined) {
          if (typeof e.ist_na !== 'boolean') fehler.push({ stelle: `${wo}.ist_na`, fehler: 'true oder false.' });
          else felder.push({ schuelerId: e.schueler_id, feld: 'ist_na', roh: e.ist_na ? '1' : '0' });
        }
        if (e.komponenten !== undefined) {
          if (!e.komponenten || typeof e.komponenten !== 'object' || Array.isArray(e.komponenten)) fehler.push({ stelle: `${wo}.komponenten`, fehler: 'Objekt { schluessel: Punkte } erwartet.' });
          else {
            for (const [k, v] of Object.entries(e.komponenten)) {
              if (!punkt(v)) fehler.push({ stelle: `${wo}.komponenten.${k}`, fehler: 'Zahl von 0 bis 15 oder null (leeren).' });
              else felder.push({ schuelerId: e.schueler_id, feld: `komponente:${k}`, roh: v });
            }
          }
        }
      });
      if (!fehler.length && !felder.length) return senden(reply, 422, 'invalid', 'Keine Werte angegeben.');
      const probelauf = !speichern(request);
      class Zuruecknehmen extends Error {}
      if (!fehler.length) {
        try {
          db.transaction(() => {
            for (const f of felder) {
              const r = speichereSpaFeld({ db, fach, schema, schuelerId: f.schuelerId, halbjahr, feld: f.feld, roh: f.roh });
              if (!r.ok) fehler.push({ stelle: `schueler_id ${f.schuelerId}, ${f.feld}`, fehler: r.error });
            }
            if (fehler.length || probelauf) throw new Zuruecknehmen();
          })();
        } catch (err) { if (!(err instanceof Zuruecknehmen)) throw err; }
      }
      if (fehler.length) return senden(reply, 422, 'invalid', 'Es wurde nichts gespeichert: Bitte die genannten Stellen korrigieren.', { fehler });
      if (probelauf) return { gespeichert: false, dry_run: true, halbjahr, werte: felder.length };
      syncFallsAutoAktiv(fach.id, String(halbjahr), request.apiUser.id);
      request.log.info({ key: request.apiKey.id, fach: fach.id, halbjahr, werte: felder.length }, 'api: SPA-Eingaben gespeichert');
      return { gespeichert: true, halbjahr, werte: felder.length };
    });

    // Kurse, die ein SPA-Fach speisen (z. B. WPK-Kurse, Englisch-Kurse): Wer im Kurs UND im SPA-Fach steht, dessen Leistungspunkte aus dem Kurs gelten im SPA-Fach (und damit im
    // Zeugnis), solange dort nichts von Hand oder aus eigenen Klausuren eingetragen ist. Die Kurse sind normale Kurse mit Notenschlüssel SPA (POST /kurse).
    // Gespeichertes Bewertungsschema eines SPA-Fachs verwerfen: es folgt wieder dem Standard des Bildungsgangs (regulär/PiA).
    route('POST', '/faecher/:id/spa/schema-standard', 'schreiben', async (request, reply) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach) return senden(reply, 404, 'not_found', 'Fach nicht gefunden.');
      if (!fach.spa_fach_key) return senden(reply, 409, 'nicht_unterstuetzt', 'Das ist kein SPA-Fach (Lernfeld).');
      if (!darfFaecherVerwalten(request.apiUser, fach.klasse_id)) return senden(reply, 403, 'forbidden', 'Nur die Klassenleitung (bzw. wer die Klasse angelegt hat) oder der Admin darf das Schema zurücksetzen.');
      const eigenes = Boolean(getDb().prepare('SELECT spa_schema FROM faecher WHERE id = ?').get(fach.id)?.spa_schema);
      if (!speichern(request)) return { zurueckgesetzt: false, dry_run: true, hatte_eigenes_schema: eigenes, fach: { id: fach.id, name: fach.name } };
      setzeSpaSchemaAufStandard(getDb(), fach.id);
      request.log.info({ key: request.apiKey.id, fach: fach.id }, 'api: SPA-Schema auf Standard zurückgesetzt');
      return { zurueckgesetzt: true, hatte_eigenes_schema: eigenes, fach: { id: fach.id, name: fach.name } };
    });

    route('GET', '/faecher/:id/spa/kurse', 'lesen', async (request, reply) => {
      const ctx = spaFachFuer(request, reply, { halbjahrRoh: undefined });
      if (!ctx) return undefined;
      return { fach: { id: ctx.fach.id, name: ctx.fach.name, spa_fach_key: ctx.fach.spa_fach_key }, kurse: getDb().prepare('SELECT f.id, f.name FROM spa_fach_kurse sk JOIN faecher f ON f.id = sk.kurs_fach_id WHERE sk.spa_fach_id = ? ORDER BY f.id').all(ctx.fach.id) };
    });

    route('PUT', '/faecher/:id/spa/kurse', 'schreiben', async (request, reply) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach || !fach.spa_fach_key) return senden(reply, 404, 'not_found', 'SPA-Fach (Lernfeld) nicht gefunden.');
      if (!darfFaecherVerwalten(request.apiUser, fach.klasse_id)) return senden(reply, 403, 'forbidden', 'Kurse mit einem SPA-Fach verknüpfen darf die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) oder der Admin.');
      const ids = request.body?.kurse;
      if (!Array.isArray(ids) || ids.length > 20 || ids.some((i) => !Number.isInteger(i))) return senden(reply, 422, 'invalid', 'kurse: Liste von Kurs-IDs (höchstens 20; leere Liste hebt alle Verknüpfungen auf).');
      const db = getDb();
      const kurse = ids.map((id) => db.prepare("SELECT f.id, f.name, k.notenschluessel FROM faecher f JOIN klassen k ON k.id = f.klasse_id WHERE f.id = ? AND f.ist_kurs = 1").get(id));
      const schlecht = ids.filter((id, i) => !kurse[i]);
      if (schlecht.length) return senden(reply, 422, 'invalid', `kurse: kein Kurs mit der ID ${schlecht.join(', ')}.`);
      const falsch = kurse.filter((k) => k.notenschluessel !== 'SPA').map((k) => k.name);
      if (falsch.length) return senden(reply, 422, 'invalid', `kurse: Nur Kurse mit Notenschlüssel SPA lassen sich verknüpfen (nicht: ${falsch.join(', ')}). Kurse legt POST /kurse mit notenschluessel "SPA" an.`);
      if (!speichern(request)) return { gespeichert: false, dry_run: true, kurse: kurse.map((k) => ({ id: k.id, name: k.name })) };
      db.transaction(() => {
        db.prepare('DELETE FROM spa_fach_kurse WHERE spa_fach_id = ?').run(fach.id);
        for (const k of kurse) db.prepare('INSERT OR IGNORE INTO spa_fach_kurse (spa_fach_id, kurs_fach_id) VALUES (?, ?)').run(fach.id, k.id);
      })();
      request.log.info({ key: request.apiKey.id, fach: fach.id, kurse: ids }, 'api: Kurse mit SPA-Fach verknüpft');
      return { gespeichert: true, fach: { id: fach.id, name: fach.name, spa_fach_key: fach.spa_fach_key }, kurse: kurse.map((k) => ({ id: k.id, name: k.name })) };
    });

    // SPA-Fächer (Lernfelder, Komponenten, Fächer des Bildungsgangs) einer SPA-Klasse aus der Vorlage anlegen -- wie „Fächer aus Vorlage“ in der App.
    // Vorhandene Fächer (gleicher Schlüssel/Name) bleiben unverändert, die Zuordnung von Lehrkräften kann gleich mitgegeben werden.
    route('POST', '/klassen/:id/spa-faecher', 'schreiben', async (request, reply) => {
      const klasse = getDb().prepare('SELECT * FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse || klasse.ist_kurs_huelle || klasse.ist_ablage) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      if (klasse.notenschluessel !== 'SPA') return senden(reply, 409, 'nicht_unterstuetzt', 'SPA-Fächer gibt es nur in SPA-Klassen (Notenschlüssel SPA).');
      if (!darfFaecherVerwalten(request.apiUser, klasse.id)) return senden(reply, 403, 'forbidden', 'SPA-Fächer anlegen darf die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) oder der Admin.');
      const b = request.body || {};
      let quelle = 'standard';
      if (b.vorlage !== undefined && b.vorlage !== null) {
        quelle = b.vorlage;
        if (!(quelle === 'standard' || (Number.isInteger(quelle) && ladeSpaVorlage(quelle, request.apiUser.id)))) return senden(reply, 422, 'invalid', 'vorlage: "standard" (Vorgabe des Bildungsgangs) oder die ID einer eigenen Vorlage.');
        quelle = String(quelle);
      }
      if (b.mich_eintragen !== undefined && typeof b.mich_eintragen !== 'boolean') return senden(reply, 422, 'invalid', 'mich_eintragen: true oder false.');
      const zuordnung = {};
      if (b.zuordnung !== undefined && b.zuordnung !== null) {
        if (typeof b.zuordnung !== 'object' || Array.isArray(b.zuordnung)) return senden(reply, 422, 'invalid', 'zuordnung: Objekt { "<Fach-Schlüssel>": [Benutzernamen oder IDs] }, z. B. { "LF3": ["mmuster"], "LF3/paedagogik": ["anna"], "LF2/*": ["ben"] }.');
        for (const [key, roh] of Object.entries(b.zuordnung)) {
          const lk = lehrkraefteAufloesen(roh);
          if (lk.fehler) return senden(reply, 422, 'invalid', `zuordnung.${key}: ${lk.fehler}`);
          zuordnung[key] = lk.liste;
        }
      }
      const db = getDb();
      class Zuruecknehmen extends Error {}
      const probelauf = !speichern(request);
      let angelegt = []; let unbekannt = [];
      try {
        db.transaction(() => {
          const r = ladeSpaVorlageInKlasse(klasse, quelle, request.apiUser.id, { zuweisen: b.mich_eintragen === true });
          if (!r.ok) throw Object.assign(new Error(r.fehler), { fachlich: true });
          angelegt = r.angelegt;
          // Schlüssel: "LF3" (das Fach), "LF3/paedagogik" (eine Komponente/ein Unterfach) oder "LF3/*" (alle Komponenten des Fachs)
          for (const [key, liste] of Object.entries(zuordnung)) {
            const [fachKey, unter] = key.split('/');
            const f = db.prepare('SELECT id FROM faecher WHERE klasse_id = ? AND spa_fach_key = ? AND parent_fach_id IS NULL').get(klasse.id, fachKey);
            let ziele = [];
            if (f && !unter) ziele = [f.id];
            else if (f && unter === '*') ziele = db.prepare('SELECT id FROM faecher WHERE parent_fach_id = ?').all(f.id).map((k) => k.id);
            else if (f) ziele = db.prepare('SELECT id FROM faecher WHERE parent_fach_id = ? AND spa_komponente = ?').all(f.id, unter).map((k) => k.id);
            if (!ziele.length) { unbekannt.push(key); continue; }
            for (const id of ziele) for (const u of liste) db.prepare('INSERT OR IGNORE INTO fach_zuweisungen (user_id, fach_id) VALUES (?, ?)').run(u.id, id);
          }
          if (unbekannt.length || probelauf) throw new Zuruecknehmen();
        })();
      } catch (err) {
        if (err.fachlich) return senden(reply, 422, 'invalid', err.message);
        if (!(err instanceof Zuruecknehmen)) throw err;
      }
      if (unbekannt.length) return senden(reply, 422, 'invalid', `zuordnung: unbekannter Fach- bzw. Komponenten-Schlüssel in dieser Klasse: ${unbekannt.join(', ')}.`);
      if (probelauf) return { gespeichert: false, dry_run: true, wuerde_anlegen: angelegt };
      request.log.info({ key: request.apiKey.id, klasse: klasse.id, angelegt: angelegt.length }, 'api: SPA-Fächer angelegt');
      const faecher = db.prepare('SELECT id, name, spa_fach_key FROM faecher WHERE klasse_id = ? AND parent_fach_id IS NULL AND spa_fach_key IS NOT NULL ORDER BY id').all(klasse.id)
        .map((f) => ({ ...f, lehrkraefte: lehrkraefteListe(f.id).map((u) => u.benutzername), komponenten: unterfaecherMitLehrkraeften(f.id) }));
      return { gespeichert: true, angelegt, faecher };
    });

    // Lehrkräfte wieder aus einem Fach austragen (die Noten bleiben beim Fach; ein Fach ohne Lehrkraft ist erlaubt). Gleiche Rechte wie beim Zuordnen.
    const entferneLehrkraefte = (request, reply, rohListe) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach) return senden(reply, 404, 'not_found', 'Fach nicht gefunden.');
      const erlaubt = fach.ist_kurs ? userHatFachZgriff(request.apiUser, fach.id) : darfFaecherVerwalten(request.apiUser, fach.klasse_id);
      if (!erlaubt) return senden(reply, 403, 'forbidden', fach.ist_kurs ? 'Nur Lehrkräfte, die dem Kurs zugeordnet sind, dürfen Lehrkräfte austragen.' : 'Lehrkräfte austragen darf die Klassenleitung (solange keine eingetragen ist: wer die Klasse angelegt hat) oder der Admin.');
      const lk = lehrkraefteAufloesen(rohListe);
      if (lk.fehler) return senden(reply, 422, 'invalid', lk.fehler);
      if (!lk.liste.length) return senden(reply, 422, 'invalid', 'lehrkraefte: Liste mit 1 bis 30 Benutzer-IDs oder Benutzernamen.');
      const mitKindern = request.body?.mit_unterfaechern === true || alsBool(request.query?.mit_unterfaechern);
      const fachIds = [fach.id, ...(mitKindern ? getDb().prepare('SELECT id FROM faecher WHERE parent_fach_id = ?').all(fach.id).map((k) => k.id) : [])];
      const eingetragen = (fid, uid) => Boolean(getDb().prepare('SELECT 1 FROM fach_zuweisungen WHERE fach_id = ? AND user_id = ?').get(fid, uid));
      const entfernt = lk.liste.filter((u) => fachIds.some((fid) => eingetragen(fid, u.id)));
      const nichtEingetragen = lk.liste.filter((u) => !entfernt.includes(u)).map((u) => u.username);
      if (!speichern(request)) return { gespeichert: false, dry_run: true, wuerde_austragen: entfernt.map((u) => u.username), nicht_eingetragen: nichtEingetragen };
      const del = getDb().prepare('DELETE FROM fach_zuweisungen WHERE fach_id = ? AND user_id = ?');
      getDb().transaction(() => { for (const fid of fachIds) for (const u of lk.liste) del.run(fid, u.id); })();
      request.log.info({ key: request.apiKey.id, fach: fach.id, entfernt: entfernt.map((u) => u.id), unterfaecher: fachIds.length - 1 }, 'api: Lehrkräfte ausgetragen');
      return { gespeichert: true, ausgetragen: entfernt.map((u) => ({ id: u.id, benutzername: u.username })), nicht_eingetragen: nichtEingetragen, lehrkraefte: lehrkraefteListe(fach.id), unterfaecher: unterfaecherMitLehrkraeften(fach.id) };
    };
    route('DELETE', '/faecher/:id/lehrkraefte/:lehrkraft', 'schreiben', async (request, reply) => {
      const roh = /^\d+$/.test(request.params.lehrkraft) ? [parseInt(request.params.lehrkraft, 10)] : [request.params.lehrkraft];
      return entferneLehrkraefte(request, reply, roh);
    });
    route('POST', '/faecher/:id/lehrkraefte/entfernen', 'schreiben', async (request, reply) => entferneLehrkraefte(request, reply, request.body?.lehrkraefte));

    // ---------- Gewichtung Unterrichtsleistung / schriftliche Leistung ----------
    // Wie in der Notenübersicht („⚖ Gewichtung“): eigener Anteil dieses Fachs/Kurses für alle Halbjahre; die Klausur-Gewichtungen
    // werden im gleichen Verhältnis auf den neuen schriftlichen Anteil umgerechnet, Gewichtungen innerhalb der Unterrichtsleistung bleiben.
    route('PUT', '/faecher/:id/gewichtung', 'schreiben', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.body?.halbjahr, schreiben: true });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      const b = request.body || {};
      const anzahlAngaben = ['unterrichtsleistung_prozent', 'schriftlich_prozent', 'standard'].filter((k) => b[k] !== undefined && b[k] !== null).length;
      if (anzahlAngaben !== 1) return senden(reply, 422, 'invalid', 'Genau eine Angabe nötig: unterrichtsleistung_prozent (0-100), schriftlich_prozent (0-100) oder standard: true.');
      let wert = null;
      if (b.standard !== undefined && b.standard !== null) {
        if (b.standard !== true) return senden(reply, 422, 'invalid', 'standard: nur true (Vorgabe des Schuljahres wiederherstellen).');
      } else {
        const roh = b.unterrichtsleistung_prozent ?? b.schriftlich_prozent;
        if (!istZahl(roh) || roh < 0 || roh > 100) return senden(reply, 422, 'invalid', 'Der Anteil muss eine Zahl von 0 bis 100 sein.');
        wert = Math.round((b.unterrichtsleistung_prozent !== undefined ? roh : 100 - roh) * 10) / 10;
      }
      if (b.fuer_alle_faecher !== undefined && typeof b.fuer_alle_faecher !== 'boolean') return senden(reply, 422, 'invalid', 'fuer_alle_faecher: true oder false.');
      if (fach.abgeschlossen) return senden(reply, 409, 'abgeschlossen', 'Das Fach ist abgeschlossen -- die Gewichtung lässt sich nicht mehr ändern.');
      const ziele = [fach];
      if (b.fuer_alle_faecher && !fach.ist_kurs) {
        for (const f of getDb().prepare('SELECT id FROM faecher WHERE klasse_id = ? AND parent_fach_id IS NULL AND id != ? AND ist_kurs = 0').all(fach.klasse_id, fach.id)) {
          const zeile = ladeFachMitUmfeld(f.id);
          if (zeile && !zeile.abgeschlossen && userHatFachZgriff(request.apiUser, zeile.id)) ziele.push(zeile);
        }
      }
      const ergebnis = { gespeichert: true, anteil_unterrichtsleistung_prozent: undefined, anteil_schriftlich_prozent: undefined, eigene_einstellung: wert !== null, faecher: ziele.map((z) => z.id) };
      if (!speichern(request)) return { ...ergebnis, gespeichert: false, dry_run: true, anteil_unterrichtsleistung_prozent: wert ?? undefined };
      for (const ziel of ziele) {
        setzeFachGewichtung(ziel, wert);
        syncFallsAutoAktiv(ziel.id, halbjahr, request.apiUser.id);
      }
      const u = ladeNotenuebersicht(ladeFachMitUmfeld(fach.id), halbjahr);
      request.log.info({ key: request.apiKey.id, fach: fach.id, wert }, 'api: Gewichtung geändert');
      return { ...ergebnis, anteil_unterrichtsleistung_prozent: u.ulPct, anteil_schriftlich_prozent: u.schriftlichPct };
    });

    route('PUT', '/faecher/:id/endnoten', 'schreiben', async (request, reply) => {
      const ctx = fachFuer(request, reply, { halbjahrRoh: request.body?.halbjahr, schreiben: true });
      if (!ctx) return undefined;
      const { fach, halbjahr } = ctx;
      const liste = request.body?.endnoten;
      if (!Array.isArray(liste) || !liste.length || liste.length > MAX_EINTRAEGE) return senden(reply, 400, 'bad_request', `endnoten: Liste mit 1 bis ${MAX_EINTRAEGE} Einträgen.`);
      const bereich = notenBereich(fach.notenschluessel);
      const teilnehmer = new Set(ladeTeilnehmerMitHerkunft(fach).map((x) => x.id));
      const fehler = [];
      const geprueft = [];
      const gesehen = new Set();
      liste.forEach((e, i) => {
        const wo = `endnoten[${i}]`;
        const sid = e?.schueler_id;
        if (!Number.isInteger(sid)) return fehler.push({ stelle: wo, fehler: 'schueler_id fehlt oder ist keine ganze Zahl.' });
        if (gesehen.has(sid)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Person kommt mehrfach vor.' });
        gesehen.add(sid);
        if (!teilnehmer.has(sid)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Die Person nimmt nicht an diesem Fach teil.' });
        if (istSchuelerGesperrtInFach(fach.id, sid, halbjahr)) return fehler.push({ stelle: wo, schueler_id: sid, fehler: 'Die Noten dieser Person sind gesperrt (Notenkonferenz).' });
        const n = e.note;
        const roh = n === null ? '' : (n === 'ntg' ? 'ntg' : (istZahl(n) ? String(n) : undefined));
        if (roh === undefined || parseEndnoteEingabe(roh, bereich) === null) return fehler.push({ stelle: wo, schueler_id: sid, fehler: `note: Zahl von ${bereich[0]} bis ${bereich[1]}, "ntg" oder null.` });
        return geprueft.push({ sid, roh });
      });
      if (fehler.length) return senden(reply, 422, 'invalid', 'Es wurde nichts gespeichert: mindestens ein Eintrag ist ungültig.', fehler);
      if (!speichern(request)) return { gespeichert: false, dry_run: true, halbjahr, anzahl: geprueft.length };
      getDb().transaction(() => {
        for (const g of geprueft) setzeEndnote(fach.id, g.sid, halbjahr, g.roh, bereich, request.apiUser.id);
      })();
      for (const g of geprueft) syncPerson(fach.id, halbjahr, g.sid, request.apiUser.id);
      syncFallsAutoAktiv(fach.id, halbjahr, request.apiUser.id);
      request.log.info({ key: request.apiKey.id, fach: fach.id, anzahl: geprueft.length }, 'api: Endnoten eingetragen');
      return { gespeichert: true, halbjahr, halbjahr_nr: halbjahrNr(halbjahr), anzahl: geprueft.length };
    });

    // ---------- Aufräumen: Löschen, Verschieben, Ändern ----------
    // Es gelten dieselben Rechte wie in der App (Klassenleitung bzw. wer die Klasse angelegt hat, Admin; bei Kursen die einzige Lehrkraft); mit dem
    // TMP-SPA-API-Vollzugriff (T1) zusätzlich in allen SPA-Klassen. Wo Noten anderer Lehrkräfte mitgelöscht würden, schützt die App normalerweise
    // davor: Admin und T1-Schlüssel dürfen das über die API nach ausdrücklicher Bestätigung (`bestaetigt=true`), alle anderen nicht.
    // Jeder Endpunkt kennt `dry_run=true` (zeigt nur, was passieren würde).

    /** Darf dieser Schlüssel auch fremde Noten mitlöschen (nach Bestätigung)? TMP-SPA-API (T1): auch mit SPA-Vollzugriff in SPA-Klassen. */
    const darfFremdeNotenLoeschen = (user, klasseId) => Boolean(user.isAdmin
      || (user.spaVollzugriff && getDb().prepare("SELECT 1 FROM klassen WHERE id = ? AND notenschluessel = 'SPA'").get(klasseId)));

    /** Noten anderer Lehrkräfte im Spiel: null = weiter, sonst die Fehlerantwort (403 ohne Recht, 409 ohne Bestätigung). Im Probelauf nur das 403. */
    const fremdeNotenSperre = (request, klasseId, namen) => {
      if (!namen.length) return null;
      if (!darfFremdeNotenLoeschen(request.apiUser, klasseId)) {
        return { status: 403, code: 'fremde_noten', message: `Dabei würden Noten anderer Lehrkräfte verloren gehen (${namen.join(', ')}) -- das darf nur der Admin.` };
      }
      if (speichern(request) && !alsBool(request.query?.bestaetigt) && request.body?.bestaetigt !== true) {
        return { status: 409, code: 'bestaetigung_noetig', message: `Dabei würden Noten anderer Lehrkräfte verloren gehen (${namen.join(', ')}). Mit bestaetigt=true noch einmal senden, wenn das gewollt ist (vorher dry_run=true zum Prüfen).` };
      }
      return null;
    };

    /** Probelauf mit Rücknahme: führt `fn` aus und macht alles wieder rückgängig. */
    class Probelauf extends Error { constructor(wert) { super('Probelauf'); this.wert = wert; } }
    const probelauf = (fn) => {
      try { getDb().transaction(() => { throw new Probelauf(fn()); })(); } catch (e) { if (e instanceof Probelauf) return e.wert; throw e; }
      return undefined;
    };

    const FACH_ARTEN_LOESCHBAR = (fach) => !fach.spa_komponente;

    route('DELETE', '/faecher/:id', 'schreiben', async (request, reply) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach) return senden(reply, 404, 'not_found', 'Fach nicht gefunden.');
      if (!FACH_ARTEN_LOESCHBAR(fach)) return senden(reply, 409, 'nicht_unterstuetzt', 'Vorgegebene SPA-Komponenten lassen sich nicht löschen -- nur je Halbjahr abschalten.');
      const user = request.apiUser;
      const darf = fach.ist_kurs
        ? (user.isAdmin || istEinzigeLehrkraftImFach(user, fach.id) || darfFremdeNotenLoeschen(user, fach.klasse_id))
        : darfFaecherVerwalten(user, fach.klasse_id);
      if (!darf) {
        return senden(reply, 403, 'forbidden', fach.ist_kurs && userHatFachZgriff(user, fach.id)
          ? 'Diesem Kurs sind weitere Lehrkräfte zugeordnet -- löschen würde auch deren Noten entfernen. Das kann nur der Admin.'
          : 'Kein Recht, dieses Fach zu löschen (Klassenleitung, Ersteller/in der Klasse oder Admin).');
      }
      const fremd = user.isAdmin ? [] : fremdeNotenImFach(user, fach.id);
      const sperre = fremdeNotenSperre(request, fach.klasse_id, fremd);
      if (sperre) return senden(reply, sperre.status, sperre.code, sperre.message, fremd);
      const unterfaecher = getDb().prepare('SELECT COUNT(*) AS c FROM faecher WHERE parent_fach_id = ?').get(fach.id).c;
      const info = { id: fach.id, name: fach.name, art: fachArt(fach), klasse_id: fach.klasse_id, klasse: fach.klasse_name };
      if (!speichern(request)) return { geloescht: false, dry_run: true, fach: info, unterfaecher_betroffen: unterfaecher, fremde_noten: fremd, braucht_bestaetigung: fremd.length > 0 };
      const db = getDb();
      db.transaction(() => {
        db.prepare('DELETE FROM faecher WHERE id = ?').run(fach.id);
        // Eine Kurs-Hülle gehört genau einem Kurs und verschwindet mit ihm
        db.prepare('DELETE FROM klassen WHERE id = ? AND ist_kurs_huelle = 1').run(fach.klasse_id);
      })();
      request.log.info({ key: request.apiKey.id, fach: fach.id }, 'api: Fach gelöscht');
      return { geloescht: true, fach: info, unterfaecher_geloescht: unterfaecher, fremde_noten: fremd };
    });

    // Klausur / Zusatzleistung / Termin löschen: wie in der App jede Lehrkraft mit Zugriff auf Fach und Halbjahr.
    const loescheEintrag = (tabelle, bezeichnung, nachher) => async (request, reply) => {
      const e = getDb().prepare(`SELECT id, fach_id, halbjahr FROM ${tabelle} WHERE id = ?`).get(parseInt(request.params.id, 10));
      if (!e) return senden(reply, 404, 'not_found', `${bezeichnung} nicht gefunden.`);
      if (!userHatFachZgriff(request.apiUser, e.fach_id, e.halbjahr)) return senden(reply, 403, 'forbidden', 'Kein Zugriff auf dieses Fach bzw. Halbjahr.');
      if (!speichern(request)) return { geloescht: false, dry_run: true, id: e.id, fach_id: e.fach_id, halbjahr: e.halbjahr };
      getDb().prepare(`DELETE FROM ${tabelle} WHERE id = ?`).run(e.id);
      nachher?.(e, request);
      syncFallsAutoAktiv(e.fach_id, e.halbjahr, request.apiUser.id);
      request.log.info({ key: request.apiKey.id, tabelle, id: e.id }, `api: ${bezeichnung} gelöscht`);
      return { geloescht: true, id: e.id, fach_id: e.fach_id, halbjahr: e.halbjahr };
    };
    route('DELETE', '/klausuren/:id', 'schreiben', loescheEintrag('klausuren', 'Klausur', (e) => autoVerteileKlausuren(e.fach_id, e.halbjahr)));
    route('DELETE', '/unterrichtsleistungen/:id', 'schreiben', loescheEintrag('unterrichtsleistungen', 'Zusatzleistung'));
    route('DELETE', '/termine/:id', 'schreiben', loescheEintrag('unterricht_termine', 'Termin'));

    // Teilnehmer/in aus einem Fach/Kurs nehmen (die Person bleibt in ihrer Klasse; ihre bisherigen Noten in dem Fach bleiben gespeichert).
    const teilnehmerFach = (request, reply) => {
      const fach = ladeFachMitUmfeld(parseInt(request.params.id, 10));
      if (!fach || fach.parent_fach_id || fach.spa_fach_key) { senden(reply, 404, 'not_found', 'Fach nicht gefunden (Teilnehmer gibt es nur bei normalen Fächern und Kursen).'); return null; }
      if (!userDarfTeilnehmerVerwalten(request.apiUser, fach) && !darfFaecherVerwalten(request.apiUser, fach.klasse_id)) {
        senden(reply, 403, 'forbidden', 'Die Teilnehmer/innen verwaltet nur die Klassenleitung (bei Kursen jede zugeordnete Lehrkraft).'); return null;
      }
      return fach;
    };
    const entferneTeilnehmerListe = (request, reply, fach, ids) => {
      const aktuell = new Set(ladeTeilnehmerMitHerkunft(fach).map((t) => t.id));
      const unbekannt = ids.filter((id) => !aktuell.has(id));
      if (unbekannt.length) return senden(reply, 422, 'invalid', 'Diese Personen nehmen nicht an dem Fach teil.', unbekannt.map((id) => ({ schueler_id: id })));
      if (!speichern(request)) return { entfernt: false, dry_run: true, anzahl: ids.length };
      getDb().transaction(() => { for (const id of ids) entferneTeilnehmer(fach.id, id, request.apiUser.id); })();
      request.log.info({ key: request.apiKey.id, fach: fach.id, anzahl: ids.length }, 'api: Teilnehmer entfernt');
      return { entfernt: true, anzahl: ids.length };
    };
    route('DELETE', '/faecher/:id/teilnehmer/:schueler', 'schreiben', async (request, reply) => {
      const fach = teilnehmerFach(request, reply);
      if (!fach) return undefined;
      return entferneTeilnehmerListe(request, reply, fach, [parseInt(request.params.schueler, 10)]);
    });
    route('POST', '/faecher/:id/teilnehmer/entfernen', 'schreiben', async (request, reply) => {
      const fach = teilnehmerFach(request, reply);
      if (!fach) return undefined;
      const ids = request.body?.schueler_ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_EINTRAEGE || !ids.every(Number.isInteger)) return senden(reply, 400, 'bad_request', `schueler_ids: Liste mit 1 bis ${MAX_EINTRAEGE} ganzen Zahlen erwartet.`);
      return entferneTeilnehmerListe(request, reply, fach, [...new Set(ids)]);
    });

    // ---------- Personen: löschen, versetzen, Abgang ----------
    const ladeSchuelerVerwalten = (request, reply) => {
      const s = getDb().prepare('SELECT s.*, k.name AS klasse_name FROM schueler s JOIN klassen k ON k.id = s.klasse_id WHERE s.id = ?').get(parseInt(request.params.id, 10));
      if (!s) { senden(reply, 404, 'not_found', 'Person nicht gefunden.'); return null; }
      if (!darfFaecherVerwalten(request.apiUser, s.klasse_id)) { senden(reply, 403, 'forbidden', 'Das darf nur die Klassenleitung (bzw. wer die Klasse angelegt hat) oder der Admin.'); return null; }
      return s;
    };
    /** Stand in „Ohne Klasse“ für Antworten: Löschdatum (null, solange noch jemand die Person eingetragen hat) und auf wen gewartet wird. */
    const ablageAntwort = (stand) => ({
      endgueltig_geloescht_am: stand.loeschdatum,
      wartet_auf: stand.blockierungen.map((b) => ({ fach_id: b.fach_id, fach: b.fach, klasse: b.klasse, lehrkraefte: b.offen.map((l) => l.name), nur_admin: b.nurAdmin })),
    });
    const LOESCH_WARNUNG = `Endgültig: Die Person geht mit allen Noten sofort verloren. Schonender ist die ${ABLAGE_FRIST_TAGE}-Tage-Regel (ohne endgueltig=true): Die Person kommt nach „Ohne Klasse“ `
      + `und wird erst ${ABLAGE_FRIST_TAGE} Tage, nachdem alle Lehrkräfte sie aus ihren Fächern entfernt haben, gelöscht.`;
    const schuelerInfo = (s) => ({ id: s.id, nachname: s.nachname, vorname: s.vorname, klasse_id: s.klasse_id, klasse: s.klasse_name });

    // Person aus der Klasse löschen: Standard ist „Ohne Klasse“ -- die Person verschwindet aus Klasse und Fächern, bleibt aber mit ihren Noten 30 Tage in der
    // Sammelklasse (über „Aus Ohne Klasse übernehmen“ zurückholbar) und wird danach endgültig gelöscht (src/ablage-frist.js). Haben andere Lehrkräfte noch
    // Noten der Person, bleibt sie in deren Fächern, und die 30 Tage beginnen erst, wenn alle sie dort entfernt haben (`wartet_auf`). `endgueltig=true` löscht sofort
    // und unwiderruflich (auch aus „Ohne Klasse“ -- dort nur der Admin). Noten anderer Lehrkräfte schützen in beiden Fällen davor, sie so zu verlieren.
    route('DELETE', '/schueler/:id', 'schreiben', async (request, reply) => {
      const s = ladeSchuelerVerwalten(request, reply);
      if (!s) return undefined;
      const inAblage = Boolean(getDb().prepare('SELECT 1 FROM klassen WHERE id = ? AND ist_ablage = 1').get(s.klasse_id));
      const sofort = inAblage || alsBool(request.query?.endgueltig);
      // Endgültiges Löschen muss auch der Admin bestätigen, wenn Noten anderer Lehrkräfte verloren gehen (wie die Warnseite in der App).
      const fremd = request.apiUser.isAdmin && !sofort ? [] : fremdeNotenDerPerson({ ...request.apiUser, isAdmin: false }, s.id);
      const sperre = fremdeNotenSperre(request, s.klasse_id, fremd);
      if (sperre) return senden(reply, sperre.status, sperre.code, sperre.message, fremd);
      const frist = { frist_tage: ABLAGE_FRIST_TAGE };
      if (!sofort) {
        const geplant = { geloescht: true, endgueltig: false, ...frist, schueler: schuelerInfo(s), fremde_noten: fremd, in_ohne_klasse: true };
        if (!speichern(request)) {
          const doppelt = getDb().prepare(`SELECT 1 FROM schueler x JOIN klassen k ON k.id = x.klasse_id WHERE k.ist_ablage = 1 AND k.schuljahr_id = (SELECT schuljahr_id FROM klassen WHERE id = ?) AND x.nachname = ? AND x.vorname = ?`).get(s.klasse_id, s.nachname, s.vorname);
          if (doppelt) return senden(reply, 409, 'name_vergeben', 'In „Ohne Klasse“ gibt es schon eine Person mit diesem Namen -- mit endgueltig=true sofort löschen oder erst eine von beiden umbenennen.');
          return { ...geplant, geloescht: false, dry_run: true, braucht_bestaetigung: fremd.length > 0 };
        }
        const ablage = findeOderLegeAblageKlasseAn(getDb().prepare('SELECT schuljahr_id FROM klassen WHERE id = ?').get(s.klasse_id).schuljahr_id);
        if (holeSchuelerId(ablage.id, s.nachname, s.vorname) !== null) {
          return senden(reply, 409, 'name_vergeben', 'In „Ohne Klasse“ gibt es schon eine Person mit diesem Namen -- mit endgueltig=true sofort löschen oder erst eine von beiden umbenennen.');
        }
        const stand = getDb().transaction(() => {
          getDb().prepare('UPDATE schueler SET klasse_id = ? WHERE id = ?').run(ablage.id, s.id);
          // Die Person verschwindet aus den eigenen Fächern und aus allen, in denen sie keine Noten hat. Wo andere Lehrkräfte Noten von ihr haben,
          // bleibt sie, bis diese sie selbst entfernen. Die Noten bleiben bis zum Ablauf der Frist gespeichert.
          entferneAusMeinenFaechern(request.apiUser.id, [s.id]);
          const mitNoten = new Set((ladeAblageBlockierungen(s.id).get(s.id) || []).filter((b) => b.hatNoten).map((b) => b.fach_id));
          const austragen = getDb().prepare('DELETE FROM fach_teilnehmer WHERE schueler_id = ? AND fach_id = ?');
          for (const t of getDb().prepare('SELECT fach_id FROM fach_teilnehmer WHERE schueler_id = ?').all(s.id)) if (!mitNoten.has(t.fach_id)) austragen.run(s.id, t.fach_id);
          return ablageStand(s.id);
        })();
        request.log.info({ key: request.apiKey.id, schueler: s.id }, 'api: Person aus der Klasse gelöscht (Ohne Klasse, 30 Tage)');
        return { ...geplant, ...ablageAntwort(stand) };
      }
      if (!speichern(request)) return { geloescht: false, endgueltig: true, dry_run: true, warnung: LOESCH_WARNUNG, schueler: schuelerInfo(s), fremde_noten: fremd, braucht_bestaetigung: fremd.length > 0 };
      getDb().prepare('DELETE FROM schueler WHERE id = ?').run(s.id);
      request.log.info({ key: request.apiKey.id, schueler: s.id }, 'api: Person endgültig gelöscht');
      return { geloescht: true, endgueltig: true, warnung: LOESCH_WARNUNG, schueler: schuelerInfo(s), fremde_noten: fremd };
    });

    const VERSETZEN_FEHLER = {
      abgang: [409, 'Personen mit Abgang können nicht versetzt werden -- bitte zuerst reaktivieren (POST /schueler/{id}/reaktivieren).'],
      'ziel-unbekannt': [404, 'Zielklasse nicht gefunden.'],
      'gleiche-klasse': [409, 'Die Person ist bereits in dieser Klasse.'],
      notenschluessel: [409, 'Die Zielklasse hat einen anderen Notenschlüssel (bei SPA: anderen Bildungsgang).'],
      'name-vergeben': [409, 'In der Zielklasse gibt es bereits eine Person mit diesem Namen.'],
    };
    // Person in eine andere Klasse versetzen: alle Noten bleiben erhalten. ziel_klasse_id: Klassen-ID oder "ohne-klasse" (Sammelklasse).
    route('POST', '/schueler/:id/versetzen', 'schreiben', async (request, reply) => {
      const s = ladeSchuelerVerwalten(request, reply);
      if (!s) return undefined;
      const roh = request.body?.ziel_klasse_id;
      const ziel = roh === 'ohne-klasse' ? roh : (Number.isInteger(roh) ? roh : parseInt(roh, 10));
      if (ziel !== 'ohne-klasse' && !Number.isInteger(ziel)) return senden(reply, 422, 'invalid', 'ziel_klasse_id: Klassen-ID oder "ohne-klasse" erwartet.');
      if (ziel !== 'ohne-klasse') {
        const z = getDb().prepare('SELECT id, ist_ablage FROM klassen WHERE id = ? AND ist_kurs_huelle = 0').get(ziel);
        if (z && !z.ist_ablage && !darfFaecherVerwalten(request.apiUser, z.id)) return senden(reply, 403, 'forbidden', 'In diese Klasse darfst du niemanden versetzen -- das darf nur, wer auch die Zielklasse verwaltet.');
      }
      const r = speichern(request) ? versetzeSchueler(s.id, ziel) : probelauf(() => versetzeSchueler(s.id, ziel));
      if (!r.ok) {
        const [status, text] = VERSETZEN_FEHLER[r.fehler] || [409, 'Versetzen nicht möglich.'];
        return senden(reply, status, r.fehler.replace(/-/g, '_'), text);
      }
      const k = getDb().prepare('SELECT id, name FROM klassen WHERE id = ?').get(r.zielKlasseId);
      if (speichern(request)) request.log.info({ key: request.apiKey.id, schueler: s.id, ziel: r.zielKlasseId }, 'api: Person versetzt');
      const stand = speichern(request) ? ablageStand(s.id) : null; // nur, wenn die Person jetzt in „Ohne Klasse“ steht
      return { versetzt: speichern(request), ...(stand ? ablageAntwort(stand) : {}), ...(speichern(request) ? {} : { dry_run: true }), schueler: { ...schuelerInfo(s), klasse_id: k?.id ?? r.zielKlasseId, klasse: k?.name, vorher: { klasse_id: s.klasse_id, klasse: s.klasse_name } } };
    });

    route('POST', '/schueler/:id/abgang', 'schreiben', async (request, reply) => {
      const s = ladeSchuelerVerwalten(request, reply);
      if (!s) return undefined;
      if (speichern(request)) getDb().prepare("UPDATE schueler SET status = 'abgang', abgang_am = datetime('now') WHERE id = ?").run(s.id);
      return { abgang: speichern(request), ...(speichern(request) ? {} : { dry_run: true }), schueler: schuelerInfo(s) };
    });
    route('POST', '/schueler/:id/reaktivieren', 'schreiben', async (request, reply) => {
      const s = ladeSchuelerVerwalten(request, reply);
      if (!s) return undefined;
      if (speichern(request)) getDb().prepare("UPDATE schueler SET status = 'aktiv', abgang_am = NULL WHERE id = ?").run(s.id);
      return { reaktiviert: speichern(request), ...(speichern(request) ? {} : { dry_run: true }), schueler: schuelerInfo(s) };
    });

    // ---------- Klassen: Notenschlüssel, zusammenlegen ----------
    route('PUT', '/klassen/:id/notenschluessel', 'schreiben', async (request, reply) => {
      const klasse = getDb().prepare('SELECT * FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse || klasse.ist_kurs_huelle) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      const user = request.apiUser;
      if (!userDarfKlasseVerwalten(user, klasse.id)) return senden(reply, 403, 'forbidden', 'Nur die Klassenleitung (bzw. wer die Klasse angelegt hat, solange es keine gibt) oder der Admin darf den Notenschlüssel ändern.');
      const ns = String(request.body?.notenschluessel ?? '');
      if (!['IHK', 'BG', 'SPA'].includes(ns)) return senden(reply, 422, 'invalid', 'notenschluessel: IHK, BG oder SPA erwartet.');
      if (klasse.ist_ablage) return senden(reply, 409, 'nicht_unterstuetzt', 'Die Sammelklasse „Ohne Klasse“ hat keinen eigenen Notenschlüssel.');
      if (ns === klasse.notenschluessel) return { gespeichert: false, klasse: { id: klasse.id, name: klasse.name, notenschluessel: ns }, hinweis: `Der Notenschlüssel ist bereits ${ns}.` };
      if ((ns === 'SPA' || klasse.notenschluessel === 'SPA') && !user.isAdmin) return senden(reply, 403, 'forbidden', 'Von und auf SPA wechseln kann nur der Admin.');
      const spaBildungsgang = String(request.body?.spa_bildungsgang || klasse.spa_bildungsgang || '');
      if (ns === 'SPA' && !BILDUNGSGAENGE.some((b) => b.schluessel === spaBildungsgang)) {
        return senden(reply, 422, 'invalid', `spa_bildungsgang: für SPA erforderlich (${BILDUNGSGAENGE.map((b) => b.schluessel).join(', ')}).`);
      }
      const pruefung = pruefeNotenschluesselWechsel(klasse.id, ns);
      if (!pruefung.ok && !(user.isAdmin && alsBool(request.body?.trotzdem ?? request.query?.trotzdem))) {
        return senden(reply, 409, 'kurs_konflikt', `Der Wechsel betrifft klassenübergreifende Kurse (${pruefung.konflikte.join('; ')})${user.isAdmin ? '. Mit trotzdem=true trotzdem ändern.' : ' und ist nur durch den Admin möglich.'}`, pruefung.konflikte);
      }
      if (!speichern(request)) return { gespeichert: false, dry_run: true, klasse: { id: klasse.id, name: klasse.name, notenschluessel: klasse.notenschluessel, neu: ns }, kurs_konflikte: pruefung.ok ? [] : pruefung.konflikte };
      const { protokoll, angelegteSpaFaecher } = fuehreSchluesselWechselAus({ klasse, ns, csv: '', userId: user.id, spaBildungsgang });
      request.log.info({ key: request.apiKey.id, klasse: klasse.id, von: klasse.notenschluessel, auf: ns }, 'api: Notenschlüssel der Klasse geändert');
      return {
        gespeichert: true, klasse: { id: klasse.id, name: klasse.name, notenschluessel: ns, vorher: klasse.notenschluessel },
        neu_berechnet: 'Klausur- und Zusatzleistungsnoten wurden aus den Punkten neu berechnet',
        endnoten_zu_pruefen: protokoll.endnoten, konferenznoten_zu_pruefen: protokoll.konferenznoten, angelegte_spa_faecher: angelegteSpaFaecher,
        hinweis: 'Direkt eingetragene Endnoten und Konferenznoten bleiben unverändert und sollten geprüft werden; die anderen Lehrkräfte sehen einen Hinweis.',
      };
    });

    // SPA-Bildungsgang wechseln (regulär <-> PiA): nur Admin, siehe src/spa-bildungsgang.js
    route('PUT', '/klassen/:id/spa-bildungsgang', 'schreiben', async (request, reply) => {
      const klasse = getDb().prepare('SELECT * FROM klassen WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!klasse || klasse.ist_kurs_huelle) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      if (!request.apiUser.isAdmin) return senden(reply, 403, 'forbidden', 'Den Bildungsgang einer SPA-Klasse ändert nur der Admin.');
      const r = wechsleSpaBildungsgang({ klasse, bildungsgang: String(request.body?.spa_bildungsgang ?? ''), userId: request.apiUser.id, nurPruefen: !speichern(request) });
      if (!r.ok) return senden(reply, r.status, r.status === 422 ? 'invalid' : 'nicht_moeglich', r.fehler);
      if (speichern(request)) request.log.info({ key: request.apiKey.id, klasse: klasse.id, neu: r.neu }, 'api: SPA-Bildungsgang gewechselt');
      return { gespeichert: speichern(request), ...(speichern(request) ? {} : { dry_run: true }), klasse: { id: klasse.id, name: klasse.name, spa_bildungsgang: r.neu, vorher: r.vorher }, zurueckgesetzt: r.zurueckgesetzt, angelegt: r.angelegt, entfernt: r.entfernt };
    });

    // Klasse (diese) in eine andere Klasse desselben Schuljahres/Notenschlüssels eingliedern; alle Noten bleiben erhalten.
    route('POST', '/klassen/:id/zusammenlegen', 'schreiben', async (request, reply) => {
      const quelleId = parseInt(request.params.id, 10);
      const quelle = getDb().prepare('SELECT id, name, ist_kurs_huelle, ist_ablage FROM klassen WHERE id = ?').get(quelleId);
      if (!quelle || quelle.ist_kurs_huelle || quelle.ist_ablage) return senden(reply, 404, 'not_found', 'Klasse nicht gefunden.');
      const zielId = request.body?.ziel_id;
      if (!Number.isInteger(zielId)) return senden(reply, 422, 'invalid', 'ziel_id: Klassen-ID der Zielklasse erwartet.');
      if (!darfFaecherVerwalten(request.apiUser, quelleId) || !darfFaecherVerwalten(request.apiUser, zielId)) {
        return senden(reply, 403, 'forbidden', 'Zusammenlegen darf nur, wer beide Klassen verwaltet (Klassenleitung, Ersteller/in, Admin).');
      }
      const r = legeKlassenZusammen(quelleId, zielId, { userId: request.apiUser.id, nurVorschau: !speichern(request) });
      if (!r.ok) return senden(reply, 409, 'nicht_zusammenlegbar', r.fehler);
      if (speichern(request)) request.log.info({ key: request.apiKey.id, quelle: quelleId, ziel: zielId }, 'api: Klassen zusammengelegt');
      return { zusammengelegt: speichern(request), ...(speichern(request) ? {} : { dry_run: true }), bericht: r.bericht };
    });

    // ---------- Fächer: Unterfach anlegen, verschieben ----------
    route('POST', '/faecher/:id/unterfaecher', 'schreiben', async (request, reply) => {
      const fach = getDb().prepare('SELECT * FROM faecher WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!fach) return senden(reply, 404, 'not_found', 'Fach nicht gefunden.');
      if (!darfFaecherVerwalten(request.apiUser, fach.klasse_id)) return senden(reply, 403, 'forbidden', 'Nur die Klassenleitung (bzw. wer die Klasse angelegt hat) oder der Admin kann Unterfächer anlegen.');
      const nummern = Array.isArray(request.body?.halbjahre) ? request.body.halbjahre.filter(Number.isInteger) : null;
      const r = speichern(request) ? legeUnterfachAn(fach, request.body?.name, nummern) : probelauf(() => legeUnterfachAn(fach, request.body?.name, nummern));
      if (!r.ok) return senden(reply, 422, 'invalid', r.fehler);
      const u = speichern(request) ? getDb().prepare('SELECT id, name, kurzname FROM faecher WHERE parent_fach_id = ? ORDER BY id DESC').get(fach.id) : null;
      return { gespeichert: speichern(request), ...(speichern(request) ? { unterfach: { id: u?.id, name: u?.kurzname || u?.name, uebergeordnet: { id: fach.id, name: fach.name } } } : { dry_run: true }) };
    });

    route('POST', '/faecher/:id/verschieben', 'schreiben', async (request, reply) => {
      const fach = getDb().prepare('SELECT id, klasse_id FROM faecher WHERE id = ?').get(parseInt(request.params.id, 10));
      if (!fach) return senden(reply, 404, 'not_found', 'Fach nicht gefunden.');
      const zielId = request.body?.ziel_klasse_id;
      if (!Number.isInteger(zielId)) return senden(reply, 422, 'invalid', 'ziel_klasse_id: Klassen-ID der Zielklasse erwartet.');
      if (!darfFaecherVerwalten(request.apiUser, fach.klasse_id) || !darfFaecherVerwalten(request.apiUser, zielId)) {
        return senden(reply, 403, 'forbidden', 'Verschieben darf nur, wer Quell- und Zielklasse verwaltet (Klassenleitung, Ersteller/in, Admin).');
      }
      const r = speichern(request) ? verschiebeFach(fach.id, zielId) : pruefeFachVerschieben(fach.id, zielId);
      if (!r.ok) return senden(reply, r.status, r.code, r.fehler);
      if (speichern(request)) request.log.info({ key: request.apiKey.id, fach: fach.id, ziel: zielId }, 'api: Fach verschoben');
      return { verschoben: speichern(request), ...(speichern(request) ? {} : { dry_run: true }), fach: { id: r.fach.id, name: r.fach.name, klasse_id: r.ziel.id, klasse: r.ziel.name, vorher: { klasse_id: r.quelle.id, klasse: r.quelle.name } }, unterfaecher_mitverschoben: r.unterfaecher };
    });

    api.setNotFoundHandler((request, reply) => senden(reply, 404, 'not_found', 'Unbekannter Endpunkt. Beschreibung: /api/v1/docs'));
  });
}
