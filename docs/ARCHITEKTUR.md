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
2. Zuschneiden, Doppelseite trennen, gerade richten, Licht ausgleichen (`pixels.ts`, `photo.ts`).
3. Text lesen (`ocr.ts`), Abbildungen als grosse Flächen ohne Text erkennen.
4. Seitenzahl in der obersten und untersten Zeile suchen, sonst einzelne Zeichen am Rand gesondert lesen (`pageNumber.ts`).
5. Zeilen zu Absätzen verbinden (`reflow.ts`).
6. Eindeutige Lücken in der Aufnahmeserie ergänzen (`ordering.ts`). Unsichere Seiten erhalten `reviewed: false`.

Römische Zahlen haben einen negativen Sortierwert und stehen darum vor Seite 1.

## Daten

Jeder Datensatz hat eine UUID, eine `version` und die Liste seiner früheren Versionen (`ancestors`). Geschrieben wird nur über `src/db/repo.ts`. Dort liegen Rollenprüfung, Validierung und Protokoll in derselben Transaktion.

Neue Schemaversionen kommen als weiteres `version(n)` in `db.ts` dazu. Bestehende nie ändern. Unverträgliche Änderungen am Dateiformat erhöhen `DATA_FORMAT`.

## Abgleich

Kommt der lokale Stand in der Vorgeschichte des importierten vor, gewinnt der Import, umgekehrt der lokale. Sonst ist es ein Konflikt und der Benutzer wählt. Lesestände werden vereint. Endgültig gelöschte Datensätze hinterlassen einen Vermerk in `tombstones`. Vor jedem Abgleich und jeder Wiederherstellung entsteht ein Sicherungspunkt, die letzten drei bleiben.

## Spätere Cloud-Synchronisation

`src/sync/transport.ts` beschreibt die Schnittstelle. Ein Supabase-Transport müsste dieselben Archive in einem privaten Speicherbereich ablegen, eine Anmeldung verlangen und den Zugriff mit Row Level Security beschränken. Zusätzlich braucht `connect-src` in `vite.config.ts` die Adresse des Dienstes. Umgesetzt ist davon nichts.
