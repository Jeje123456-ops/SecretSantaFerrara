create table if not exists public.campaign_settings (
  id boolean primary key default true check (id),
  activation_approved boolean not null default false,
  registration_enabled boolean not null default false,
  registration_closes_at timestamptz not null default ('2026-12-18 23:59:59 Europe/Rome'::timestamptz),
  updated_at timestamptz not null default now()
);
insert into public.campaign_settings (id) values (true) on conflict (id) do nothing;

create table if not exists public.participants (
  id uuid primary key references auth.users(id) on delete cascade,
  first_name text not null check (char_length(first_name) between 1 and 70),
  last_name text not null check (char_length(last_name) between 1 and 70),
  email text not null,
  course text not null check (course in ('DIURNO', 'SERALE')),
  wishlist varchar(500) not null default '',
  created_at timestamptz not null default now(),
  verified_at timestamptz
);
create unique index if not exists participants_email_lower_unique on public.participants (lower(email));

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.registration_rate_limits (
  key_hash text primary key,
  window_started_at timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0)
);

create table if not exists public.registration_intents (
  intent_token text primary key,
  email text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists registration_intents_expiry_idx on public.registration_intents (expires_at);

create table if not exists public.draw_status (
  id boolean primary key default true check (id),
  status text not null default 'open' check (status in ('open', 'drawn')),
  drawn_at timestamptz,
  participant_count integer,
  constraint draw_status_timestamp_check check ((status = 'open' and drawn_at is null) or (status = 'drawn' and drawn_at is not null))
);
insert into public.draw_status (id) values (true) on conflict (id) do nothing;

create table if not exists public.draw_assignments (
  giver_id uuid primary key references public.participants(id) on delete cascade,
  receiver_id uuid not null unique references public.participants(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (giver_id <> receiver_id)
);

create table if not exists public.reveal_tokens (
  participant_id uuid primary key references public.participants(id) on delete cascade,
  token_hash text not null unique,
  token_ciphertext text not null,
  token_iv text not null,
  created_at timestamptz not null default now(),
  revealed_at timestamptz
);

create table if not exists public.email_jobs (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references public.participants(id) on delete cascade,
  kind text not null check (kind in ('verification', 'confirmation', 'reveal')),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'error')),
  attempts integer not null default 0,
  provider_id text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (participant_id, kind)
);

create or replace function public.registration_is_open()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce((select activation_approved and registration_enabled and now() <= registration_closes_at from public.campaign_settings where id = true), false);
$$;

create or replace function public.validate_secret_santa_signup()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_first text := btrim(coalesce(new.raw_user_meta_data ->> 'first_name', ''));
  v_last text := btrim(coalesce(new.raw_user_meta_data ->> 'last_name', ''));
  v_course text := upper(btrim(coalesce(new.raw_user_meta_data ->> 'course', '')));
  v_wishlist text := btrim(coalesce(new.raw_user_meta_data ->> 'wishlist', ''));
  v_intent text := coalesce(new.raw_user_meta_data ->> 'registration_intent', '');
  v_intent_valid boolean := false;
  v_registration_open boolean := false;
  v_draw_status text;
begin
  if coalesce(new.raw_user_meta_data ->> 'secret_santa_registration', 'false') <> 'true' then
    return new;
  end if;
  if lower(coalesce(new.email, '')) !~ '^[^[:space:]@]+@iissferrara[.]edu[.]it$' then
    raise exception 'È richiesto un indirizzo email @iissferrara.edu.it';
  end if;
  select activation_approved and registration_enabled and now() <= registration_closes_at
    into v_registration_open from public.campaign_settings where id = true for share;
  if not coalesce(v_registration_open, false) then
    raise exception 'Le iscrizioni non sono attive o sono chiuse';
  end if;
  select status into v_draw_status from public.draw_status where id = true for update;
  if v_draw_status is distinct from 'open' then
    raise exception 'Le iscrizioni sono già state chiuse';
  end if;
  if char_length(v_first) not between 1 and 70 or char_length(v_last) not between 1 and 70 then
    raise exception 'Nome e cognome sono obbligatori';
  end if;
  if v_course not in ('DIURNO', 'SERALE') then
    raise exception 'Seleziona il corso frequentato';
  end if;
  if char_length(v_wishlist) > 500 then
    raise exception 'La lista dei desideri supera il limite consentito';
  end if;
  if coalesce(new.raw_user_meta_data ->> 'privacy_ack', 'false') <> 'true' then
    raise exception 'È necessario confermare la lettura dell’informativa';
  end if;
  update public.registration_intents
    set consumed_at = now()
    where intent_token = v_intent and lower(email) = lower(new.email)
      and consumed_at is null and expires_at > now()
    returning true into v_intent_valid;
  if not coalesce(v_intent_valid, false) then
    raise exception 'Richiesta di iscrizione non valida o scaduta';
  end if;
  new.raw_user_meta_data := jsonb_build_object('first_name', v_first, 'last_name', v_last, 'course', v_course, 'wishlist', v_wishlist, 'privacy_ack', true, 'secret_santa_registration', true);
  return new;
