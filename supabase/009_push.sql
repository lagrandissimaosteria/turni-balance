-- 009_push.sql — notifiche push sul telefono
-- Ogni riga nuova in public.notifications viene spedita come push dalla Edge Function "avvisi".
-- La funzione non richiede login: elabora solo le notifiche non ancora spedite (non si può usare per altro).
-- Le chiavi VAPID le genera la funzione stessa al primo avvio e le salva qui: nessuno le deve copiare a mano.
-- Rollback: drop trigger notifications_push on public.notifications; select cron.unschedule('turni-push');
--           drop table public.push_subscriptions, private.app_keys; alter table public.notifications drop column pushed_at;

create extension if not exists pg_net;

-- 1. Iscrizioni dei dispositivi -----------------------------------------------------------
create table if not exists public.push_subscriptions (
  id          bigserial primary key,
  staff_id    uuid not null references public.staff(id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  ua          text,
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz
);
create index if not exists push_subscriptions_staff_idx on public.push_subscriptions (staff_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from public, anon, authenticated;
grant select on public.push_subscriptions to authenticated;
grant select, update, delete on public.push_subscriptions to service_role;   -- la Edge Function legge, aggiorna e toglie le iscrizioni scadute
drop policy if exists push_own on public.push_subscriptions;
create policy push_own on public.push_subscriptions for select to authenticated using (staff_id = public.my_staff_id());

create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_ua text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.my_staff_id();
begin
  if v_me is null then raise exception 'Accesso non valido'; end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'Iscrizione non valida';
  end if;
  insert into public.push_subscriptions(staff_id, endpoint, p256dh, auth, ua)
  values (v_me, p_endpoint, p_p256dh, p_auth, left(p_ua, 200))
  on conflict (endpoint) do update set staff_id = excluded.staff_id, p256dh = excluded.p256dh,
    auth = excluded.auth, ua = excluded.ua;
end $$;

create or replace function public.push_unsubscribe(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and staff_id = public.my_staff_id();
$$;
revoke all on function public.push_subscribe(text,text,text,text), public.push_unsubscribe(text) from public, anon;
grant execute on function public.push_subscribe(text,text,text,text), public.push_unsubscribe(text) to authenticated;

-- 2. Chiavi VAPID (private, mai esposte alle API) ------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.app_keys (
  name   text primary key,
  value  text not null,
  created_at timestamptz not null default now()
);
alter table private.app_keys enable row level security;
revoke all on private.app_keys from public, anon, authenticated;

-- la chiave pubblica serve al telefono per iscriversi
create or replace function public.vapid_public_key() returns text
language sql stable security definer set search_path = public as $$
  select value from private.app_keys where name = 'vapid_public'
$$;
revoke all on function public.vapid_public_key() from public, anon;
grant execute on function public.vapid_public_key() to authenticated;

-- solo per la Edge Function (chiave service_role)
create or replace function public.push_keys_get() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_object_agg(name, value) from private.app_keys where name in ('vapid_public', 'vapid_private')
$$;
create or replace function public.push_keys_init(p_public text, p_private text) returns void
language sql security definer set search_path = public as $$
  insert into private.app_keys(name, value) values ('vapid_public', p_public), ('vapid_private', p_private)
  on conflict (name) do nothing;
$$;
revoke all on function public.push_keys_get(), public.push_keys_init(text,text) from public, anon, authenticated;
grant execute on function public.push_keys_get(), public.push_keys_init(text,text) to service_role;

-- 3. Coda delle notifiche da spedire -------------------------------------------------------
alter table public.notifications add column if not exists pushed_at timestamptz;
-- le notifiche già esistenti non vanno spedite adesso
update public.notifications set pushed_at = now() where pushed_at is null;

-- prende in carico al massimo p_limit notifiche recenti non ancora spedite (sicuro anche se due chiamate arrivano insieme)
create or replace function public.push_claim(p_limit int default 100)
returns table (id bigint, staff_id uuid, kind text, title text, body text, link jsonb)
language sql security definer set search_path = public as $$
  update public.notifications n set pushed_at = now()
   where n.id in (select x.id from public.notifications x
                   where x.pushed_at is null and x.created_at > now() - interval '12 hours'
                   order by x.id limit least(greatest(p_limit, 1), 500)
                   for update skip locked)
  returning n.id, n.staff_id, n.kind, n.title, n.body, n.link
$$;
revoke all on function public.push_claim(int) from public, anon, authenticated;
grant execute on function public.push_claim(int) to service_role;

-- 4. Sveglia della Edge Function: a ogni nuova notifica + ogni 5 minuti come recupero ------
create or replace function public.notifications_push_kick() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://nwztqycmcoijlqfyokfv.supabase.co/functions/v1/avvisi',
    body := '{}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 10000);
  return null;
exception when others then
  return null;   -- una push mancata non deve mai bloccare il salvataggio di un turno
end $$;
revoke all on function public.notifications_push_kick() from public, anon, authenticated;

drop trigger if exists notifications_push on public.notifications;
create trigger notifications_push after insert on public.notifications
  for each statement execute function public.notifications_push_kick();

do $$ begin
  perform cron.unschedule('turni-push') where exists (select 1 from cron.job where jobname = 'turni-push');
  perform cron.schedule('turni-push', '*/5 * * * *',
    $c$select net.http_post(url := 'https://nwztqycmcoijlqfyokfv.supabase.co/functions/v1/avvisi',
                           body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb)
       where exists (select 1 from public.notifications where pushed_at is null and created_at > now() - interval '12 hours')$c$);
end $$;

-- verifica
select (select count(*) from public.notifications where pushed_at is null) as da_spedire,
       (select count(*) from cron.job where jobname = 'turni-push') as recupero,
       (select count(*) from pg_trigger where tgname = 'notifications_push') as trigger;
