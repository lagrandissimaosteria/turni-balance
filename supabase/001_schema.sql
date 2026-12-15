-- =====================================================================
-- Turni Balance — schema iniziale (Supabase / Postgres 15+)
-- Progetto: account info@osteriadelcinema.it (temporaneo, poi migrazione
-- nel progetto unico del gruppo).
-- Idempotente dove possibile: si può rieseguire su un progetto vuoto.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 1. Tabelle
-- ---------------------------------------------------------------------

-- Sedi (Osteria, Portland, Cinema, Nobel) e servizi tipo per giorno
create table if not exists public.venues (
  id          text primary key,                 -- 'osteria','portland','cinema','nobel'
  name        text not null,
  short_name  text not null,
  color       text not null default '#555555',
  sort        int  not null default 0,
  -- servizi della settimana: [{key,label,weekday(0=dom..6=sab),start,end}]
  services    jsonb not null default '[]'::jsonb,
  -- fabbisogno minimo per servizio: {"cameriere":2,"sommelier":1,...}
  staffing    jsonb not null default '{}'::jsonb,
  -- giorni chiusi straordinari: ["2026-12-24", ...]
  closed_days jsonb not null default '[]'::jsonb,
  active      boolean not null default true
);

-- Personale. user_id si collega da solo al primo accesso (stessa email).
create table if not exists public.staff (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid unique references auth.users(id) on delete set null,
  email         text unique,
  phone         text unique,                       -- formato internazionale, es. +393401234567
  name          text not null,
  app_role      text not null default 'staff' check (app_role in ('admin','staff')),
  job_role      text check (job_role in ('cameriere','sommelier','maitre','cuoco','lavapiatti','bar')),
  area          text generated always as
                  (case when job_role in ('cuoco','lavapiatti') then 'cucina' else 'sala' end) stored,
  venues        text[] not null default '{}',
  weekly_hours  numeric(5,2),
  on_call       boolean not null default false,  -- "a chiamata"
  color         text not null default '#888888',
  active        boolean not null default true,
  active_from   date,
  sort          int not null default 99,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists staff_email_lower_uq on public.staff (lower(email));
alter table public.staff add column if not exists phone text;
create unique index if not exists staff_phone_uq on public.staff (phone) where phone is not null;

-- Turni. staff_id NULL + is_open = turno scoperto pubblicato al team.
create table if not exists public.shifts (
  id          uuid primary key default gen_random_uuid(),
  venue_id    text not null references public.venues(id),
  day         date not null,
  service_key text not null,                       -- es. 'dinner','lunch','sunL'
  start_time  time,
  end_time    time,
  staff_id    uuid references public.staff(id) on delete restrict,   -- chi ha turni si disattiva, non si cancella
  job_role    text,                                -- ruolo richiesto (per i turni aperti)
  status      text not null default 'assigned'
              check (status in ('assigned','open','leave','off')),  -- leave = ferie
  note        text,
  created_by  uuid default auth.uid(),
  updated_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint shifts_open_has_no_staff check (status <> 'open' or staff_id is null),
  constraint shifts_assigned_has_staff check (status = 'open' or staff_id is not null)
);
create index if not exists shifts_day_idx on public.shifts (day);
create index if not exists shifts_staff_day_idx on public.shifts (staff_id, day);
create index if not exists shifts_venue_day_idx on public.shifts (venue_id, day);

-- Disponibilità ricorrenti (es. semestre: martedì 13–24)
create table if not exists public.availability_rules (
  id          uuid primary key default gen_random_uuid(),
  staff_id    uuid not null references public.staff(id) on delete cascade,
  weekday     int  not null check (weekday between 0 and 6),   -- 0 = domenica
  start_time  time not null,
  end_time    time not null,                                   -- 00:00 = mezzanotte
  valid_from  date,
  valid_to    date,
  note        text,
  created_at  timestamptz not null default now()
);
create index if not exists avail_rules_staff_idx on public.availability_rules (staff_id);

-- Eccezioni puntuali: disponibile / non disponibile in un intervallo di date
create table if not exists public.availability_exceptions (
  id          uuid primary key default gen_random_uuid(),
  staff_id    uuid not null references public.staff(id) on delete cascade,
  date_from   date not null,
  date_to     date not null,
  kind        text not null check (kind in ('available','unavailable')),
  start_time  time,          -- NULL = tutto il giorno
  end_time    time,
  note        text,
  created_at  timestamptz not null default now(),
  constraint avail_exc_range check (date_to >= date_from)
);
create index if not exists avail_exc_staff_idx on public.availability_exceptions (staff_id, date_from);

-- Note e promemoria della settimana per sede
create table if not exists public.week_notes (
  venue_id    text not null references public.venues(id),
  week_start  date not null,                       -- martedì
  memo        text not null default '',
  day_notes   jsonb not null default '{}'::jsonb,  -- {"2026-12-16":"..."}
  updated_at  timestamptz not null default now(),
  primary key (venue_id, week_start)
);

-- Notifiche in app
create table if not exists public.notifications (
  id          bigserial primary key,
  staff_id    uuid not null references public.staff(id) on delete cascade,
  kind        text not null,
  title       text not null,
  body        text,
  link        jsonb,
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists notifications_staff_idx on public.notifications (staff_id, created_at desc);

-- Storico: chi ha fatto cosa (scritto solo dai trigger)
create table if not exists public.audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor_id    uuid,
  actor_name  text,
  table_name  text not null,
  row_id      text,
  action      text not null,          -- INSERT / UPDATE / DELETE
  old_data    jsonb,
  new_data    jsonb
);
create index if not exists audit_log_at_idx on public.audit_log (at desc);
create index if not exists audit_log_row_idx on public.audit_log (table_name, row_id);

-- Richieste dei dipendenti. Un solo modello per tutti i tipi:
--   claim  = prendere un turno aperto           (shift_id = turno aperto)
--   swap   = scambio con un collega              (shift_id = mio turno, target_shift_id = suo turno, peer_id = collega)
--   cover  = un collega copre il mio turno       (shift_id = mio turno, peer_id = collega)
--   give   = cedo il mio turno, diventa aperto   (shift_id = mio turno)
--   leave  = ferie                                (date_from, date_to)   — nessun motivo, per privacy
--   permit = permesso di alcune ore               (shift_id, start_time, end_time) — nessun motivo
-- Percorso: pending_peer (se serve il collega) → pending_admin → approved / rejected.
-- Il collega può rifiutare (declined); chi chiede può ritirare (withdrawn); senza risposta del collega scade (expired).
create table if not exists public.requests (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null check (kind in ('claim','swap','cover','give','leave','permit')),
  requester_id     uuid not null references public.staff(id) on delete cascade,
  shift_id         uuid references public.shifts(id) on delete cascade,
  target_shift_id  uuid references public.shifts(id) on delete cascade,
  peer_id          uuid references public.staff(id) on delete cascade,
  date_from        date,
  date_to          date,
  start_time       time,
  end_time         time,
  message          text,
  status           text not null default 'pending_admin'
                   check (status in ('pending_peer','pending_admin','approved','rejected','declined','withdrawn','expired')),
  peer_answered_at timestamptz,
  expires_at       timestamptz,
  decided_by       uuid,
  decided_at       timestamptz,
  created_at       timestamptz not null default now(),
  constraint req_no_reason_for_absence check (kind not in ('leave','permit') or message is null),
  constraint req_leave_dates  check (kind <> 'leave'  or (date_from is not null and date_to is not null and date_to >= date_from)),
  constraint req_permit_hours check (kind <> 'permit' or (shift_id is not null and start_time is not null and end_time is not null)),
  constraint req_shift_needed check (kind = 'leave' or shift_id is not null),
  constraint req_swap_fields  check (kind <> 'swap'  or (target_shift_id is not null and peer_id is not null)),
  constraint req_cover_fields check (kind <> 'cover' or peer_id is not null)
);
create index if not exists requests_requester_idx on public.requests (requester_id, created_at desc);
create index if not exists requests_peer_idx on public.requests (peer_id) where peer_id is not null;
create index if not exists requests_status_idx on public.requests (status);
create unique index if not exists requests_one_open_per_shift
  on public.requests (requester_id, shift_id, kind) where status in ('pending_peer','pending_admin');

-- Mesi definitivi: il team vede sempre anche la bozza; il 6 di ogni mese si rende
-- definitivo il mese successivo. Gli avvisi sui cambi partono solo per i mesi definitivi.
create table if not exists public.month_publication (
  month        date primary key check (extract(day from month) = 1),   -- primo giorno del mese
  published_at timestamptz not null default now(),
  published_by uuid default auth.uid()
);

-- ---------------------------------------------------------------------
-- 2. Funzioni di supporto (security definer, search_path fisso)
-- ---------------------------------------------------------------------

create or replace function public.my_staff_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.staff where user_id = auth.uid() and active
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff
                 where user_id = auth.uid() and active and app_role = 'admin')
