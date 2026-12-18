# Secret Santa Ferrara

Applicazione React + Vite per l’iniziativa Secret Santa dell’IISS F. Ferrara di Palermo. Il sito statico è compatibile con GitHub Pages; autenticazione, database, estrazione e invio email vengono gestiti lato server con Supabase Edge Functions, PostgreSQL e Resend.

## Stato del progetto

La homepage, le pagine di registrazione/rivelazione/amministrazione, lo schema database, le funzioni Supabase, la coda email, l’estrazione idempotente e il workflow GitHub Pages sono predisposti nel repository. L’iniziativa parte **disattivata**: per raccogliere dati reali servono un progetto Supabase e Resend configurati, l’informativa privacy completata e approvata dall’Istituto e le autorizzazioni necessarie.

La pagina [privacy.html](./privacy.html) è una bozza tecnica con campi ancora da completare. Non abilitate l’iniziativa finché il titolare del trattamento non ha sostituito i campi evidenziati e approvato l’informativa.

## Struttura

```text
src/
  App.jsx                         Homepage, form, rivelazione e pannello admin
  styles.css                      Stile responsive e animazioni
  lib/supabase.js                 Client Supabase pubblico e scadenza UI
supabase/
  config.toml                     Impostazioni di deploy Edge Functions
  migrations/                     Tabelle, trigger, RLS e RPC transazionali
  functions/
    register/                     Validazione, rate limit e link email personale
    complete-verification/        Conferma sessione dopo verifica Auth
    process-queue/                Invio e retry delle email Resend
    finalize-draw/                Chiusura e avvio schedulato dell’estrazione
    reveal/                       Verifica token e restituzione del solo destinatario
    admin/                        API autorizzate per organizzatori
    _shared/                      Autenticazione, email, cifratura e algoritmo
  scheduler.sql                  Pianificazione Supabase Cron ogni minuto
tests/
  draw.test.js                    Test dell’algoritmo senza punti fissi
.github/workflows/deploy.yml     Build e deploy automatico su GitHub Pages
privacy.html                     Bozza dell’informativa da approvare
```

## Requisiti locali

- Node.js 24 o superiore.
- Un progetto Supabase.
- Un dominio mittente verificato su Resend.
- Supabase CLI per migrazioni e deploy delle Edge Functions.

```bash
npm install
npm run dev
npm test
npm run build
```

Il frontend usa Tailwind CSS 4 tramite il plugin Vite. La configurazione è in `vite.config.js` e `src/styles.css`.

## 1. Configura Supabase

1. Crea un progetto Supabase e conserva il riferimento (`PROJECT_REF`), l’URL, la chiave pubblica/anon e la service role key fuori dal repository.
2. Collega il progetto e applica la migrazione:

   ```bash
   npx supabase login
   npx supabase link --project-ref PROJECT_REF
   npx supabase db push
   ```

   In alternativa, esegui il contenuto di `supabase/migrations/202612170001_secret_santa.sql` dal SQL Editor.
3. In **Authentication → URL Configuration**, configura il Site URL del sito GitHub Pages e autorizza il redirect esatto, ad esempio `https://PROPRIETARIO.github.io/SecretSantaFerrara/`. Aggiungi anche `http://localhost:5173/` per lo sviluppo locale.
4. Abilita il provider email e **mantieni attiva la conferma email**. L’invio del codice amministrativo usa Supabase Auth: per un uso reale configura SMTP personalizzato tramite il dominio Resend. In **Auth → Email Templates → Magic Link**, imposta il subject `Codice di accesso · Secret Santa Ferrara` e usa il modello italiano in `supabase/templates/email_otp.html` (che include `{{ .Token }}`): il pannello richiede il codice OTP, non un link cliccabile. Non usare credenziali email scolastiche.
5. Crea ogni organizzatore in **Authentication → Users**, conferma il suo indirizzo e aggiungilo a `admin_users` dal SQL Editor:

   ```sql
   insert into public.admin_users (user_id)
   select id from auth.users where lower(email) = lower('organizzatore@example.it')
   on conflict (user_id) do nothing;
   ```

   Il pannello non mostra mai le coppie dell’estrazione. Gli account amministrativi non devono essere iscritti come partecipanti.

