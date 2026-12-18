-- Eseguire una sola volta nel SQL Editor del progetto Supabase dopo aver configurato Vault.
-- Sostituire i tre valori con quelli del proprio progetto; non salvare segreti nel repository.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret('https://YOUR_PROJECT_REF.supabase.co', 'secret_santa_project_url');
select vault.create_secret('YOUR_SUPABASE_ANON_OR_PUBLISHABLE_KEY', 'secret_santa_public_api_key');
select vault.create_secret('YOUR_LONG_RANDOM_SCHEDULER_SECRET', 'secret_santa_scheduler_secret');

select cron.schedule(
  'secret-santa-finalize-draw',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'secret_santa_project_url') || '/functions/v1/finalize-draw',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'secret_santa_public_api_key'),
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'secret_santa_scheduler_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);

select cron.schedule(
  'secret-santa-email-queue',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'secret_santa_project_url') || '/functions/v1/process-queue',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'secret_santa_public_api_key'),
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'secret_santa_scheduler_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);

select cron.schedule(
  'secret-santa-expired-intents',
  '15 0 * * *',
  $$
  delete from public.registration_intents where expires_at < now();
  $$
);

select cron.schedule(
  'secret-santa-expired-rate-limits',
  '20 0 * * *',
  $$
  delete from public.registration_rate_limits where window_started_at < now() - interval '1 day';
  $$
);
