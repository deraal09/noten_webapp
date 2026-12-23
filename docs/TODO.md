# ToDo

Zurückgestellte Aufgaben. Nichts davon ist begonnen; jede wird erst nach ausdrücklicher Freigabe umgesetzt. Erledigtes hier streichen und
in `CHANGELOG.md` eintragen.

| Nr. | Aufgabe | Aufwand | Wartet auf |
|---|---|---|---|
| 1 | [Noten automatisch an die Klassenleitung übertragen](#1--noten-automatisch-an-die-klassenleitung-übertragen) | klein | Entscheidung im Kollegium |
| 2 | [Suche findet Personen](#2--suche-findet-personen) | mittel | Freigabe |
| 3 | [Klassenleitung beginnt mit Aufgaben](#3--klassenleitung-beginnt-mit-aufgaben) | mittel | Freigabe |
| 4 | [Ein Bereich „Klassen“](#4--ein-bereich-klassen) | groß | Freigabe, nicht kurz vor Zeugniskonferenzen |
| 5 | [Umstieg auf Fastify 5](#5--umstieg-auf-fastify-5) | mittel | Freigabe |

## 1 · Noten automatisch an die Klassenleitung übertragen

Heute schaltet jede Lehrkraft die automatische Übertragung je Fach selbst ein. Vorschlag: Bei neuen Zuordnungen ist sie an und lässt sich
abschalten; bei bestehenden wird einmal gefragt, nichts wird still umgestellt. Am Fach steht, welchen Stand die Klassenleitung sieht.

- Vorher klären: Will das Kollegium, dass laufende Stände ohne eigenen Schritt weitergegeben werden?
- Wo: `src/noten-sync.js`, Anlegen der Zuordnung (der Standardwert im Schema wirkt nur bei neuen Datenbanken).

## 2 · Suche findet Personen

Strg+K findet Seiten und Hilfe, aber keine Schüler/innen, Fächer oder Klassen. Vorschlag: Treffer wie „Nachname, Vorname · 11A“ mit den Zielen
Unterricht, Notenbesprechung und (für die Klassenleitung) Zeugnis, dazu eigene Fächer und Klassen.

- Nur Personen aus eigenen Fächern und Klassen anzeigen. Den Suchbegriff per POST senden, damit er in keiner Logdatei steht.
- Wo: `src/suche.js`, `src/routes/funktionen.js`.

## 3 · Klassenleitung beginnt mit Aufgaben

Statt Kennzahlen oben eine kurze Liste, was zu tun ist; jeder Eintrag führt direkt hin: Fächer ohne Noten, nicht aktuelle Fächer, Personen ohne
Fehlzeiten, offene Bitten um Aufhebung der Notensperre. Ist nichts offen: „Alles erledigt ✓“. Der Reiter „Übersicht“ heißt dann „Aufgaben“.

- Wo: `views/klassenlehrer/dashboard.ejs`, `views/klassenlehrer/klasse_detail.ejs`, Daten größtenteils aus `src/noten-sync.js`.

## 4 · Ein Bereich „Klassen“

Klassen-Verwaltung und Klassenleitung zeigen dieselbe Klasse an zwei Stellen. Vorschlag: ein Menüpunkt „Klassen“, je Klasse eine Seite mit den
Reitern Schüler/innen · Fächer · Noten · Fehlzeiten · Zeugnisse · Einstellungen; je nach Recht sind weniger sichtbar. Das Halbjahr wird ein
Auswahlfeld.

- Größter Umbau der Liste, am besten nach Nr. 3. Alte Adressen weiterleiten.
- Wo: `views/partials/layout.ejs`, `views/teacher/klasse_detail.ejs`, `views/klassenlehrer/klasse_detail.ejs`.

## 5 · Umstieg auf Fastify 5

Fastify 4 → 5 zusammen mit den passenden Versionen von `@fastify/static`, `@fastify/session`, `@fastify/cookie` und `@fastify/formbody`.

- Als eigener Versuch auf einem Branch, nicht direkt auf `main`.
- Fertig, wenn: alle Tests grün sind, `npm audit --omit=dev` zu diesen Paketen nichts mehr meldet und Anmeldung, Datei-Upload, Export und
  Sicherung auf dem Server kurz ausprobiert wurden.