$$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and active)
$$;

revoke all on function public.my_staff_id(), public.is_admin(), public.is_member() from public, anon;
grant execute on function public.my_staff_id(), public.is_admin(), public.is_member() to authenticated;

-- updated_at automatico
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  if tg_table_name = 'shifts' then new.updated_by := auth.uid(); end if;
  return new;
end $$;

drop trigger if exists staff_touch on public.staff;
create trigger staff_touch before update on public.staff
  for each row execute function public.touch_updated_at();
drop trigger if exists shifts_touch on public.shifts;
create trigger shifts_touch before update on public.shifts
  for each row execute function public.touch_updated_at();
drop trigger if exists week_notes_touch on public.week_notes;
create trigger week_notes_touch before update on public.week_notes
  for each row execute function public.touch_updated_at();

-- Collegamento automatico account ↔ scheda personale (stessa email)
create or replace function public.link_staff_on_signup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.staff set user_id = new.id
   where user_id is null
     and ((email is not null and new.email is not null and lower(email) = lower(new.email))
       or (phone is not null and new.phone is not null
           and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(new.phone, '[^0-9]', '', 'g')));
  return new;
end $$;

drop trigger if exists on_auth_user_created_link_staff on auth.users;
create trigger on_auth_user_created_link_staff
  after insert on auth.users
  for each row execute function public.link_staff_on_signup();

