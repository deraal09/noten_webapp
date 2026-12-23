/**
 * Startseite nach dem Anmelden — Kachel-Navigation zu den vier
 * meistgenutzten Bereichen (Klassen-Verwaltung, Sitzpläne, Noteneingabe,
 * Klassenleitung), dazu „Weitermachen“ mit den zuletzt geöffneten Fächern dieser Anmeldung (src/zuletzt-benutzt.js).
 */

import { requireAuth } from '../auth.js';
import { ladeZuletztBenutzt } from '../zuletzt-benutzt.js';
import { PROFILE } from '../funktionen.js';
import { ersteSchritte } from '../erste-schritte.js';
import { ablagePersonenVon, ablageNurAdmin, ladeAblageBlockierungen } from '../ablage-frist.js';
import { offeneAnfragenFuer, eigeneAnfragen } from '../fach-anfragen.js';

export default async function startRoutes(fastify) {
  fastify.addHook('preHandler', requireAuth);

  fastify.get('/', async (request, reply) => {
    const ablage = ladeAblageBlockierungen();
    return reply.viewEjs('start.ejs', {
      // „Ohne Klasse“: Personen, die noch in meinen Fächern stehen (ich soll sie entfernen); Admin: Noten in Fächern ohne Lehrkraft
      ablageMeine: ablagePersonenVon(request.user.id, ablage), ablageNurAdmin: request.user.isAdmin ? ablageNurAdmin(ablage) : 0,
      user: request.user, zuletzt: ladeZuletztBenutzt(request), PROFILE, ersteSchritte: ersteSchritte(request.user),
      // Benachrichtigungen: Anfragen, über die ich entscheiden darf, und meine eigenen (wartend/beantwortet)
      anfragenZuEntscheiden: request.user.isAdmin ? [] : offeneAnfragenFuer(request.user.id), eigeneAnfragen: eigeneAnfragen(request.user.id),
    });
  });
}
