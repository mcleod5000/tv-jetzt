# TV Jetzt

Web-App mit dem aktuellen deutschen TV-Programm, gedacht für den Home-Bildschirm des iPhones.

- `public/`: die Web-App
- `build-guide.mjs`: holt die Programmdaten von [EPGShare01](https://epgshare01.online/) nach `public/data`, eine Datei je Sender
- `.github/workflows/veroeffentlichen.yml`: aktualisiert die Daten zweimal täglich und veröffentlicht auf GitHub Pages

## Lokal starten

    node build-guide.mjs
    python3 -m http.server 8765 --bind 127.0.0.1 -d public

Mit `--ohne-beschreibungen` entstehen dieselben Daten wie online, also ohne Inhaltsbeschreibungen.

## Aufs iPhone

Seite in Safari öffnen, auf „Teilen“ tippen und „Zum Home-Bildschirm“ wählen.
