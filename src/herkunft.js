/**
 * Herkunft von Anfragen: Eingaben nimmt die App nur von ihren eigenen Seiten an, und nur bekannte Seiten dürfen sie einbetten.
 *
 * Das Sitzungs-Cookie (SameSite=Lax) hält fremde Seiten bereits ab, nicht aber andere Rechnernamen derselben Domain. Maßgeblich ist
 * Sec-Fetch-Site: Das setzt der Browser selbst, und es hängt nicht davon ab, welchen Host ein vorgeschalteter Server weitergibt. Nur ältere
 * Browser ohne diese Angabe werden über Origin geprüft. Fehlt beides (Skripte, Server), gibt es auch kein fremdes Browserfenster.
 */

const LESEND = new Set(['GET', 'HEAD', 'OPTIONS']);

const hostVon = (adresse) => {
  try { return new URL(adresse).host.toLowerCase(); } catch { return null; }
};

/** true, wenn eine ändernde Anfrage von einer fremden Seite ausgelöst wurde. */
export function istFremdeEingabe({ method, url, headers }, publicUrl = null) {
  if (LESEND.has(method)) return false;
  if (url.startsWith('/api/')) return false; // meldet sich je Anfrage mit einem Schlüssel an, nie über das Cookie
  const site = headers['sec-fetch-site'];
  if (site) return site !== 'same-origin' && site !== 'none';
  if (headers.origin === undefined) return false;
  const weitergeleitet = String(headers['x-forwarded-host'] || '').split(',').map((h) => h.trim());
  const eigene = [headers.host, ...weitergeleitet, hostVon(publicUrl)].filter(Boolean).map((h) => h.toLowerCase());
  return !eigene.includes(hostVon(headers.origin)); // „null“ (z. B. abgeschotteter Rahmen) gilt als fremd
}

/** Content-Security-Policy: Einbetten dürfen nur die App selbst und, falls eingerichtet, der Lehrerkalender. */
export function einbettungsRegel(kalenderUrl) {
  return ["frame-ancestors 'self'", kalenderUrl].filter(Boolean).join(' ');
}
