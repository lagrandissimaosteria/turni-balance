-- 010_paghe.sql — assenze per le buste paga e orari effettivi
-- 1. Le assenze (availability_exceptions) prendono un "motivo": ferie, malattia, permesso, infortunio, altro.
--    Senza motivo restano un semplice "non disponibile" (disponibilità, non conta per le paghe).
--    Il tipo resta 'unavailable': i controlli esistenti (can_work, avvisi) continuano a funzionare uguali.
-- 2. I turni hanno un orario effettivo facoltativo: se è vuoto vale quello pianificato.
-- Idempotente. Rollback: alter table public.availability_exceptions drop column motivo;
--   alter table public.shifts drop column actual_start, drop column actual_end; drop trigger avail_exc_motivo ...;
--   e rieseguire la policy avail_exc_write_own di 001_schema.sql.

alter table public.availability_exceptions add column if not exists motivo text;
alter table public.availability_exceptions drop constraint if exists avail_exc_motivo_ok;
alter table public.availability_exceptions add constraint avail_exc_motivo_ok
  check (motivo is null or motivo in ('ferie','malattia','permesso','infortunio','altro'));
alter table public.availability_exceptions drop constraint if exists avail_exc_permesso_ore;
alter table public.availability_exceptions add constraint avail_exc_permesso_ore
  check (motivo is distinct from 'permesso' or (start_time is not null and end_time is not null and date_from = date_to));

-- le ferie approvate da una richiesta sono "ferie"
update public.availability_exceptions set motivo = 'ferie' where leave_request_id is not null and motivo is null;
create or replace function public.avail_exc_motivo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.leave_request_id is not null and new.motivo is null then new.motivo := 'ferie'; end if;
  if new.motivo is not null and new.motivo <> 'permesso' then new.kind := 'unavailable'; new.start_time := null; new.end_time := null; end if;
  if new.motivo = 'permesso' then new.kind := 'unavailable'; end if;
  return new;
end $$;
revoke all on function public.avail_exc_motivo() from public, anon, authenticated;
drop trigger if exists avail_exc_motivo on public.availability_exceptions;
create trigger avail_exc_motivo before insert or update on public.availability_exceptions
  for each row execute function public.avail_exc_motivo();

-- il dipendente può segnare solo "non disponibile" o "malattia" per sé; tutto il resto lo segna un amministratore
drop policy if exists avail_exc_write_own on public.availability_exceptions;
create policy avail_exc_write_own on public.availability_exceptions for all to authenticated
  using ((staff_id = public.my_staff_id() and leave_request_id is null and coalesce(motivo, 'malattia') = 'malattia') or public.is_admin())
  with check ((staff_id = public.my_staff_id() and leave_request_id is null and coalesce(motivo, 'malattia') = 'malattia') or public.is_admin());

-- orario effettivo del turno (solo amministratori: i turni li scrive solo chi gestisce)
alter table public.shifts add column if not exists actual_start time;
alter table public.shifts add column if not exists actual_end time;
alter table public.shifts drop constraint if exists shifts_actual_both;
alter table public.shifts add constraint shifts_actual_both check ((actual_start is null) = (actual_end is null));

-- verifica
select (select count(*) from public.availability_exceptions where motivo = 'ferie') as ferie_segnate,
       (select count(*) from information_schema.columns where table_name = 'shifts' and column_name in ('actual_start','actual_end')) as colonne_orario;
