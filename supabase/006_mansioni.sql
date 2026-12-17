-- =====================================================================
-- 006 — Mansioni modificabili (es. runner, barista, barman, pastaio, pasticcere)
-- Prima le mansioni erano fisse nello schema; ora stanno in una tabella che
-- gli amministratori gestiscono dall'app. La "zona" (sala o cucina) viene dalla
-- mansione e serve per il filtro "Mostra cucina" e per la copertura di sala.
-- Rieseguibile.
-- Rollback: vedi in fondo.
-- =====================================================================

create table if not exists public.job_roles (
  key     text primary key check (key ~ '^[a-z0-9_]+$'),
  label   text not null,
  plural  text not null,
  area    text not null default 'sala' check (area in ('sala','cucina')),
  sort    int  not null default 50,
  active  boolean not null default true
);

insert into public.job_roles(key, label, plural, area, sort) values
  ('maitre',     'Maître',      'maître',      'sala',   10),
  ('sommelier',  'Sommelier',   'sommelier',   'sala',   20),
  ('cameriere',  'Cameriere',   'camerieri',   'sala',   30),
  ('runner',     'Runner',      'runner',      'sala',   40),
  ('maschera',   'Maschera',    'maschere',    'sala',   45),
  ('bar',        'Barista',     'baristi',     'sala',   50),
  ('barman',     'Barman',      'barman',      'sala',   60),
  ('chef',       'Chef',        'chef',        'cucina', 65),
  ('cuoco',      'Cuoco',       'cuochi',      'cucina', 70),
  ('aiuto_cuoco','Aiuto cuoco', 'aiuti cuoco', 'cucina', 75),
  ('pastaio',    'Pastaio',     'pastai',      'cucina', 80),
  ('pasticcere', 'Pasticcere',  'pasticceri',  'cucina', 90),
  ('lavapiatti', 'Lavapiatti',  'lavapiatti',  'cucina', 100)
on conflict (key) do nothing;

alter table public.job_roles enable row level security;
drop policy if exists job_roles_read on public.job_roles;
create policy job_roles_read on public.job_roles for select to authenticated using (public.is_member());
drop policy if exists job_roles_admin on public.job_roles;
create policy job_roles_admin on public.job_roles for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update on public.job_roles to authenticated;

-- staff.job_role: dalla lista fissa alla tabella
alter table public.staff drop constraint if exists staff_job_role_check;
do $$ declare c record; begin   -- qualunque altro vincolo con la vecchia lista fissa
  for c in select conname from pg_constraint
            where conrelid = 'public.staff'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%job_role%' loop
    execute format('alter table public.staff drop constraint %I', c.conname);
  end loop;
end $$;
do $$ begin
  alter table public.staff add constraint staff_job_role_fk foreign key (job_role) references public.job_roles(key) on update cascade;
exception when duplicate_object then null; end $$;

-- staff.area: non più calcolata da una lista fissa ma dalla mansione
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'staff' and column_name = 'area' and is_generated = 'ALWAYS') then
    alter table public.staff drop column area;
  end if;
end $$;
alter table public.staff add column if not exists area text not null default 'sala';
update public.staff s set area = coalesce((select r.area from public.job_roles r where r.key = s.job_role), 'sala');
grant select (area) on public.staff to authenticated;

create or replace function public.staff_area() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.area := coalesce((select area from public.job_roles where key = new.job_role), 'sala');
  return new;
end $$;
drop trigger if exists staff_area_set on public.staff;
create trigger staff_area_set before insert or update of job_role on public.staff
  for each row execute function public.staff_area();

-- se cambia la zona di una mansione, si aggiorna il personale che la svolge
create or replace function public.job_roles_area_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.area is distinct from old.area then
    update public.staff set area = new.area where job_role = new.key;
  end if;
  return new;
end $$;
drop trigger if exists job_roles_area on public.job_roles;
create trigger job_roles_area after update of area on public.job_roles
  for each row execute function public.job_roles_area_sync();

do $$ begin
  begin alter publication supabase_realtime add table public.job_roles; exception when duplicate_object then null; end;
end $$;

-- Rollback (solo se nessuno ha mansioni nuove):
--   drop trigger staff_area_set on public.staff; drop function public.staff_area();
--   drop trigger job_roles_area on public.job_roles; drop function public.job_roles_area_sync();
--   alter table public.staff drop constraint staff_job_role_fk; alter table public.staff drop column area;
--   alter table public.staff add column area text generated always as (case when job_role in ('cuoco','lavapiatti') then 'cucina' else 'sala' end) stored;
--   alter table public.staff add constraint staff_job_role_check check (job_role in ('cameriere','sommelier','maitre','cuoco','lavapiatti','bar'));
--   drop table public.job_roles;
