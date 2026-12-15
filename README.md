# Turni Balance

App dei turni del personale di Balance F&B: Osteria Lagrandissima, Portland, Nuova Osteria del Cinema, Sala Nobel.

- App installabile (PWA), un solo file di logica in vanilla JS: `app.js`, stile in `app.css`.
- Dati, accesso e regole su Supabase (progetto `turni-balance`, organizzazione Balance F&B).
- Schema del database: `supabase/001_schema.sql` (rieseguibile su un progetto vuoto).

## Sicurezza
- `config.js` contiene solo l'indirizzo del progetto e la chiave pubblica: i dati sono protetti dalle regole di accesso (RLS) del database.
- Mai inserire nel repository la chiave `service_role` o password.
- I dipendenti non scrivono mai turni o richieste direttamente: passano da funzioni del database che controllano ruolo, sede, sovrapposizioni e assenze.
- Ferie e permessi non hanno un campo "motivo", per privacy.
