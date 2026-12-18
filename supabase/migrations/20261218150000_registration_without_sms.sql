-- Participant registration no longer uses Supabase Phone Auth or SMS OTP.
-- Participant identity is independent from Auth users; admin email login stays unchanged.

alter table public.participants
  drop constraint if exists participants_id_fkey,
  alter column id set default gen_random_uuid();

drop trigger if exists secret_santa_validate_signup on auth.users;
drop trigger if exists secret_santa_create_participant on auth.users;
drop trigger if exists secret_santa_mark_verified on auth.users;
drop trigger if exists secret_santa_prevent_email_change on auth.users;
drop trigger if exists secret_santa_mark_phone_verified on auth.users;
drop trigger if exists secret_santa_prevent_profile_change on auth.users;

drop function if exists public.validate_secret_santa_signup();
drop function if exists public.create_secret_santa_participant();
drop function if exists public.mark_secret_santa_verified();
drop function if exists public.prevent_secret_santa_email_change();
drop function if exists public.mark_secret_santa_phone_verified();
drop function if exists public.prevent_secret_santa_profile_change();

create or replace function public.register_secret_santa_participant(
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone text,
  p_course text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_first text := btrim(coalesce(p_first_name, ''));
  v_last text := btrim(coalesce(p_last_name, ''));
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_course text := upper(btrim(coalesce(p_course, '')));
  v_registration_open boolean := false;
  v_draw_status text;
  v_id uuid;
begin
  if char_length(v_first) not between 1 and 70 or char_length(v_last) not between 1 and 70 then
    raise exception 'Nome e cognome sono obbligatori';
  end if;
  if char_length(v_email) > 254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception 'Inserisci un indirizzo email personale valido';
  end if;
  if v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'Inserisci un numero di telefono internazionale valido';
  end if;
  if v_course not in ('DIURNO', 'SERALE') then
    raise exception 'Seleziona il turno frequentato';
  end if;

  select activation_approved and registration_enabled and now() <= registration_closes_at
    into v_registration_open
    from public.campaign_settings where id = true for share;
  select status into v_draw_status from public.draw_status where id = true for update;
  if not coalesce(v_registration_open, false) or v_draw_status is distinct from 'open' then
    raise exception 'Le iscrizioni non sono attive o sono chiuse';
  end if;
  if exists (select 1 from public.participants where phone = v_phone or lower(email) = v_email) then
    raise exception 'Telefono o email già associati a una richiesta';
  end if;

  insert into public.participants (first_name, last_name, email, phone, course, wishlist, status)
  values (v_first, v_last, v_email, v_phone, v_course, '', 'PENDING')
  returning id into v_id;

  insert into public.email_jobs (participant_id, kind)
  values (v_id, 'approval_request')
  on conflict (participant_id, kind) do nothing;

  return jsonb_build_object('participant_id', v_id, 'status', 'PENDING');
end;
$$;

revoke execute on function public.register_secret_santa_participant(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.register_secret_santa_participant(text, text, text, text, text) to service_role;

create or replace function public.commit_secret_santa_draw(p_rows jsonb)
returns jsonb
language plpgsql
security definer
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
  select count(*) into v_count from public.participants where status = 'APPROVED';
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
    select id from public.participants where status = 'APPROVED'
    except select (x ->> 'giver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
  ) or exists (
    select (x ->> 'giver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
    except select id from public.participants where status = 'APPROVED'
  ) or exists (
    select id from public.participants where status = 'APPROVED'
    except select (x ->> 'receiver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
  ) or exists (
    select (x ->> 'receiver_id')::uuid from jsonb_array_elements(p_rows) as t(x)
    except select id from public.participants where status = 'APPROVED'
  ) then
    raise exception 'Le assegnazioni non coprono i partecipanti approvati';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_rows) as t(x)
    join public.participants giver on giver.id = (x ->> 'giver_id')::uuid
    join public.participants receiver on receiver.id = (x ->> 'receiver_id')::uuid
    where giver.course is null or receiver.course is null
  ) then
    raise exception 'Assegna Diurno o Serale a ogni partecipante approvato prima dell’estrazione';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_rows) as t(x)
    join public.participants giver on giver.id = (x ->> 'giver_id')::uuid
    join public.participants receiver on receiver.id = (x ->> 'receiver_id')::uuid
    where giver.course is distinct from receiver.course
  ) then
    raise exception 'Gli abbinamenti devono restare all’interno dello stesso turno';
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

revoke execute on function public.commit_secret_santa_draw(jsonb) from public, anon, authenticated;
grant execute on function public.commit_secret_santa_draw(jsonb) to service_role;