-- ---------------------------------------------------------------------
-- 3. Storico (audit) su tutte le tabelle operative
-- ---------------------------------------------------------------------
create or replace function public.audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_id   text;
begin
  select name into v_name from public.staff where user_id = auth.uid();
  if tg_op = 'DELETE' then
    v_id := coalesce(to_jsonb(old)->>'id', to_jsonb(old)->>'venue_id' || '/' || coalesce(to_jsonb(old)->>'week_start',''));
    insert into public.audit_log(actor_id, actor_name, table_name, row_id, action, old_data)
    values (auth.uid(), coalesce(v_name, 'sistema'), tg_table_name, v_id, tg_op, to_jsonb(old));
    return old;
  else
    v_id := coalesce(to_jsonb(new)->>'id', to_jsonb(new)->>'venue_id' || '/' || coalesce(to_jsonb(new)->>'week_start',''));
    if tg_op = 'UPDATE' and to_jsonb(new) - 'updated_at' - 'updated_by' = to_jsonb(old) - 'updated_at' - 'updated_by' then
      return new;  -- nessuna modifica reale
    end if;
    insert into public.audit_log(actor_id, actor_name, table_name, row_id, action, old_data, new_data)
    values (auth.uid(), coalesce(v_name, 'sistema'), tg_table_name, v_id, tg_op,
            case when tg_op = 'UPDATE' then to_jsonb(old) end, to_jsonb(new));
    return new;
  end if;
end $$;

