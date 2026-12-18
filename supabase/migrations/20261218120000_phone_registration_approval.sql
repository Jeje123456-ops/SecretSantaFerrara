-- Phone OTP based registration and manual participant approval.
-- Existing participant rows and their legacy draw data are preserved.

alter table public.participants
  add column if not exists phone text,
  add column if not exists status text not null default 'PENDING',
  add column if not exists phone_verified_at timestamptz,
  add column if not exists approved_at timestamptz,
  add column if not exists rejected_at timestamptz;

alter table public.participants drop constraint if exists participants_status_check;
alter table public.participants add constraint participants_status_check
  check (status in ('PENDING', 'APPROVED', 'REJECTED'));

-- Preserve the former meaning of verified participants; leave unverified legacy
-- records pending so they cannot silently enter the draw.
update public.participants
set status = case when verified_at is null then 'PENDING' else 'APPROVED' end,
    approved_at = case when verified_at is null then null else coalesce(approved_at, verified_at) end;

alter table public.participants alter column course drop not null;
create unique index if not exists participants_phone_unique
  on public.participants (phone) where phone is not null;

alter table public.registration_intents
  add column if not exists phone text,
  add column if not exists first_name text,
  add column if not exists last_name text;
create index if not exists registration_intents_phone_expiry_idx
  on public.registration_intents (phone, expires_at);

alter table public.email_jobs drop constraint if exists email_jobs_kind_check;
alter table public.email_jobs add constraint email_jobs_kind_check
  check (kind in ('verification', 'approval_request', 'confirmation', 'reveal'));

create or replace function public.validate_secret_santa_signup()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_first text := btrim(coalesce(new.raw_user_meta_data ->> 'first_name', ''));
  v_last text := btrim(coalesce(new.raw_user_meta_data ->> 'last_name', ''));
  v_email text := lower(btrim(coalesce(new.raw_user_meta_data ->> 'personal_email', '')));
  v_phone text := coalesce(new.phone, '');
  v_intent text := coalesce(new.raw_user_meta_data ->> 'registration_intent', '');
  v_intent_valid boolean := false;
  v_registration_open boolean := false;
  v_draw_status text;
begin
  if coalesce(new.raw_user_meta_data ->> 'secret_santa_registration', 'false') <> 'true' then
    return new;
  end if;
  if v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'Inserisci un numero di telefono internazionale valido';
  end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' or char_length(v_email) > 254 then
    raise exception 'Inserisci un indirizzo email personale valido';
  end if;
  if char_length(v_first) not between 1 and 70 or char_length(v_last) not between 1 and 70 then
    raise exception 'Nome e cognome sono obbligatori';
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
  update public.registration_intents
    set consumed_at = now()
    where intent_token = v_intent and phone = v_phone and lower(email) = v_email
      and first_name = v_first and last_name = v_last
      and consumed_at is null and expires_at > now()
    returning true into v_intent_valid;
  if not coalesce(v_intent_valid, false) then
    raise exception 'Richiesta di iscrizione non valida o scaduta';
  end if;
  if exists (select 1 from public.participants where phone = v_phone or lower(email) = v_email) then
    raise exception 'Telefono o email già associati a una richiesta';
  end if;
  new.raw_user_meta_data := jsonb_build_object(
    'secret_santa_registration', true,
    'registration_intent', v_intent
  );
  return new;
end;
$$;

-- A phone-auth user is not a participant until Supabase confirms the SMS OTP.
create or replace function public.create_secret_santa_participant()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  return new;
end;
$$;

drop trigger if exists secret_santa_mark_verified on auth.users;
drop trigger if exists secret_santa_mark_phone_verified on auth.users;
create or replace function public.mark_secret_santa_phone_verified()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_draw_status text;
  v_closes_at timestamptz;
  v_registration_enabled boolean;
  v_activation_approved boolean;
  v_first text;
  v_last text;
  v_email text;
  v_intent text := coalesce(new.raw_user_meta_data ->> 'registration_intent', '');
begin
  if old.phone_confirmed_at is not null or new.phone_confirmed_at is null
     or coalesce(new.raw_user_meta_data ->> 'secret_santa_registration', 'false') <> 'true' then
    return new;
  end if;
  select registration_closes_at, registration_enabled, activation_approved
    into v_closes_at, v_registration_enabled, v_activation_approved
    from public.campaign_settings where id = true for share;
  select status into v_draw_status from public.draw_status where id = true for update;
  if v_draw_status <> 'open' or not v_registration_enabled or not v_activation_approved
     or new.phone_confirmed_at > v_closes_at then
    raise exception 'La richiesta non può essere registrata: le iscrizioni sono chiuse';
  end if;

  select first_name, last_name, lower(email)
    into v_first, v_last, v_email
    from public.registration_intents
    where intent_token = v_intent and phone = new.phone
      and consumed_at is not null and expires_at > now()
    for update;
  if not found then
    raise exception 'Richiesta SMS non valida o scaduta';
  end if;
  if exists (select 1 from public.participants where phone = new.phone or lower(email) = v_email) then
    raise exception 'Telefono o email già associati a una richiesta';
  end if;

  insert into public.participants
    (id, first_name, last_name, email, phone, course, wishlist, verified_at, phone_verified_at, status)
  values
    (new.id,
     v_first,
     v_last,
     v_email,
     new.phone, null, '', new.phone_confirmed_at, new.phone_confirmed_at, 'PENDING');

  insert into public.email_jobs (participant_id, kind)
  values (new.id, 'approval_request')
  on conflict (participant_id, kind) do nothing;
  delete from public.registration_intents where intent_token = v_intent;
  new.raw_user_meta_data := '{}'::jsonb;
  return new;
