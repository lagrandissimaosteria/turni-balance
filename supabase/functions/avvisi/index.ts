// Edge Function "avvisi": spedisce come notifica push le notifiche nuove della tabella public.notifications.
// Viene svegliata dal database (trigger + recupero ogni 5 minuti). Non serve login:
// fa solo una cosa, spedire le notifiche non ancora spedite, quindi chiamarla in più non fa danni.
// Le chiavi VAPID le crea da sola al primo avvio e le salva nel database (schema privato).
// Impostazione richiesta: "Verify JWT" disattivato per questa funzione.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function secretKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    const k = String(keys.default ?? Object.values(keys)[0] ?? '');
    if (k) return k;
  } catch { /* formato vecchio */ }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
}

type Row = { id: number; staff_id: string; kind: string; title: string; body: string | null; link: Record<string, unknown> | null };
type Sub = { id: number; staff_id: string; endpoint: string; p256dh: string; auth: string };

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Metodo non consentito' }, 405);
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const secret = secretKey();
  if (!url || !secret) return json({ error: 'Configurazione mancante' }, 500);
  const db = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });

  // 1. chiavi VAPID (create una volta sola)
  let { data: keys, error: kErr } = await db.rpc('push_keys_get');
  if (kErr) return json({ error: 'Chiavi non leggibili' }, 500);
  if (!keys?.vapid_public || !keys?.vapid_private) {
    const k = webpush.generateVAPIDKeys();
    const { error } = await db.rpc('push_keys_init', { p_public: k.publicKey, p_private: k.privateKey });
    if (error) return json({ error: 'Chiavi non salvate' }, 500);
    ({ data: keys } = await db.rpc('push_keys_get'));   // rilegge: se due chiamate partono insieme vince la prima
  }
  webpush.setVapidDetails('mailto:info@balancefandb.it', keys.vapid_public, keys.vapid_private);

  // 2. notifiche da spedire
  const { data: rows, error: cErr } = await db.rpc('push_claim', { p_limit: 200 });
  if (cErr) return json({ error: 'Coda non leggibile' }, 500);
  const list = (rows ?? []) as Row[];
  if (!list.length) return json({ sent: 0 });

  const staffIds = [...new Set(list.map(r => r.staff_id))];
  const { data: subs, error: sErr } = await db.from('push_subscriptions')
    .select('id, staff_id, endpoint, p256dh, auth').in('staff_id', staffIds);
  if (sErr) return json({ error: 'Iscrizioni non leggibili' }, 500);

  // 3. invio
  let sent = 0, failed = 0;
  const dead: number[] = [], ok: number[] = [];
  const jobs: Promise<void>[] = [];
  for (const n of list) {
    const payload = JSON.stringify({ title: n.title, body: n.body ?? '', link: n.link ?? {}, tag: n.kind + '-' + n.id });
    for (const s of (subs ?? []) as Sub[]) {
      if (s.staff_id !== n.staff_id) continue;
      jobs.push(webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload,
        { TTL: 60 * 60 * 24, urgency: 'normal' })
        .then(() => { sent++; ok.push(s.id); })
        .catch((e: { statusCode?: number }) => {
          failed++;
          if (e?.statusCode === 404 || e?.statusCode === 410) dead.push(s.id);   // telefono disiscritto
        }));
    }
  }
  await Promise.all(jobs);
  if (dead.length) await db.from('push_subscriptions').delete().in('id', dead);
  if (ok.length) await db.from('push_subscriptions').update({ last_ok_at: new Date().toISOString() }).in('id', [...new Set(ok)]);
  return json({ notifications: list.length, sent, failed, removed: dead.length });
});