end;
$$;

drop trigger if exists secret_santa_validate_signup on auth.users;
create trigger secret_santa_validate_signup
before insert on auth.users for each row execute function public.validate_secret_santa_signup();

create or replace function public.create_secret_santa_participant()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_draw_status text;
  v_closes_at timestamptz;
  v_verified_at timestamptz;
begin
  if coalesce(new.raw_user_meta_data ->> 'secret_santa_registration', 'false') <> 'true' then
    return new;
  end if;
  select d.status, c.registration_closes_at into v_draw_status, v_closes_at
    from public.draw_status d cross join public.campaign_settings c
    where d.id = true and c.id = true for update of d;
  if new.email_confirmed_at is not null and new.email_confirmed_at <= v_closes_at and v_draw_status = 'open' then
    v_verified_at := new.email_confirmed_at;
  end if;
  insert into public.participants (id, first_name, last_name, email, course, wishlist, verified_at)
  values (new.id, btrim(new.raw_user_meta_data ->> 'first_name'), btrim(new.raw_user_meta_data ->> 'last_name'),
    lower(new.email), upper(new.raw_user_meta_data ->> 'course'), coalesce(new.raw_user_meta_data ->> 'wishlist', ''), v_verified_at);
  if v_verified_at is not null then
    insert into public.email_jobs (participant_id, kind) values (new.id, 'confirmation') on conflict (participant_id, kind) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists secret_santa_create_participant on auth.users;
create trigger secret_santa_create_participant
after insert on auth.users for each row execute function public.create_secret_santa_participant();

create or replace function public.mark_secret_santa_verified()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_draw_status text;
  v_closes_at timestamptz;
  v_registration_enabled boolean;
  v_activation_approved boolean;
begin
  if coalesce(new.raw_user_meta_data ->> 'secret_santa_registration', 'false') <> 'true' then
    return new;
  end if;
  if old.email_confirmed_at is null and new.email_confirmed_at is not null then
    select registration_closes_at, registration_enabled, activation_approved
      into v_closes_at, v_registration_enabled, v_activation_approved
      from public.campaign_settings where id = true for share;
    select status into v_draw_status from public.draw_status where id = true for update;
    if v_draw_status = 'open' and v_registration_enabled and v_activation_approved and new.email_confirmed_at <= v_closes_at then
      update public.participants set verified_at = new.email_confirmed_at where id = new.id;
      insert into public.email_jobs (participant_id, kind)
        select id, 'confirmation' from public.participants where id = new.id
        on conflict (participant_id, kind) do nothing;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists secret_santa_mark_verified on auth.users;
create trigger secret_santa_mark_verified
after update of email_confirmed_at on auth.users for each row execute function public.mark_secret_santa_verified();

create or replace function public.prevent_secret_santa_email_change()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if old.email is distinct from new.email and exists (select 1 from public.participants where id = old.id) then
    raise exception 'L’email usata per l’iscrizione non può essere modificata';
  end if;
  return new;
end;
$$;

drop trigger if exists secret_santa_prevent_email_change on auth.users;
create trigger secret_santa_prevent_email_change
before update of email on auth.users for each row execute function public.prevent_secret_santa_email_change();

create or replace function public.consume_registration_attempt(p_email_hash text, p_ip_hash text)
returns boolean
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_key text;
  v_email_count integer;
  v_ip_count integer;
begin
  if p_email_hash is null or p_ip_hash is null then return false; end if;
  for v_key in select distinct k from unnest(array[p_email_hash, p_ip_hash]) as keys(k) order by k loop
    perform pg_advisory_xact_lock(hashtext(v_key));
  end loop;
  insert into public.registration_rate_limits as r (key_hash, window_started_at, attempts)
    values (p_email_hash, now(), 1)
    on conflict (key_hash) do update set
      attempts = case when r.window_started_at < now() - interval '1 hour' then 1 else r.attempts + 1 end,
      window_started_at = case when r.window_started_at < now() - interval '1 hour' then now() else r.window_started_at end
    returning attempts into v_email_count;
  insert into public.registration_rate_limits as r (key_hash, window_started_at, attempts)
    values (p_ip_hash, now(), 1)
    on conflict (key_hash) do update set
      attempts = case when r.window_started_at < now() - interval '1 hour' then 1 else r.attempts + 1 end,
      window_started_at = case when r.window_started_at < now() - interval '1 hour' then now() else r.window_started_at end
    returning attempts into v_ip_count;
  return v_email_count <= 5 and v_ip_count <= 30;
end;
$$;

create or replace function public.commit_secret_santa_draw(p_rows jsonb)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_state public.draw_status%rowtype;
  v_count integer;
  v_rows integer;