end;
$$;

create trigger secret_santa_mark_phone_verified
before update of phone_confirmed_at on auth.users
for each row execute function public.mark_secret_santa_phone_verified();

create or replace function public.prevent_secret_santa_profile_change()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.participants where id = old.id)
     and (old.phone is distinct from new.phone
       or old.raw_user_meta_data ->> 'first_name' is distinct from new.raw_user_meta_data ->> 'first_name'
       or old.raw_user_meta_data ->> 'last_name' is distinct from new.raw_user_meta_data ->> 'last_name'
       or old.raw_user_meta_data ->> 'personal_email' is distinct from new.raw_user_meta_data ->> 'personal_email') then
    raise exception 'I dati della richiesta Secret Santa non sono modificabili';
  end if;
  return new;
end;
$$;
drop trigger if exists secret_santa_prevent_profile_change on auth.users;
create trigger secret_santa_prevent_profile_change
before update of phone, raw_user_meta_data on auth.users
for each row execute function public.prevent_secret_santa_profile_change();

create or replace function public.review_secret_santa_participant(p_participant_id uuid, p_status text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if p_status not in ('APPROVED', 'REJECTED') then
    raise exception 'Stato di approvazione non valido';
  end if;
  update public.participants
    set status = p_status,
        approved_at = case when p_status = 'APPROVED' then now() else null end,
        rejected_at = case when p_status = 'REJECTED' then now() else null end
    where id = p_participant_id and status = 'PENDING'
    returning id into v_id;
  if v_id is null then
    raise exception 'La richiesta non è più in attesa di approvazione';
  end if;
  if p_status = 'APPROVED' then
    insert into public.email_jobs (participant_id, kind)
    values (v_id, 'confirmation')
    on conflict (participant_id, kind) do nothing;
  end if;
  return jsonb_build_object('participant_id', v_id, 'status', p_status);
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
  select count(*) into v_count from public.participants where status = 'APPROVED' and verified_at is not null;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'Formato di estrazione non valido'; end if;
  v_rows := jsonb_array_length(p_rows);
  if v_count < 2 then raise exception 'Servono almeno due partecipanti approvati'; end if;
  if v_rows <> v_count then raise exception 'Numero di assegnazioni non valido'; end if;
  if (select count(distinct (x ->> 'giver_id')) from jsonb_array_elements(p_rows) as t(x)) <> v_count
     or (select count(distinct (x ->> 'receiver_id')) from jsonb_array_elements(p_rows) as t(x)) <> v_count then
    raise exception 'Le assegnazioni contengono partecipanti duplicati';
  end if;
  if exists (select 1 from jsonb_array_elements(p_rows) as t(x) where x ->> 'giver_id' = x ->> 'receiver_id') then
    raise exception 'Una persona non può essere assegnata a sé stessa';
  end if;
  if exists (
    select id from public.participants where status = 'APPROVED' and verified_at is not null
    except select (x ->> 'giver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
  ) or exists (
    select (x ->> 'giver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
    except select id from public.participants where status = 'APPROVED' and verified_at is not null
  ) or exists (
    select id from public.participants where status = 'APPROVED' and verified_at is not null
    except select (x ->> 'receiver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
  ) or exists (
    select (x ->> 'receiver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
    except select id from public.participants where status = 'APPROVED' and verified_at is not null
  ) then
    raise exception 'Le assegnazioni non coprono i partecipanti approvati';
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
    where e.kind in ('approval_request', 'confirmation', 'reveal')
      and (e.status in ('pending', 'error') or (e.status = 'sending' and e.updated_at < now() - interval '10 minutes'))
    order by e.created_at limit greatest(1, least(p_limit, 100)) for update skip locked
  ), claimed as (
    update public.email_jobs e set status = 'sending', attempts = e.attempts + 1,
      updated_at = now(), last_error = null
    from picked p where e.id = p.id
    returning e.id, e.participant_id, e.kind
  )
  select claimed.id, claimed.participant_id, claimed.kind from claimed;
$$;

revoke execute on function public.mark_secret_santa_phone_verified() from public, anon, authenticated;
revoke execute on function public.prevent_secret_santa_profile_change() from public, anon, authenticated;
revoke execute on function public.review_secret_santa_participant(uuid, text) from public, anon, authenticated;
grant execute on function public.review_secret_santa_participant(uuid, text) to service_role;
grant execute on function public.claim_secret_santa_email_jobs(integer) to service_role;
grant execute on function public.commit_secret_santa_draw(jsonb) to service_role;
