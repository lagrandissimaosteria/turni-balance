// Edge Function "invita": un amministratore invia l'invito a una persona del personale.
// La persona riceve un'email, apre il link e sceglie la propria password.
// Se l'account esiste già ma la persona non è mai entrata, rimanda il link per impostare la password.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const ALLOWED = ['https://turni.balancefandb.it/', 'https://lagrandissimaosteria.github.io/turni-balance/'];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Metodo non consentito' }, 405);
  try {
    // chiave segreta: nuovo formato (SUPABASE_SECRET_KEYS) o vecchio (SUPABASE_SERVICE_ROLE_KEY)
    let secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    try {
      const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
      secret = keys.default ?? Object.values(keys)[0] ?? secret;
    } catch { /* resta la chiave vecchia */ }
    if (!secret) return json({ error: 'Configurazione mancante' }, 500);
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, String(secret), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // chi chiama deve essere un amministratore attivo
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: who, error: whoErr } = await admin.auth.getUser(token);
    if (whoErr || !who?.user) return json({ error: 'Accesso non valido' }, 401);
    const { data: me } = await admin.from('staff').select('id, app_role, active').eq('user_id', who.user.id).maybeSingle();
    if (!me || !me.active || me.app_role !== 'admin') return json({ error: 'Solo un amministratore può invitare' }, 403);

    const body = await req.json().catch(() => ({}));
    const staffId = typeof body.staff_id === 'string' ? body.staff_id : '';
    const redirectTo = ALLOWED.includes(body.redirect_to) ? body.redirect_to : ALLOWED[0];
    if (!/^[0-9a-f-]{36}$/i.test(staffId)) return json({ error: 'Persona non valida' }, 400);

    const { data: p } = await admin.from('staff').select('id, name, email, user_id, active').eq('id', staffId).maybeSingle();
    if (!p) return json({ error: 'Persona non trovata' }, 404);
    if (!p.active) return json({ error: 'La persona non è attiva' }, 400);
    const email = String(p.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Manca un'email valida" }, 400);

    if (p.user_id) {
      const { data: u } = await admin.auth.admin.getUserById(p.user_id);
      if (u?.user?.last_sign_in_at) return json({ error: 'Ha già fatto il primo accesso' }, 409);
      const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) return json({ error: error.message }, 400);
    } else {
      const { error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
      if (error) return json({ error: error.message }, 400);
    }
    await admin.from('staff').update({ invited_at: new Date().toISOString() }).eq('id', p.id);
    return json({ ok: true });
  } catch (e) {
    return json({ error: 'Errore interno' }, 500);
  }
});
