-- =====================================================================
-- 002 — Accesso solo su invito e contatti riservati
-- - staff.invited_at: quando è partito l'ultimo invito
-- - email e telefono del personale leggibili solo dagli amministratori
--   (i colleghi vedono nome, ruolo e locali, non i contatti)
-- Rieseguibile.
-- =====================================================================

alter table public.staff add column if not exists invited_at timestamptz;

-- colonne leggibili dai membri: tutte tranne email e telefono
revoke select on public.staff from authenticated;
grant select (id, user_id, name, app_role, job_role, area, venues, weekly_hours, on_call, color,
              active, active_from, sort, created_at, updated_at, invited_at)
  on public.staff to authenticated;

-- contatti: solo per gli amministratori
create or replace function public.staff_contacts()
returns table (id uuid, email text, phone text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Solo un amministratore può vedere i contatti'; end if;
  return query select s.id, s.email, s.phone from public.staff s;
end $$;
revoke all on function public.staff_contacts() from public, anon;
grant execute on function public.staff_contacts() to authenticated;

-- il collegamento account ↔ persona avviene anche quando l'account nasce da un invito
-- (trigger già presente: link_staff_on_signup); qui niente da cambiare.