Le tabelle private non sono accessibili agli utenti anonimi. I partecipanti autenticati possono leggere solo la propria riga. Assegnazioni, token, lavori email e impostazioni hanno RLS attiva e nessuna policy client.

## 2. Configura Resend e Supabase Functions

Verifica su Resend un dominio di invio che l’Istituto è autorizzato a usare. Imposta `EMAIL_FROM` con un mittente di quel dominio, ad esempio `Secret Santa Ferrara <natale@tuodominio.it>`. Non utilizzare le credenziali degli account scolastici per spedire.

Genera due valori casuali separati: uno per il scheduler/rate limit e uno per la cifratura dei token. In PowerShell:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Il primo valore può essere usato sia come `SCHEDULER_SECRET` sia come `RATE_LIMIT_SECRET`; il secondo è `REVEAL_TOKEN_ENCRYPTION_KEY` e deve restare disponibile per tutta la durata dell’iniziativa. Imposta i segreti delle Edge Functions dal Dashboard o dalla CLI:

```powershell
npx supabase secrets set --project-ref PROJECT_REF `
  APP_BASE_URL="https://PROPRIETARIO.github.io/SecretSantaFerrara" `
  ALLOWED_ORIGIN="https://PROPRIETARIO.github.io" `
  EMAIL_FROM="Secret Santa Ferrara <natale@tuodominio.it>" `
  RESEND_API_KEY="re_..." `
  SCHEDULER_SECRET="..." `
  RATE_LIMIT_SECRET="..." `
  REVEAL_TOKEN_ENCRYPTION_KEY="..."
```

`SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` sono variabili server-side del progetto Edge. La service role key non va inserita in `.env`, GitHub Actions o codice frontend.

Distribuisci tutte le funzioni:

```bash
npx supabase functions deploy register --project-ref PROJECT_REF
npx supabase functions deploy complete-verification --project-ref PROJECT_REF
npx supabase functions deploy process-queue --project-ref PROJECT_REF
npx supabase functions deploy finalize-draw --project-ref PROJECT_REF
npx supabase functions deploy reveal --project-ref PROJECT_REF
npx supabase functions deploy admin --project-ref PROJECT_REF
```

Disattiva il click tracking per le email di verifica: la riscrittura di un link monouso può impedirne l’uso. Resend riceve richieste con chiavi di idempotenza stabili per i messaggi di conferma e rivelazione, così i retry non inviano duplicati entro la finestra del provider.

## 3. Pianifica le operazioni automatiche

Supabase Cron avvia una chiamata al minuto per controllare la chiusura e una per processare la coda email. In `supabase/scheduler.sql` sostituisci i tre placeholder e poi esegui il file nel SQL Editor. Inserisci nel Vault:

- URL del progetto Supabase.
- Chiave pubblica/anon (serve al gateway, non è una chiave privata).
- Lo stesso `SCHEDULER_SECRET` configurato nelle Edge Functions.

La chiamata di estrazione prima della scadenza non modifica dati. Dopo la scadenza, riprova finché ci sono almeno due partecipanti verificati. La coda invia al massimo 20 email per esecuzione e riprova gli invii falliti.

## 4. Abilita le iscrizioni solo dopo l’approvazione

Prima di raccogliere dati:

1. Completa e fai approvare `privacy.html`, inclusi titolare, contatti privacy/DPO, base giuridica, periodo di conservazione e fornitori autorizzati.
2. Ottieni l’autorizzazione dell’Istituto per l’uso delle email istituzionali, il trattamento dei dati e l’iniziativa.
3. Configura Supabase e Resend e verifica l’accesso agli ambienti; non mandare email di prova a studenti senza autorizzazione.
4. Solo allora aggiorna il record di configurazione nel database:

   ```sql
   update public.campaign_settings
   set activation_approved = true, registration_enabled = true, updated_at = now()
   where id = true;
   ```

   Per sospendere subito le iscrizioni, imposta `registration_enabled = false`. Il database e la funzione di registrazione applicano la scadenza indipendentemente dal timer del browser.

La scadenza è il 18 dicembre 2026 alle 23:59:59 nel fuso `Europe/Rome`. Il database usa il timestamp con fuso orario; l’estrazione non parte prima della chiusura.

## 5. Pubblica su GitHub Pages

1. Crea un repository GitHub e carica il progetto sul branch `main` o `master`.
2. In **Settings → Pages**, seleziona **GitHub Actions** come sorgente.
3. In **Settings → Secrets and variables → Actions**, crea i repository secrets:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY` (chiave pubblica/anon; nel bundle sarà visibile per definizione)
4. Crea la variabile repository `VITE_REGISTRATION_ENABLED` e impostala su `false`. Dopo aver completato il punto precedente sull’approvazione e aver abilitato la configurazione server, impostala su `true` e rilancia il workflow.
5. Il workflow calcola automaticamente il sottopercorso del repository; per `PROPRIETARIO/SecretSantaFerrara` la base diventa `/SecretSantaFerrara/`.

