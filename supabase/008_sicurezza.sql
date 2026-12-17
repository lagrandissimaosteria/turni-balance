-- 008_sicurezza.sql — stretta sui permessi + copie di sicurezza automatiche
-- Idempotente. Non tocca i dati.
-- Rollback: drop schema backup cascade; select cron.unschedule('turni-backup'); drop function public.backup_export();
--           (i revoke non vanno annullati: nessuna funzione dell'app li usa)

-- 1. Permessi sulle tabelle ---------------------------------------------------------------
-- Gli utenti anonimi non devono avere NESSUN permesso diretto sulle tabelle
-- (l'iscrizione passa solo dalla funzione join_staff_list, che controlla il codice).
revoke all on all tables in schema public from anon;
-- TRUNCATE, REFERENCES e TRIGGER non servono mai dall'app (TRUNCATE ignorerebbe le regole RLS).
revoke truncate, references, trigger on all tables in schema public from authenticated;
-- Lo stesso per le tabelle create in futuro.
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke truncate, references, trigger on tables from authenticated;

-- 2. Funzioni -----------------------------------------------------------------------------
-- Le funzioni dei trigger girano da sole: nessuno deve poterle chiamare direttamente.
-- (Il permesso EXECUTE si controlla solo quando si crea il trigger, non quando scatta.)
do $$ declare f text; begin
  foreach f in array array[
    'public.audit_trigger()','public.availability_notify()','public.job_roles_area_sync()',
    'public.join_on_signup()','public.link_staff_on_signup()','public.requests_notify()',
    'public.shifts_notify()','public.staff_area()','public.touch_updated_at()'] loop
    if to_regprocedure(f) is not null then
      execute format('revoke all on function %s from public, anon, authenticated', f);
    end if;
  end loop;
  if to_regprocedure('public.shift_range(date,time,time)') is not null then
    execute 'revoke all on function public.shift_range(date,time,time) from public, anon';
    execute 'grant execute on function public.shift_range(date,time,time) to authenticated';
  end if;
end $$;
-- Le funzioni nuove non sono chiamabili dagli anonimi finché non lo si dice esplicitamente.
alter default privileges for role postgres in schema public revoke execute on functions from anon;

-- 3. Copie di sicurezza ------------------------------------------------------------------
-- Il piano gratuito di Supabase non fa backup scaricabili: ogni notte salviamo una fotografia
-- di tutte le tabelle dell'app in uno schema privato (non esposto alle API), tenendo 30 giorni.
create schema if not exists backup;
revoke all on schema backup from public, anon, authenticated;

create table if not exists backup.snapshots (
  id        bigserial primary key,
  taken_at  timestamptz not null default now(),
  kind      text not null default 'auto',
  data      jsonb not null
);
alter table backup.snapshots enable row level security;
revoke all on backup.snapshots from public, anon, authenticated;

-- tutte le tabelle dello schema public, una chiave per tabella
create or replace function backup.dump() returns jsonb
language plpgsql security definer set search_path = public as $$
declare t text; v jsonb; out jsonb := '{}'::jsonb;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' order by 1 loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from public.%I x', t) into v;
    out := out || jsonb_build_object(t, v);
  end loop;
  return jsonb_build_object('app', 'turni-balance', 'taken_at', now(), 'tables', out);
end $$;
revoke all on function backup.dump() from public, anon, authenticated;

create or replace function backup.take(p_kind text default 'auto') returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  insert into backup.snapshots(kind, data) values (p_kind, backup.dump()) returning id into v_id;
  delete from backup.snapshots where kind = 'auto' and taken_at < now() - interval '30 days';
  return v_id;
end $$;
revoke all on function backup.take(text) from public, anon, authenticated;

-- copia scaricabile dall'app (solo amministratori), da tenere anche fuori da Supabase
create or replace function public.backup_export() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Solo un amministratore può scaricare la copia dei dati'; end if;
  return backup.dump();
end $$;
revoke all on function public.backup_export() from public, anon;
grant execute on function public.backup_export() to authenticated;

-- ogni notte alle 03:15 (ora italiana d'inverno = 02:15 UTC)
create extension if not exists pg_cron;
do $$ begin
  perform cron.unschedule('turni-backup') where exists (select 1 from cron.job where jobname = 'turni-backup');
  perform cron.schedule('turni-backup', '15 2 * * *', 'select backup.take(''auto'')');
end $$;

-- prima copia subito, così c'è un punto di ripristino da oggi
select backup.take('manuale');

-- verifica
select (select count(*) from backup.snapshots) as copie,
       (select pg_size_pretty(sum(pg_column_size(data))) from backup.snapshots) as dimensione,
       (select count(*) from cron.job where jobname = 'turni-backup') as pianificazione,
       (select count(*) from information_schema.role_table_grants where table_schema = 'public' and grantee = 'anon') as permessi_anonimi;
