# Architektur

React, TypeScript, Vite, Tailwind CSS, Dexie (IndexedDB) und tesseract.js. Es gibt keinen Server.

| Ordner | Inhalt |
|---|---|
| `src/domain` | Datenmodell und Seitenreihenfolge |
| `src/db` | Datenbank, Berechtigungen, Protokoll, Rückgängig |
| `src/capture` | Vom Foto zur Buchseite |
| `src/reader` | Lesemodus |
| `src/sync` | Sicherung, Wiederherstellung, Abgleich |
| `src/io` | PDF, Excel, CSV, JSON |
| `src/stats` | Auswertung und Diagramme |
| `src/ui` | Oberfläche |

## Vom Foto zur Seite

1. Das Foto wird sofort in `captures` gespeichert und erst nach erfolgreicher Verarbeitung entfernt.
2. Schärfe messen (`straighten.ts`): Kantenbreite im Verhältnis zum Zeilenabstand. Zu unscharfe Fotos werden abgewiesen, ausser der Benutzer übernimmt sie ausdrücklich.
3. Umgebung des Papiers und grosse Bilder ausblenden (`paper.ts`), Seite zuschneiden, Doppelseite trennen, Rauschen und Licht ausgleichen (`pixels.ts`), gerade richten, Wölbung glätten und auf einheitlichen Zeilenabstand bringen (`straighten.ts`, `photo.ts`).
4. Abbildungen suchen (`findIllustrations`). Nur eindeutige Merkmale zählen, nicht gelesener Text gilt nie als Bild.
5. Zweimal lesen und je Zeile die sicherere Lesung behalten, unsichere und übersehene Stellen einzeln nachlesen (`ocr.ts`, `passes.ts`).
6. Seitentitel, Seitenzahl, Haupttext und Fussnoten trennen (`structure.ts`, `pageNumber.ts`). Bereits bekannte Seitentitel des Buches helfen dabei.
7. Strichstärke und Neigung jedes Wortes messen, Aufzählungspunkte suchen (`lettering.ts`). Hervorhebungen werden als Bereiche im Block gespeichert (`styles.ts`).
8. Zeilen zu Absätzen, Aufzählungen, Zwischentiteln und Bildlegenden verbinden (`reflow.ts`). Dabei entsteht zu jedem Block ein `layout` mit Stufe, Abstand, Einzug, Ausrichtung und Kasten. Alle Masse sind relativ zu Zeile und Schriftgrösse. Lesemodus und PDF setzen sie um, Blöcke ohne `layout` aus älteren Versionen behalten die bisherige Darstellung.
9. Eindeutige Lücken in der Aufnahmeserie ergänzen (`ordering.ts`). Unsichere Seiten erhalten `reviewed: false`.
10. Das Foto der Buchseite wird nur für unsichere Seiten aufbewahrt und nach der Bestätigung gelöscht (`releaseScans` in `library.ts`). Seiten aus Versionen vor 1.3 behalten ihres, bis der Benutzer sie nochmals liest oder die Fotos löscht.

Römische Zahlen haben einen negativen Sortierwert und stehen darum vor Seite 1.

## Daten

Jeder Datensatz hat eine UUID, eine `version` und die Liste seiner früheren Versionen (`ancestors`). Geschrieben wird nur über `src/db/repo.ts`. Dort liegen Rollenprüfung, Validierung und Protokoll in derselben Transaktion.

Neue Schemaversionen kommen als weiteres `version(n)` in `db.ts` dazu. Bestehende nie ändern. Unverträgliche Änderungen am Dateiformat erhöhen `DATA_FORMAT`.

## Abgleich

Kommt der lokale Stand in der Vorgeschichte des importierten vor, gewinnt der Import, umgekehrt der lokale. Sonst ist es ein Konflikt und der Benutzer wählt. Lesestände werden vereint. Endgültig gelöschte Datensätze hinterlassen einen Vermerk in `tombstones`. Vor jedem Abgleich und jeder Wiederherstellung entsteht ein Sicherungspunkt, die letzten drei bleiben.

## Spätere Cloud-Synchronisation

`src/sync/transport.ts` beschreibt die Schnittstelle. Ein Supabase-Transport müsste dieselben Archive in einem privaten Speicherbereich ablegen, eine Anmeldung verlangen und den Zugriff mit Row Level Security beschränken. Zusätzlich braucht `connect-src` in `vite.config.ts` die Adresse des Dienstes. Umgesetzt ist davon nichts.
