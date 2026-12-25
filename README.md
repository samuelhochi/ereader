# E-Reader für das iPhone

Web-App, die gedruckte Buchseiten fotografiert, den Text erkennt und als E-Book darstellt. Sie läuft vom Home-Bildschirm des iPhones, ohne Server und auch offline. Alle Bücher bleiben auf dem Gerät.

## Funktionen

- **Erfassen:** iPhone-Kamera, Serienaufnahme oder vorhandene Fotos, sofortige Prüfung der Schärfe, Einzel- und Doppelseiten, Deutsch und Englisch. Abbildungen werden ausgeschnitten, Silbentrennungen aufgelöst, Seitentitel und Fussnoten vom Text getrennt, Fett- und Kursivschrift, Aufzählungen, Titel in drei Stufen, Einzüge, Abstände, Zitate, Kästen und Bildlegenden übernommen, Seiten nach ihrer Seitenzahl eingeordnet. Das Foto einer Buchseite wird gelöscht, sobald die Seite überführt ist.
- **Lesen:** zehn Schriften, Schriftgrösse, Helligkeit, drei Seitenfarben, Umblättern oder Scrollen, Buchzeichen, Markierungen mit Notizen, Suche, Vorlesen.
- **Bibliothek:** Titelbilder, gelesene Seiten, Sammlungen, Filter, Mehrfachauswahl, Archiv, Papierkorb.
- **Daten:** Profile mit Rollen, Änderungsverlauf, Sicherung, Abgleich zwischen Geräten mit Konfliktauswahl, Export als ZIP, PDF, Excel, CSV und JSON.

## Auf dem iPhone installieren

1. Adresse der veröffentlichten App in Safari öffnen.
2. Teilen-Symbol, dann «Zum Home-Bildschirm».
3. Danach immer über das Symbol starten. Safari und die installierte App speichern getrennt.

Wird die App vom iPhone gelöscht, sind auch die Bücher weg. Darum regelmässig unter «Einstellungen, Daten und Sicherung» sichern.

## Entwickeln

Voraussetzung ist Node.js 26.

| Befehl | Zweck |
|---|---|
| `npm install` | Bausteine laden |
| `npm run dev` | Entwicklungsserver |
| `npm run typecheck` | Typen prüfen |
| `npm test` | Tests der Logik |
| `npm run build` | App nach `dist` bauen |
| `npm run test:e2e` | Gebaute App in Microsoft Edge im iPhone-Format prüfen, Bilder in `e2e/output` |
| `npm run test:ocr` | Texterkennung an zwölf künstlich verschlechterten Buchfotos messen |

Der Aufbau steht in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md), Änderungen im [CHANGELOG](CHANGELOG.md).

## Veröffentlichen

Bei jedem Push auf `main` prüft, baut und veröffentlicht GitHub Actions die App. Einmalig nötig: im Repository unter «Settings, Pages» als Quelle «GitHub Actions» wählen.

## Bekannte Grenzen

- Eine Web-App kann die Bildschirmhelligkeit des iPhones nicht ändern. Der Regler dunkelt die Seite ab.
- Die Texterkennung läuft nur, solange die App geöffnet ist. Wartende Fotos bleiben gespeichert.
- Profile trennen Daten, sind aber kein Passwortschutz. Sicherungsdateien sind nicht verschlüsselt.
- Die Testfotos sind künstlich erzeugt. Mit echten Büchern kann die Erkennung schlechter ausfallen.
- Mehrspaltiger Satz, Tabellen und Handschrift werden nicht gesondert behandelt und brauchen oft Korrekturen.
