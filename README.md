# ZuZweit – Gemeinsamer Planer

Eine schlanke, ruhige Web-App für zwei Personen mit **Echtzeit-Synchronisation (Supabase)** und lokalem Offline-Cache (`localStorage`):
- **Übersicht:** Nächste Termine, schneller Einkaufs-Eintrag & Fortschritt der Sparziele.
- **Geteilter Kalender:** Monatsansicht & Tages-Agenda mit Zuordnung für *Beide*, *Person 1* oder *Person 2*.
- **Einkaufsliste:** Schnell hinzufügen, abhaken, filtern und erledigte Einträge aufräumen.
- **Gemeinsame Sparziele:** Zielbetrag, optionales Zieldatum, Fortschrittsbalken und Schnellbuchung (+10 / +25 / +50 € oder eigener Betrag).

## Starten
Einfach `index.html` direkt im Browser öffnen – kein Build-Schritt nötig.

## Live-Sync zwischen zwei Geräten einrichten (Supabase, kostenlos)
1. Bei [supabase.com](https://supabase.com) ein neues Projekt anlegen.
2. Im **SQL Editor** den Inhalt von `supabase/schema.sql` einfügen und ausführen (legt Tabellen & Realtime an).
3. Unter **Project Settings → API** die `Project URL` und den `anon` / `publishable` Key kopieren.
4. In **ZuZweit** oben auf **Lokal** (oder das Zahnrad) klicken:
   - `Supabase URL` & `Anon Key` eintragen
   - Per **Neu** einen gemeinsamen Raum-Code erzeugen
   - Auf **Verbinden & syncen** klicken
5. Auf dem zweiten Gerät dieselben 3 Werte eintragen – ab sofort werden Termine, Einkaufsliste, Sparziele und Namen in Echtzeit synchronisiert.

### Optional: Vorbefüllt hosten
Wenn ihr die App z. B. über GitHub Pages, Netlify oder Vercel nutzt, könnt ihr die Werte einmalig in `config.js` eintragen – dann verbindet sie sich automatisch beim Öffnen.

### Sicherheitshinweis
Die Starter-Policies in `supabase/schema.sql` arbeiten ohne Login, damit ihr sofort loslegen könnt. Wählt deshalb einen langen, schwer erratbaren Raum-Code (über den Button **Neu**). Wenn ihr die App öffentlich teilen wollt, sollte Supabase Auth ergänzt werden.
