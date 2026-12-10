/**
 * Hinweis „Klausur muss genehmigt werden“ (Fachseite, Reiter „Schriftliche Leistung“): Liegt bei einer Klausur mindestens ein Drittel der Personen mit
 * eingetragenen Punkten unter der Note 4 – IHK/SPA: Note 5 oder 6 (auf ganze Noten gerundet, ab 4,5), BG: weniger als 4 Notenpunkte (0 bis 3) –,
 * erscheint über der Tabelle ein Hinweis. Gerechnet wird im Browser aus den Notenzellen der Tabelle (.k-note) und aktualisiert sich beim Eintragen.
 * Es ist ein Hinweis, keine Sperre.
 */
(function () {
  'use strict';

  /** Note aus dem Zellentext lesen: „4,5“ bzw. „5 ▲ 1,0“ → Zahl; „–“ → null. */
  function liesNote(text) {
    var m = /^\s*(\d+(?:[.,]\d+)?)/.exec(String(text || ''));
    return m ? parseFloat(m[1].replace(',', '.')) : null;
  }

  /**
   * @param {number[]} noten Noten der Personen mit Punkten
   * @param {'IHK'|'BG'} typ
   * @returns {{ n: number, schlecht: number, anteil: number, genehmigung: boolean }} genehmigung: mindestens ein Drittel schlechter als 4
   */
  function pruefe(noten, typ) {
    var gueltig = noten.filter(function (x) { return typeof x === 'number' && isFinite(x); });
    var schlecht = gueltig.filter(function (x) { return typ === 'BG' ? Math.round(x) <= 3 : Math.round(x) >= 5; }).length;
    var n = gueltig.length;
    return { n: n, schlecht: schlecht, anteil: n ? schlecht / n : 0, genehmigung: n > 0 && schlecht * 3 >= n };
  }

  var api = { pruefe: pruefe, liesNote: liesNote };
  if (typeof window !== 'undefined') window.klausurGenehmigung = api;
  if (typeof document === 'undefined' || !document.querySelectorAll) return;

  function zeichne(box) {
    var typ = box.dataset.ns === 'BG' ? 'BG' : 'IHK';
    var zellen = document.querySelectorAll('td.k-note[data-kid="' + box.dataset.klausur + '"]');
    var noten = [];
    Array.prototype.forEach.call(zellen, function (z) { var x = liesNote(z.textContent); if (x !== null) noten.push(x); });
    var e = pruefe(noten, typ);
    box.hidden = !e.genehmigung;
    if (!e.genehmigung) { box.textContent = ''; return; }
    var prozent = Math.round(e.anteil * 100);
    var kriterium = typ === 'BG' ? 'weniger als 4 Notenpunkte (0 bis 3)' : 'eine Note schlechter als 4 (5 oder 6)';
    box.textContent = '';
    var titel = document.createElement('strong');
    titel.textContent = '⚠ Die Klausur muss genehmigt werden.';
    box.appendChild(titel);
    box.appendChild(document.createTextNode(' ' + e.schlecht + ' von ' + e.n + ' Personen (' + prozent + ' %) mit eingetragenen Punkten haben ' + kriterium
      + ' – bei einem Drittel oder mehr ist eine Genehmigung nötig.'));
  }

  function start() {
    var boxen = document.querySelectorAll('[data-genehmigung]');
    if (!boxen.length) return;
    var timer = null;
    function alle() { Array.prototype.forEach.call(boxen, zeichne); }
    function spaeter() { clearTimeout(timer); timer = setTimeout(alle, 150); }
    if (window.MutationObserver) {
      var beobachter = new MutationObserver(spaeter);
      Array.prototype.forEach.call(document.querySelectorAll('td.k-note'), function (z) {
        beobachter.observe(z, { childList: true, characterData: true, subtree: true });
      });
    }
    window.addEventListener('pageshow', function (ev) { if (ev.persisted) alle(); });
    alle();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