do $$
declare t text;
begin
  foreach t in array array['staff','shifts','availability_rules','availability_exceptions',
                           'requests','week_notes','month_publication','venues'] loop
    execute format('drop trigger if exists %I_audit on public.%I', t, t);
    execute format('create trigger %I_audit after insert or update or delete on public.%I
                    for each row execute function public.audit_trigger()', t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 4. Settimane pubblicate e regole di compatibilità
-- ---------------------------------------------------------------------

-- le ferie approvate diventano assenze legate alla richiesta (non modificabili dal dipendente)
alter table public.availability_exceptions
  add column if not exists leave_request_id uuid references public.requests(id) on delete cascade;

-- martedì della settimana operativa che contiene il giorno
create or replace function public.week_of(p_day date) returns date
language sql immutable as $$
  select p_day - ((extract(dow from p_day)::int + 5) % 7)
$$;

-- il mese del giorno è definitivo?
create or replace function public.is_final(p_day date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.month_publication
                 where month = date_trunc('month', p_day)::date)
$$;

-- intervallo orario di un turno (se mancano gli orari: tutto il giorno)
create or replace function public.shift_range(p_day date, p_start time, p_end time) returns tsrange
language sql immutable as $$
  select case
    when p_start is null or p_end is null then tsrange(p_day::timestamp, (p_day + 1)::timestamp)
    when p_end <= p_start then tsrange(p_day + p_start, (p_day + 1) + p_end)
    else tsrange(p_day + p_start, p_day + p_end)
  end
$$;

-- Può questa persona fare questo turno? NULL = sì, altrimenti il motivo.
-- p_ignore: turni della persona da non considerare (quelli che sta cedendo nello scambio)
create or replace function public.can_work(p_staff uuid, p_shift uuid, p_ignore uuid[] default '{}')
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_st public.staff%rowtype; v_sh public.shifts%rowtype; v_role text; v_r tsrange; v_o record;
begin
  select * into v_st from public.staff where id = p_staff;
  if not found or not v_st.active then return 'Persona non attiva'; end if;
  select * into v_sh from public.shifts where id = p_shift;
  if not found then return 'Turno inesistente'; end if;
  if not (v_sh.venue_id = any(v_st.venues)) then return 'Non lavora in questa sede'; end if;

  v_role := coalesce(v_sh.job_role, (select job_role from public.staff where id = v_sh.staff_id));
  if v_role is not null and v_st.job_role is distinct from v_role then return 'Ruolo diverso'; end if;

  if exists (select 1 from public.availability_exceptions e
              where e.staff_id = p_staff and e.kind = 'unavailable' and e.start_time is null
                and v_sh.day between e.date_from and e.date_to) then
    return 'In quel giorno risulta assente';
  end if;

  v_r := public.shift_range(v_sh.day, v_sh.start_time, v_sh.end_time);
  for v_o in
    select public.shift_range(s.day, s.start_time, s.end_time) as r
      from public.shifts s
     where s.staff_id = p_staff and s.status = 'assigned' and s.id <> p_shift
       and not (s.id = any(p_ignore))
       and s.day between v_sh.day - 1 and v_sh.day + 1
  loop
    if v_o.r && v_r then return 'Si sovrappone a un altro turno'; end if;
  end loop;
  return null;
end $$;

-- Solo un avviso, non un blocco: meno di 11 ore tra la fine di un turno e l'inizio del successivo
create or replace function public.rest_warning(p_staff uuid, p_shift uuid, p_ignore uuid[] default '{}')
returns text language sql stable security definer set search_path = public as $$
  with t as (select public.shift_range(day, start_time, end_time) r, day from public.shifts where id = p_shift)
  select 'Meno di 11 ore di riposo tra due turni'
    from public.shifts s, t
   where s.staff_id = p_staff and s.status = 'assigned' and s.id <> p_shift and not (s.id = any(p_ignore))
     and s.day between t.day - 1 and t.day + 1
     and not (public.shift_range(s.day, s.start_time, s.end_time) && t.r)
     and ( (upper(public.shift_range(s.day, s.start_time, s.end_time)) <= lower(t.r)
            and lower(t.r) - upper(public.shift_range(s.day, s.start_time, s.end_time)) < interval '11 hours')
        or (upper(t.r) <= lower(public.shift_range(s.day, s.start_time, s.end_time))
            and lower(public.shift_range(s.day, s.start_time, s.end_time)) - upper(t.r) < interval '11 hours'))
   limit 1
$$;

-- ---------------------------------------------------------------------
-- 5. Notifiche automatiche
-- ---------------------------------------------------------------------
create or replace function public.notify(p_staff uuid, p_kind text, p_title text, p_body text, p_link jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications(staff_id, kind, title, body, link)
  select p_staff, p_kind, p_title, p_body, p_link where p_staff is not null;
$$;

create or replace function public.notify_admins(p_kind text, p_title text, p_body text, p_link jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications(staff_id, kind, title, body, link)
  select id, p_kind, p_title, p_body, p_link from public.staff
   where app_role = 'admin' and active and id is distinct from public.my_staff_id();
$$;

create or replace function public.shift_label(p_shift uuid) returns text
language sql stable security definer set search_path = public as $$
  select to_char(s.day,'DD/MM') || ' · ' || v.short_name ||
         coalesce(' · ' || to_char(s.start_time,'HH24:MI') || '–' || to_char(s.end_time,'HH24:MI'), '')
    from public.shifts s join public.venues v on v.id = s.venue_id where s.id = p_shift
$$;

revoke all on function public.notify(uuid,text,text,text,jsonb), public.notify_admins(text,text,text,jsonb)
  from public, anon, authenticated;

-- Turni: avvisi solo per i mesi definitivi (in bozza nessuno spam); durante l'esecuzione di una richiesta
-- gli avvisi arrivano dalla richiesta stessa (flag turni.from_request).
create or replace function public.shifts_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_label text; v_flag boolean := coalesce(current_setting('turni.from_request', true), '') = '1';
  v_row public.shifts%rowtype := coalesce(new, old);
begin
  if v_row.day < current_date or not public.is_final(v_row.day) then
    return v_row;
  end if;
  v_label := public.shift_label(v_row.id);

  if tg_op = 'DELETE' then
    if old.staff_id is not null and old.status = 'assigned' then
      perform public.notify(old.staff_id, 'shift_removed', 'Turno tolto',
        to_char(old.day,'DD/MM') || ' · ' || old.venue_id, jsonb_build_object('day', old.day));
    end if;
    return old;
  end if;

  if new.status = 'open' and (tg_op = 'INSERT' or old.status <> 'open') then
    insert into public.notifications(staff_id, kind, title, body, link)
    select s.id, 'shift_open', 'Nuovo turno aperto', v_label, jsonb_build_object('shift', new.id, 'day', new.day)
      from public.staff s
     where s.active and new.venue_id = any(s.venues)
       and (new.job_role is null or s.job_role = new.job_role)
       and s.id is distinct from public.my_staff_id()
       and s.id is distinct from (case when tg_op = 'UPDATE' then old.staff_id end);
  end if;

  if not v_flag and new.status = 'assigned' and new.staff_id is not null
     and new.staff_id is distinct from public.my_staff_id()
     and (tg_op = 'INSERT' or old.staff_id is distinct from new.staff_id
          or old.start_time is distinct from new.start_time or old.end_time is distinct from new.end_time
          or old.day <> new.day or old.status <> new.status) then
    perform public.notify(new.staff_id,
      case when tg_op = 'INSERT' or old.staff_id is distinct from new.staff_id then 'shift_assigned' else 'shift_changed' end,
      case when tg_op = 'INSERT' or old.staff_id is distinct from new.staff_id then 'Nuovo turno' else 'Turno modificato' end,
      v_label, jsonb_build_object('shift', new.id, 'day', new.day));
  end if;

  if not v_flag and tg_op = 'UPDATE' and old.staff_id is not null
     and old.staff_id is distinct from new.staff_id and old.status = 'assigned' then
    perform public.notify(old.staff_id, 'shift_removed', 'Turno tolto', v_label, jsonb_build_object('day', new.day));
  end if;
  return new;
end $$;

drop trigger if exists shifts_notify_trg on public.shifts;
create trigger shifts_notify_trg after insert or update or delete on public.shifts
  for each row execute function public.shifts_notify();

create or replace function public.requests_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_me text; v_peer text; v_label text; v_link jsonb := jsonb_build_object('request', new.id);
begin
  select name into v_me from public.staff where id = new.requester_id;
  select name into v_peer from public.staff where id = new.peer_id;
  v_label := case
    when new.kind = 'leave' then to_char(new.date_from,'DD/MM') || ' – ' || to_char(new.date_to,'DD/MM')
    when new.kind = 'swap' then public.shift_label(new.shift_id) || ' ⇄ ' || public.shift_label(new.target_shift_id)
    when new.kind = 'permit' then public.shift_label(new.shift_id) || ' · ' ||
         to_char(new.start_time,'HH24:MI') || '–' || to_char(new.end_time,'HH24:MI')
    else public.shift_label(new.shift_id) end;

  if tg_op = 'INSERT' then
    if new.status = 'pending_peer' then
      perform public.notify(new.peer_id, 'request_peer',
        case new.kind when 'swap' then v_me || ' ti propone uno scambio' else v_me || ' ti chiede di coprire un turno' end,
        v_label, v_link);
    else
      perform public.notify_admins('request_new', v_me || case new.kind
          when 'claim' then ' chiede un turno aperto' when 'give' then ' cede un turno'
          when 'leave' then ' chiede ferie' when 'permit' then ' chiede un permesso' else ' fa una richiesta' end,
        v_label, v_link);
    end if;
    return new;
  end if;

  if new.status = old.status then return new; end if;

  if old.status = 'pending_peer' and new.status = 'pending_admin' then
    perform public.notify(new.requester_id, 'request_peer_ok', v_peer || ' ha accettato', 'Manca la conferma finale', v_link);
    perform public.notify_admins('request_new',
      case new.kind when 'swap' then 'Scambio da confermare: ' else 'Copertura da confermare: ' end || v_me || ' e ' || v_peer,
      v_label, v_link);
  elsif new.status = 'declined' then
    perform public.notify(new.requester_id, 'request_declined', v_peer || ' ha rifiutato', v_label, v_link);
  elsif new.status = 'expired' then
    perform public.notify(new.requester_id, 'request_expired', 'Richiesta scaduta senza risposta', v_label, v_link);
  elsif new.status = 'withdrawn' and old.status = 'pending_peer' then
    perform public.notify(new.peer_id, 'request_withdrawn', v_me || ' ha ritirato la richiesta', v_label, v_link);
  elsif new.status in ('approved','rejected') then
    perform public.notify(new.requester_id, 'request_' || new.status,
      case new.status when 'approved' then 'Richiesta confermata' else 'Richiesta non accolta' end, v_label, v_link);
    if new.peer_id is not null then
      perform public.notify(new.peer_id, 'request_' || new.status,
        case new.status when 'approved' then 'Cambio confermato' else 'Cambio non confermato' end, v_label, v_link);
    end if;
  end if;
  return new;
end $$;

drop trigger if exists requests_notify_trg on public.requests;
create trigger requests_notify_trg after insert or update on public.requests
  for each row execute function public.requests_notify();

-- Disponibilità: avvisa l'amministrazione quando un dipendente la cambia da sé
create or replace function public.availability_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_who text; v_staff uuid := coalesce(new.staff_id, old.staff_id);
begin
  if v_staff is distinct from public.my_staff_id() then return coalesce(new, old); end if;
  select name into v_who from public.staff where id = v_staff;
  perform public.notify_admins('availability', v_who || ' ha aggiornato le disponibilità',
                               null, jsonb_build_object('staff', v_staff));
  return coalesce(new, old);
end $$;

drop trigger if exists avail_rules_notify on public.availability_rules;
create trigger avail_rules_notify after insert or update or delete on public.availability_rules
  for each row execute function public.availability_notify();
drop trigger if exists avail_exc_notify on public.availability_exceptions;
create trigger avail_exc_notify after insert or update or delete on public.availability_exceptions
  for each row execute function public.availability_notify();

-- ---------------------------------------------------------------------
-- 6. Azioni (RPC). I dipendenti non scrivono mai turni o richieste direttamente.
-- ---------------------------------------------------------------------
create or replace function public.expire_requests() returns void
language sql security definer set search_path = public as $$
  update public.requests set status = 'expired'
   where status = 'pending_peer' and expires_at is not null and expires_at < now();
$$;

create or replace function public.assert_my_future_shift(p_shift uuid) returns public.shifts
language plpgsql stable security definer set search_path = public as $$
declare v public.shifts%rowtype;
begin
  select * into v from public.shifts where id = p_shift;
  if not found or v.staff_id is distinct from public.my_staff_id() or v.status <> 'assigned' then
    raise exception 'Questo turno non è tuo';
  end if;
  if v.day < current_date then raise exception 'Il turno è già passato'; end if;
  return v;
end $$;

-- prendere un turno aperto
create or replace function public.request_shift(p_shift uuid, p_message text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.my_staff_id(); v_sh public.shifts%rowtype; v_why text; v_id uuid;
begin
  if v_me is null then raise exception 'Accesso non autorizzato'; end if;
  select * into v_sh from public.shifts where id = p_shift;
  if not found or v_sh.status <> 'open' then
    raise exception 'Il turno non è disponibile';
  end if;
  if v_sh.day < current_date then raise exception 'Il turno è già passato'; end if;
  v_why := public.can_work(v_me, p_shift);
  if v_why is not null then raise exception '%', v_why; end if;
  insert into public.requests(kind, requester_id, shift_id, message)
  values ('claim', v_me, p_shift, nullif(trim(p_message), '')) returning id into v_id;
  return v_id;
end $$;

-- scambio con il turno di un collega
create or replace function public.request_swap(p_my_shift uuid, p_their_shift uuid, p_message text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.my_staff_id(); v_mine public.shifts%rowtype; v_their public.shifts%rowtype; v_why text; v_id uuid;
begin
  v_mine := public.assert_my_future_shift(p_my_shift);
  select * into v_their from public.shifts where id = p_their_shift;
  if not found or v_their.status <> 'assigned' or v_their.staff_id is null or v_their.staff_id = v_me
     or v_their.day < current_date then
    raise exception 'Il turno del collega non è disponibile per uno scambio';
  end if;
  v_why := public.can_work(v_me, p_their_shift, array[p_my_shift]);
  if v_why is not null then raise exception 'Tu: %', v_why; end if;
  v_why := public.can_work(v_their.staff_id, p_my_shift, array[p_their_shift]);
  if v_why is not null then raise exception 'Collega: %', v_why; end if;
  insert into public.requests(kind, requester_id, shift_id, target_shift_id, peer_id, message, status, expires_at)
  values ('swap', v_me, p_my_shift, p_their_shift, v_their.staff_id, nullif(trim(p_message), ''),
          'pending_peer', now() + interval '24 hours')
  returning id into v_id;
  return v_id;
end $$;

-- chiedere a un collega di coprire il mio turno
create or replace function public.request_cover(p_my_shift uuid, p_peer uuid, p_message text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.my_staff_id(); v_mine public.shifts%rowtype; v_why text; v_id uuid;
begin
  v_mine := public.assert_my_future_shift(p_my_shift);
  if p_peer is null or p_peer = v_me then raise exception 'Scegli un collega'; end if;
  v_why := public.can_work(p_peer, p_my_shift);
  if v_why is not null then raise exception 'Collega: %', v_why; end if;
  insert into public.requests(kind, requester_id, shift_id, peer_id, message, status, expires_at)
  values ('cover', v_me, p_my_shift, p_peer, nullif(trim(p_message), ''), 'pending_peer', now() + interval '24 hours')
  returning id into v_id;
  return v_id;
end $$;

-- cedere il mio turno (diventa aperto dopo la conferma)
create or replace function public.request_give(p_my_shift uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_mine public.shifts%rowtype;
begin
  v_mine := public.assert_my_future_shift(p_my_shift);
  insert into public.requests(kind, requester_id, shift_id) values ('give', public.my_staff_id(), p_my_shift)
  returning id into v_id;
  return v_id;
end $$;

-- ferie: solo le date, nessun motivo
create or replace function public.request_leave(p_from date, p_to date)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.my_staff_id(); v_id uuid;
begin
  if v_me is null then raise exception 'Accesso non autorizzato'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Date non valide'; end if;
  if p_from < current_date then raise exception 'Le date sono già passate'; end if;
  insert into public.requests(kind, requester_id, date_from, date_to) values ('leave', v_me, p_from, p_to)
  returning id into v_id;
  return v_id;
end $$;

-- permesso di alcune ore dentro un mio turno: nessun motivo
create or replace function public.request_permit(p_my_shift uuid, p_start time, p_end time)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_mine public.shifts%rowtype;
begin
  v_mine := public.assert_my_future_shift(p_my_shift);
  if p_start is null or p_end is null or p_start = p_end then raise exception 'Orario non valido'; end if;
  insert into public.requests(kind, requester_id, shift_id, start_time, end_time)
  values ('permit', public.my_staff_id(), p_my_shift, p_start, p_end) returning id into v_id;
  return v_id;
end $$;

-- risposta del collega
create or replace function public.peer_respond(p_request uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v public.requests%rowtype;
begin
  perform public.expire_requests();
  select * into v from public.requests where id = p_request for update;
  if not found or v.peer_id is distinct from public.my_staff_id() then raise exception 'Richiesta non trovata'; end if;
  if v.status <> 'pending_peer' then raise exception 'La richiesta non è più in attesa'; end if;
  update public.requests
     set status = case when p_accept then 'pending_admin' else 'declined' end, peer_answered_at = now()
   where id = p_request;
end $$;

-- ritiro da parte di chi ha chiesto
create or replace function public.withdraw_request(p_request uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.requests set status = 'withdrawn'
   where id = p_request and requester_id = public.my_staff_id() and status in ('pending_peer','pending_admin');
  if not found then raise exception 'Richiesta non trovata'; end if;
end $$;

-- decisione finale di un amministratore. Restituisce, per le ferie, quanti turni
-- già assegnati cadono nel periodo (da riassegnare).
create or replace function public.decide_request(p_request uuid, p_approve boolean)
returns int language plpgsql security definer set search_path = public as $$
declare v public.requests%rowtype; a public.shifts%rowtype; b public.shifts%rowtype; v_why text; v_n int := 0;
begin
  if not public.is_admin() then raise exception 'Solo un amministratore può decidere'; end if;
  select * into v from public.requests where id = p_request for update;
  if not found or v.status <> 'pending_admin' then raise exception 'Richiesta già gestita o in attesa del collega'; end if;

  if not p_approve then
    update public.requests set status = 'rejected', decided_by = auth.uid(), decided_at = now() where id = p_request;
    return 0;
  end if;

  perform set_config('turni.from_request', '1', true);
  if v.shift_id is not null then select * into a from public.shifts where id = v.shift_id for update; end if;

  if v.kind = 'claim' then
    if a.status <> 'open' then raise exception 'Il turno è già stato assegnato'; end if;
    v_why := public.can_work(v.requester_id, a.id);
    if v_why is not null then raise exception '%', v_why; end if;
    update public.shifts set staff_id = v.requester_id, status = 'assigned' where id = a.id;
    update public.requests set status = 'rejected', decided_by = auth.uid(), decided_at = now()
     where kind = 'claim' and shift_id = a.id and id <> p_request and status = 'pending_admin';

  elsif v.kind = 'swap' then
    select * into b from public.shifts where id = v.target_shift_id for update;
    if a.staff_id is distinct from v.requester_id or b.staff_id is distinct from v.peer_id
       or a.status <> 'assigned' or b.status <> 'assigned' then
      raise exception 'I turni sono cambiati nel frattempo';
    end if;
    v_why := coalesce(public.can_work(v.requester_id, b.id, array[a.id]), public.can_work(v.peer_id, a.id, array[b.id]));
    if v_why is not null then raise exception '%', v_why; end if;
    update public.shifts set staff_id = v.peer_id where id = a.id;
    update public.shifts set staff_id = v.requester_id where id = b.id;

  elsif v.kind = 'cover' then
    if a.staff_id is distinct from v.requester_id or a.status <> 'assigned' then
      raise exception 'Il turno è cambiato nel frattempo';
    end if;
    v_why := public.can_work(v.peer_id, a.id);
    if v_why is not null then raise exception '%', v_why; end if;
    update public.shifts set staff_id = v.peer_id where id = a.id;

  elsif v.kind = 'give' then
    if a.staff_id is distinct from v.requester_id then raise exception 'Il turno è cambiato nel frattempo'; end if;
    update public.shifts set staff_id = null, status = 'open',
           job_role = coalesce(a.job_role, (select job_role from public.staff where id = v.requester_id))
     where id = a.id;

  elsif v.kind = 'leave' then
    insert into public.availability_exceptions(staff_id, date_from, date_to, kind, leave_request_id)
    values (v.requester_id, v.date_from, v.date_to, 'unavailable', v.id);
    select count(*) into v_n from public.shifts
     where staff_id = v.requester_id and status = 'assigned' and day between v.date_from and v.date_to;

  elsif v.kind = 'permit' then
    update public.shifts set note = 'Permesso ' || to_char(v.start_time,'HH24:MI') || '–' || to_char(v.end_time,'HH24:MI')
     where id = a.id;
  end if;

  update public.requests set status = 'approved', decided_by = auth.uid(), decided_at = now() where id = p_request;
  perform set_config('turni.from_request', '', true);
  return v_n;
end $$;

-- rendere definitivo / riportare in bozza un mese (tutto il gruppo)
create or replace function public.publish_month(p_month date)
returns void language plpgsql security definer set search_path = public as $$
declare v_m date := date_trunc('month', p_month)::date;
begin
  if not public.is_admin() then raise exception 'Solo un amministratore può pubblicare'; end if;
  insert into public.month_publication(month) values (v_m)
  on conflict (month) do update set published_at = now(), published_by = auth.uid();
  insert into public.notifications(staff_id, kind, title, body, link)
  select distinct s.staff_id, 'month_published',
         'Turni di ' || (array['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto',
                               'settembre','ottobre','novembre','dicembre'])[extract(month from v_m)::int] || ' definitivi',
         'Controlla i tuoi turni del mese', jsonb_build_object('month', v_m)
    from public.shifts s
   where s.day >= v_m and s.day < (v_m + interval '1 month')::date
     and s.staff_id is not null and s.staff_id is distinct from public.my_staff_id();
end $$;

create or replace function public.unpublish_month(p_month date)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Solo un amministratore può farlo'; end if;
  delete from public.month_publication where month = date_trunc('month', p_month)::date;
end $$;

create or replace function public.mark_notifications_read(p_ids bigint[] default null)
returns void language sql security definer set search_path = public as $$
  update public.notifications set read_at = now()
   where staff_id = public.my_staff_id() and read_at is null
     and (p_ids is null or id = any(p_ids));
$$;

-- solo le funzioni pensate per l'app sono chiamabili dagli utenti
do $$ declare f text; begin
  foreach f in array array[
    'public.request_shift(uuid,text)','public.request_swap(uuid,uuid,text)','public.request_cover(uuid,uuid,text)',
    'public.request_give(uuid)','public.request_leave(date,date)','public.request_permit(uuid,time,time)',
    'public.peer_respond(uuid,boolean)','public.withdraw_request(uuid)','public.decide_request(uuid,boolean)',
    'public.publish_month(date)','public.unpublish_month(date)','public.rest_warning(uuid,uuid,uuid[])','public.mark_notifications_read(bigint[])',
    'public.expire_requests()','public.can_work(uuid,uuid,uuid[])','public.week_of(date)','public.is_final(date)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['public.assert_my_future_shift(uuid)','public.shift_label(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 7. Regole di accesso (RLS)
-- ---------------------------------------------------------------------
alter table public.venues                  enable row level security;
alter table public.staff                   enable row level security;
alter table public.shifts                  enable row level security;
alter table public.availability_rules      enable row level security;
alter table public.availability_exceptions enable row level security;
alter table public.requests                enable row level security;
alter table public.week_notes              enable row level security;
alter table public.month_publication       enable row level security;
alter table public.notifications           enable row level security;
alter table public.audit_log               enable row level security;

do $$ declare r record; begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public'
           and tablename in ('venues','staff','shifts','availability_rules','availability_exceptions',
                             'requests','week_notes','month_publication','notifications','audit_log') loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

create policy venues_read  on public.venues for select to authenticated using (public.is_member());
create policy venues_admin on public.venues for all    to authenticated using (public.is_admin()) with check (public.is_admin());

create policy staff_read  on public.staff for select to authenticated
  using (public.is_admin() or (public.is_member() and active));
create policy staff_admin on public.staff for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- il team vede tutto, anche la bozza
create policy shifts_read  on public.shifts for select to authenticated using (public.is_member());
create policy shifts_admin on public.shifts for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy avail_rules_own on public.availability_rules for all to authenticated
  using (staff_id = public.my_staff_id() or public.is_admin())
  with check (staff_id = public.my_staff_id() or public.is_admin());
-- le assenze nate da ferie approvate non si toccano dal telefono del dipendente
create policy avail_exc_read on public.availability_exceptions for select to authenticated
  using (staff_id = public.my_staff_id() or public.is_admin());
create policy avail_exc_write_own on public.availability_exceptions for all to authenticated
  using ((staff_id = public.my_staff_id() and leave_request_id is null) or public.is_admin())
  with check ((staff_id = public.my_staff_id() and leave_request_id is null) or public.is_admin());

-- richieste: chi chiede, il collega coinvolto e gli amministratori
create policy requests_read on public.requests for select to authenticated
  using (requester_id = public.my_staff_id() or peer_id = public.my_staff_id() or public.is_admin());

create policy notes_read  on public.week_notes for select to authenticated using (public.is_member());
create policy notes_admin on public.week_notes for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy pub_read  on public.month_publication for select to authenticated using (public.is_member());

create policy notif_read on public.notifications for select to authenticated
  using (staff_id = public.my_staff_id());

create policy audit_read on public.audit_log for select to authenticated using (public.is_admin());

revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;
grant select, insert, update, delete on public.venues, public.staff, public.shifts,
  public.availability_rules, public.availability_exceptions, public.week_notes to authenticated;
grant select on public.requests, public.month_publication, public.notifications, public.audit_log to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ---------------------------------------------------------------------
-- 8. Tempo reale
-- ---------------------------------------------------------------------
do $$ begin
  begin alter publication supabase_realtime add table public.shifts;         exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.requests;       exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.notifications;  exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.availability_rules;      exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.availability_exceptions; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.month_publication; exception when duplicate_object then null; end;
end $$;

-- ---------------------------------------------------------------------
-- 9. Dati iniziali: sedi e servizi (orari dall'artifact turni)
-- weekday: 0 dom, 1 lun, 2 mar, 3 mer, 4 gio, 5 ven, 6 sab
-- ---------------------------------------------------------------------
insert into public.venues(id, name, short_name, color, sort, services, staffing, closed_days) values
('osteria','Osteria Lagrandissima','Osteria','#8e1b2d',1,
 '[{"key":"dinner","label":"Sera","weekdays":[1,2,3,4,5],"start":"18:30","end":"00:00"},
   {"key":"lunch","label":"Pranzo","weekdays":[6,0],"start":"11:30","end":"17:00"},
   {"key":"dinnerW","label":"Sera","weekdays":[6,0],"start":"18:30","end":"00:00"}]','{}',
 '["2026-12-24","2026-12-25","2026-12-26","2026-12-27","2026-12-28","2026-12-29","2026-12-30","2026-12-31","2027-01-01","2027-01-02","2027-01-03","2027-01-04","2027-01-05"]'),
('portland','Portland','Portland','#0f5c70',2,
 '[{"key":"morning","label":"Mattina","weekdays":[1,2,3,4,5,6,0],"start":"07:30","end":"15:30"},
   {"key":"afternoon","label":"Pomeriggio","weekdays":[1,2,3,4,5,6,0],"start":"15:00","end":"23:00"}]','{}',
 '["2026-12-24","2026-12-25","2026-12-26","2026-12-27","2026-12-28","2026-12-29","2026-12-30","2026-12-31","2027-01-01","2027-01-02","2027-01-03","2027-01-04","2027-01-05"]'),
('cinema','Nuova Osteria del Cinema','Cinema','#cd1719',3,
 '[{"key":"lunch","label":"Pranzo","weekdays":[6,0],"start":"11:00","end":"15:30"},
   {"key":"dinner","label":"Cena","weekdays":[2,3,4,5,6,0],"start":"18:00","end":"23:00"}]',
 '{"cameriere":2,"sommelier":1,"cuoco":2,"lavapiatti":1}','["2026-12-24","2026-12-25"]'),
('nobel','Sala Nobel','Nobel','#4b6471',4,
 '[{"key":"lunch","label":"Pranzo","weekdays":[6,0],"start":"11:00","end":"15:30"},
   {"key":"evening","label":"Sera","weekdays":[2,3,4,5,6,0],"start":"17:30","end":"23:30"}]',
 '{"cameriere":1,"cuoco":1}','["2026-12-24","2026-12-25"]')
on conflict (id) do nothing;
