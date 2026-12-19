-- 011 — Bacheca: compaiono anche i cambi d'orario dei turni e le iscrizioni dei colleghi all'app.
-- Sostituisce solo la funzione team_feed (stessa firma, stessi permessi). Nessun dato toccato. Rieseguibile.
-- Rollback: rieseguire 005_bacheca_nascondi.sql (ripristina la versione precedente di team_feed).

create or replace function public.team_feed(p_days int default 30, p_limit int default 150)
returns table (id bigint, at timestamptz, actor text, ev text, data jsonb)
language sql stable security definer set search_path = public as $$
  with a as (
    select * from public.audit_log
    where public.is_member()
      and at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90))
      and table_name in ('requests', 'shifts', 'venues', 'staff')
  ),
  sk as (select array['id','venue_id','day','service_key','staff_id','start_time','end_time','status','job_role'] k),
  ev as (
    -- richieste: proposte per turni aperti, cambi, coperture, cessioni; poi esito
    select a.id, a.at, a.actor_name,
           case when a.action = 'INSERT' then 'req_' else 'dec_' end || (a.new_data->>'kind') as ev,
           jsonb_build_object(
             'status',    a.new_data->>'status',
             'requester', a.new_data->>'requester_id',
             'peer',      a.new_data->>'peer_id',
             'shift',  (select public.feed_pick(to_jsonb(s), (select k from sk)) from public.shifts s where s.id = (a.new_data->>'shift_id')::uuid),
             'target', (select public.feed_pick(to_jsonb(s), (select k from sk)) from public.shifts s where s.id = (a.new_data->>'target_shift_id')::uuid)
           ) as data
    from a
    where a.table_name = 'requests'
      and a.new_data->>'kind' in ('claim', 'swap', 'cover', 'give')
      and (a.action = 'INSERT'
           or (a.action = 'UPDATE' and a.old_data->>'status' is distinct from a.new_data->>'status'
               and a.new_data->>'status' in ('approved', 'rejected')))
    union all
    -- turni: aperti dall'amministrazione, spostati o riassegnati (non le sole modifiche d'orario,
    -- non quelli già raccontati dalla conferma di una richiesta)
    select a.id, a.at, a.actor_name,
           case when a.action = 'INSERT' then 'shift_open' else 'shift_move' end,
           jsonb_build_object('old', public.feed_pick(a.old_data, (select k from sk)),
                              'new', public.feed_pick(a.new_data, (select k from sk)))
    from a
    where a.table_name = 'shifts'
      and ((a.action = 'INSERT' and a.new_data->>'status' = 'open')
        or (a.action = 'UPDATE'
            and (a.old_data->>'staff_id', a.old_data->>'day', a.old_data->>'service_key', a.old_data->>'venue_id', a.old_data->>'status')
                is distinct from
                (a.new_data->>'staff_id', a.new_data->>'day', a.new_data->>'service_key', a.new_data->>'venue_id', a.new_data->>'status')
            and a.new_data->>'status' <> 'leave' and a.old_data->>'status' <> 'leave'
            and not exists (select 1 from public.audit_log r
                            where r.table_name = 'requests' and r.action = 'UPDATE'
                              and r.at between a.at - interval '10 seconds' and a.at + interval '10 seconds'
                              and a.row_id in (r.new_data->>'shift_id', r.new_data->>'target_shift_id'))))
    union all
    -- turni: solo cambio d'orario (stesso giorno, servizio, locale e persona) — 011
    select a.id, a.at, a.actor_name, 'shift_time',
           jsonb_build_object('old', public.feed_pick(a.old_data, (select k from sk)),
                              'new', public.feed_pick(a.new_data, (select k from sk)))
    from a
    where a.table_name = 'shifts' and a.action = 'UPDATE'
      and a.new_data->>'staff_id' is not null
      and (a.old_data->>'staff_id', a.old_data->>'day', a.old_data->>'service_key', a.old_data->>'venue_id', a.old_data->>'status')
          is not distinct from
          (a.new_data->>'staff_id', a.new_data->>'day', a.new_data->>'service_key', a.new_data->>'venue_id', a.new_data->>'status')
      and (a.old_data->>'start_time', a.old_data->>'end_time') is distinct from (a.new_data->>'start_time', a.new_data->>'end_time')
      and a.new_data->>'status' not in ('leave', 'open')
    union all
    -- locali: chiusure e aperture straordinarie
    select a.id, a.at, a.actor_name, 'venue',
           jsonb_build_object('venue', a.new_data->>'id',
             'old_closed', a.old_data->'closed_days', 'new_closed', a.new_data->'closed_days',
             'old_extra', (select coalesce(jsonb_agg(jsonb_build_object('key', s->>'key', 'dates', s->'dates')), '[]') from jsonb_array_elements(a.old_data->'services') s),
             'new_extra', (select coalesce(jsonb_agg(jsonb_build_object('key', s->>'key', 'dates', s->'dates')), '[]') from jsonb_array_elements(a.new_data->'services') s))
    from a
    where a.table_name = 'venues' and a.action = 'UPDATE'
      and (a.old_data->'closed_days' is distinct from a.new_data->'closed_days'
           or jsonb_path_query_array(a.old_data->'services', '$[*].dates') is distinct from jsonb_path_query_array(a.new_data->'services', '$[*].dates'))
    union all
    -- nuovi colleghi
    select a.id, a.at, a.actor_name, 'welcome', jsonb_build_object('name', a.new_data->>'name', 'staff', a.new_data->>'id')
    from a
    where a.table_name = 'staff' and a.action = 'INSERT'
    union all
    -- iscrizioni: un collega ha attivato il suo accesso all'app — 011
    select a.id, a.at, a.actor_name, 'joined', jsonb_build_object('name', a.new_data->>'name', 'staff', a.new_data->>'id')
    from a
    where a.table_name = 'staff' and a.action = 'UPDATE'
      and a.old_data->>'user_id' is null and a.new_data->>'user_id' is not null
  )
  select * from ev
   where not exists (select 1 from public.feed_hidden h where h.audit_id = ev.id)
   order by at desc limit least(greatest(coalesce(p_limit, 150), 1), 300)
$$;