Per lo sviluppo locale copia `.env.example` in `.env`, inserisci URL e chiave pubblica e lascia `VITE_REGISTRATION_ENABLED=false` finché i servizi non sono pronti. Le variabili `VITE_*` sono pubbliche. **Non inserirci mai** service role key, chiavi Resend, segreti del cron o chiavi di cifratura.

Il workflow usa Node 24, Vite 8 e Tailwind 4; Vite gestisce la pubblicazione nel sottopercorso, mentre il routing usa l’hash per evitare errori di refresh su GitHub Pages.

## Sicurezza e funzionamento

- Il controllo email scolastica accetta qualsiasi parte locale valida davanti a `@iissferrara.edu.it`; non assume uno schema nome.cognome. La verifica avviene con un link personale.
- La registrazione è disattivata nel database finché `activation_approved` e `registration_enabled` non sono entrambi veri. I trigger applicano dominio, nome, corso, informativa e scadenza anche alle richieste Auth dirette.
- Un intent casuale monouso, creato dal backend dopo il rate limit, è necessario al trigger database per creare una riga partecipante. Un client che chiama Auth direttamente senza questo intent non può iscrivere nessuno.
- Il rate limit è applicato dal backend per indirizzo e IP. Il provider Supabase Auth mantiene inoltre i propri limiti.
- L’estrazione produce un unico ciclo casuale. Il commit PostgreSQL blocca le corse concorrenti e ricontrolla copertura, unicità e assenza di auto-assegnazioni in una transazione. Una volta completata, ogni esecuzione successiva riusa il risultato esistente.
- I token personali hanno 256 bit casuali. Nel database si conserva l’hash per la verifica e una copia cifrata AES-GCM per poter ritentare l’invio email; la chiave di cifratura resta nelle Edge Function.
- Il link personale è un bearer token: chiunque riceva o inoltri quel link può aprire la rivelazione. La pagina non legge il destinatario prima del clic sul dado e la funzione restituisce solo il destinatario relativo a quel token.
- La pagina amministrativa richiede un account esplicitamente inserito in `admin_users`; autorizzazione ed eliminazione vengono verificate lato server.
- La pagina di privacy inclusa è una bozza, non un’informativa legalmente approvata.

## Verifiche

`npm test` verifica l’algoritmo per numeri di partecipanti da 2 a 80, unicità, copertura, assenza di auto-assegnazioni e ciclo singolo. `npm run build` verifica il bundle statico. I flussi Supabase/Auth, invio effettivo Resend, Cron, ruoli e permessi reali richiedono credenziali e un progetto di staging: non sono dichiarati verificati finché non vengono provati in quell’ambiente.
