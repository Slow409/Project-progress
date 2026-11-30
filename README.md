# Project Progress – Serverbereich

Der aktive Einstieg `src/ServerApp.jsx` verwendet Supabase Auth, Postgres mit RLS und den privaten Bucket `task-media`. Die frühere Browser-Demo in `src/App.jsx` bleibt als Quellstand erhalten, wird aber nicht automatisch geöffnet. Bestehende lokale Demo-Daten werden weder gelöscht noch automatisch hochgeladen.

## Nutzung

- **Avoid Murphy – Field** (`?view=field`): mobile Aufgabenansicht mit Fortschrittsmeldung, Fotos, Videos und Kommentaren. Ressourcen öffnen ausschließlich Field; der PM kann zwischen Field und Control wechseln.
- **Avoid Murphy – Control** (`?view=control`): Projektsteuerung, Terminplanung, lesende Aufgabenansicht, Qualität, Reporting und rollenabhängige Administration/Finanzen. Observer, Managing Level und Controlling nutzen Control. Beide Oberflächen verwenden dieselbe Anmeldung und dieselben Serverdaten. Die URL-Auswahl erteilt keine zusätzlichen Rechte.
- Persönlichen E-Mail-Link anfordern; nur vorhandene Konten sind zugelassen.
- Projektmanager sehen ihre Projekte, Aufgaben und die Ressourcenverwaltung.
- Ressourcenbenutzer sehen ausschließlich freigegebene, zugewiesene Aufgaben.
- In der Ressourcenverwaltung kann der Projektmanager vorhandene Benutzer per E-Mail verbinden oder neue einladen und Ressourcenzugriff sperren/freigeben. Projekteigentümer behalten ihre Eigentümerrechte unabhängig von der Ressourcenfreigabe.
- Fortschrittsmeldungen mit Kommentaren und bis zu zehn Fotos/Videos (je 50 MB) werden auf dem Server gespeichert. Bei einem Uploadfehler bleibt die Meldung erhalten; nur ausstehende Dateien werden erneut übertragen.
- Der XML-Import verwendet die vorhandene transaktionale Serverfunktion und erhält Benutzerzuordnungen sowie historische Meldungen. Datumsvorschau vor dem Übernehmen prüfen.
- Offline-Erfassung (Field, optional): Zunächst online anmelden und Aufgaben laden. Den lokalen Speicher mit einer separaten Passphrase (mindestens 12 Zeichen) aktivieren. Bei Verbindungsverlust können neue Meldungen einschließlich Belegen ausdrücklich verschlüsselt lokal gesichert werden. Die Warteschlange bleibt bis zur vollständigen Serverbestätigung erhalten, bei bestehender Anmeldung und geöffnetem Speicher über „Jetzt synchronisieren“ übertragen. Für jede Meldung bleiben Kennung und Erfassungszeit unverändert. Altmeldungen aus früheren Versionen werden getrennt manuell übertragen. Keine automatische Übertragung.
- Der verschlüsselte Speicher verwendet AES-GCM mit zufälligen Nonces und PBKDF2-SHA-256 (600.000 Iterationen), kontobezogen; Schlüssel und Passphrase werden nicht dauerhaft gespeichert. Nur offene Meldungen, keine bestätigten Projektdaten oder Sitzungen, werden lokal abgelegt. Verlust der Passphrase oder Löschen von Browserdaten kann zu Verlust ausstehender Meldungen führen. Für den Neustart sind Online-Anmeldung und Entsperrung erforderlich; vollständiger Offline-Start und native App-Integration sind spätere Schritte.
- Bestätigte Projektdaten und Sitzungen werden nicht dauerhaft im Browser gespeichert. Nach Neuladen ist ein neuer Anmeldelink erforderlich. Die frühere Demo darf nicht als Produktionsspeicher verwendet werden.

`.env.production` enthält ausschließlich die öffentliche Projektadresse und einen Publishable Key. Service-Role-Schlüssel gehören ausschließlich in die Edge-Function-Umgebung.

## Prüfstand 2026-11-05

Produktionsbuild erfolgreich. Datenbankprüfung mit `authenticated` und Benutzer-ID, jeweils in zurückgerollten Transaktionen: Ressourcenbenutzer sieht 1 Projekt / 1 Ressource / 3 Aufgaben; Projektmanager sieht 1 / 7 / 25. Gesperrter Ressourcenbenutzer sieht 0 Projekte / Aufgaben. Eigene Meldung zugelassen, Meldung unter fremder Ressource abgelehnt. Die Browser-Vorschau war in dieser Arbeitsumgebung nicht erreichbar; der vollständige Anmelde-/Uploadablauf benötigt noch einen echten Benutzertest.

## Entwicklung

`npm ci` und `npm run build`. Inhalt von `dist/` auf GitHub Pages unter `/Project-progress/` veröffentlichen.
