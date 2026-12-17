-- 007 — Mansione al femminile: ogni mansione ha anche la forma femminile e ogni persona il genere.
-- Rieseguibile. Rollback: alter table public.job_roles drop column label_f; alter table public.staff drop column gender;
alter table public.job_roles add column if not exists label_f text;
update public.job_roles set label_f = v.f from (values
  ('maitre','Maître'), ('sommelier','Sommelier'), ('cameriere','Cameriera'), ('runner','Runner'), ('maschera','Maschera'),
  ('bar','Barista'), ('barman','Barlady'), ('chef','Chef'), ('cuoco','Cuoca'), ('aiuto_cuoco','Aiuto cuoca'),
  ('pastaio','Pastaia'), ('pasticcere','Pasticcera'), ('lavapiatti','Lavapiatti')
) as v(k, f) where key = v.k and label_f is null;

alter table public.staff add column if not exists gender text check (gender in ('m','f'));
grant select (gender) on public.staff to authenticated;
update public.staff set gender = 'f' where gender is null and name in ('Rossella','Giulia','Livia','Avigail','Vanessa','Francesca');
update public.staff set gender = 'm' where gender is null and name in ('Matteo','Ali','Antonio Crescente','Antonio Conticello','Davide','Gianmaria','Giacomo Peron','Giacomo Tosi','Teo','Mario','Medhi','Mattia Besana','Luca');
select name, gender from public.staff order by gender nulls first, name;

-- all'iscrizione si sceglie come essere indicati (es. cameriere / cameriera); va sulla scheda quando l'accesso è approvato
alter table public.join_requests add column if not exists gender text check (gender in ('m','f'));

create or replace function public.join_on_signup() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_code text := new.raw_user_meta_data ->> 'join_code';
        v_staff uuid;
        v_name text;
        v_gender text := nullif(new.raw_user_meta_data ->> 'gender', '');
begin
  if v_code is null then return new; end if;
  begin v_staff := (new.raw_user_meta_data ->> 'staff_id')::uuid; exception when others then return new; end;
  if not public.join_code_ok(v_code) then return new; end if;
  if v_gender not in ('m','f') then v_gender := null; end if;
  select name into v_name from public.staff
   where id = v_staff and active and user_id is null
     and not exists (select 1 from public.join_requests j where j.staff_id = v_staff and j.status = 'pending');
  if v_name is null then return new; end if;
  insert into public.join_requests(user_id, staff_id, email, gender) values (new.id, v_staff, coalesce(new.email, ''), v_gender)
    on conflict (user_id) do nothing;
  perform public.notify_admins('join', 'Nuovo accesso da approvare: ' || v_name,
                               coalesce(new.email, '') || ' chiede di entrare come ' || v_name, null);
  return new;
end $$;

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
           gender = coalesce(r.gender, gender),
           email = coalesce(email, case when exists (select 1 from public.staff x where lower(x.email) = lower(r.email)) then null else r.email end)
     where id = r.staff_id;
    update public.join_requests set status = 'approved', decided_by = auth.uid(), decided_at = now() where id = r.id;
    perform public.notify(r.staff_id, 'join', 'Accesso approvato', 'Benvenuto nei turni!', null);
  else
    update public.join_requests set status = 'rejected', decided_by = auth.uid(), decided_at = now() where id = r.id;
  end if;
end $$;
