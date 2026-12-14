/**
 * Admin: API-Zugänge (/admin/api). Schalter für die ganze API (Vorgabe: an), Liste aller Schlüssel mit Besitzer/in,
 * einzelne Schlüssel deaktivieren (wieder aktivierbar) oder endgültig löschen.
 */

import { requireAdmin } from '../auth.js';
import { apiAktiv, setzeApiAktiv, ladeAlleSchluessel, sperreSchluessel, loescheSchluessel, setzeSpaVollzugriff, spaVollzugriffAktiv, TMP_SPA_API_MAX_TAGE } from '../api-keys.js';
import { formatZeitLokal } from '../format.js';

export default async function adminApiRoutes(fastify) {
  fastify.addHook('preHandler', requireAdmin);

  fastify.get('/api', async (request, reply) => reply.viewEjs('admin/api.ejs', {
    user: request.user, apiAktiv: apiAktiv(), schluessel: ladeAlleSchluessel().map((k) => ({ ...k, spaVollzugriff: spaVollzugriffAktiv(k) })), formatZeit: formatZeitLokal, spaMaxTage: TMP_SPA_API_MAX_TAGE,
  }));

  fastify.post('/api/schalter', async (request, reply) => {
    const an = request.body?.aktiv === '1';
    setzeApiAktiv(an);
    request.flash?.('success', an ? 'API eingeschaltet.' : 'API abgeschaltet -- alle Anfragen an /api/v1 werden abgelehnt (503), neue Schlüssel lassen sich nicht anlegen.');
    return reply.redirect('/admin/api');
  });

  fastify.post('/api/:id/deaktivieren', async (request, reply) => {
    if (sperreSchluessel(Number(request.params.id), true)) request.flash?.('success', 'Schlüssel deaktiviert -- er funktioniert nicht mehr, bis du ihn wieder aktivierst.');
    return reply.redirect('/admin/api');
  });

  fastify.post('/api/:id/aktivieren', async (request, reply) => {
    if (sperreSchluessel(Number(request.params.id), false)) request.flash?.('success', 'Schlüssel wieder aktiviert.');
    return reply.redirect('/admin/api');
  });

  // TMP-SPA-API (T1): vorübergehender SPA-Vollzugriff für einen Schlüssel (befristet), siehe docs/ABTEILUNGSLEITUNG.md
  fastify.post('/api/:id/spa-vollzugriff', async (request, reply) => {
    const an = request.body?.aktiv === '1';
    const r = setzeSpaVollzugriff(Number(request.params.id), an, request.body?.tage);
    if (!r.ok) request.flash?.('error', r.fehler || 'Schlüssel nicht gefunden.');
    else {
      request.log.warn({ key: Number(request.params.id), admin: request.user.id, an, bis: r.bis }, 'TMP-SPA-API: SPA-Vollzugriff geändert');
      request.flash?.('success', an ? `SPA-Vollzugriff bis ${formatZeitLokal(r.bis)} eingeschaltet.` : 'SPA-Vollzugriff ausgeschaltet.');
    }
    return reply.redirect('/admin/api');
  });

  fastify.post('/api/:id/loeschen', async (request, reply) => {
    if (loescheSchluessel(Number(request.params.id))) request.flash?.('success', 'Schlüssel gelöscht.');
    return reply.redirect('/admin/api');
  });
}
