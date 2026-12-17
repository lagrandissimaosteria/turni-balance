-- =====================================================================
-- 004 — Iscrizione con link unico per il team, con approvazione
-- Chi apre il link (?iscrizione=CODICE) sceglie il proprio nome tra le
-- persone senza accesso, scrive email e password e conferma l'email.
-- L'account resta senza permessi finché un amministratore non approva:
-- solo allora si collega alla scheda del personale.
-- Rieseguibile.
-- =====================================================================

-- codice del link (uno solo valido alla volta; cambiarlo invalida il vecchio)
create table if not exists public.join_links (
  code        text primary key,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);

-- richieste di accesso in attesa di un amministratore
create table if not exists public.join_requests (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null unique references auth.users(id) on delete cascade,
  staff_id    uuid not null references public.staff(id) on delete cascade,
  email       text not null,
  status      text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at  timestamptz not null default now(),
  decided_by  uuid,
  decided_at  timestamptz
);
create index if not exists join_requests_status_idx on public.join_requests (status, created_at desc);

alter table public.join_links    enable row level security;
alter table public.join_requests enable row level security;
drop policy if exists join_links_admin on public.join_links;
create policy join_links_admin on public.join_links for select to authenticated using (public.is_admin());
drop policy if exists join_requests_admin on public.join_requests;
create policy join_requests_admin on public.join_requests for select to authenticated using (public.is_admin());
revoke all on public.join_links, public.join_requests from anon, authenticated;
grant select on public.join_links, public.join_requests to authenticated;

create or replace function public.join_code_ok(p_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.join_links where code = p_code and revoked_at is null)
$$;
revoke all on function public.join_code_ok(text) from public;

-- elenco dei nomi tra cui scegliere (solo con un codice valido; solo nome e locali)
create or replace function public.join_staff_list(p_code text)
returns table (id uuid, name text, venues text[])
language plpgsql stable security definer set search_path = public as $$
begin
  if p_code is null or not public.join_code_ok(p_code) then
    raise exception 'Link non valido o scaduto: chiedi il link nuovo';
  end if;
  return query
    select s.id, s.name, s.venues from public.staff s
     where s.active and s.user_id is null
       and not exists (select 1 from public.join_requests j where j.staff_id = s.id and j.status = 'pending')
     order by s.name;
end $$;
revoke all on function public.join_staff_list(text) from public;
grant execute on function public.join_staff_list(text) to anon, authenticated;

-- quando nasce l'account dal link: si crea la richiesta e si avvisano gli amministratori
create or replace function public.join_on_signup() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_code text := new.raw_user_meta_data ->> 'join_code';
        v_staff uuid;
        v_name text;
begin
  if v_code is null then return new; end if;
  begin v_staff := (new.raw_user_meta_data ->> 'staff_id')::uuid; exception when others then return new; end;
  if not public.join_code_ok(v_code) then return new; end if;
  select name into v_name from public.staff
   where id = v_staff and active and user_id is null
     and not exists (select 1 from public.join_requests j where j.staff_id = v_staff and j.status = 'pending');
  if v_name is null then return new; end if;
  insert into public.join_requests(user_id, staff_id, email) values (new.id, v_staff, coalesce(new.email, ''))
    on conflict (user_id) do nothing;
  perform public.notify_admins('join', 'Nuovo accesso da approvare: ' || v_name,
                               coalesce(new.email, '') || ' chiede di entrare come ' || v_name, null);
  return new;
end $$;

drop trigger if exists on_auth_user_created_join on auth.users;
create trigger on_auth_user_created_join
  after insert on auth.users
  for each row execute function public.join_on_signup();

-- stato della propria richiesta (per la schermata "in attesa")
create or replace function public.my_join_status()
returns table (status text, name text, email_confirmed boolean)
language sql stable security definer set search_path = public as $$
  select j.status, s.name, (u.email_confirmed_at is not null)
    from public.join_requests j
    join public.staff s on s.id = j.staff_id
    join auth.users u on u.id = j.user_id
   where j.user_id = auth.uid()
$$;
revoke all on function public.my_join_status() from public, anon;
grant execute on function public.my_join_status() to authenticated;

-- elenco per gli amministratori, con lo stato della conferma email
create or replace function public.join_requests_admin()
returns table (id uuid, staff_id uuid, name text, email text, status text, created_at timestamptz, email_confirmed boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Solo un amministratore'; end if;
  return query
    select j.id, j.staff_id, s.name, j.email, j.status, j.created_at, (u.email_confirmed_at is not null)
      from public.join_requests j
      join public.staff s on s.id = j.staff_id
      left join auth.users u on u.id = j.user_id
     order by (j.status = 'pending') desc, j.created_at desc
     limit 50;
end $$;
revoke all on function public.join_requests_admin() from public, anon;
grant execute on function public.join_requests_admin() to authenticated;

-- decisione dell'amministratore
create or replace function public.decide_join(p_request uuid, p_approve boolean)
returns void language plpgsql security definer set search_path = public as $$
declare r public.join_requests;
begin
  if not public.is_admin() then raise exception 'Solo un amministratore può approvare'; end if;
  select * into r from public.join_requests where id = p_request for update;
  if r.id is null or r.status <> 'pending' then raise exception 'Richiesta non più in attesa'; end if;
  if p_approve then
    if exists (select 1 from public.staff where id = r.staff_id and user_id is not null) then
      raise exception 'Questa persona ha già un accesso';
    end if;
    update public.staff
       set user_id = r.user_id,
           email = coalesce(email, case when exists (select 1 from public.staff x where lower(x.email) = lower(r.email)) then null else r.email end)
     where id = r.staff_id;
    update public.join_requests set status = 'approved', decided_by = auth.uid(), decided_at = now() where id = r.id;
    perform public.notify(r.staff_id, 'join', 'Accesso approvato', 'Benvenuto nei turni!', null);
  else
    update public.join_requests set status = 'rejected', decided_by = auth.uid(), decided_at = now() where id = r.id;
  end if;
end $$;
revoke all on function public.decide_join(uuid, boolean) from public, anon;
grant execute on function public.decide_join(uuid, boolean) to authenticated;

-- link attuale e cambio link (solo amministratori)
create or replace function public.join_link_current() returns text
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  if not public.is_admin() then raise exception 'Solo un amministratore'; end if;
  select code into v from public.join_links where revoked_at is null order by created_at desc limit 1;
  if v is null then
    v := substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
    insert into public.join_links(code) values (v);
  end if;
  return v;
end $$;
create or replace function public.join_link_rotate() returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Solo un amministratore'; end if;
  update public.join_links set revoked_at = now() where revoked_at is null;
  return public.join_link_current();
end $$;
revoke all on function public.join_link_current(), public.join_link_rotate() from public, anon;
grant execute on function public.join_link_current(), public.join_link_rotate() to authenticated;

do $$ begin
  begin alter publication supabase_realtime add table public.join_requests; exception when duplicate_object then null; end;
end $$;
