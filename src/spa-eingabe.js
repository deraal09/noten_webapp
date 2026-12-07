/**
 * Speichert ein einzelnes Feld der SPA-Eingabemaske (Direkte Endnoteneingabe eines SPA-Fachs): Direktpunkte, Prüfungspunkte, „n/a“
 * oder die Punkte einer Komponente. Gemeinsam für die Eingabe per Feld (POST /fach/:id/spa/eingabe) und den Import aus Excel/CSV.
 */

/** Punktwert 0–15 lesen: null = leer, undefined = ungültig. */
export function parseSpaPunkte(roh) {
  if (roh === '' || roh === null || roh === undefined) return null;
  const n = Number(roh);
  return Number.isFinite(n) && n >= 0 && n <= 15 ? n : undefined;
}

/**
 * @param {object} p { db, fach, schema, schuelerId, halbjahr (Zahl), feld, roh }
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function speichereSpaFeld({ db, fach, schema, schuelerId, halbjahr, feld, roh }) {
  const sicherstellenZeile = () => db.prepare(`
    INSERT INTO spa_eingaben (fach_id, schueler_id, halbjahr) VALUES (?, ?, ?)
    ON CONFLICT(fach_id, schueler_id, halbjahr) DO NOTHING
  `).run(fach.id, schuelerId, halbjahr);

  if (feld === 'direktwert' || feld === 'pruefungswert') {
    const wert = parseSpaPunkte(roh);
    if (wert === undefined) return { ok: false, error: 'Punktwert außerhalb 0–15.' };
    sicherstellenZeile();
    db.prepare(`UPDATE spa_eingaben SET ${feld} = ? WHERE fach_id = ? AND schueler_id = ? AND halbjahr = ?`)
      .run(wert, fach.id, schuelerId, halbjahr);
  } else if (feld === 'ist_na') {
    sicherstellenZeile();
    db.prepare('UPDATE spa_eingaben SET ist_na = ? WHERE fach_id = ? AND schueler_id = ? AND halbjahr = ?')
      .run(roh === '1' ? 1 : 0, fach.id, schuelerId, halbjahr);
  } else if (typeof feld === 'string' && feld.startsWith('komponente:')) {
    const schluessel = feld.slice('komponente:'.length);
    const schemaHj = schema.find((s) => s.halbjahr === halbjahr);
    if (!schemaHj?.komponenten.some((k) => k.schluessel === schluessel)) return { ok: false, error: 'unbekannte Komponente' };
    const wert = parseSpaPunkte(roh);
    if (wert === undefined) return { ok: false, error: 'Punktwert außerhalb 0–15.' };
    if (wert === null) {
      db.prepare(`
        DELETE FROM spa_komponenten_noten
        WHERE fach_id = ? AND schueler_id = ? AND halbjahr = ? AND komponente_schluessel = ?
      `).run(fach.id, schuelerId, halbjahr, schluessel);
    } else {
      db.prepare(`
        INSERT INTO spa_komponenten_noten (fach_id, schueler_id, halbjahr, komponente_schluessel, punkte)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(fach_id, schueler_id, halbjahr, komponente_schluessel) DO UPDATE SET punkte = excluded.punkte
      `).run(fach.id, schuelerId, halbjahr, schluessel, wert);
    }
  } else {
    return { ok: false, error: 'unbekanntes Feld' };
  }
  return { ok: true };
}
