# Maritime Project Control

Der aktive Einstieg `src/ServerApp.jsx` verwendet Supabase Auth, Postgres mit RLS und den privaten Bucket `task-media`. Die frühere Browser-Demo in `src/App.jsx` bleibt als Quellstand erhalten, wird aber nicht automatisch geöffnet. Bestehende lokale Demo-Daten werden weder gelöscht noch automatisch hochgeladen.

## Nutzung

- **Maritime Project Control – Field** (`?view=field`): mobile Aufgabenansicht mit Fortschrittsmeldung, Fotos, Videos und Kommentaren. Ressourcen öffnen ausschließlich Field; der PM kann zwischen Field und Control wechseln.
- **Maritime Project Control – Control** (`?view=control`): Projektsteuerung, Terminplanung, lesende Aufgabenansicht, Qualität, Reporting und rollenabhängige Administration/Finanzen. Observer, Managing Level und Controlling nutzen Control. Beide Oberflächen verwenden dieselbe Anmeldung und dieselben Serverdaten. Die URL-Auswahl erteilt keine zusätzlichen Rechte.
- Persönlichen E-Mail-Link anfordern; nur vorhandene Konten sind zugelassen.
- Projektmanager sehen ihre Projekte, Aufgaben und die Ressourcenverwaltung.
- Ressourcenbenutzer sehen ausschließlich freigegebene, zugewiesene Aufgaben.
- In der Ressourcenverwaltung kann der Projektmanager vorhandene Benutzer per E-Mail verbinden oder neue einladen und Ressourcenzugriff sperren/freigeben. Projekteigentümer behalten ihre Eigentümerrechte unabhängig von der Ressourcenfreigabe.
- Fortschrittsmeldungen mit Kommentaren und bis zu zehn Fotos/Videos (je 50 MB) werden auf dem Server gespeichert. Bei einem Uploadfehler bleibt die Meldung erhalten; nur ausstehende Dateien werden erneut übertragen.
- Der XML-Import verwendet die vorhandene transaktionale Serverfunktion und erhält Benutzerzuordnungen sowie historische Meldungen. Datumsvorschau vor dem Übernehmen prüfen.
- Offline-Erfassung (Field, optional): Zunächst online anmelden und Aufgaben laden. Den lokalen Speicher mit einer separaten Passphrase (mindestens 12 Zeichen) aktivieren. Bei Verbindungsverlust können neue Meldungen einschließlich Belegen ausdrücklich verschlüsselt lokal gesichert werden. Die Warteschlange bleibt bis zur vollständigen Serverbestätigung erhalten, bei bestehender Anmeldung und geöffnetem Speicher über „Jetzt synchronisieren“ übertragen. Für jede Meldung bleiben Kennung und Erfassungszeit unverändert. Altmeldungen aus früheren Versionen werden getrennt manuell übertragen. Keine automatische Übertragung.
- Offline-Neustart (optional, PM/Ressource): Online das gewünschte Projekt wählen und „Aktivieren und vorbereiten“ bzw. „Entsperren und vorbereiten“ mit der separaten Offline-Passphrase wählen. Die App prüft die lokale Plankopie und alle zum Neustart benötigten App-Dateien. Erst bei „Offline-Start bereit“ die Verbindung trennen; bei fehlender Bereitschaft online neu laden und erneut prüfen. Die verschlüsselte Kopie enthält ausschließlich nötige aktive, zugewiesene Aufgaben, Gliederung und Ressourcen; keine Finanzdaten, historischen Meldungen, Medien oder Server-Sitzungen. Pro Konto wird ein Projekt für sieben Tage vorbereitet.
- Nach Schließen und erneutem Öffnen der App auf demselben Gerät „Offline-Projekt öffnen“, E-Mail-Adresse und Offline-Passphrase eingeben. Die lokale Kopie ist kein aktueller Serverstand und erteilt keine Serverberechtigung. Änderungen der Freigabe werden offline nicht erkannt; beim Übertragen gilt stets die aktuelle Serverberechtigung. Mit Verbindung Offline-Ansicht sperren, online mit demselben Konto anmelden, Speicher öffnen und „Jetzt synchronisieren“. Vor Ablauf online neu vorbereiten. „Offline-Projekt entfernen“ löscht nur die lokale Plankopie und nicht ausstehende Meldungen.
- Der verschlüsselte Speicher verwendet AES-GCM mit zufälligen Nonces und PBKDF2-SHA-256 (600.000 Iterationen), kontobezogen; Schlüssel und Passphrase werden nicht dauerhaft gespeichert. Verlust der Passphrase oder Löschen von Browserdaten kann zu Verlust ausstehender Meldungen führen. Browser können lokale Daten bei Speichermangel entfernen. Native App-Integration ist ein späterer Schritt.
- Server-Sitzungen werden nicht dauerhaft im Browser gespeichert. Nach Neuladen ist für Serverzugriffe ein neuer Anmeldelink erforderlich. Die frühere Demo darf nicht als Produktionsspeicher verwendet werden.

`.env.production` enthält ausschließlich die öffentliche Projektadresse und einen Publishable Key. Service-Role-Schlüssel gehören ausschließlich in die Edge-Function-Umgebung.

## Prüfstand 2026-11-05

Produktionsbuild erfolgreich. Datenbankprüfung mit `authenticated` und Benutzer-ID, jeweils in zurückgerollten Transaktionen: Ressourcenbenutzer sieht 1 Projekt / 1 Ressource / 3 Aufgaben; Projektmanager sieht 1 / 7 / 25. Gesperrter Ressourcenbenutzer sieht 0 Projekte / Aufgaben. Eigene Meldung zugelassen, Meldung unter fremder Ressource abgelehnt. Die Browser-Vorschau war in dieser Arbeitsumgebung nicht erreichbar; der vollständige Anmelde-/Uploadablauf benötigt noch einen echten Benutzertest.

## Entwicklung

`npm ci` und `npm run build`. Inhalt von `dist/` auf GitHub Pages unter `/Project-progress/` veröffentlichen.

### Projektanlage für externe Projektleiter

1. Das Konto unter **Supabase → Authentication → Users** anlegen oder ein vorhandenes Konto auswählen.
2. Die Benutzer-UUID kopieren und im **SQL Editor** freigeben:

   ```sql
   insert into public.project_creation_permissions (user_id)
   values ('BENUTZER-UUID')
   on conflict (user_id) do nothing;
   ```

3. Der Projektleiter meldet sich in MPC an und wählt **Neues Projekt → Projekt anlegen**. Besteht bereits eine Sitzung, lädt er die Seite neu. Das Konto wird Eigentümer und kann im neuen Projekt seinen Plan importieren und die Teilnehmer verwalten.

Die Berechtigung gilt für weitere Neuanlagen, bis der Administrator sie entzieht. Bestehende Projekte und Eigentümerrechte bleiben erhalten:

```sql
delete from public.project_creation_permissions where user_id = 'BENUTZER-UUID';
```