begin
  select * into v_state from public.draw_status where id = true for update;
  if v_state.status = 'drawn' then
    return jsonb_build_object('created', false, 'status', 'drawn', 'drawn_at', v_state.drawn_at);
  end if;
  if now() < (select registration_closes_at from public.campaign_settings where id = true) then
    raise exception 'Le iscrizioni non sono ancora chiuse';
  end if;
  select count(*) into v_count from public.participants where verified_at is not null;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'Formato di estrazione non valido'; end if;
  v_rows := jsonb_array_length(p_rows);
  if v_count < 2 then raise exception 'Servono almeno due partecipanti verificati'; end if;
  if v_rows <> v_count then raise exception 'Numero di assegnazioni non valido'; end if;
  if (select count(distinct (x ->> 'giver_id')) from jsonb_array_elements(p_rows) as t(x)) <> v_count
     or (select count(distinct (x ->> 'receiver_id')) from jsonb_array_elements(p_rows) as t(x)) <> v_count then
    raise exception 'Le assegnazioni contengono partecipanti duplicati';
  end if;
  if exists (select 1 from jsonb_array_elements(p_rows) as t(x) where x ->> 'giver_id' = x ->> 'receiver_id') then
    raise exception 'Una persona non può essere assegnata a sé stessa';
  end if;
  if exists (
    select id from public.participants where verified_at is not null
    except select (x ->> 'giver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
  ) or exists (
    select (x ->> 'giver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
    except select id from public.participants where verified_at is not null
  ) or exists (
    select id from public.participants where verified_at is not null
    except select (x ->> 'receiver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
  ) or exists (
    select (x ->> 'receiver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
    except select id from public.participants where verified_at is not null
  ) then
    raise exception 'Le assegnazioni non coprono i partecipanti verificati';
  end if;
  insert into public.draw_assignments (giver_id, receiver_id)
    select (x ->> 'giver_id')::uuid, (x ->> 'receiver_id')::uuid from jsonb_array_elements(p_rows) as t(x);
  insert into public.reveal_tokens (participant_id, token_hash, token_ciphertext, token_iv)
    select (x ->> 'giver_id')::uuid, x ->> 'token_hash', x ->> 'token_ciphertext', x ->> 'token_iv'
    from jsonb_array_elements(p_rows) as t(x);
  insert into public.email_jobs (participant_id, kind)
    select (x ->> 'giver_id')::uuid, 'reveal' from jsonb_array_elements(p_rows) as t(x)
    on conflict (participant_id, kind) do nothing;
  update public.draw_status set status = 'drawn', drawn_at = now(), participant_count = v_count where id = true;
  return jsonb_build_object('created', true, 'status', 'drawn', 'drawn_at', now());
end;
$$;

create or replace function public.claim_secret_santa_email_jobs(p_limit integer default 50)
returns table (job_id uuid, participant_id uuid, kind text)
language sql security definer
set search_path = public, pg_temp
as $$
  with picked as (
    select e.id from public.email_jobs e
    where e.kind in ('confirmation', 'reveal') and (e.status in ('pending', 'error') or (e.status = 'sending' and e.updated_at < now() - interval '10 minutes'))
    order by e.created_at limit greatest(1, least(p_limit, 100)) for update skip locked
  ), claimed as (
    update public.email_jobs e set status = 'sending', attempts = e.attempts + 1,
      updated_at = now(), last_error = null
    from picked p where e.id = p.id
    returning e.id, e.participant_id, e.kind
  )
  select claimed.id, claimed.participant_id, claimed.kind from claimed;
$$;

alter table public.participants enable row level security;
alter table public.admin_users enable row level security;
alter table public.registration_rate_limits enable row level security;
alter table public.registration_intents enable row level security;
alter table public.campaign_settings enable row level security;
alter table public.draw_status enable row level security;
alter table public.draw_assignments enable row level security;
alter table public.reveal_tokens enable row level security;
alter table public.email_jobs enable row level security;

drop policy if exists "Participants can read their own registration" on public.participants;
create policy "Participants can read their own registration" on public.participants
  for select to authenticated using ((select auth.uid()) = id);

revoke all on public.participants, public.admin_users, public.registration_rate_limits,
  public.registration_intents,
  public.campaign_settings, public.draw_status, public.draw_assignments,
  public.reveal_tokens, public.email_jobs from anon, authenticated;
grant select on public.participants to authenticated;
grant all on public.participants, public.admin_users, public.registration_rate_limits,
  public.registration_intents, public.campaign_settings, public.draw_status,
  public.draw_assignments, public.reveal_tokens, public.email_jobs to service_role;

revoke execute on function public.registration_is_open() from public, anon, authenticated;
revoke execute on function public.validate_secret_santa_signup() from public, anon, authenticated;
revoke execute on function public.create_secret_santa_participant() from public, anon, authenticated;
revoke execute on function public.mark_secret_santa_verified() from public, anon, authenticated;
revoke execute on function public.prevent_secret_santa_email_change() from public, anon, authenticated;
revoke execute on function public.consume_registration_attempt(text, text) from public, anon, authenticated;
revoke execute on function public.commit_secret_santa_draw(jsonb) from public, anon, authenticated;
revoke execute on function public.claim_secret_santa_email_jobs(integer) from public, anon, authenticated;
grant execute on function public.consume_registration_attempt(text, text) to service_role;
grant execute on function public.commit_secret_santa_draw(jsonb) to service_role;
grant execute on function public.claim_secret_santa_email_jobs(integer) to service_role;
