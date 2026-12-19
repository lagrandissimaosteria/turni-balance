-- 011_orario_dipendente.sql — i dipendenti segnano da soli l'orario effettivo dei propri turni
-- Il dipendente NON scrive sulla tabella shifts (resta solo agli amministratori): passa dalla funzione
-- set_my_actual_time, che controlla:
--   - il turno è suo ed è assegnato;
--   - il turno è di oggi o passato (non si segna in anticipo);
--   - il turno è del mese corrente o di quello precedente (dopo, lo corregge solo un amministratore);
--   - entrata e uscita valide, durata massima 16 ore.
-- Se l'orario coincide con quello previsto, l'orario effettivo viene tolto.
-- Ogni modifica finisce nello Storico (trigger di audit già esistente) e avvisa gli amministratori.
-- actual_by registra chi ha segnato l'orario effettivo (dipendente o amministratore).
-- Idempotente. Rollback:
--   drop function public.set_my_actual_time(uuid,time,time);
--   drop trigger if exists shifts_actual_by on public.shifts; drop function public.shifts_actual_by();
--   alter table public.shifts drop column actual_by;

alter table public.shifts add column if not exists actual_by uuid references public.staff(id) on delete set null;

-- chi cambia l'orario effettivo (anche un amministratore dal modulo del turno) viene registrato
create or replace function public.shifts_actual_by() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.actual_start is null then
    new.actual_by := null;
  elsif tg_op = 'INSERT' or new.actual_start is distinct from old.actual_start
        or new.actual_end is distinct from old.actual_end then
    new.actual_by := public.my_staff_id();
  else
    new.actual_by := old.actual_by;   -- non modificabile a mano
  end if;
  return new;
end $$;
revoke all on function public.shifts_actual_by() from public, anon, authenticated;
drop trigger if exists shifts_actual_by on public.shifts;
create trigger shifts_actual_by before insert or update on public.shifts
  for each row execute function public.shifts_actual_by();

-- p_start/p_end null = togli l'orario effettivo (torna a valere quello previsto)
create or replace function public.set_my_actual_time(p_shift uuid, p_start time, p_end time)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := public.my_staff_id();
  v public.shifts%rowtype;
  v_today date := (now() at time zone 'Europe/Rome')::date;
  v_h numeric;
  v_name text;
begin
  if v_me is null then raise exception 'Accesso non autorizzato'; end if;
  select * into v from public.shifts where id = p_shift for update;
  if not found or v.staff_id is distinct from v_me or v.status <> 'assigned' then
    raise exception 'Questo turno non è tuo';
  end if;
  if v.day > v_today then raise exception 'Puoi segnare l''orario solo il giorno del turno o dopo'; end if;
  if v.day < (date_trunc('month', v_today) - interval '1 month')::date then
    raise exception 'Turno troppo vecchio: chiedi a un amministratore di correggerlo';
  end if;
  if (p_start is null) <> (p_end is null) then raise exception 'Servono entrata e uscita'; end if;

  if p_start is not null then
    if p_start = p_end then raise exception 'Entrata e uscita non possono coincidere'; end if;
    v_h := extract(epoch from (case when p_end <= p_start then p_end - p_start + interval '24 hours' else p_end - p_start end)) / 3600;
    if v_h > 16 then raise exception 'Un turno non può durare più di 16 ore'; end if;
    -- uguale al previsto: nessuna correzione
    if p_start = v.start_time and p_end = v.end_time then p_start := null; p_end := null; end if;
  end if;

  if v.actual_start is not distinct from p_start and v.actual_end is not distinct from p_end then
    return;   -- niente da cambiare
  end if;

  update public.shifts set actual_start = p_start, actual_end = p_end where id = p_shift;

  select name into v_name from public.staff where id = v_me;
  perform public.notify_admins('actual_time',
    case when p_start is null then 'Orario effettivo tolto' else 'Orario effettivo segnato' end,
    coalesce(v_name, 'Dipendente') || ' · ' || public.shift_label(p_shift) ||
      case when p_start is null then ' · torna il previsto'
           else ' → ' || to_char(p_start, 'HH24:MI') || '–' || to_char(p_end, 'HH24:MI') end,
    jsonb_build_object('shift', p_shift, 'day', v.day));
end $$;
revoke all on function public.set_my_actual_time(uuid,time,time) from public, anon;
grant execute on function public.set_my_actual_time(uuid,time,time) to authenticated;

-- verifica
select (select count(*) from information_schema.columns where table_name = 'shifts' and column_name = 'actual_by') as colonna_actual_by,
       to_regprocedure('public.set_my_actual_time(uuid,time,time)') is not null as funzione_pronta;
