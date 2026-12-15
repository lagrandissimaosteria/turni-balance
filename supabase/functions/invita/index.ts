// Edge Function "invita": un amministratore invia l'invito a una persona del personale.
// La persona riceve un'email, apre il link e sceglie la propria password.
// Se l'account esiste già ma la persona non è mai entrata, rimanda il link per impostare la password.
//
// Permessi e dati della persona si leggono COME L'UTENTE CHE CHIAMA (sua sessione + regole RLS):
// is_admin() e staff_contacts() fanno già i controlli nel database.
// La chiave segreta serve solo per le operazioni di amministrazione degli account (invito, stato accesso).
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const ALLOWED = ['https://turni.balancefandb.it/', 'https://lagrandissimaosteria.github.io/turni-balance/'];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const NO_SESSION = { persistSession: false, autoRefreshToken: false };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Metodo non consentito' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL') ?? '';
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const publicKey = req.headers.get('apikey') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    if (!url || !token || !publicKey) return json({ error: 'Accesso non valido' }, 401);

    // 1. chi chiama, con la sua sessione
    const asUser = createClient(url, publicKey, { auth: NO_SESSION, global: { headers: { Authorization: `Bearer ${token}` } } });
    const { data: isAdmin, error: admErr } = await asUser.rpc('is_admin');
    if (admErr) return json({ error: 'Accesso non valido' }, 401);
    if (!isAdmin) return json({ error: 'Solo un amministratore può invitare' }, 403);

    const body = await req.json().catch(() => ({}));
    const staffId = typeof body.staff_id === 'string' ? body.staff_id : '';
    const redirectTo = ALLOWED.includes(body.redirect_to) ? body.redirect_to : ALLOWED[0];
    if (!/^[0-9a-f-]{36}$/i.test(staffId)) return json({ error: 'Persona non valida' }, 400);

    const { data: p, error: pErr } = await asUser.from('staff').select('id, name, user_id, active').eq('id', staffId).maybeSingle();
    if (pErr) return json({ error: 'Lettura del personale non riuscita' }, 500);
    if (!p) return json({ error: 'Persona non trovata' }, 404);
    if (!p.active) return json({ error: 'La persona non è attiva' }, 400);
    const { data: contacts, error: cErr } = await asUser.rpc('staff_contacts');
    if (cErr) return json({ error: 'Lettura dei contatti non riuscita' }, 500);
    const email = String((contacts ?? []).find((c: { id: string }) => c.id === staffId)?.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Manca un'email valida" }, 400);

    // 2. operazioni sugli account: servono la chiave segreta
    // nuovo formato (SUPABASE_SECRET_KEYS) o vecchio (SUPABASE_SERVICE_ROLE_KEY)
    let secret = '';
    try {
      const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
      secret = String(keys.default ?? Object.values(keys)[0] ?? '');
    } catch { /* prova la chiave vecchia */ }
    if (!secret) secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!secret) return json({ error: 'Configurazione mancante' }, 500);
    const admin = createClient(url, secret, { auth: NO_SESSION });

    if (p.user_id) {
      const { data: u, error: uErr } = await admin.auth.admin.getUserById(p.user_id);
      if (uErr) return json({ error: 'Account non leggibile: ' + uErr.message }, 500);
      if (u?.user?.last_sign_in_at) return json({ error: 'Ha già fatto il primo accesso' }, 409);
      const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) return json({ error: error.message }, 400);
    } else {
      const { error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
      if (error) return json({ error: error.message }, 400);
    }
    await asUser.from('staff').update({ invited_at: new Date().toISOString() }).eq('id', p.id);
    return json({ ok: true });
  } catch (_e) {
    return json({ error: 'Errore interno' }, 500);
  }
});
