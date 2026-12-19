/* Turni Balance — app (vanilla JS, Supabase). Un solo file di logica.
   Regole di accesso e controlli stanno nel database (RLS + funzioni RPC): l'interfaccia
   non è mai l'unica difesa. */
'use strict';

/* ---------------- costanti ---------------- */
const MESI = ['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'];
const GG = ['Dom','Lun','Mar','Mer','Gio','Ven','Sab'];
const GG_LUNGO = ['Domenica','Lunedì','Martedì','Mercoledì','Giovedì','Venerdì','Sabato'];
/* mansioni: arrivano dalla tabella job_roles (modificabili in Gestione → Personale); questi sono i valori di partenza */
let RUOLI = {cameriere:'Cameriere', sommelier:'Sommelier', maitre:'Maître', bar:'Barista', cuoco:'Cuoco', lavapiatti:'Lavapiatti'};
let RUOLI_PL = {cameriere:'camerieri', sommelier:'sommelier', maitre:'maître', bar:'baristi', cuoco:'cuochi', lavapiatti:'lavapiatti'};
let ORDINE_RUOLI = ['maitre','sommelier','cameriere','bar','cuoco','lavapiatti'];
let ZONA_CUCINA = new Set(['cuoco','lavapiatti']);
let RUOLI_F = {cameriere:'Cameriera', cuoco:'Cuoca'};
/* mansione della persona, al femminile quando serve */
const roleOf = p => (p?.gender === 'f' && RUOLI_F[p.job_role]) || RUOLI[p?.job_role] || '';
const CUCINA = r => ZONA_CUCINA.has(r);
function setRoles(list) {
  if (!list || !list.length) return;
  const act = list.filter(r => r.active).sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label));
  RUOLI = Object.fromEntries(list.map(r => [r.key, r.label]));
  RUOLI_PL = Object.fromEntries(list.map(r => [r.key, r.plural]));
  RUOLI_F = Object.fromEntries(list.filter(r => r.label_f).map(r => [r.key, r.label_f]));
  ORDINE_RUOLI = act.map(r => r.key);
  ZONA_CUCINA = new Set(list.filter(r => r.area === 'cucina').map(r => r.key));
}
const TIPI_RICHIESTA = {claim:'Turno aperto', swap:'Scambio', cover:'Copertura', give:'Cessione', leave:'Ferie', permit:'Permesso'};
const STATI = {pending_peer:'In attesa del collega', pending_admin:'In attesa di conferma', approved:'Confermata',
  rejected:'Non accolta', declined:'Rifiutata dal collega', withdrawn:'Ritirata', expired:'Scaduta'};

/* ---------------- utilità ---------------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
/* settimana operativa martedì → lunedì */
/* le settimane vanno da lunedì a domenica */
const weekStartOf = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); const w = x.getDay(); return addDays(x, w === 0 ? -6 : 1 - w); };
const monthStart = d => new Date(d.getFullYear(), d.getMonth(), 1);
const t5 = s => s ? String(s).slice(0, 5) : '';
const hm = t => { const x = t5(t); if (!x) return ''; const [h, m] = x.split(':'); return (h === '00' ? '24' : String(+h)) + (m === '00' ? '' : ':' + m); };
/* orario effettivo (se corretto da un amministratore) al posto di quello pianificato */
const effS = s => s.actual_start || s.start_time, effE = s => s.actual_end || s.end_time;
const rangeShort = s => effS(s) && effE(s) ? hm(effS(s)) + '–' + hm(effE(s)) : '';
const range = s => effS(s) && effE(s) ? t5(effS(s)) + '–' + t5(effE(s)) : '';
const hours = s => { if (!effS(s) || !effE(s)) return 0; const [a, b] = [effS(s), effE(s)].map(x => { const [h, m] = x.split(':').map(Number); return h + m / 60; }); let e = b; if (e <= a) e += 24; return e - a; };
const fmtH = n => (Math.round(n * 10) / 10).toString().replace('.', ',');
const dayLabel = d => GG[d.getDay()] + ' ' + d.getDate();
const longDay = d => GG_LUNGO[d.getDay()] + ' ' + d.getDate() + ' ' + MESI[d.getMonth()];
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const isWide = () => matchMedia('(min-width: 700px)').matches;   /* griglia da tablet in verticale in su */
function lsGet(k, def) { try { const v = localStorage.getItem('turni.' + k); return v == null ? def : JSON.parse(v); } catch { return def; } }
function lsSet(k, v) { try { localStorage.setItem('turni.' + k, JSON.stringify(v)); } catch {} }
let toastT;
function toast(msg, action) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT);
  if (action) { const b = document.createElement('button'); b.type = 'button'; b.textContent = action.label; b.onclick = () => { t.hidden = true; action.fn(); }; t.append(b); }
  toastT = setTimeout(() => t.hidden = true, action ? 6000 : 3200);
}
function errMsg(e) { const m = e?.message || String(e); return m.replace(/^.*?ERROR:\s*/, ''); }

/* ---------------- client ---------------- */
const CFG = window.TURNI_CONFIG || {};
/* link d'invito o di recupero: va letto prima che il client consumi l'indirizzo */
const LINK_TYPE = new URLSearchParams(location.hash.slice(1)).get('type') || new URLSearchParams(location.search).get('type') || '';
const JOIN_CODE = new URLSearchParams(location.search).get('iscrizione') || '';
const LINK_ERROR = new URLSearchParams(location.hash.slice(1)).get('error_description') || '';
const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' }
});
const STAFF_COLS = 'id,user_id,name,app_role,job_role,gender,area,venues,weekly_hours,on_call,color,active,active_from,active_to,sort,invited_at';
/* attivo in un certo giorno: spunta Attivo e non oltre l'ultimo giorno di lavoro */
const activeOn = (p, day) => !!p && p.active && (!p.active_to || p.active_to >= day);

/* ---------------- stato ---------------- */
const S = {
  session: null, me: null, admin: false, realAdmin: false, preview: lsGet('preview', false), ready: false,
  staff: [], venues: [], shifts: [], requests: [], notifs: [], rules: [], excs: [], months: [], audit: [],
  tab: lsGet('tab', 'home'), feed: [], dayForm: { venue: '', kind: 'closed' }, mode: lsGet('mode', 'week'), venue: lsGet('venue', null),
  week: weekStartOf(today()), month: monthStart(today()), selDay: iso(today()),
  mine: lsGet('mine', false), person: lsGet('person', ''), showKitchen: lsGet('kitchen', false), openAll: false, mgmt: 'richieste',
  authEmail: '', authMode: JOIN_CODE ? 'join' : 'login', joinList: null, joinDone: false, joins: [], joinLink: '', myJoin: undefined, needPassword: ['invite', 'recovery'].includes(LINK_TYPE), contacts: {}
};
const ALL = 'all';   /* vista con tutti i locali */
const staffById = id => S.staff.find(p => p.id === id);
const venueById = id => S.venues.find(v => v.id === id);
const nameOf = id => staffById(id)?.name || '—';
/* colori delle persone: tinte da calendario Apple, leggermente smorzate */
const COLOR_NAMES = ['Blu', 'Verde', 'Arancio', 'Viola', 'Rosa', 'Azzurro', 'Indaco', 'Marrone', 'Rosso', 'Turchese', 'Ocra', 'Grigio'];
const PALETTE = ['#007AFF', '#34C759', '#FF9500', '#AF52DE', '#FF2D55', '#30B0C7', '#5856D6', '#A2845E', '#FF3B30', '#00C7BE', '#D9A400', '#8E8E93'];
const DEFAULT_COLOR = '#888888';
function personColor(id) {
  const p = staffById(id); if (!p) return '#8E8E93';
  if (p.color && p.color.toUpperCase() !== DEFAULT_COLOR) return p.color;
  const order = [...S.staff].sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
  return PALETTE[Math.max(0, order.findIndex(x => x.id === id)) % PALETTE.length];
}
const tint = id => { const c = personColor(id); return `--c:${c};--t:${c}1F`; };
const isFinal = day => S.months.some(m => m.month === iso(monthStart(parse(day))));

/* ---------------- dati ---------------- */
function loadRange() {
  /* finestra di lavoro: mese visibile e settimana visibile, con margine per scambi e mese */
  const a = [addDays(S.week, -7), addDays(monthStart(S.month), -7), addDays(today(), -1)];
  const b = [addDays(S.week, 14), addDays(new Date(S.month.getFullYear(), S.month.getMonth() + 1, 0), 7), addDays(today(), 70)];
  return [iso(new Date(Math.min(...a))), iso(new Date(Math.max(...b)))];
}
async function q(p) { const { data, error } = await p; if (error) throw error; return data; }
async function loadAll() {
  const [from, to] = loadRange();
  const [staff, venues, shifts, requests, notifs, rules, excs, months] = await Promise.all([
    q(sb.from('staff').select(STAFF_COLS).order('sort').order('name')),
    q(sb.from('venues').select('*').order('sort')),
    q(sb.from('shifts').select('*').gte('day', from).lte('day', to).order('day').order('start_time')),
    q(sb.from('requests').select('*').order('created_at', { ascending: false }).limit(200)),
    q(sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(60)),
    q(sb.from('availability_rules').select('*').order('weekday')),
    q(sb.from('availability_exceptions').select('*').order('date_from')),
    q(sb.from('month_publication').select('*'))
  ]);
  Object.assign(S, { staff, venues, shifts, requests, notifs, rules, excs, months });
  /* chi non è più attivo sparisce dai turni da oggi in poi (i dati restano nel database, lo storico resta visibile) */
  const t0 = iso(today()), byId = Object.fromEntries(staff.map(p => [p.id, p]));
  S.shifts = shifts.filter(s => !s.staff_id || s.day < t0 || activeOn(byId[s.staff_id], s.day));
  try { S.feed = (await q(sb.rpc('team_feed', { p_days: 30, p_limit: 150 }))) || []; } catch (e) { console.error(e); S.feed = []; }
  try { S.roles = (await q(sb.from('job_roles').select('*').order('sort'))) || []; setRoles(S.roles); } catch (e) { console.error(e); S.roles = []; }
  S.me = staff.find(p => p.user_id === S.session.user.id) || null;
  S.realAdmin = S.me?.app_role === 'admin';
  S.admin = S.realAdmin && !S.preview;
  if (!S.venue || (S.venue !== ALL && !venueById(S.venue))) S.venue = (S.me?.venues || [])[0] || venues[0]?.id;
  if (S.realAdmin) {
    S.audit = await q(sb.from('audit_log').select('*').order('at', { ascending: false }).limit(80));
    const c = await q(sb.rpc('staff_contacts'));
    S.contacts = Object.fromEntries((c || []).map(x => [x.id, x]));
    try { S.joins = (await q(sb.rpc('join_requests_admin'))) || []; } catch (e) { console.error(e); S.joins = []; }
  }
  sb.rpc('expire_requests').then(() => {});
}
let reloadT;
function scheduleReload() { clearTimeout(reloadT); reloadT = setTimeout(async () => { try { await loadAll(); render(); } catch (e) { console.error(e); } }, 250); }
function subscribe() {
  const ch = sb.channel('turni');
  ['shifts', 'requests', 'notifications', 'availability_rules', 'availability_exceptions', 'month_publication', 'venues', 'staff', 'job_roles']
    .forEach(t => ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, scheduleReload));
  ch.subscribe();
}

/* ---------------- logica turni ---------------- */
/* orari per giorno: services[].days = {"0": {start, end}} sovrascrive inizio/fine in quel giorno della settimana */
function servicesOn(v, d) { const day = iso(d); return (v.services || []).filter(s => (s.weekdays || []).includes(d.getDay()) || (s.dates || []).includes(day)).map(s => ({ ...s, ...((s.days || {})[d.getDay()] || {}) })).sort((a, b) => t5(a.start).localeCompare(t5(b.start))); }
function closed(v, d) { return (v.closed_days || []).includes(iso(d)); }
function shiftsOn(day, vid) { return S.shifts.filter(s => s.day === day && (!vid || s.venue_id === vid)); }
function myShifts(fromDay) { return S.shifts.filter(s => s.staff_id === S.me?.id && s.status === 'assigned' && (!fromDay || s.day >= fromDay)); }
function absentOn(sid, day) { return S.excs.some(e => e.staff_id === sid && e.kind === 'unavailable' && !e.start_time && e.date_from <= day && e.date_to >= day); }
function availText(sid, d) {
  const day = iso(d);
  if (absentOn(sid, day)) return 'assente';
  if (S.excs.some(e => e.staff_id === sid && e.kind === 'available' && e.date_from <= day && e.date_to >= day)) return 'disponibile';
  const r = S.rules.filter(x => x.staff_id === sid && x.weekday === d.getDay() && (!x.valid_from || x.valid_from <= day) && (!x.valid_to || x.valid_to >= day));
  if (!r.length) return '';
  return r.map(x => t5(x.start_time) === '00:00' && ['23:59', '00:00'].includes(t5(x.end_time)) ? 'tutto il giorno' : 'dalle ' + t5(x.start_time).replace(/^0/, '').replace(':00', '')).join(' · ');
}
function roster(vid) {
  /* Nella vista di un locale compaiono solo: chi ha turni in questo locale nella settimana visibile,
     oppure chi è assegnato al locale e quella settimana non lavora altrove (così resta assegnabile). */
  const a = iso(S.week), b = iso(addDays(S.week, 6));
  const wk = S.shifts.filter(s => s.staff_id && s.status !== 'open' && s.day >= a && s.day <= b);
  return S.staff.filter(p => {
    if (!S.showKitchen && CUCINA(p.job_role)) return false;
    const own = wk.filter(s => s.staff_id === p.id);
    if (own.some(s => s.venue_id === vid)) return true;
    return activeOn(p, a) && (p.venues || []).includes(vid) && !own.length;
  }).sort((a, b) => (ORDINE_RUOLI.indexOf(a.job_role) - ORDINE_RUOLI.indexOf(b.job_role)) || (a.sort - b.sort) || a.name.localeCompare(b.name));
}
/* momento del turno: pranzo (inizio prima delle 15) o sera */
const mom = s => { const t = t5(s.start_time) || (venueById(s.venue_id)?.services || []).find(x => x.key === s.service_key)?.start || ''; return t && t < '15:00' ? 'am' : 'pm'; };
function venueColor(vid) { return venueById(vid)?.color || '#8E8E93'; }
const vtint = vid => { const c = venueColor(vid); return `--c:${c};--t:${c}1F`; };
/* Fabbisogno di sala per servizio: venues.services[].need = [{n, weekdays?, from?, to?}], vince la regola più specifica (l'ultima valida). */
function needFor(v, day, key) {
  const svc = (v?.services || []).find(x => x.key === key); if (!svc || !svc.need) return 0;
  const wd = parse(day).getDay();
  const ok = svc.need.filter(r => (!r.weekdays || r.weekdays.includes(wd)) && (!r.from || r.from <= day) && (!r.to || r.to >= day));
  return ok.length ? +ok[ok.length - 1].n : 0;
}
function salaCount(vid, day, key) { return S.shifts.filter(s => s.venue_id === vid && s.day === day && s.service_key === key && s.status === 'assigned' && !CUCINA(staffById(s.staff_id)?.job_role)).length; }
function weekDays() { return Array.from({ length: 7 }, (_, i) => addDays(S.week, i)); }
function serviceLabel(vid, key) { return (venueById(vid)?.services || []).find(s => s.key === key)?.label || key; }
function shiftTitle(s) { return dayLabel(parse(s.day)) + ' · ' + serviceLabel(s.venue_id, s.service_key).toLowerCase(); }
/* il dipendente può segnare l'orario effettivo dei suoi turni di oggi o passati, del mese corrente o precedente
   (stessa regola della funzione set_my_actual_time nel database) */
function canSetActual(s) {
  if (!s || s.staff_id !== S.me?.id || s.status !== 'assigned') return false;
  const t = today(), min = new Date(t.getFullYear(), t.getMonth() - 1, 1);
  return s.day <= iso(t) && s.day >= iso(min);
}
function shiftDetail(s) { return [venueById(s.venue_id)?.short_name, range(s)].filter(Boolean).join(' · '); }
function myPending(shiftId, kind) { return S.requests.find(r => r.requester_id === S.me?.id && r.shift_id === shiftId && (!kind || r.kind === kind) && ['pending_peer', 'pending_admin'].includes(r.status)); }
function suitable(s) {
  const p = S.me; if (!p) return false;
  return (p.venues || []).includes(s.venue_id) && (!s.job_role || s.job_role === p.job_role) && !absentOn(p.id, s.day);
}

/* ---------------- render ---------------- */
const TAB_ICONS = {
  home: '<path d="M3.5 10.2 12 3.5l8.5 6.7V19a1.5 1.5 0 0 1-1.5 1.5h-4.2v-5.8H9.2v5.8H5A1.5 1.5 0 0 1 3.5 19z"/>',
  turni: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  aperti: '<circle cx="12" cy="12" r="8.5"/><path d="M12 8v8M8 12h8"/>',
  io: '<circle cx="12" cy="8.2" r="3.8"/><path d="M4.5 20.5c1.2-3.8 4.2-5.6 7.5-5.6s6.3 1.8 7.5 5.6"/>',
  gestione: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>'
};
function render() {
  if (!S.session) return S.authMode === 'join' ? renderJoin() : renderAuth();
  if (S.needPassword) return renderNewPassword();
  if (S.pwSaved) return renderPasswordSaved();
  if (!S.ready) { $('#app').innerHTML = '<div class="auth"><p>Caricamento…</p></div>'; return; }
  if (!S.me) { if (S.myJoin === undefined) { S.myJoin = null; sb.rpc('my_join_status').then(({ data }) => { S.myJoin = (data || [])[0] || null; render(); }); } return renderNoStaff(); }
  const tabs = [['home', 'Home'], ['turni', 'Turni'], ['aperti', 'Aperti'], ['io', 'Io']];
  if (S.admin) tabs.push(['gestione', 'Gestione']);
  if (!tabs.some(t => t[0] === S.tab)) S.tab = 'home';
  const unread = S.notifs.filter(n => !n.read_at).length;
  const openN = S.shifts.filter(s => s.status === 'open' && s.day >= iso(today()) && suitable(s)).length;
  const badge = k => k === 'aperti' && openN ? `<span class="badge">${openN > 99 ? '99+' : openN}</span>` : '';
  const tabBtns = tabs.map(([k, l]) => `<button data-tab="${k}" ${S.tab === k ? 'aria-current="page"' : ''} aria-label="${l}${k === 'aperti' && openN ? ', ' + openN : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TAB_ICONS[k]}</svg>${esc(l)}${badge(k)}</button>`).join('');
  const initials = S.me.name.split(/\s+/).map(w => w[0] || '').join('').slice(0, 2).toUpperCase();
  const body = S.tab === 'home' ? viewHome() : S.tab === 'aperti' ? viewAperti() : S.tab === 'io' ? viewIo() : S.tab === 'gestione' ? viewGestione() : viewTurni();
  applyTheme();
  /* animazione di ingresso solo quando cambia davvero la schermata, non a ogni aggiornamento dal database */
  const viewKey = [S.tab, S.venue, S.mode, iso(S.week), iso(S.month), S.mgmt].join('|');
  const enter = viewKey !== render.lastKey; render.lastKey = viewKey;
  $('#app').innerHTML = `<div class="shell">
    <header class="top"><div class="top-in">
      <div class="brand"><img class="brand-logo" src="logo-app.png" alt="">BALANCE</div>
      <nav class="top-tabs" aria-label="Sezioni">${tabBtns}</nav>
      <div class="top-r">
        <button class="bell" data-act="notifs" aria-label="Notifiche${unread ? ', ' + unread + ' nuove' : ''}">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10.5 20a1.8 1.8 0 0 0 3 0"/></svg>${unread ? `<span class="badge">${unread}</span>` : ''}</button>
        ${S.realAdmin && !S.preview ? `<button class="btn sm wide-only" data-act="preview" title="Guarda l'app come la vede un dipendente">Vedi come dipendente</button>` : ''}
        <button class="avatar" data-tab="io" style="--c:${personColor(S.me.id)}" title="${esc(S.me.name)}" aria-label="Il mio profilo">${esc(initials)}</button>
      </div></div></header>
    ${S.preview ? `<div class="preview-bar"><span>Anteprima: vedi l'app come un dipendente. Le richieste non vengono inviate.</span><button class="btn sm" data-act="preview">Torna amministratore</button></div>` : ''}
    <main class="main ${enter ? 'enter' : ''}">${body}</main>
    <nav class="bottom" aria-label="Sezioni">${tabBtns}</nav></div>`;
}

/* colore del locale scelto: header, navigazione e dettagli prendono il suo colore */
function applyTheme() {
  const v = venueById(S.venue), c = v ? venueColor(v.id) : '#C98A1B';   /* tutti i locali: oro del raviolo */
  document.documentElement.style.setProperty('--v', c);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#F9F9FB');
}
/* intro della prima apertura: i loghi del gruppo girano, spariscono, poi compare BALANCE */
const GRUPPO = [['osteria', 'Osteria Lagrandissima', '#2B4C6F'], ['portland', 'Portland', '#7FB77E'], ['cinema', 'Osteria Anteo', '#D7191C']];
const LOGO_LOCALE = { osteria: 'osteria', portland: 'portland', cinema: 'cinema', nobel: 'cinema' };   /* la Sala Nobel usa il logo dell'Anteo */
function intro() {
  const el = document.getElementById('intro'); if (!el) return;
  let seen = false; try { seen = sessionStorage.getItem('turni.intro') === '1'; sessionStorage.setItem('turni.intro', '1'); } catch {}
  if (seen || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.remove(); return; }
  const n = GRUPPO.length;
  el.innerHTML = `<div class="in-ring">${GRUPPO.map(([id, name, c], i) => `<div class="in-logo" style="--a:${i * 360 / n}deg;--c:${c}"><img alt="" src="logos/${id}.png" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'${name.split(' ').map(w => w[0]).join('').slice(0, 2)}'}))"></div>`).join('')}</div>
    <div class="in-word"><img src="logo-app.png" alt="">BALANCE</div>`;
  el.classList.add('go');
  const done = () => { el.classList.add('out'); setTimeout(() => el.remove(), 450); };
  el.onclick = done;
  setTimeout(done, 2600);
}
/* logo del locale a schermo intero, al caricamento e quando si cambia locale */
function venueSplash(vid, slow) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const v = venueById(vid); const el = document.getElementById('splash'); if (!el) return;
  const c = v ? venueColor(v.id) : '#161616';
  const name = v ? v.name : 'Tutti i locali';
  el.style.setProperty('--c', c);
  el.innerHTML = `<div class="sp-in"><img alt="" src="logo${v && LOGO_LOCALE[v.id] ? 's/' + LOGO_LOCALE[v.id] : '-app'}.png" onerror="this.remove()"><div class="sp-name">${esc(name)}</div></div>`;
  el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
  clearTimeout(venueSplash.t); venueSplash.t = setTimeout(() => el.classList.remove('go'), slow ? 1400 : 900);
}
function renderAuth() {
  const err = LINK_ERROR ? `<p class="accent small">Il link non è più valido. Chiedi un nuovo invito oppure usa "Password dimenticata".</p>` : '';
  $('#app').innerHTML = S.authMode === 'reset' ? `<div class="auth">
      <h1>Password dimenticata</h1>
      <p>Scrivi l'email che hai dato al locale: ti mandiamo un link per scegliere una nuova password.</p>
      <form id="f-reset"><div class="field"><label for="email">Email</label>
      <input id="email" class="in" type="email" autocomplete="email" required value="${esc(S.authEmail)}"></div>
      <button class="btn primary block">Mandami il link</button></form>
      <p style="margin-top:16px"><button class="link" data-act="auth-login">Torna all'accesso</button></p></div>`
    : `<div class="auth">
      <img class="auth-logo" src="logo-app.png" alt=""><h1 class="wordmark">BALANCE</h1>
      <p>Entra con l'email e la password che hai scelto dal link d'invito.</p>${err}
      <form id="f-login"><div class="field"><label for="email">Email</label>
      <input id="email" class="in" type="email" autocomplete="email" required value="${esc(S.authEmail)}"></div>
      <div class="field"><label for="pw">Password</label><input id="pw" class="in" type="password" autocomplete="current-password" required></div>
      <button class="btn primary block">Entra</button></form>
      <p style="margin-top:16px"><button class="link" data-act="auth-reset">Password dimenticata?</button></p>
      <p class="small muted">L'accesso è solo su invito: se non hai ricevuto l'email, chiedi a Rossella.</p></div>`;
}
function renderJoin() {
  if (S.joinDone) {
    $('#app').innerHTML = `<div class="auth"><h1>Controlla la tua email</h1>
      <p>Ti abbiamo mandato un messaggio a <b>${esc(S.authEmail)}</b>: tocca il link per confermare l'indirizzo.</p>
      <p>Poi un amministratore approva l'accesso e da lì entri con email e password.</p>
      <p class="small muted">Non arriva? Guarda nello spam. Se avevi già un account, usa "Accedi".</p>
      <button class="btn" data-act="auth-login">Accedi</button></div>`;
    return;
  }
  if (S.joinList === null) {
    S.joinList = 'loading';
    sb.rpc('join_staff_list', { p_code: JOIN_CODE }).then(({ data, error }) => { S.joinList = error ? { error: errMsg(error) } : (data || []); render(); });
  }
  const L = S.joinList;
  if (L === 'loading') { $('#app').innerHTML = '<div class="auth"><p>Caricamento…</p></div>'; return; }
  if (L.error) { $('#app').innerHTML = `<div class="auth"><h1>Iscrizione</h1><p>${esc(L.error)}</p><button class="btn" data-act="auth-login">Ho già un account</button></div>`; return; }
  $('#app').innerHTML = `<div class="auth">
    <h1>Iscriviti ai turni</h1>
    <p>Scrivi il tuo nome e tocca quello giusto tra i suggerimenti: sei già nell'elenco del personale, quindi non si crea un doppione ma colleghi il tuo account alla tua scheda.</p>
    <form id="f-join">
      <div class="field"><label for="jn-name">Il tuo nome</label><input id="jn-name" class="in" autocomplete="off" placeholder="Es. Matteo" required>
        <input type="hidden" id="jn-who"><div id="jn-sugg" class="sugg"></div></div>
      <div class="field"><label for="jn-g">Come vuoi essere indicato/a?</label><select id="jn-g" class="in" required><option value="">Scegli</option><option value="m">Al maschile (es. cameriere, pastaio)</option><option value="f">Al femminile (es. cameriera, pastaia)</option></select></div>
      <div class="field"><label for="jn-mail">Email</label><input id="jn-mail" class="in" type="email" autocomplete="email" required></div>
      <div class="field"><label for="jn-p1">Password</label><input id="jn-p1" class="in" type="password" autocomplete="new-password" minlength="8" required></div>
      <div class="field"><label for="jn-p2">Ripeti la password</label><input id="jn-p2" class="in" type="password" autocomplete="new-password" minlength="8" required></div>
      <button class="btn primary block">Iscriviti</button></form>
    <p style="margin-top:16px"><button class="link" data-act="auth-login">Ho già un account</button></p>
    <p class="small muted">Non trovi il tuo nome? Vuol dire che hai già un accesso o una richiesta in attesa, oppure non sei ancora in elenco: chiedi a un responsabile.</p></div>`;
}
const norm = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
function joinSuggest() {
  const L = Array.isArray(S.joinList) ? S.joinList : [], q = norm($('#jn-name')?.value), box = $('#jn-sugg'); if (!box) return;
  $('#jn-who').value = '';
  const exact = L.find(p => norm(p.name) === q);
  if (exact) { $('#jn-who').value = exact.id; box.innerHTML = `<div class="sugg-ok">✓ Sei <b>${esc(exact.name)}</b></div>`; return; }
  if (q.length < 2) { box.innerHTML = ''; return; }
  const hits = L.filter(p => norm(p.name).split(/\s+/).some(w => w.startsWith(q)) || norm(p.name).startsWith(q)).slice(0, 6);
  box.innerHTML = hits.length ? `<div class="small muted" style="margin:6px 0 4px">Sei tu?</div>${hits.map(p => `<button type="button" class="btn" data-join-pick="${p.id}">${esc(p.name)}</button>`).join('')}`
    : '<div class="small muted" style="margin-top:6px">Nessun nome trovato: controlla come l\'hai scritto o chiedi a un responsabile.</div>';
}
function renderNewPassword() {
  $('#app').innerHTML = `<div class="auth">
    <h1>${LINK_TYPE === 'invite' ? 'Benvenuto' : 'Nuova password'}</h1>
    <p>Scegli la tua password per entrare nei turni. Almeno 8 caratteri.</p>
    <form id="f-newpass"><div class="field"><label for="np1">Password</label><input id="np1" class="in" type="password" autocomplete="new-password" minlength="8" required></div>
    <div class="field"><label for="np2">Ripeti la password</label><input id="np2" class="in" type="password" autocomplete="new-password" minlength="8" required></div>
    <button class="btn primary block">Salva e entra</button></form></div>`;
}
function renderPasswordSaved() {
  $('#app').innerHTML = `<div class="auth">
    <h1>Password salvata</h1>
    <p>Da ora entri nei turni con <b>${esc(S.session.user.email || '')}</b> e la password che hai appena scelto. Il link dell'email non serve più.</p>
    <button class="btn primary block" data-act="pw-ok">Vai ai turni</button></div>`;
}
function renderNoStaff() {
  const j = S.myJoin;
  if (j && j.status === 'pending') {
    $('#app').innerHTML = `<div class="auth"><h1>Quasi fatto</h1>
      <p>Hai chiesto l'accesso come <b>${esc(j.name)}</b>. Un amministratore deve approvarlo: appena succede vedi i tuoi turni.</p>
      ${j.email_confirmed ? '' : '<p class="small muted">Ricordati di confermare l\'email dal messaggio che ti abbiamo mandato.</p>'}
      <div style="display:flex;gap:8px"><button class="btn primary" data-act="join-refresh">Aggiorna</button><button class="btn" data-act="logout">Esci</button></div></div>`;
    return;
  }
  if (j && j.status === 'rejected') {
    $('#app').innerHTML = `<div class="auth"><h1>Accesso non approvato</h1><p>La richiesta come ${esc(j.name)} non è stata approvata. Se è un errore, parlane con un responsabile.</p><button class="btn" data-act="logout">Esci</button></div>`;
    return;
  }
  $('#app').innerHTML = `<div class="auth"><h1>Account non abilitato</h1>
    <p>${esc(S.session.user.email || '')} non è nella lista del personale. Chiedi a Rossella di aggiungere questa email, poi rientra.</p>
    <button class="btn" data-act="logout">Esci</button></div>`;
}

/* ---- Turni ---- */
function monthStatus(d) {
  const m = monthStart(d), fin = isFinal(iso(m));
  return `${MESI[m.getMonth()]} ${fin ? 'definitivo' : 'in bozza'}`;
}
function viewTurni() {
  const all = S.venue === ALL, v = all ? null : venueById(S.venue);
  const venues = `<button data-venue="${ALL}" aria-pressed="${all}">Tutti</button>` + S.venues.filter(x => x.active).map(x => `<button data-venue="${x.id}" aria-pressed="${x.id === S.venue}">${esc(x.short_name)}</button>`).join('');
  const isWeek = S.mode === 'week';
  const label = isWeek ? fmtWeek(S.week) : cap(MESI[S.month.getMonth()]) + ' ' + S.month.getFullYear();
  const remind = S.admin ? publishReminder() : '';
  const people = S.staff.filter(p => p.active && (S.showKitchen || !CUCINA(p.job_role))).sort((a, b) => a.name.localeCompare(b.name));
  const personSel = S.admin && !isWeek ? `<select class="in" data-person style="height:32px;width:auto;font-size:13px" aria-label="Persona">
      <option value="">${all ? 'Tutti i dipendenti' : 'Tutto il locale'}</option>${people.map(p => `<option value="${p.id}" ${p.id === S.person ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : '';
  const top = `<div class="head">
      <div><p>${esc(all ? 'Tutti i locali' : v?.name || '')} · ${esc(monthStatus(isWeek ? S.week : S.month))}</p><h1>${esc(label)}</h1></div>
      <div class="r">
        <select class="in sel-s" data-mode-sel aria-label="Vista"><option value="week" ${isWeek ? 'selected' : ''}>Settimana</option><option value="month" ${!isWeek ? 'selected' : ''}>Mese</option></select>
        <span class="sp"></span>
        <button class="icon" data-nav="-1" aria-label="Precedente"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><button class="btn sm" data-nav="0">Oggi</button><button class="icon" data-nav="1" aria-label="Successivo"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
      </div></div>
    <select class="in sel" data-venue-sel aria-label="Locale"><option value="${ALL}" ${all ? 'selected' : ''}>Tutti i locali</option>${S.venues.filter(x => x.active).map(x => `<option value="${x.id}" ${x.id === S.venue ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
    <div class="chips">
      ${!S.admin ? `<select class="in sel-s" data-mine-sel aria-label="Filtro"><option value="0" ${!S.mine ? 'selected' : ''}>${all ? 'Tutti' : 'Tutta la sala'}</option><option value="1" ${S.mine ? 'selected' : ''}>Solo i miei</option></select>` : ''}
      ${personSel}
      <label class="toggle"><input type="checkbox" data-act="kitchen" ${S.showKitchen ? 'checked' : ''}> Mostra cucina</label>
      ${S.admin && isWeek && !all ? `<button class="btn" data-act="new-open" style="margin-left:auto">Nuovo turno aperto</button>` : ''}
    </div>${remind}${all ? venueLegend() : ''}`;
  if (!all && !v) return top + '<p class="empty">Nessun locale configurato.</p>';
  if (!isWeek) return top + monthCal(v, S.admin ? S.person : (S.mine ? S.me.id : ''));
  if (all) return top + (isWide() ? allGrid() : allList());
  return top + (isWide() ? weekGrid(v) : weekList(v));   /* griglia da tablet e computer, lista sul telefono (per tutti) */
}
const momLegend = () => `<span><i style="background:var(--am)"></i>Pranzo</span><span><i style="background:var(--pm)"></i>Sera</span>`;
function venueLegend() {
  return `<div class="legend">${S.venues.filter(x => x.active).map(x => `<span><i style="background:${venueColor(x.id)}"></i>${esc(x.short_name)}</span>`).join('')}<span class="accent"><i style="background:transparent;border:1px solid var(--anteo)"></i>Turno aperto, si può richiedere</span>${momLegend()}</div>`;
}
const kitchenOk = s => S.showKitchen || !CUCINA(s.job_role || staffById(s.staff_id)?.job_role);
const byTime = (a, b) => String(a.start_time || '').localeCompare(String(b.start_time || '')) || nameOf(a.staff_id).localeCompare(nameOf(b.staff_id));

/* tutti i locali, settimana, schermo largo: una riga per persona, colore = locale */
function allGrid() {
  const days = weekDays(), nowIso = iso(today()), a = iso(S.week), b = iso(addDays(S.week, 6));
  const tpl = `grid-template-columns:180px repeat(7, minmax(120px, 1fr))`;
  const wk = S.shifts.filter(s => s.day >= a && s.day <= b && kitchenOk(s));
  const head = `<div class="g-row" style="${tpl}"><div class="g-name small muted">Persona</div>${days.map(d => `<div class="g-hd ${iso(d) === nowIso ? 'now' : ''}"><b>${GG[d.getDay()].toUpperCase()} ${d.getDate()}</b></div>`).join('')}</div>`;
  const openRow = `<div class="g-row" style="${tpl}"><div class="g-name accent">Aperti<span class="accent">da richiedere</span></div>${days.map(d => {
    const day = iso(d), l = wk.filter(s => s.status === 'open' && s.day === day).sort(byTime);
    return `<div class="g-c ${day === nowIso ? 'now' : ''}" style="cursor:default">${l.map(s => `<button class="blk open" data-shift="${s.id}">${esc(venueById(s.venue_id)?.short_name || '')} · ${esc(serviceLabel(s.venue_id, s.service_key).toLowerCase())}<small>${esc(range(s) || (RUOLI[s.job_role] || ''))}</small></button>`).join('') || ''}</div>`;
  }).join('')}</div>`;
  const ids = new Set(wk.filter(s => s.staff_id).map(s => s.staff_id));
  const ppl = S.staff.filter(p => (activeOn(p, a) || ids.has(p.id)) && (S.showKitchen || !CUCINA(p.job_role)))
    .sort((x, y) => (ids.has(y.id) - ids.has(x.id)) || (x.sort - y.sort) || x.name.localeCompare(y.name));
  const rows = ppl.map(p => {
    let tot = 0;
    const tds = days.map(d => {
      const day = iso(d), l = wk.filter(s => s.staff_id === p.id && s.day === day).sort(byTime);
      l.forEach(s => { if (s.status === 'assigned') tot += hours(s); });
      const inner = l.map(s => s.status === 'leave' ? `<button class="blk leave" data-shift="${s.id}">Assente</button>`
        : `<button class="blk c ${mom(s)}" style="${vtint(s.venue_id)}" data-shift="${s.id}">${esc(venueById(s.venue_id)?.short_name || '')}<small>${esc(range(s) || serviceLabel(s.venue_id, s.service_key))}</small></button>`).join('')
        || (absentOn(p.id, day) ? `<div class="av">assente</div>` : '');
      return `<div class="g-c ${day === nowIso ? 'now' : ''}" style="cursor:default">${inner}</div>`;
    }).join('');
    const h = p.weekly_hours ? `${fmtH(tot)}/${fmtH(+p.weekly_hours)} h` : (tot ? fmtH(tot) + ' h' : '');
    return `<div class="g-row" style="${tpl}"><div class="g-name"><span class="who"><i style="background:${personColor(p.id)}"></i>${esc(p.name)}</span><span>${esc(h)}</span></div>${tds}</div>`;
  }).join('');
  return `<div class="grid-wrap">${head}${rows}</div>`;
}
/* tutti i locali, settimana, telefono: elenco per giorno */
function allList() {
  const rows = weekDays().map(d => {
    const day = iso(d);
    let l = S.shifts.filter(s => s.day === day && s.status !== 'open' && kitchenOk(s)).sort(byTime);   /* gli aperti stanno nella scheda Aperti */
    if (S.mine && !S.admin) l = l.filter(s => s.staff_id === S.me.id || s.status === 'open');
    l.sort((x, y) => (y.status === 'open') - (x.status === 'open'));
    const items = l.map(s => {
      const open = s.status === 'open', me = s.staff_id === S.me.id;
      const who = open ? 'Aperto · ' + (RUOLI[s.job_role] || 'turno').toLowerCase() : (me ? 'Tu' : nameOf(s.staff_id)) + (s.status === 'leave' ? ' · assente' : '');
      const dot = open ? '' : `<i class="dot" style="background:${personColor(s.staff_id)}"></i>`;
      return `<button class="p ${mom(s)} ${me ? 'me' : ''} ${open ? 'open' : ''}" data-shift="${s.id}"><b>${dot}${esc(who)}</b><span><i class="vsq" style="background:${venueColor(s.venue_id)}"></i>${esc((venueById(s.venue_id)?.short_name || '') + ' ' + range(s))}</span></button>`;
    }).join('') || `<div class="p closed">Nessuno in turno</div>`;
    return `<div class="day ${day === iso(today()) ? 'now' : ''}"><div class="dl">${GG[d.getDay()].toUpperCase()}<b>${d.getDate()}</b></div><div>${items}</div></div>`;
  }).join('');
  return `<div class="list">${rows}</div>`;
}
function fmtWeek(t) { const e = addDays(t, 6); return t.getDate() + (t.getMonth() !== e.getMonth() ? ' ' + MESI[t.getMonth()].slice(0, 3) : '') + ' – ' + e.getDate() + ' ' + MESI[e.getMonth()].slice(0, 3); }
function publishReminder() {
  const d = today(); const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  if (d.getDate() > 6 || isFinal(iso(next))) return '';
  return `<div class="note warn"><span>Entro il 6 rendi definitivi i turni di ${MESI[next.getMonth()]}.</span><button class="btn" data-publish="${iso(next)}">Rendi definitivo ${MESI[next.getMonth()]}</button></div>`;
}

/* lista per giorno (telefono e dipendenti) */
function weekList(v) {
  const rows = weekDays().map(d => {
    const day = iso(d), svcs = servicesOn(v, d);
    if (closed(v, d) || !svcs.length) return `<div class="day"><div class="dl">${GG[d.getDay()].toUpperCase()}<b>${d.getDate()}</b></div><div><div class="p closed">Chiuso</div></div></div>`;
    let list = shiftsOn(day, v.id);
    if (!S.showKitchen) list = list.filter(s => !CUCINA(s.job_role || staffById(s.staff_id)?.job_role));
    if (S.mine && !S.admin) list = list.filter(s => s.staff_id === S.me.id);
    const items = list.map(s => {
      const me = s.staff_id === S.me.id, open = s.status === 'open';
      const who = open ? 'Aperto · ' + (RUOLI[s.job_role] || 'turno').toLowerCase() : me ? 'Tu' : nameOf(s.staff_id);
      const extra = s.status === 'leave' ? ' · assente' : (s.note ? ' · ' + s.note : '');
      const dot = !open && s.staff_id ? `<i class="dot" style="background:${personColor(s.staff_id)}"></i>` : '';
      return `<button class="p ${mom(s)} ${me ? 'me' : ''} ${open ? 'open' : ''}" data-shift="${s.id}"><b>${dot}${esc(who + extra)}</b><span>${esc(serviceLabel(v.id, s.service_key) + ' ' + range(s))}</span></button>`;
    }).join('');
    const empty = !list.length ? `<div class="p closed">${S.mine ? 'Nessun tuo turno' : 'Nessuno in turno'}</div>` : '';
    const add = S.admin ? `<button class="link" data-add-day="${day}" style="margin-top:6px">Aggiungi</button>` : '';
    return `<div class="day ${day === iso(today()) ? 'now' : ''}"><div class="dl">${GG[d.getDay()].toUpperCase()}<b>${d.getDate()}</b></div><div>${items}${empty}${add}</div></div>`;
  }).join('');
  return `<div class="list">${rows}</div>`;
}

/* griglia (amministrazione, schermo largo) */
function weekGrid(v) {
  const cols = [];
  weekDays().forEach(d => { if (closed(v, d)) cols.push({ d, closed: true, svc: { key: '—', label: 'Chiuso' } }); else servicesOn(v, d).forEach(svc => cols.push({ d, svc })); });
  if (!cols.length) return '<p class="empty">Nessun servizio in questa settimana.</p>';
  const adm = S.admin, narrow = !isWide();
  const tpl = `grid-template-columns:${narrow ? '96px' : '180px'} repeat(${cols.length}, minmax(${narrow ? '84px' : '104px'}, 1fr))`;
  const nowIso = iso(today());
  const head = `<div class="g-row" style="${tpl}"><div class="g-name small muted">Persona</div>${cols.map(c => `<div class="g-hd ${iso(c.d) === nowIso ? 'now' : ''}"><b>${GG[c.d.getDay()].toUpperCase()} ${c.d.getDate()}</b>${esc(c.svc.label)}</div>`).join('')}</div>`;
  /* dipendenti: prima la propria riga; con "Solo i miei" solo quella */
  let ros = roster(v.id);
  if (!adm) { ros = ros.sort((a, b) => (b.id === S.me.id) - (a.id === S.me.id)); if (S.mine) ros = ros.filter(p => p.id === S.me.id); }
  const rosIds = new Set(ros.map(p => p.id));
  const weekShifts = S.shifts.filter(s => s.venue_id === v.id && s.day >= iso(S.week) && s.day <= iso(addDays(S.week, 6)));
  const cell = (c, inner, attrs) => c.closed ? `<div class="g-c closed"></div>` : `<div class="g-c ${iso(c.d) === nowIso ? 'now' : ''}" ${attrs}>${inner}</div>`;
  const rows = ros.map(p => {
    let tot = 0;
    const tds = cols.map(c => {
      if (c.closed) return cell(c);
      const day = iso(c.d);
      const mine = weekShifts.filter(s => s.staff_id === p.id && s.day === day && s.service_key === c.svc.key);
      const elsewhere = !mine.length ? S.shifts.filter(s => s.staff_id === p.id && s.day === day && s.venue_id !== v.id && s.status === 'assigned') : [];
      let inner = mine.map(s => s.status === 'leave' ? `<div class="blk leave">Assente</div>` : `<div class="blk c ${mom(s)}" style="${tint(p.id)}" ${adm ? `data-drag="${s.id}"` : ''}>${t5(s.start_time) || 'Turno'}<small>${t5(s.end_time)}${s.note ? ' · ' + esc(s.note) : ''}</small></div>`).join('');
      if (!inner && elsewhere.length) inner = `<div class="g-plus" title="In turno in un altro locale" aria-label="Occupato altrove">·</div>`;
      if (!adm) {
        /* dipendenti: si tocca il turno per le azioni; la disponibilità dei colleghi non si mostra */
        if (!inner) { const a = p.id === S.me.id ? availText(p.id, c.d) : ''; inner = a ? `<div class="av">${esc(a)}</div>` : ''; }
        const sh = mine.find(s => s.status === 'assigned');
        return cell(c, inner, sh ? `data-shift="${sh.id}" role="button" tabindex="0" aria-label="${esc(p.name + ' ' + dayLabel(c.d) + ' ' + c.svc.label)}"` : 'style="cursor:default"');
      }
      if (!inner) { const a = availText(p.id, c.d); inner = a ? `<div class="av">${esc(a)}</div>` : `<div class="g-plus" aria-hidden="true">+</div>`; }
      return cell(c, inner, `data-cell="${p.id}|${day}|${c.svc.key}" role="button" tabindex="0" aria-label="${esc(p.name + ' ' + dayLabel(c.d) + ' ' + c.svc.label)}"`);
    }).join('');
    /* ore della settimana in tutti i locali, non solo in questo: è il confronto giusto con il contratto */
    S.shifts.forEach(s => { if (s.staff_id === p.id && s.status === 'assigned' && s.day >= iso(S.week) && s.day <= iso(addDays(S.week, 6))) tot += hours(s); });
    const h = !adm && p.id !== S.me.id ? '' : p.weekly_hours ? ` · ${fmtH(tot)}/${fmtH(+p.weekly_hours)} h` : (tot ? ` · ${fmtH(tot)} h` : '');
    return `<div class="g-row ${!adm && p.id === S.me.id ? 'me' : ''}" style="${tpl}"><div class="g-name"><span class="who"><i style="background:${personColor(p.id)}"></i>${esc(!adm && p.id === S.me.id ? 'Tu' : p.name)}</span><span>${esc([roleOf(p), !p.active ? 'non attivo' : p.active_to ? 'fino al ' + periodo(p.active_to, p.active_to).replace(/^\S+ /, '') : ''].filter(Boolean).join(' · '))}${esc(h)}</span></div>${tds}</div>`;
  }).join('');
  const openRow = `<div class="g-row" style="${tpl}"><div class="g-name accent">Aperti</div>${cols.map(c => {
    if (c.closed) return cell(c);
    const day = iso(c.d);
    const op = weekShifts.filter(s => s.status === 'open' && s.day === day && s.service_key === c.svc.key && (S.showKitchen || !CUCINA(s.job_role)));
    if (!adm) {
      const inner = op.map(s => `<button class="blk open" data-shift="${s.id}">${esc(narrow ? 'Aperto' : RUOLI[s.job_role] || 'Turno')}<small>${myPending(s.id, 'claim') ? 'richiesto' : suitable(s) ? (narrow ? 'chiedilo' : 'tocca per chiederlo') : esc(rangeShort(s))}</small></button>`).join('');
      return cell(c, inner, 'style="cursor:default"');
    }
    const inner = op.map(s => { const n = S.requests.filter(r => r.shift_id === s.id && r.kind === 'claim' && r.status === 'pending_admin').length; return `<div class="blk open" data-drag="${s.id}">${esc(RUOLI[s.job_role] || 'Turno')}<small>${n ? n + (n > 1 ? ' richieste' : ' richiesta') : 'nessuna richiesta'}</small></div>`; }).join('') || `<div class="g-plus" aria-hidden="true">+</div>`;
    return cell(c, inner, `data-openc="${day}|${c.svc.key}" role="button" tabindex="0" aria-label="${esc('Turni aperti ' + dayLabel(c.d) + ' ' + c.svc.label)}"`);
  }).join('')}</div>`;
  const covRow = adm && cols.some(c => !c.closed && needFor(v, iso(c.d), c.svc.key)) ? `<div class="g-row" style="${tpl};border-bottom:0"><div class="g-name small muted">Copertura sala</div>${cols.map(c => {
    if (c.closed) return `<div class="cov">—</div>`;
    const day = iso(c.d), n = needFor(v, day, c.svc.key);
    if (!n) return `<div class="cov muted">—</div>`;
    const have = salaCount(v.id, day, c.svc.key);
    return `<div class="cov ${have >= n ? 'ok' : have >= n - 1 ? 'mid' : 'bad'}" title="${esc(have >= n ? 'Coperto' : 'Manca ' + (n - have) + (n - have > 1 ? ' persone' : ' persona'))}">${have} di ${n}</div>`;
  }).join('')}</div>` : '';
  if (!adm) return `<div class="legend">${momLegend()}</div><div class="grid-wrap">${head}${rows}${openRow}</div>
    <p class="small muted" style="margin-top:12px">Tocca un tuo turno per chiedere un cambio, farti coprire, cederlo o chiedere un permesso. Tocca un turno aperto (riga Aperti) per chiederlo. Scorri di lato per vedere tutta la settimana.</p>`;
  return `<div class="legend">${momLegend()}</div><div class="grid-wrap">${head}${rows}${openRow}${covRow}</div>
    <p class="small muted" style="margin-top:12px">Trascina un turno per spostarlo. Su una casella occupata i due turni si scambiano, sulla riga Aperti diventa un turno aperto; tieni premuto ⌥ Alt per copiarlo. Tocca una casella per modificarla.</p>
    <p class="small muted">Linea in alto: disponibilità dichiarata. Un punto: in turno in un altro locale (vedi Tutti).</p>`;
}

/* mese: calendario con nomi, orari e pallino; per locale, per tutti i locali o per una persona */
function monthCal(v, pid) {
  const m = S.month, start = weekStartOf(m), end = new Date(m.getFullYear(), m.getMonth() + 1, 0), nowIso = iso(today());
  const days = []; for (let d = new Date(start); d <= end || days.length % 7; d = addDays(d, 1)) days.push(new Date(d));
  const who = pid ? staffById(pid) : null;
  const cells = days.map(d => {
    const day = iso(d), out = d.getMonth() !== m.getMonth();
    const dn = `<button class="dn" data-week="${day}" aria-label="Apri la settimana di ${esc(longDay(d))}">${d.getDate()}</button>`;
    if (!pid && v && (closed(v, d) || !servicesOn(v, d).length)) return `<div class="c ${out ? 'out' : ''}">${dn}<span class="ml muted">Chiuso</span></div>`;
    let l = S.shifts.filter(s => s.day === day && kitchenOk(s) && (pid ? s.staff_id === pid : (!v || s.venue_id === v.id)));
    l.sort((x, y) => ((x.status === 'open') - (y.status === 'open')) || byTime(x, y));
    const lines = l.map(s => {
      const vn = venueById(s.venue_id)?.short_name || '';
      if (s.status === 'open') return `<button class="ml open ${mom(s)}" data-shift="${s.id}" title="${esc(vn + ' · turno aperto')}"><i style="border:1px solid var(--anteo)"></i><span class="nm">Aperto${v ? '' : ' · ' + esc(vn)}</span><span class="tm">${esc(rangeShort(s))}</span></button>`;
      const dot = pid ? venueColor(s.venue_id) : personColor(s.staff_id);
      const name = pid ? vn : nameOf(s.staff_id) + (v ? '' : ' · ' + vn);
      return `<button class="ml ${mom(s)} ${s.status === 'leave' ? 'leave' : ''}" data-shift="${s.id}" title="${esc(nameOf(s.staff_id) + ' · ' + vn + ' · ' + serviceLabel(s.venue_id, s.service_key))}"><i style="background:${dot}"></i><span class="nm">${esc(name)}</span><span class="tm">${esc(s.status === 'leave' ? 'assente' : rangeShort(s))}</span></button>`;
    }).join('');
    const away = pid && !l.length && absentOn(pid, day) ? `<span class="ml muted">assente</span>` : '';
    const gaps = !pid && v ? servicesOn(v, d).map(svc => { const n = needFor(v, day, svc.key); if (!n || closed(v, d)) return ''; const h = salaCount(v.id, day, svc.key); return h < n ? `<span class="ml gap">${esc(svc.label)}: ${h} di ${n}</span>` : ''; }).join('') : '';
    return `<div class="c ${out ? 'out' : ''} ${day === nowIso ? 'today' : ''}">${dn}${lines}${away}${gaps}</div>`;
  }).join('');
  const mine = pid ? S.shifts.filter(s => s.staff_id === pid && s.status === 'assigned' && s.day.slice(0, 7) === iso(m).slice(0, 7)) : [];
  const foot = pid ? `<p class="small muted" style="margin-top:12px">${esc(who?.name || '')} · ${MESI[m.getMonth()]}: ${mine.length} turni, ${fmtH(mine.reduce((a, s) => a + hours(s), 0))} ore. Pallino = locale.</p>`
    : `<p class="small muted" style="margin-top:12px">Tocca un turno per i dettagli, il numero del giorno per aprire la settimana.</p>`;
  return `${pid && S.venue !== ALL ? venueLegend() : `<div class="legend">${momLegend()}</div>`}<div class="mcal-wrap"><div class="mcal">${['LUN','MAR','MER','GIO','VEN','SAB','DOM'].map(x => `<div class="w">${x}</div>`).join('')}${cells}</div></div>${foot}`;
}

/* ---- Home: cosa succede nel team ---- */
const shortDate = day => { const d = parse(day); return d.getDate() + ' ' + MESI[d.getMonth()].slice(0, 3); };
function dayRanges(list) {
  /* ["2026-12-24","2026-12-25",…] → [["2026-12-24","2026-12-31"], …] */
  const ds = [...new Set(list)].sort(), out = [];
  ds.forEach(d => { const last = out[out.length - 1]; if (last && iso(addDays(parse(last[1]), 1)) === d) last[1] = d; else out.push([d, d]); });
  return out;
}
const fmtRanges = list => dayRanges(list).map(([a, b]) => a === b ? GG[parse(a).getDay()].toLowerCase() + ' ' + shortDate(a) : shortDate(a) + ' – ' + shortDate(b)).join(', ');
function feedShift(x) {
  if (!x || !x.day) return 'un turno';
  return dayLabel(parse(x.day)).toLowerCase() + ' ' + MESI[parse(x.day).getMonth()].slice(0, 3) + ' · ' + serviceLabel(x.venue_id, x.service_key).toLowerCase() + ' · ' + (venueById(x.venue_id)?.short_name || '');
}
/* ogni evento dello storico diventa una o più frasi; vid = locale per il colore */
function feedLines(e) {
  const d = e.data || {}, who = id => id ? nameOf(id) : 'qualcuno', L = [];
  const was = id => staffById(id)?.active ? ` (era di ${nameOf(id)})` : '';   /* chi non è (più) nel team non compare */
  const add = (text, vid, cls, day) => L.push({ text, vid, cls: cls || '', day });
  switch (e.ev) {
    case 'req_claim': add(`${who(d.requester)} chiede il turno aperto di ${feedShift(d.shift)}`, d.shift?.venue_id); break;
    case 'req_swap': add(`${who(d.requester)} propone a ${who(d.peer)} uno scambio: ${feedShift(d.shift)} con ${feedShift(d.target)}`, d.shift?.venue_id); break;
    case 'req_cover': add(`${who(d.requester)} chiede a ${who(d.peer)} di coprire ${feedShift(d.shift)}`, d.shift?.venue_id); break;
    case 'req_give': add(`${who(d.requester)} lascia libero il turno di ${feedShift(d.shift)}`, d.shift?.venue_id); break;
    case 'dec_claim': case 'dec_swap': case 'dec_cover': case 'dec_give': {
      const ok = d.status === 'approved', k = e.ev.slice(4);
      const what = k === 'claim' ? `il turno di ${feedShift(d.shift)} a ${who(d.requester)}`
        : k === 'swap' ? `lo scambio tra ${who(d.requester)} e ${who(d.peer)}`
        : k === 'cover' ? `che ${who(d.peer)} copre ${who(d.requester)}: ${feedShift(d.shift)}`
        : `la cessione del turno di ${who(d.requester)}: ${feedShift(d.shift)}`;
      add(`${e.actor} ${ok ? 'ha confermato' : 'non ha confermato'} ${what}`, d.shift?.venue_id, ok ? 'ok' : '');
      break;
    }
    case 'shift_open': add(`Nuovo turno aperto: ${feedShift(d.new)} ${rangeShort(d.new)}`, d.new?.venue_id, 'open', d.new?.day); break;
    case 'shift_move': {
      const o = d.old || {}, n = d.new || {};
      if (n.status === 'open' && o.status !== 'open') add(`Turno aperto: ${feedShift(n)}${was(o.staff_id)}`, n.venue_id, 'open', n.day);
      else if (o.status === 'open' && n.status === 'assigned') { add(`${e.actor} ha assegnato a ${who(n.staff_id)} il turno di ${feedShift(n)}`, n.venue_id); L[L.length - 1].move = n; }
      else if (o.staff_id !== n.staff_id) { add(`${e.actor} ha dato a ${who(n.staff_id)} il turno di ${feedShift(n)}${was(o.staff_id)}`, n.venue_id); L[L.length - 1].move = n; }
      else { add(`${e.actor} ha spostato il turno di ${who(n.staff_id)} da ${feedShift(o)} a ${feedShift(n)}`, n.venue_id); L[L.length - 1].move = n; }
      break;
    }
    case 'venue': {
      const vn = venueById(d.venue)?.short_name || d.venue, now = iso(today());
      const oc = d.old_closed || [], nc = d.new_closed || [];
      const shut = nc.filter(x => !oc.includes(x) && x >= now), reopen = oc.filter(x => !nc.includes(x) && x >= now);
      if (shut.length) add(`${vn} chiuso: ${fmtRanges(shut)}`, d.venue);
      if (reopen.length) add(`${vn} di nuovo aperto: ${fmtRanges(reopen)}`, d.venue);
      const ox = Object.fromEntries((d.old_extra || []).map(x => [x.key, x.dates || []]));
      (d.new_extra || []).forEach(x => {
        const was = ox[x.key] || [], is = x.dates || [], lab = serviceLabel(d.venue, x.key).toLowerCase();
        const plus = is.filter(y => !was.includes(y) && y >= now), minus = was.filter(y => !is.includes(y) && y >= now);
        if (plus.length) add(`Apertura straordinaria ${vn}: ${fmtRanges(plus)} · ${lab}`, d.venue, 'open');
        if (minus.length) add(`Annullata l'apertura straordinaria ${vn}: ${fmtRanges(minus)} · ${lab}`, d.venue);
      });
      break;
    }
    case 'welcome': if (e.actor !== 'sistema' && staffById(d.staff)?.active) add(`Diamo il benvenuto a ${d.name}!`, null, 'hi'); break;
  }
  return L;
}
function viewHome() {
  const now = iso(today());
  const next = myShifts(now)[0];
  const openN = S.shifts.filter(s => s.status === 'open' && s.day >= now && suitable(s)).length;
  const toAnswer = S.requests.filter(r => r.peer_id === S.me.id && r.status === 'pending_peer').length;
  const pend = S.admin ? S.requests.filter(r => r.status === 'pending_admin').length + S.joins.filter(j => j.status === 'pending').length : 0;
  const cards = [
    next ? `<button class="hc fill" style="--hc:${venueColor(next.venue_id)}" data-shift="${next.id}"><i class="hic" style="--hc:rgb(255 255 255/.22)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg></i><span>Il tuo prossimo turno · ${esc(dDiff(next.day))}</span><b>${esc(longDay(parse(next.day)))}</b><small>${esc(venueById(next.venue_id)?.short_name + ' · ' + serviceLabel(next.venue_id, next.service_key).toLowerCase() + ' · ' + range(next))}</small></button>`
      : `<div class="hc"><i class="hic" style="--hc:#8E8E93"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg></i><span>Il tuo prossimo turno</span><b>Nessun turno in programma</b></div>`,
    `<button class="hc ${openN ? 'acc' : ''}" data-tab="aperti"><i class="hic" style="--hc:#FF3B30"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v8M8 12h8"/></svg></i><span>Turni aperti per te</span><b>${openN || 'Nessuno'}</b><small>${openN ? 'Tocca per richiederne uno' : 'Ti avvisiamo quando ce ne sono'}</small></button>`
  ];
  if (toAnswer) cards.push(`<button class="hc acc" data-tab="io"><i class="hic" style="--hc:#AF52DE"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h13l-3-3M20 16H7l3 3"/></svg></i><span>Da rispondere</span><b>${toAnswer}</b><small>Colleghi ti chiedono un cambio</small></button>`);
  if (pend) cards.push(`<button class="hc acc" data-tab="gestione"><i class="hic" style="--hc:#FF9500"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></i><span>Da confermare</span><b>${pend}</b><small>Richieste del team</small></button>`);
  const items = [];
  S.feed.forEach(e => feedLines(e).forEach(l => {
    /* tanti turni aperti nello stesso minuto e nello stesso locale diventano una riga sola */
    const at = new Date(e.at), last = items[items.length - 1];
    if (l.day && last && last.days && last.vid === l.vid && Math.abs(last.at - at) < 120000) { last.days.push(l.day); last.ids.push(e.id); return; }
    /* riorganizzazioni in blocco: una riga con le persone coinvolte */
    if (l.move && last && last.moves && last.actor === e.actor && Math.abs(last.at - at) < 120000) { last.moves.push(l.move); last.ids.push(e.id); return; }
    if (l.move) { items.push({ ...l, at, actor: e.actor, moves: [l.move], ids: [e.id] }); return; }
    items.push({ ...l, at, days: l.day ? [l.day] : null, ids: [e.id] });
  }));
  items.forEach(it => {
    if (it.moves && it.moves.length > 3) {
      const ds = it.moves.map(m => m.day).sort(), names = [...new Set(it.moves.map(m => m.staff_id).filter(Boolean))].map(nameOf);
      const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' e ' + names[names.length - 1] : names[0] || '';
      it.text = `${it.actor} ha aggiornato ${it.moves.length} turni di ${list} · dal ${shortDate(ds[0])} al ${shortDate(ds[ds.length - 1])}`; it.vid = null;
    }
  });
  items.forEach(it => { if (it.days && it.days.length > 2) { const ds = it.days.sort(); it.text = `${it.days.length} turni aperti · ${venueById(it.vid)?.short_name || ''} · dal ${shortDate(ds[0])} al ${shortDate(ds[ds.length - 1])}`; } });
  const groups = [];
  items.forEach(it => {
    const k = iso(new Date(it.at.getFullYear(), it.at.getMonth(), it.at.getDate()));
    const g = groups[groups.length - 1];
    if (g && g.k === k) g.list.push(it); else groups.push({ k, list: [it] });
  });
  const yIso = iso(addDays(today(), -1));
  const feed = groups.length ? groups.map(g => `<div class="sec-h">${g.k === now ? 'Oggi' : g.k === yIso ? 'Ieri' : esc(longDay(parse(g.k)))}</div>
    <div class="feed">${g.list.map(it => `<div class="fi ${it.cls}"><i style="background:${it.vid ? venueColor(it.vid) : 'var(--inchiostro)'}"></i><span class="tx">${esc(it.text)}</span><span class="tm">${pad(it.at.getHours())}:${pad(it.at.getMinutes())}${S.admin ? ` <button class="fx" data-feed-hide="${it.ids.join(',')}" aria-label="Togli dalla bacheca" title="Togli dalla bacheca">×</button>` : ''}</span></div>`).join('')}</div>`).join('')
    : '<p class="empty">Ancora niente da raccontare: qui compaiono richieste, cambi, conferme, turni aperti, chiusure e nuovi colleghi.</p>';
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const install = !standalone && matchMedia('(pointer: coarse)').matches && !lsGet('installHint', false)
    ? `<div class="note"><span>Mettila sulla schermata Home per usarla come un'app: ${ios ? 'in Safari tocca Condividi e poi “Aggiungi alla schermata Home”' : 'apri il menu del browser (⋮) e tocca “Installa app” o “Aggiungi a schermata Home”'}.</span><button class="btn sm" data-act="install-ok">Ok</button></div>` : '';
  const pushAsk = !install && !S.preview && (S.pushSt === 'off' || S.pushSt === 'install') && !lsGet('pushAsk', false)
    ? `<div class="note"><span>${S.pushSt === 'install' ? 'Per ricevere le notifiche, prima aggiungi l\'app alla schermata Home.' : 'Attiva le notifiche: saprai subito di cambi, approvazioni e turni aperti.'}</span>${S.pushSt === 'off' ? '<button class="btn sm" data-act="push-on">Attiva</button>' : ''}<button class="fx" data-act="push-later" aria-label="Più tardi">×</button></div>` : '';
  return `${install}${pushAsk}<div class="head"><div><p>${esc(cap(longDay(today())))}</p><h1>Ciao ${esc(S.me.name.split(' ')[0])}</h1></div></div>
    <div class="hcards">${cards.join('')}</div>
    <div class="sec-h" style="margin-top:24px;border:0">Bacheca del team</div>${feed}`;
}

/* ---- Gestione: chiusure e aperture straordinarie ---- */
function mgmtDays() {
  const now = iso(today());
  const fv = venueById(S.dayForm.venue) || S.venues.find(x => x.active);
  const svcOpts = (fv?.services || []).map(x => `<option value="${x.key}">${esc(x.label)} ${esc(t5(x.start) + '–' + t5(x.end))}</option>`).join('');
  const form = `<form id="f-day" class="dayform">
      <div class="row2"><div class="field"><label for="dy-v">Locale</label><select id="dy-v" class="in">${S.venues.filter(x => x.active).map(x => `<option value="${x.id}" ${x.id === fv?.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="dy-k">Cosa</label><select id="dy-k" class="in"><option value="closed" ${S.dayForm.kind === 'closed' ? 'selected' : ''}>Chiusura</option><option value="extra" ${S.dayForm.kind === 'extra' ? 'selected' : ''}>Apertura straordinaria</option></select></div></div>
      <div class="row2"><div class="field"><label for="dy-a">Dal</label><input id="dy-a" class="in" type="date" min="${now}" required></div>
      <div class="field"><label for="dy-b">Al (facoltativo)</label><input id="dy-b" class="in" type="date" min="${now}"></div></div>
      ${S.dayForm.kind === 'extra' ? `<div class="field"><label for="dy-s">Servizio</label><select id="dy-s" class="in">${svcOpts}</select></div>` : ''}
      <button class="btn primary">Aggiungi</button>
      <p class="small muted">Compare subito nella Home di tutti. Una chiusura non cancella i turni già messi: se ce ne sono te lo segnalo.</p></form>`;
  const lists = S.venues.filter(x => x.active).map(v => {
    const cl = dayRanges((v.closed_days || []).filter(x => x >= now)).map(([a, b]) => {
      const days = []; for (let d = parse(a); iso(d) <= b; d = addDays(d, 1)) days.push(iso(d));
      return `<div class="kv">Chiuso <span>${esc(a === b ? longDay(parse(a)) : shortDate(a) + ' – ' + shortDate(b))} <button class="link" data-del-day="${v.id}|closed|${days.join(',')}|">Togli</button></span></div>`;
    });
    const ex = (v.services || []).flatMap(x => (x.dates || []).filter(y => y >= now).sort().map(y => `<div class="kv">Apertura straordinaria · ${esc(x.label.toLowerCase())}<span>${esc(longDay(parse(y)))} <button class="link" data-del-day="${v.id}|extra|${y}|${x.key}">Togli</button></span></div>`));
    return `<div class="sec-h"><span><i class="vsq" style="background:${venueColor(v.id)}"></i>${esc(v.name)}</span></div>${cl.concat(ex).join('') || '<p class="empty">Nessuna chiusura o apertura in programma.</p>'}`;
  }).join('');
  return form + lists;
}
async function saveDay(vid, kind, days, key, add) {
  const list = Array.isArray(days) ? days : String(days).split(',').filter(Boolean);
  const { data: cur, error } = await sb.from('venues').select('services,closed_days').eq('id', vid).single();   /* sempre dati freschi */
  if (error) return toast(errMsg(error));
  let row;
  if (kind === 'closed') {
    const set = new Set(cur.closed_days || []);
    list.forEach(d => add ? set.add(d) : set.delete(d));
    row = { closed_days: [...set].sort() };
  } else {
    row = { services: (cur.services || []).map(x => {
      if (x.key !== key) return x;
      const set = new Set(x.dates || []); list.forEach(d => add ? set.add(d) : set.delete(d));
      const dates = [...set].sort(); const y = { ...x }; if (dates.length) y.dates = dates; else delete y.dates; return y;
    }) };
  }
  const { error: e2 } = await sb.from('venues').update(row).eq('id', vid);
  if (e2) return toast(errMsg(e2));
  let msg = add ? (kind === 'closed' ? 'Chiusura salvata' : 'Apertura salvata') : 'Tolta';
  if (add && kind === 'closed') {
    const { count } = await sb.from('shifts').select('id', { count: 'exact', head: true }).eq('venue_id', vid).in('day', list).neq('status', 'leave');
    if (count) msg += ` · attenzione: in quei giorni ci sono ${count} turni`;
  }
  toast(msg); await refreshRange(); render();
}

/* ---- Aperti ---- */
function viewAperti() {
  /* calendario del mese con i turni liberi di tutti i locali: tocchi la casella e chiedi il turno */
  const now = iso(today()), m = S.month, start = weekStartOf(m), end = new Date(m.getFullYear(), m.getMonth() + 1, 0);
  const allOpen = S.shifts.filter(s => s.status === 'open' && s.day >= now);
  const mineN = allOpen.filter(suitable).length;
  const show = s => s.status === 'open' && kitchenOk(s) && (S.admin || S.openAll || suitable(s));
  const days = []; for (let d = new Date(start); d <= end || days.length % 7; d = addDays(d, 1)) days.push(new Date(d));
  const cells = days.map(d => {
    const day = iso(d), out = d.getMonth() !== m.getMonth(), past = day < now;
    const l = S.shifts.filter(s => s.day === day && show(s)).sort((x, y) => (venueById(x.venue_id)?.sort - venueById(y.venue_id)?.sort) || byTime(x, y));
    const boxes = l.map(s => {
      const vn = venueById(s.venue_id)?.short_name || '', pend = myPending(s.id, 'claim'), ok = !S.admin && !past && suitable(s);
      const label = `${esc(vn)} · ${esc(serviceLabel(s.venue_id, s.service_key).toLowerCase())}`;
      const sub = pend ? 'Richiesto · in attesa' : ok ? esc(rangeShort(s)) + ' · Prendi' : esc(rangeShort(s));
      const act = ok && !pend ? `data-claim="${s.id}"` : `data-shift="${s.id}"`;
      return `<button class="ob ${mom(s)} ${pend ? 'pend' : ok ? 'ok' : ''}" style="--c:${venueColor(s.venue_id)};--t:${venueColor(s.venue_id)}24" ${act} aria-label="${esc(longDay(d))}, ${label}, ${esc(range(s))}${ok && !pend ? ', tocca per chiederlo' : ''}"><b>${esc(vn)}</b> ${esc(serviceLabel(s.venue_id, s.service_key).toLowerCase())}<small>${sub}</small></button>`;
    }).join('');
    return `<div class="c ${out ? 'out' : ''} ${past ? 'past' : ''} ${day === now ? 'today' : ''}"><span class="dn">${d.getDate()}</span>${boxes}</div>`;
  }).join('');
  const label = cap(MESI[m.getMonth()]) + ' ' + m.getFullYear();
  const filt = S.admin ? '' : `<select class="in sel" data-openall-sel aria-label="Filtro"><option value="0" ${!S.openAll ? 'selected' : ''}>Adatti a me · ${mineN}</option><option value="1" ${S.openAll ? 'selected' : ''}>Tutti · ${allOpen.length}</option></select>`;
  if (!isWide()) {
    /* telefono: elenco per giorno da oggi in avanti, niente calendario da scorrere di lato */
    const up = S.shifts.filter(s => s.day >= now && show(s)).sort((x, y) => x.day.localeCompare(y.day) || (venueById(x.venue_id)?.sort - venueById(y.venue_id)?.sort) || byTime(x, y));
    const byDay = {}; up.forEach(s => (byDay[s.day] ||= []).push(s));
    const rows = Object.keys(byDay).map(day => {
      const d = parse(day);
      const items = byDay[day].map(s => {
        const vn = venueById(s.venue_id)?.short_name || '', pend = myPending(s.id, 'claim'), ok = !S.admin && suitable(s);
        const act = ok && !pend ? `data-claim="${s.id}"` : `data-shift="${s.id}"`;
        return `<button class="p open ${mom(s)}" ${act}><b><i class="vsq" style="background:${venueColor(s.venue_id)}"></i>${esc(vn)} · ${esc(serviceLabel(s.venue_id, s.service_key).toLowerCase())}</b><span>${esc(range(s))}${pend ? ' · richiesto' : ok ? ' · Prendi' : ''}</span></button>`;
      }).join('');
      return `<div class="day ${day === now ? 'now' : ''}"><div class="dl">${GG[d.getDay()].toUpperCase()}<b>${d.getDate()}</b><small class="muted">${MESI[d.getMonth()].slice(0, 3)}</small></div><div>${items}</div></div>`;
    }).join('') || '<p class="empty">Nessun turno aperto per te in questo momento.</p>';
    return `<div class="head"><div><p>Turni aperti · tutti i locali</p><h1>Da oggi in poi</h1></div></div>${filt}
      <div class="list">${rows}</div>
      <p class="small muted" style="margin-top:12px">${S.admin ? 'Tocca un turno per modificarlo o assegnarlo.' : 'Tocca “Prendi” per chiedere il turno: lo conferma un amministratore e lo trovi nella Home.'}</p>`;
  }
  return `<div class="head"><div><p>Turni aperti · tutti i locali</p><h1>${esc(label)}</h1></div>
      <div class="r"><button class="icon" data-nav="-1" aria-label="Mese precedente"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><button class="btn sm" data-nav="0">Oggi</button><button class="icon" data-nav="1" aria-label="Mese successivo"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button></div></div>
    ${filt}
    ${venueLegend()}
    <div class="mcal-wrap"><div class="mcal">${['LUN','MAR','MER','GIO','VEN','SAB','DOM'].map(x => `<div class="w">${x}</div>`).join('')}${cells}</div></div>
    <p class="small muted" style="margin-top:12px">${S.admin ? 'Tocca una casella per modificare o assegnare il turno.' : 'Tocca una casella libera per chiedere il turno: lo conferma un amministratore e lo trovi nella Home.'}</p>`;
}

/* ---- Io ---- */
/* ---- notifiche push ---- */
const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function b64u(s) { const p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); }
async function pushState() {
  if (!pushOk()) return isIOS() && !isStandalone() ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.getRegistration(); const sub = reg && await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}
async function pushSave(sub) {
  const j = sub.toJSON();
  const { error } = await sb.rpc('push_subscribe', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_ua: navigator.userAgent.slice(0, 200) });
  if (error) throw error;
}
async function pushEnable() {
  if (previewBlock()) return;
  const st = await pushState();
  if (st === 'install') return toast('Prima aggiungi l\'app alla schermata Home, poi aprila da lì');
  if (st === 'unsupported') return toast('Questo browser non riceve notifiche');
  if (st === 'denied') return toast('Notifiche bloccate: riattivale nelle impostazioni del telefono per Balance');
  try {
    if (await Notification.requestPermission() !== 'granted') { S.pushSt = await pushState(); render(); return toast('Notifiche non attivate'); }
    const { data: key, error } = await sb.rpc('vapid_public_key'); if (error || !key) throw error || new Error('Notifiche non ancora pronte, riprova tra poco');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(key) });
    await pushSave(sub);
    S.pushSt = 'on'; lsSet('pushAsk', true); render(); toast('Notifiche attivate');
  } catch (e) { toast(errMsg(e)); }
}
async function pushDisable() {
  try {
    const reg = await navigator.serviceWorker.getRegistration(); const sub = reg && await reg.pushManager.getSubscription();
    if (sub) { await sb.rpc('push_unsubscribe', { p_endpoint: sub.endpoint }); await sub.unsubscribe(); }
    S.pushSt = 'off'; render(); toast('Notifiche disattivate su questo telefono');
  } catch (e) { toast(errMsg(e)); }
}
// all'avvio: legge lo stato e, se attive, rinnova l'iscrizione (il telefono può cambiarla)
async function pushSync() {
  try {
    S.pushSt = await pushState();
    if (S.pushSt === 'on' && !S.preview) { const reg = await navigator.serviceWorker.getRegistration(); const sub = reg && await reg.pushManager.getSubscription(); if (sub) await pushSave(sub); }
    if (S.ready) render();
  } catch (e) { console.warn(e); }
}
const PUSH_TXT = { on: 'Attive su questo telefono', off: 'Non attive', denied: 'Bloccate nelle impostazioni del telefono', install: 'Prima aggiungi l\'app alla schermata Home', unsupported: 'Non disponibili su questo browser' };
function pushRow() {
  const st = S.pushSt || 'off';
  const btn = st === 'on' ? '<button class="link" data-act="push-off">Disattiva</button>' : st === 'off' || st === 'install' ? '<button class="link" data-act="push-on">Attiva</button>' : '';
  return `<div class="sec-h">Notifiche</div><div class="kv">${esc(PUSH_TXT[st] || '')}<span>${btn}</span></div>
    <p class="small muted" style="margin:4px 0 8px">Ti avvisano di cambi, richieste approvate, turni aperti e mese pubblicato, anche ad app chiusa.</p>`;
}
function viewIo() {
  const now = iso(today());
  const next = myShifts(now)[0];
  const toAnswer = S.requests.filter(r => r.peer_id === S.me.id && r.status === 'pending_peer');
  const mineReq = S.requests.filter(r => r.requester_id === S.me.id).slice(0, 12);
  const rules = S.rules.filter(r => r.staff_id === S.me.id);
  const excs = S.excs.filter(e => e.staff_id === S.me.id && e.date_to >= now);
  return `<div class="head"><div><p>${esc(longDay(today()))}</p><h1>${esc(S.me.name)}</h1></div></div>
    <div class="sec-h">Prossimo turno</div>
    <div class="list">${next ? `<div class="it tap" data-shift="${next.id}"><div class="g"><div class="t">${esc(longDay(parse(next.day)))} · ${esc(serviceLabel(next.venue_id, next.service_key).toLowerCase())}</div><div class="d">${esc(venueById(next.venue_id)?.name)} · ${esc(range(next))}</div></div><div class="x">${dDiff(next.day)}</div></div>` : '<p class="empty">Nessun turno in programma.</p>'}</div>
    ${pushRow()}
    ${(() => { const past = myShifts(iso(addDays(today(), -10))).filter(canSetActual).reverse(); return past.length ? `<div class="sec-h">Turni fatti</div><p class="small muted" style="margin:-4px 0 8px">Se hai attaccato o staccato a un orario diverso dal previsto, tocca il turno e segna l'orario effettivo.</p>
    <div class="list">${past.map(s => `<div class="it tap" data-actual="${s.id}"><div class="g"><div class="t">${esc(longDay(parse(s.day)))} · ${esc(serviceLabel(s.venue_id, s.service_key).toLowerCase())}</div><div class="d">${esc(venueById(s.venue_id)?.name)} · ${esc(range(s))}${s.actual_start ? ' · effettivo' : ''}</div></div><div class="x">${s.actual_start ? 'Corretto' : 'Segna'}</div></div>`).join('')}</div>` : ''; })()}
    ${toAnswer.length ? `<div class="sec-h">Da rispondere</div><div class="list">${toAnswer.map(r => `<div class="it"><div class="g"><div class="t">${esc(nameOf(r.requester_id))} · ${esc(r.kind === 'swap' ? 'propone uno scambio' : 'chiede se puoi coprire')}</div><div class="d">${esc(reqLabel(r))}</div>${r.message ? `<div class="d" style="color:var(--inchiostro)">"${esc(r.message)}"</div>` : ''}</div><div style="display:flex;gap:8px"><button class="btn" data-peer="${r.id}|0">Rifiuta</button><button class="btn primary" data-peer="${r.id}|1">Accetta</button></div></div>`).join('')}</div>` : ''}
    <div class="sec-h">Le mie richieste</div>
    <div class="list">${mineReq.length ? mineReq.map(r => `<div class="it"><div class="g"><div class="t">${esc(TIPI_RICHIESTA[r.kind])}${r.peer_id ? ' con ' + esc(nameOf(r.peer_id)) : ''}</div><div class="d">${esc(reqLabel(r))}</div></div><div class="x ${r.status === 'approved' ? '' : r.status.startsWith('pending') ? 'ocra' : ''}">${esc(STATI[r.status])}${r.status.startsWith('pending') ? `<br><button class="link" data-withdraw="${r.id}">Ritira</button>` : ''}</div></div>`).join('') : '<p class="empty">Nessuna richiesta.</p>'}</div>
    <div class="sec-h">Disponibilità <button class="link" data-act="add-rule">Aggiungi</button></div>
    <div>${rules.length ? rules.map(r => `<div class="kv">${esc(GG_LUNGO[r.weekday])}${r.valid_from || r.valid_to ? ' <span class="small">' + esc(periodo(r.valid_from, r.valid_to)) + '</span>' : ''}<span>${esc(t5(r.start_time) + '–' + t5(r.end_time))} <button class="link" data-del-rule="${r.id}" aria-label="Togli">Togli</button></span></div>`).join('') : '<p class="empty">Non hai ancora indicato quando puoi lavorare.</p>'}</div>
    <div class="sec-h">Ferie e assenze <span style="display:flex;gap:12px"><button class="link" data-act="leave">Chiedi ferie</button><button class="link" data-act="add-exc">Assenza o malattia</button></span></div>
    <p class="small muted" style="margin:-4px 0 8px">Ferie: le approva un amministratore. Non disponibile: giorni in cui non puoi lavorare. Per il mese successivo segnale entro il 6 del mese (es. entro il 6 gennaio per febbraio); dopo, sono soggette ad approvazione.</p>
    <div>${excs.length ? excs.map(e => `<div class="kv">${esc(periodo(e.date_from, e.date_to))}<span>${esc(MOTIVI[e.motivo] || 'Non disponibile')}${e.leave_request_id || (e.motivo && e.motivo !== 'malattia') ? '' : ` <button class="link" data-del-exc="${e.id}">Togli</button>`}</span></div>`).join('') : '<p class="empty">Nessuna assenza segnata.</p>'}</div>
    <div class="sec-h">Altro</div>
    <div class="list">
      <button class="row-act" data-act="ics-month">Scarica i turni nel calendario del telefono</button>
      ${S.realAdmin ? `<button class="row-act" data-act="preview">${S.preview ? 'Torna amministratore' : 'Vedi come dipendente'}</button>` : ''}
      <button class="row-act danger" data-act="logout">Esci</button>
    </div>`;
}
function dDiff(day) { const n = Math.round((parse(day) - today()) / 864e5); return n === 0 ? 'oggi' : n === 1 ? 'domani' : 'tra ' + n + ' giorni'; }
function periodo(a, b) { if (!a && !b) return ''; if (a && b && a === b) return longDay(parse(a)); const f = x => { const d = parse(x); return d.getDate() + ' ' + MESI[d.getMonth()].slice(0, 3); }; return (a ? 'dal ' + f(a) : '') + (b ? ' al ' + f(b) : ''); }
function shiftById(id) { return S.shifts.find(s => s.id === id); }
function reqLabel(r) {
  if (r.kind === 'leave') return periodo(r.date_from, r.date_to);
  const a = shiftById(r.shift_id), b = shiftById(r.target_shift_id);
  const l = s => s ? shiftTitle(s) + ' · ' + shiftDetail(s) : 'turno';
  if (r.kind === 'swap') return l(a) + '  ⇄  ' + l(b);
  if (r.kind === 'permit') return l(a) + ' · permesso ' + t5(r.start_time) + '–' + t5(r.end_time);
  return l(a);
}

/* ---- Gestione (amministrazione) ---- */
function viewGestione() {
  const sub = [['richieste', 'Richieste'], ['personale', 'Personale'], ['assenze', 'Assenze'], ['giorni', 'Chiusure e aperture'], ['mesi', 'Mesi e paghe'], ['storico', 'Storico']];
  const seg = `<select class="in sel" data-mgmt-sel aria-label="Sezione">${sub.map(([k, l]) => `<option value="${k}" ${S.mgmt === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const body = S.mgmt === 'personale' ? mgmtStaff() : S.mgmt === 'assenze' ? mgmtAbsences() : S.mgmt === 'giorni' ? mgmtDays() : S.mgmt === 'mesi' ? mgmtMonths() : S.mgmt === 'storico' ? mgmtAudit() : mgmtRequests();
  const nav = `<nav class="mgmt-nav" aria-label="Sezioni">${sub.map(([k, l]) => `<button type="button" data-mgmt="${k}" class="${S.mgmt === k ? 'on' : ''}" ${S.mgmt === k ? 'aria-current="page"' : ''}>${l}</button>`).join('')}</nav>`;
  return `<div class="head"><div><p>Amministrazione</p><h1>Gestione</h1></div></div><div class="mgmt-sel">${seg}</div><div class="mgmt-wrap">${nav}<div class="mgmt-body">${body}</div></div>`;
}
function mgmtRequests() {
  const pend = S.requests.filter(r => r.status === 'pending_admin');
  const peer = S.requests.filter(r => r.status === 'pending_peer');
  const done = S.requests.filter(r => !r.status.startsWith('pending')).slice(0, 15);
  const row = (r, actions) => `<div class="it"><div class="g"><div class="t">${esc(nameOf(r.requester_id))} · ${esc(TIPI_RICHIESTA[r.kind].toLowerCase())}${r.peer_id ? ' con ' + esc(nameOf(r.peer_id)) : ''}</div><div class="d">${esc(reqLabel(r))}</div>${r.message ? `<div class="d" style="color:var(--inchiostro)">"${esc(r.message)}"</div>` : ''}<div class="warnline" data-warn="${r.id}"></div></div>${actions}</div>`;
  setTimeout(() => pend.forEach(fillWarning), 0);
  const jp = S.joins.filter(j => j.status === 'pending');
  const joinsHtml = jp.length ? `<div class="sec-h">Nuovi accessi · ${jp.length}</div><div class="list">${jp.map(j => `<div class="it"><div class="g"><div class="t">${esc(j.name)}</div><div class="d">${esc(j.email)} · ${j.email_confirmed ? 'email confermata' : 'email non ancora confermata'}</div></div><div style="display:flex;gap:8px"><button class="btn" data-join-decide="${j.id}|0">Rifiuta</button><button class="btn primary" data-join-decide="${j.id}|1">Approva</button></div></div>`).join('')}</div>` : '';
  return `${joinsHtml}<div class="sec-h">Da confermare · ${pend.length}</div><div class="list">${pend.map(r => row(r, `<div style="display:flex;gap:8px"><button class="btn" data-decide="${r.id}|0">Rifiuta</button><button class="btn primary" data-decide="${r.id}|1">Approva</button></div>`)).join('') || '<p class="empty">Niente da confermare.</p>'}</div>
    ${peer.length ? `<div class="sec-h">In attesa del collega · ${peer.length}</div><div class="list">${peer.map(r => row(r, `<span class="x">scade ${esc(new Date(r.expires_at).toLocaleString('it-IT', { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}</span>`)).join('')}</div>` : ''}
    <div class="sec-h">Ultime decise</div><div class="list">${done.map(r => row(r, `<span class="x">${esc(STATI[r.status])}</span>`)).join('') || '<p class="empty">Nessuna richiesta decisa di recente.</p>'}</div>`;
}
const WARN = new Map();
async function fillWarning(r) {
  const el = document.querySelector(`[data-warn="${r.id}"]`); if (!el) return;
  if (WARN.has(r.id + r.status)) { el.textContent = WARN.get(r.id + r.status); return; }
  const checks = [];
  if (r.kind === 'claim') checks.push([r.requester_id, r.shift_id, []]);
  if (r.kind === 'swap') checks.push([r.requester_id, r.target_shift_id, [r.shift_id]], [r.peer_id, r.shift_id, [r.target_shift_id]]);
  if (r.kind === 'cover') checks.push([r.peer_id, r.shift_id, []]);
  const out = [];
  for (const [p, s, ig] of checks) { const { data } = await sb.rpc('rest_warning', { p_staff: p, p_shift: s, p_ignore: ig }); if (data) out.push(nameOf(p) + ': ' + data.toLowerCase()); }
  if (r.kind === 'leave') { const n = S.shifts.filter(s => s.staff_id === r.requester_id && s.status === 'assigned' && s.day >= r.date_from && s.day <= r.date_to).length; if (n) out.push(n + (n > 1 ? ' turni assegnati' : ' turno assegnato') + ' nel periodo, da riassegnare'); }
  WARN.set(r.id + r.status, out.join(' · '));
  const el2 = document.querySelector(`[data-warn="${r.id}"]`); if (el2) el2.textContent = out.join(' · ');
}
function mgmtStaff() {
  /* chi non è attivo resta nel database ma non compare nell'elenco, salvo richiesta */
  const off = S.staff.filter(p => !p.active).length;
  const list = [...S.staff].filter(p => p.active || S.showOff).sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  if (!S.joinLink) sb.rpc('join_link_current').then(({ data }) => { if (data) { S.joinLink = joinUrl(data); render(); } });
  const link = `<div class="note"><span>Link di iscrizione per il team: chi lo apre sceglie il proprio nome e chiede l'accesso, che poi approvi in Richieste.<br><b style="word-break:break-all">${esc(S.joinLink || '…')}</b></span><span style="display:flex;gap:8px"><button class="btn" data-act="join-copy">Copia link</button><button class="btn" data-act="join-rotate">Cambia link</button></span></div>`;
  const roles = (S.roles || []).slice().sort((a, b) => a.sort - b.sort);
  const mans = `<div class="sec-h">Mansioni <button class="link" data-act="role-new">Aggiungi mansione</button></div>
    <div style="display:flex;gap:8px;align-items:center"><select class="in" id="role-pick" aria-label="Mansione" style="flex:1">${roles.map(r => `<option value="${r.key}">${esc(r.label)} · ${r.area}${r.active ? '' : ' · non attiva'}</option>`).join('')}</select><button class="btn" data-act="role-edit">Modifica</button></div>`;
  return `${link}<div style="margin-bottom:12px"><button class="btn primary" data-act="staff-new">Aggiungi persona</button></div>${mans}
    <div class="list">${list.map(p => `<div class="it tap" data-staff="${p.id}" style="${p.active ? '' : 'opacity:.5'}"><div class="g"><div class="t"><i class="dot" style="background:${personColor(p.id)}"></i>${esc(p.name)}${p.app_role === 'admin' ? ' <span class="small muted">· amministratore</span>' : ''}</div><div class="d">${esc([roleOf(p), (p.venues || []).map(v => venueById(v)?.short_name).join(', '), p.weekly_hours ? fmtH(+p.weekly_hours) + ' h' : ''].filter(Boolean).join(' · '))}</div></div><div class="x">${esc(accessState(p))}</div></div>`).join('')}</div>${off ? `<p style="margin-top:12px"><button class="link" data-act="toggle-off">${S.showOff ? 'Nascondi chi non è attivo' : 'Mostra chi non è attivo (' + off + ')'}</button></p>` : ''}`;
}
function joinUrl(code) { return location.origin + location.pathname + '?iscrizione=' + encodeURIComponent(code); }
function accessState(p) {
  const c = S.contacts[p.id] || {};
  if (!c.email) return 'manca l\'email';
  if (p.user_id && !p.invited_at) return 'attivo';
  if (p.invited_at) return (p.user_id ? 'invitato · ' : 'invito inviato · ') + new Date(p.invited_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
  return 'da invitare';
}
const MOTIVI = { ferie: 'Ferie', malattia: 'Malattia', permesso: 'Permesso', infortunio: 'Infortunio', altro: 'Altra assenza' };
function absLabel(e) {
  return e.motivo === 'permesso' ? longDay(parse(e.date_from)) + ' · ' + t5(e.start_time) + '–' + t5(e.end_time) : periodo(e.date_from, e.date_to);
}
/* assenze che contano per le paghe: da inizio mese scorso in poi */
function mgmtAbsences() {
  const d = today(), from = iso(new Date(d.getFullYear(), d.getMonth() - 1, 1));
  const list = S.excs.filter(e => e.motivo && e.date_to >= from).sort((a, b) => b.date_from.localeCompare(a.date_from));
  const permits = S.requests.filter(r => r.kind === 'permit' && r.status === 'approved' && shiftById(r.shift_id)?.day >= from);
  return `<div class="sec-h" style="margin-top:4px">Ferie, malattie, permessi e altre assenze <button class="link" data-act="abs-new">Aggiungi assenza</button></div>
    <div class="list">${list.map(e => `<div class="it"><div class="g"><div class="t"><i class="dot" style="background:${personColor(e.staff_id)}"></i>${esc(nameOf(e.staff_id))} · ${esc(MOTIVI[e.motivo])}</div><div class="d">${esc(absLabel(e))}${e.note ? ' · ' + esc(e.note) : ''}${e.leave_request_id ? ' · da richiesta approvata' : ''}</div></div><div class="x"><button class="link accent" data-abs-del="${e.id}">Togli</button></div></div>`).join('')
      || '<p class="empty">Nessuna assenza registrata.</p>'}</div>
    ${permits.length ? `<div class="sec-h">Permessi chiesti dall'app e approvati</div><div class="list">${permits.map(r => `<div class="it"><div class="g"><div class="t">${esc(nameOf(r.requester_id))} · Permesso</div><div class="d">${esc(reqLabel(r))}</div></div></div>`).join('')}</div>` : ''}
    <p class="small muted" style="margin:10px 4px">Le ferie approvate dalle richieste compaiono qui da sole. Malattia: la può segnalare anche il dipendente dall'app. Tutto finisce nel file per l'ufficio paghe (Mesi e paghe).</p>`;
}
function sheetAbsence() {
  const t = iso(today()), people = S.staff.filter(p => p.active).sort((a, b) => a.name.localeCompare(b.name));
  sheet(`<div class="grab"></div><h2>Nuova assenza</h2><p class="sub">Conta per le paghe. Le ferie chieste dall'app non vanno inserite qui: arrivano da sole quando le approvi.</p>
    <form id="f-abs">
      <div class="field"><label for="ab-p">Persona</label><select id="ab-p" class="in" required>${people.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="ab-k">Tipo</label><select id="ab-k" class="in">${Object.entries(MOTIVI).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
      <div class="row2"><div class="field"><label for="ab-a">Dal</label><input id="ab-a" class="in" type="date" required value="${t}"></div><div class="field" id="ab-b-f"><label for="ab-b">Al</label><input id="ab-b" class="in" type="date" required value="${t}"></div></div>
      <div class="row2" id="ab-h" hidden><div class="field"><label for="ab-ha">Dalle</label><input id="ab-ha" class="in" type="time"></div><div class="field"><label for="ab-hb">Alle</label><input id="ab-hb" class="in" type="time"></div></div>
      <div class="field"><label for="ab-n">Note (es. protocollo del certificato)</label><input id="ab-n" class="in" maxlength="120"></div>
      <button class="btn primary block">Salva</button></form>`);
}
function mgmtMonths() {
  const d = today(); const ms = [-1, 0, 1, 2].map(k => new Date(d.getFullYear(), d.getMonth() + k, 1));
  return `<p class="small muted">Il team vede sempre anche la bozza. Rendere definitivo un mese avvisa chi ha turni e da lì ogni modifica viene notificata.</p>
    <div class="list">${ms.map(m => { const fin = isFinal(iso(m)); return `<div class="it"><div class="g"><div class="t">${cap(MESI[m.getMonth()])} ${m.getFullYear()}</div><div class="d">${fin ? 'Definitivo' : 'In bozza'}</div></div>${fin ? `<button class="btn" data-unpublish="${iso(m)}">Riporta in bozza</button>` : `<button class="btn primary" data-publish="${iso(m)}">Rendi definitivo</button>`}</div>`; }).join('')}</div>
    <div class="sec-h">Ufficio paghe</div>
    <div class="list"><div class="it"><div class="g"><div class="t">Riepilogo presenze del mese</div><div class="d">File Excel con ore lavorate, ferie, malattie, permessi e il dettaglio giorno per giorno, per ogni persona.</div></div></div>
      <div class="it"><div class="g"><select class="in" id="pay-m" aria-label="Mese">${[-2, -1, 0, 1].map(k => { const m = new Date(today().getFullYear(), today().getMonth() + k, 1); return `<option value="${iso(m)}" ${k === -1 ? 'selected' : ''}>${cap(MESI[m.getMonth()])} ${m.getFullYear()}</option>`; }).join('')}</select></div><button class="btn primary" data-act="pay-export">Scarica Excel</button></div></div>
    <p class="small muted" style="margin:10px 4px">Le ore lavorate sono quelle dei turni; se hai corretto l'orario effettivo di un turno vale quello. Nei giorni di ferie, malattia, infortunio o altra assenza i turni non contano come lavorati.</p>`;
}
function mgmtAudit() {
  const verb = { INSERT: 'ha aggiunto', UPDATE: 'ha modificato', DELETE: 'ha tolto' };
  const what = a => {
    const x = a.new_data || a.old_data || {};
    switch (a.table_name) {
      case 'shifts': return 'un turno' + (x.staff_id ? ' di ' + nameOf(x.staff_id) : ' aperto') + ' · ' + (x.day ? dayLabel(parse(x.day)) : '') + ' ' + (venueById(x.venue_id)?.short_name || '') + (x.start_time ? ' ' + t5(x.start_time) + '–' + t5(x.end_time) : '');
      case 'requests': return 'una richiesta (' + (TIPI_RICHIESTA[x.kind] || '').toLowerCase() + (a.action === 'UPDATE' ? ': ' + (STATI[x.status] || '').toLowerCase() : '') + ')';
      case 'staff': return 'la scheda di ' + (x.name || '');
      case 'availability_rules': case 'availability_exceptions': return 'le disponibilità' + (x.staff_id ? ' di ' + nameOf(x.staff_id) : '');
      case 'month_publication': return 'lo stato del mese ' + (x.month ? MESI[parse(x.month).getMonth()] : '');
      default: return a.table_name;
    }
  };
  const bk = `<div class="kv" style="margin-bottom:12px">Copia di sicurezza: il sistema ne fa una ogni notte (tenute 30 giorni). Scaricane una ogni tanto e tienila sul computer.<span><button class="btn" data-act="backup-dl">Scarica copia dei dati</button></span></div>`;
  return bk + `<div class="list">${S.audit.map(a => `<div class="it"><div class="g"><div class="t">${esc(a.actor_name)} ${esc(verb[a.action] || a.action)} ${esc(what(a))}</div><div class="d">${esc(new Date(a.at).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</div></div></div>`).join('') || '<p class="empty">Ancora nessuna modifica.</p>'}</div>`;
}

/* ---------------- fogli (azioni) ---------------- */
function sheet(html) {
  $('#sheet').innerHTML = `<div class="scrim" data-act="close-sheet"><div class="panel" role="dialog" aria-modal="true">${html}</div></div>`;
  /* al tocco non si mette il fuoco su un campo: aprirebbe tastiera o calendario da solo */
  const fine = matchMedia('(pointer: fine)').matches;
  setTimeout(() => $(fine ? '#sheet .panel input, #sheet .panel button' : '#sheet .panel button')?.focus({ preventScroll: true }), 30);
}
function closeSheet() { $('#sheet').innerHTML = ''; }

function sheetShift(s) {
  const mine = s.staff_id === S.me.id, open = s.status === 'open', future = s.day >= iso(today());
  const head = `<div class="grab"></div><p class="sub" style="margin:0">${mine ? 'Il tuo turno' : open ? 'Turno aperto' : esc(nameOf(s.staff_id))}</p><h2>${esc(longDay(parse(s.day)))} · ${esc(serviceLabel(s.venue_id, s.service_key).toLowerCase())}</h2><p class="sub">${esc(shiftDetail(s))}${s.note ? ' · ' + esc(s.note) : ''}${s.actual_start ? `<br>Orario effettivo (previsto ${t5(s.start_time)}–${t5(s.end_time)})${s.actual_by ? ' · segnato da ' + esc(s.actual_by === S.me.id ? 'te' : nameOf(s.actual_by)) : ''}` : ''}</p>`;
  let opts = '';
  if (S.admin) opts += `<button class="opt" data-edit="${s.id}">Modifica<span>Orari, persona, nota, orario effettivo</span></button>`;
  if (mine && future) opts += `<button class="opt" data-swap="${s.id}">Chiedi un cambio<span>Scambi con il turno di un collega</span></button>
    <button class="opt" data-cover="${s.id}">Fatti coprire<span>Un collega fa il turno al posto tuo</span></button>
    <button class="opt" data-give="${s.id}">Cedi il turno<span>Diventa un turno aperto per il gruppo</span></button>
    <button class="opt" data-permit="${s.id}">Chiedi un permesso<span>Per alcune ore di questo turno</span></button>`;
  if (open && future && !mine) opts += myPending(s.id, 'claim') ? `<button class="opt" disabled>Richiesta inviata<span>In attesa di conferma</span></button>` : `<button class="opt" data-claim="${s.id}">Richiedi questo turno<span>${suitable(s) ? 'Va confermato da un amministratore' : 'Non risulta adatto a te: ruolo, sede o assenza'}</span></button>`;
  if (!mine && !open && future && s.status === 'assigned' && staffById(s.staff_id)?.job_role === S.me.job_role
      && (S.me.venues || []).includes(s.venue_id) && myShifts(iso(today())).length) opts += `<button class="opt" data-swapwith="${s.id}">Proponi uno scambio<span>Dai uno dei tuoi turni in cambio di questo</span></button>`;
  if (canSetActual(s)) opts += `<button class="opt" data-actual="${s.id}">${s.actual_start ? 'Correggi l\'orario effettivo' : 'Segna l\'orario effettivo'}<span>Se hai attaccato o staccato a un orario diverso dal previsto</span></button>`;
  if (mine) opts += `<button class="opt" data-ics="${s.id}">Aggiungi al calendario</button>`;
  sheet(head + (opts || '<p class="small muted">Nessuna azione disponibile.</p>') + `<button class="btn block" style="margin-top:16px" data-act="close-sheet">Chiudi</button>`);
}

/* colleghi con lo stesso ruolo, nelle prossime 3 settimane */
function swapTargets(mine) {
  const me = S.me, from = iso(today()), to = iso(addDays(today(), 21));
  return S.shifts.filter(s => s.status === 'assigned' && s.staff_id && s.staff_id !== me.id && s.day >= from && s.day <= to
    && staffById(s.staff_id)?.job_role === me.job_role && (me.venues || []).includes(s.venue_id)
    && (staffById(s.staff_id)?.venues || []).includes(mine.venue_id) && s.id !== mine.id);
}
function sheetSwap(mine, presetTarget) {
  const list = presetTarget ? [presetTarget] : swapTargets(mine);
  const mineList = presetTarget ? myShifts(iso(today())).filter(s => (staffById(presetTarget.staff_id)?.venues || []).includes(s.venue_id)) : [mine];
  sheet(`<div class="grab"></div><h2>Chiedi un cambio</h2><p class="sub">Prima risponde il collega, poi conferma un amministratore. Fino alla conferma il turno resta tuo.</p>
    <form id="f-swap">
      <div class="lbl">Lasci</div>
      ${mineList.map((s, i) => `<label class="pick"><input type="radio" name="mine" value="${s.id}" ${i === 0 ? 'checked' : ''}><div><div>${esc(shiftTitle(s))}</div><div class="small muted">${esc(shiftDetail(s))}</div></div></label>`).join('') || '<p class="small muted">Nessun tuo turno compatibile.</p>'}
      <div class="lbl" style="margin-top:16px">In cambio di</div>
      ${list.map((s, i) => `<label class="pick"><input type="radio" name="theirs" value="${s.id}" ${i === 0 ? 'checked' : ''}><div><div>${esc(shiftTitle(s))} · ${esc(nameOf(s.staff_id))}</div><div class="small muted">${esc(shiftDetail(s))}</div></div></label>`).join('') || '<p class="small muted">Nessun turno di colleghi con il tuo ruolo nelle prossime 3 settimane.</p>'}
      <div class="field" style="margin-top:16px"><label for="sw-msg">Messaggio (facoltativo)</label><input id="sw-msg" class="in" maxlength="200"></div>
      <button class="btn primary block" ${list.length && mineList.length ? '' : 'disabled'}>Invia richiesta</button>
    </form>`);
}
function sheetCover(s) {
  const cand = S.staff.filter(p => p.active && p.id !== S.me.id && p.job_role === S.me.job_role && (p.venues || []).includes(s.venue_id));
  sheet(`<div class="grab"></div><h2>Fatti coprire</h2><p class="sub">${esc(shiftTitle(s))} · ${esc(shiftDetail(s))}</p>
    <form id="f-cover" data-shift="${s.id}">
      ${cand.map((p, i) => `<label class="pick"><input type="radio" name="peer" value="${p.id}" ${i === 0 ? 'checked' : ''}><div>${esc(p.name)}${absentOn(p.id, s.day) ? ' <span class="small muted">· assente</span>' : ''}</div></label>`).join('') || '<p class="small muted">Nessun collega con il tuo ruolo in questo locale.</p>'}
      <div class="field" style="margin-top:16px"><label for="cv-msg">Messaggio (facoltativo)</label><input id="cv-msg" class="in" maxlength="200"></div>
      <button class="btn primary block" ${cand.length ? '' : 'disabled'}>Invia richiesta</button></form>`);
}
function sheetPermit(s) {
  sheet(`<div class="grab"></div><h2>Chiedi un permesso</h2><p class="sub">${esc(shiftTitle(s))} · ${esc(shiftDetail(s))}. Non serve indicare il motivo.</p>
    <form id="f-permit" data-shift="${s.id}"><div class="row2"><div class="field"><label for="pm-a">Dalle</label><input id="pm-a" class="in" type="time" required value="${t5(s.start_time)}"></div>
    <div class="field"><label for="pm-b">Alle</label><input id="pm-b" class="in" type="time" required value="${t5(s.end_time)}"></div></div>
    <button class="btn primary block">Invia richiesta</button></form>`);
}
function sheetActual(s) {
  sheet(`<div class="grab"></div><h2>Orario effettivo</h2><p class="sub">${esc(shiftTitle(s))} · previsto ${esc(t5(s.start_time))}–${esc(t5(s.end_time))}. Segna l'orario in cui hai davvero attaccato e staccato: vale per le ore lavorate e lo vedono gli amministratori.</p>
    <form id="f-actual" data-shift="${s.id}"><div class="row2"><div class="field"><label for="ac-a">Entrata</label><input id="ac-a" class="in" type="time" required value="${t5(effS(s))}"></div>
    <div class="field"><label for="ac-b">Uscita</label><input id="ac-b" class="in" type="time" required value="${t5(effE(s))}"></div></div>
    <button class="btn primary block">Salva</button></form>
    ${s.actual_start ? `<button class="btn block" style="margin-top:10px" data-act="actual-clear" data-id="${s.id}">Torna all'orario previsto</button>` : ''}`);
}
function sheetLeave() {
  const t = iso(addDays(today(), 1));
  sheet(`<div class="grab"></div><h2>Chiedi ferie</h2><p class="sub">Solo le date: il motivo non viene chiesto né registrato. Ferie e comunicazioni per il mese successivo vanno inviate entro il 6 del mese (es. entro il 6 gennaio per febbraio); dopo, sono soggette ad approvazione.</p>
    <form id="f-leave"><div class="row2"><div class="field"><label for="lv-a">Dal</label><input id="lv-a" class="in" type="date" required min="${t}"></div>
    <div class="field"><label for="lv-b">Al</label><input id="lv-b" class="in" type="date" required min="${t}"></div></div>
    <button class="btn primary block">Invia richiesta</button></form>`);
}
function sheetRule() {
  sheet(`<div class="grab"></div><h2>Quando puoi lavorare</h2><p class="sub">Un giorno della settimana alla volta. Il periodo è facoltativo, per esempio un semestre.</p>
    <form id="f-rule"><div class="field"><label for="ru-d">Giorno</label><select id="ru-d" class="in">${[2, 3, 4, 5, 6, 0, 1].map(d => `<option value="${d}">${GG_LUNGO[d]}</option>`).join('')}</select></div>
    <div class="row2"><div class="field"><label for="ru-a">Dalle</label><input id="ru-a" class="in" type="time" required value="00:00"></div><div class="field"><label for="ru-b">Alle</label><input id="ru-b" class="in" type="time" required value="00:00"></div></div>
    <p class="small muted" style="margin-top:-6px">00:00 – 00:00 vuol dire tutto il giorno.</p>
    <div class="row2"><div class="field"><label for="ru-f">Dal (facoltativo)</label><input id="ru-f" class="in" type="date"></div><div class="field"><label for="ru-t">Al (facoltativo)</label><input id="ru-t" class="in" type="date"></div></div>
    <button class="btn primary block">Salva</button></form>`);
}
function sheetExc() {
  const t = iso(today());
  sheet(`<div class="grab"></div><h2>Assenza</h2><p class="sub">Non disponibile: giorni in cui non puoi lavorare (per il mese successivo entro il 6 del mese). Malattia: avvisa subito il tuo responsabile, poi segnala qui i giorni. Le ferie si chiedono con "Chiedi ferie".</p>
    <form id="f-exc"><div class="field"><label for="ex-k">Tipo</label><select id="ex-k" class="in"><option value="">Non disponibile</option><option value="malattia">Malattia</option></select></div>
      <div class="row2"><div class="field"><label for="ex-a">Dal</label><input id="ex-a" class="in" type="date" required value="${t}"></div><div class="field"><label for="ex-b">Al</label><input id="ex-b" class="in" type="date" required value="${t}"></div></div>
      <div class="field" id="ex-n-f" hidden><label for="ex-n">Numero di protocollo del certificato (facoltativo)</label><input id="ex-n" class="in" maxlength="60" inputmode="numeric"></div>
    <button class="btn primary block">Salva</button></form>`);
}

/* amministrazione: crea / modifica turno */
function sheetEditor(o) {
  /* o: {id?} oppure {staff_id?, day, venue_id, service_key, open?, extra?} */
  const s = o.id ? shiftById(o.id) : null;
  const v = venueById(s?.venue_id || o.venue_id), day = s?.day || o.day, key = s?.service_key || o.service_key;
  const svc = servicesOn(v, parse(day)).find(x => x.key === key) || (v.services || []).find(x => x.key === key) || servicesOn(v, parse(day))[0] || {};
  const isOpen = s ? s.status === 'open' : !!o.open;
  const people = S.staff.filter(p => p.active).sort((a, b) => a.name.localeCompare(b.name));
  const svcOpts = servicesOn(v, parse(day)).map(x => `<option value="${x.key}" ${x.key === (svc.key) ? 'selected' : ''}>${esc(x.label)} ${t5(x.start)}–${t5(x.end)}</option>`).join('');
  sheet(`<div class="grab"></div><h2>${s ? 'Modifica turno' : isOpen ? 'Nuovo turno aperto' : 'Nuovo turno'}</h2><p class="sub">${esc(v.name)}</p>
    <form id="f-shift" data-id="${s?.id || ''}" data-venue="${v.id}">
      <div class="row2"><div class="field"><label for="ed-day">Giorno</label><input id="ed-day" class="in" type="date" required value="${day}"></div>
      <div class="field"><label for="ed-svc">Servizio</label><select id="ed-svc" class="in">${svcOpts}</select></div></div>
      <div class="field"><label for="ed-who">Chi</label><select id="ed-who" class="in"><option value="">Nessuno · turno aperto</option>${people.map(p => `<option value="${p.id}" ${(s?.staff_id || o.staff_id) === p.id ? 'selected' : ''}>${esc(p.name)} · ${esc(roleOf(p) || '')}${absentOn(p.id, day) ? ' · ASSENTE' : ''}</option>`).join('')}</select></div>
      <div class="field" id="ed-role-f" ${(s?.staff_id || o.staff_id) ? 'hidden' : ''}><label for="ed-role">Ruolo richiesto</label><select id="ed-role" class="in">${ORDINE_RUOLI.map(r => `<option value="${r}" ${(s?.job_role || 'cameriere') === r ? 'selected' : ''}>${RUOLI[r]}</option>`).join('')}</select></div>
      <div class="presets" id="ed-presets">${servicesOn(v, parse(day)).map(x => `<button type="button" data-preset="${x.key}|${t5(x.start)}|${t5(x.end)}" aria-pressed="${x.key === svc.key && t5(s?.start_time || svc.start) === t5(x.start) && t5(s?.end_time || svc.end) === t5(x.end)}">${esc(x.label)}<span>${t5(x.start)}–${t5(x.end)}</span></button>`).join('')}</div>
      <div class="row2"><div class="field"><label for="ed-a">Inizio</label><input id="ed-a" class="in" type="time" value="${t5(s?.start_time || svc.start)}"></div><div class="field"><label for="ed-b">Fine</label><input id="ed-b" class="in" type="time" value="${t5(s?.end_time || svc.end)}"></div></div>
      ${s && s.staff_id ? `<div class="sec-h" style="margin:4px 2px 6px">Orario effettivo <span class="small muted" style="font-weight:400">solo se diverso dal previsto, conta per le paghe</span></div>
      <div class="row2"><div class="field"><label for="ed-xa">Entrata</label><input id="ed-xa" class="in" type="time" value="${t5(s.actual_start)}"></div><div class="field"><label for="ed-xb">Uscita</label><input id="ed-xb" class="in" type="time" value="${t5(s.actual_end)}"></div></div>` : ''}
      <div class="field"><label for="ed-note">Nota</label><input id="ed-note" class="in" maxlength="120" value="${esc(s?.note || '')}"></div>
      <div class="warnline" id="ed-warn"></div>
      <button class="btn primary block">Salva</button>
      ${s ? `<div style="display:flex;gap:8px;margin-top:12px">${s.staff_id ? `<button type="button" class="btn" data-mkopen="${s.id}" style="flex:1">Rendi aperto</button>` : ''}<button type="button" class="btn danger" data-del-shift="${s.id}" style="flex:1">Elimina</button></div>` : ''}
    </form>`);
}
function sheetCellList(list, title, makeNew) {
  sheet(`<div class="grab"></div><h2>${esc(title)}</h2>
    ${list.map(s => `<button class="opt" data-edit="${s.id}">${esc(s.staff_id ? nameOf(s.staff_id) : 'Aperto · ' + (RUOLI[s.job_role] || ''))}<span>${esc(range(s))}${s.note ? ' · ' + esc(s.note) : ''}</span></button>`).join('')}
    <button class="opt" data-new='${esc(JSON.stringify(makeNew))}'>Aggiungi<span>Nuovo turno in questa casella</span></button>
    <button class="btn block" style="margin-top:16px" data-act="close-sheet">Chiudi</button>`);
}
function venueSummary(ids) { const n = S.venues.filter(v => ids.includes(v.id)).map(v => v.short_name); return n.length ? n.join(', ') : 'Nessun locale'; }
function sheetStaff(p) {
  const isNew = !p; p = p || { name: '', venues: [], job_role: 'cameriere', app_role: 'staff', active: true };
  sheet(`<div class="grab"></div><h2>${isNew ? 'Nuova persona' : esc(p.name)}</h2>
    <form id="f-staff" data-id="${p.id || ''}">
      <div class="field"><label for="st-n">Nome</label><input id="st-n" class="in" required value="${esc(p.name)}"></div>
      <div class="field"><label for="st-e">Email per l'accesso</label><input id="st-e" class="in" type="email" value="${esc(S.contacts[p.id]?.email || '')}"></div>
      <div class="field"><label for="st-p">Telefono (facoltativo)</label><input id="st-p" class="in" type="tel" placeholder="+39…" value="${esc(S.contacts[p.id]?.phone || '')}"></div>
      <div class="row2"><div class="field"><label for="st-r">Ruolo</label><select id="st-r" class="in">${ORDINE_RUOLI.map(r => `<option value="${r}" ${p.job_role === r ? 'selected' : ''}>${RUOLI[r]}</option>`).join('')}</select></div>
      <div class="field"><label for="st-g">Genere</label><select id="st-g" class="in"><option value="m" ${p.gender !== 'f' ? 'selected' : ''}>Maschile</option><option value="f" ${p.gender === 'f' ? 'selected' : ''}>Femminile</option></select></div></div>
      <div class="row2"><div class="field"><label for="st-h">Ore a settimana</label><input id="st-h" class="in" type="number" min="0" step="0.5" value="${p.weekly_hours ?? ''}"></div></div>
      <div class="field"><span class="lbl">Locali</span><details class="dd" id="st-v"><summary class="in">${esc(venueSummary(p.venues || []))}</summary><div class="dd-list">${S.venues.map(v => `<label><input type="checkbox" name="venue" value="${v.id}" ${(p.venues || []).includes(v.id) ? 'checked' : ''}>${esc(v.name || v.short_name)}</label>`).join('')}</div></details></div>
      <div class="field"><label for="st-c">Colore</label><div style="display:flex;gap:8px;align-items:center"><span class="dot-c" id="st-cdot" style="background:${p.id ? personColor(p.id) : PALETTE[0]}"></span><select id="st-c" class="in" style="flex:1">${PALETTE.map((c, i) => `<option value="${c}" ${(p.id ? personColor(p.id) : PALETTE[0]) === c ? 'selected' : ''}>${COLOR_NAMES[i]}</option>`).join('')}</select></div></div>
      <div class="field"><label for="st-to">Ultimo giorno di lavoro (facoltativo)</label><input id="st-to" class="in" type="date" value="${esc(p.active_to || '')}"></div>
      <div class="row2"><div class="field"><label for="st-adm">Permessi</label><select id="st-adm" class="in"><option value="staff">Dipendente</option><option value="admin" ${p.app_role === 'admin' ? 'selected' : ''}>Amministratore</option></select></div>
      <div class="field"><label for="st-act">Stato</label><select id="st-act" class="in"><option value="1">Attivo</option><option value="0" ${p.active ? '' : 'selected'}>Non attivo</option></select></div></div>
      <button class="btn primary block">Salva</button></form>
    ${!isNew && p.active ? `<div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--filo)">
      <p class="small muted" style="margin:0 0 8px">Accesso: ${esc(accessState(p))}. L'invito manda un'email con il link per scegliere la password.</p>
      <button class="btn block" data-invite="${p.id}">${p.invited_at || p.user_id ? 'Rimanda invito' : 'Invia invito'}</button></div>` : ''}`);
}
// plurale italiano semplice per le intestazioni (Cameriere → camerieri, Barista → baristi, Cuoco → cuochi, Maschera → maschere, Runner → runner)
function pluralIt(label) {
  const w = label.trim().toLowerCase().split(/\s+/), h = w[0];
  const p = /[^aeiou]$/.test(h) ? h : /(c|g)o$/.test(h) ? h.slice(0, -1) + 'hi' : /io$/.test(h) ? h.slice(0, -1) : /a$/.test(h) && !/ista$/.test(h) ? h.slice(0, -1) + 'e' : /i$/.test(h) ? h : h.slice(0, -1) + 'i';
  return [p, ...w.slice(1)].join(' ');
}
function sheetRole(r) {
  const isNew = !r; r = r || { label: '', plural: '', area: 'sala', active: true, sort: 50 };
  sheet(`<div class="grab"></div><h2>${isNew ? 'Nuova mansione' : esc(r.label)}</h2><p class="sub">Per esempio Runner, Barista, Pastaio, Aiuto cuoco.</p>
    <form id="f-role" data-key="${esc(r.key || '')}">
      <div class="row2"><div class="field"><label for="ro-l">Nome</label><input id="ro-l" class="in" required value="${esc(r.label)}" placeholder="Es. Cameriere"></div>
      <div class="field"><label for="ro-f">Al femminile</label><input id="ro-f" class="in" value="${esc(r.label_f || '')}" placeholder="Es. Cameriera"></div></div>
      <div class="field"><label for="ro-a">Zona</label><select id="ro-a" class="in"><option value="sala" ${r.area === 'sala' ? 'selected' : ''}>Sala</option><option value="cucina" ${r.area === 'cucina' ? 'selected' : ''}>Cucina</option></select></div>
      ${isNew ? '' : `<div class="field"><label for="ro-act">Stato</label><select id="ro-act" class="in"><option value="1">Attiva</option><option value="0" ${r.active ? '' : 'selected'}>Non attiva</option></select></div>`}
      <p class="small muted" style="margin-top:-4px">La zona decide se compare con "Mostra cucina" e se conta nella copertura di sala.</p>
      <button class="btn primary block">Salva</button></form>`);
}
function sheetNotifs() {
  const list = S.notifs;
  sheet(`<div class="grab"></div><h2>Notifiche</h2><p class="sub">${list.length ? '' : 'Nessuna notifica.'}</p>
    <div class="list">${list.map(n => `<div class="it"><div class="g"><div class="t" style="${n.read_at ? '' : 'font-weight:500'}">${esc(n.title)}</div>${n.body ? `<div class="d">${esc(n.body)}</div>` : ''}</div><div class="x">${esc(new Date(n.created_at).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</div></div>`).join('')}</div>
    <button class="btn block" style="margin-top:16px" data-act="close-sheet">Chiudi</button>`);
  if (list.some(n => !n.read_at)) sb.rpc('mark_notifications_read', { p_ids: null }).then(() => { S.notifs.forEach(n => n.read_at ||= new Date().toISOString()); render(); });
}

/* ---------------- file per l'ufficio paghe ---------------- */
function loadScript(src) { return new Promise((ok, ko) => { const x = document.createElement('script'); x.src = src; x.onload = ok; x.onerror = () => ko(new Error('Libreria Excel non scaricata: controlla la connessione')); document.head.appendChild(x); }); }
async function payExport(month, btn) {
  const m0 = parse(month), m1 = new Date(m0.getFullYear(), m0.getMonth() + 1, 0), a = iso(m0), b = iso(m1);
  const label = cap(MESI[m0.getMonth()]) + ' ' + m0.getFullYear();
  const old = btn.textContent; btn.disabled = true; btn.textContent = 'Preparo…';
  try {
    if (!window.ExcelJS) await loadScript('https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js');
    const [shifts, permits] = await Promise.all([
      q(sb.from('shifts').select('*').gte('day', a).lte('day', b).not('staff_id', 'is', null).order('day').order('start_time')),
      q(sb.from('requests').select('*').eq('kind', 'permit').eq('status', 'approved'))
    ]);
    const shiftIds = new Set(shifts.map(x => x.id));
    const days = []; for (let d = new Date(m0); d <= m1; d = addDays(d, 1)) days.push(iso(d));
    const absFull = S.excs.filter(e => e.motivo && e.motivo !== 'permesso' && e.date_to >= a && e.date_from <= b);
    const absOn = (sid, day) => absFull.find(e => e.staff_id === sid && e.date_from <= day && e.date_to >= day);
    const hm2 = (x, y) => { const f = t => { const [h, mm] = String(t).split(':').map(Number); return h + mm / 60; }; let e = f(y); if (e <= f(x)) e += 24; return e - f(x); };
    /* permessi: chiesti dall'app (approvati) + registrati da un amministratore */
    const perms = [
      ...permits.filter(r => shiftIds.has(r.shift_id)).map(r => { const sh = shifts.find(x => x.id === r.shift_id); return { staff_id: r.requester_id, day: sh.day, a: r.start_time, b: r.end_time, h: hm2(r.start_time, r.end_time), from: 'app' }; }),
      ...S.excs.filter(e => e.motivo === 'permesso' && e.date_from >= a && e.date_from <= b).map(e => ({ staff_id: e.staff_id, day: e.date_from, a: e.start_time, b: e.end_time, h: hm2(e.start_time, e.end_time), note: e.note }))
    ];
    const ids = new Set([...shifts.map(x => x.staff_id), ...absFull.map(e => e.staff_id), ...perms.map(x => x.staff_id)]);
    const people = S.staff.filter(p => ids.has(p.id)).sort((x, y) => x.name.localeCompare(y.name));
    const vn = vid => venueById(vid)?.name || vid;
    const xd = day => { const [y, mo, dd] = day.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, dd)); };   /* data per Excel, senza fuso orario */
    const GGL = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
    const detail = [], summary = [], weeks = [];
    for (const p of people) {
      let worked = 0, nShift = 0, corrected = 0; const wDays = new Set(); const cnt = { ferie: 0, malattia: 0, infortunio: 0, altro: 0 };
      const perW = {};
      for (const day of days) {
        const ab = absOn(p.id, day);
        const l = shifts.filter(x => x.staff_id === p.id && x.day === day && x.status === 'assigned');
        if (ab) {
          cnt[ab.motivo]++;
          detail.push([xd(day), GGL[parse(day).getDay()], p.name, l.map(x => vn(x.venue_id)).join(', '), '', '', '', 0, MOTIVI[ab.motivo], [ab.note, l.length ? 'turno previsto non lavorato' : ''].filter(Boolean).join(' · ')]);
          continue;
        }
        for (const x of l) {
          const pm = perms.filter(z => z.staff_id === p.id && z.day === day).reduce((t, z) => t + z.h, 0);
          const h = Math.max(0, hours(x) - pm / Math.max(1, l.length));
          worked += h; nShift++; wDays.add(day); if (x.actual_start) corrected++;
          const wk = iso(addDays(parse(day), -((parse(day).getDay() + 6) % 7)));
          perW[wk] = (perW[wk] || 0) + h;
          detail.push([xd(day), GGL[parse(day).getDay()], p.name, vn(x.venue_id), serviceLabel(x.venue_id, x.service_key), t5(effS(x)), t5(effE(x)), Math.round(h * 100) / 100, 'Lavoro',
            [x.actual_start ? 'orario corretto (previsto ' + t5(x.start_time) + '–' + t5(x.end_time) + ')' : '', pm ? 'permesso ' + fmtH(pm) + ' h' : '', x.note || ''].filter(Boolean).join(' · ')]);
        }
        for (const z of perms.filter(z => z.staff_id === p.id && z.day === day))
          detail.push([xd(day), GGL[parse(day).getDay()], p.name, '', '', t5(z.a), t5(z.b), Math.round(z.h * 100) / 100, 'Permesso', [z.from === 'app' ? 'chiesto dall\'app e approvato' : '', z.note || ''].filter(Boolean).join(' · ')]);
      }
      const permH = perms.filter(z => z.staff_id === p.id).reduce((t, z) => t + z.h, 0);
      summary.push([p.name, roleOf(p) || '', (p.venues || []).map(v => venueById(v)?.short_name).filter(Boolean).join(', '), p.weekly_hours ? +p.weekly_hours : '',
        Math.round(worked * 100) / 100, wDays.size, nShift, cnt.ferie, cnt.malattia, cnt.infortunio, cnt.altro, Math.round(permH * 100) / 100, corrected]);
      Object.keys(perW).sort().forEach(wk => {
        const end = addDays(parse(wk), 6), part = parse(wk) < m0 || end > m1;
        weeks.push([p.name, 'dal ' + shortDate(wk) + ' al ' + shortDate(iso(end)) + (part ? ' (in parte nel mese)' : ''), Math.round(perW[wk] * 100) / 100, p.weekly_hours ? +p.weekly_hours : '', p.weekly_hours && !part ? Math.round((perW[wk] - p.weekly_hours) * 100) / 100 : '']);
      });
    }
    /* Excel */
    const wb = new ExcelJS.Workbook(); wb.creator = 'BALANCE'; wb.created = new Date();
    const head = (ws, title, cols) => {
      ws.addRow([title]); ws.getRow(1).font = { bold: true, size: 14 };
      ws.addRow(['Balance F&B SRL · creato il ' + new Date().toLocaleDateString('it-IT') + ' da BALANCE']); ws.getRow(2).font = { color: { argb: 'FF6E6E73' }, size: 10 };
      ws.addRow([]);
      const r = ws.addRow(cols.map(c => c[0])); r.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      r.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1C1C1E' } }; c.alignment = { vertical: 'middle', wrapText: true }; }); r.height = 30;
      cols.forEach((c, i) => { ws.getColumn(i + 1).width = c[1]; });
      ws.views = [{ state: 'frozen', ySplit: 4 }];
    };
    const zebra = ws => ws.eachRow((r, n) => { if (n > 4 && n % 2) r.eachCell({ includeEmpty: true }, c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F4F6' } }; }); });
    const w1 = wb.addWorksheet('Riepilogo');
    head(w1, 'Riepilogo presenze · ' + label, [['Dipendente', 24], ['Mansione', 16], ['Locali', 26], ['Ore settimanali da contratto', 14], ['Ore lavorate nel mese', 12], ['Giorni lavorati', 10], ['Turni', 8], ['Ferie (giorni)', 9], ['Malattia (giorni)', 10], ['Infortunio (giorni)', 10], ['Altre assenze (giorni)', 10], ['Permessi (ore)', 10], ['Turni con orario corretto', 12]]);
    summary.forEach(r => w1.addRow(r)); zebra(w1);
    const tot = w1.addRow(['Totale', '', '', '', { formula: `SUM(E5:E${4 + summary.length})` }, { formula: `SUM(F5:F${4 + summary.length})` }, { formula: `SUM(G5:G${4 + summary.length})` }, { formula: `SUM(H5:H${4 + summary.length})` }, { formula: `SUM(I5:I${4 + summary.length})` }, { formula: `SUM(J5:J${4 + summary.length})` }, { formula: `SUM(K5:K${4 + summary.length})` }, { formula: `SUM(L5:L${4 + summary.length})` }, { formula: `SUM(M5:M${4 + summary.length})` }]);
    tot.font = { bold: true }; tot.eachCell(c => { c.border = { top: { style: 'thin' } }; });
    w1.getColumn(5).numFmt = '0.00'; w1.getColumn(12).numFmt = '0.00';
    w1.addRow([]); w1.addRow(['Ferie, malattia, infortunio e altre assenze sono contate in giorni di calendario. Le ore dei turni corretti sono quelle effettive.']).font = { italic: true, color: { argb: 'FF6E6E73' } };
    const w2 = wb.addWorksheet('Settimane');
    head(w2, 'Ore per settimana · ' + label, [['Dipendente', 24], ['Settimana (lunedì–domenica)', 34], ['Ore lavorate', 12], ['Ore da contratto', 12], ['Differenza', 12]]);
    weeks.forEach(r => w2.addRow(r)); zebra(w2); [3, 5].forEach(c => { w2.getColumn(c).numFmt = '0.00'; });
    w2.addRow([]); w2.addRow(['La differenza è calcolata solo sulle settimane interamente nel mese.']).font = { italic: true, color: { argb: 'FF6E6E73' } };
    const w3 = wb.addWorksheet('Dettaglio giornaliero');
    head(w3, 'Dettaglio giorno per giorno · ' + label, [['Data', 12], ['Giorno', 11], ['Dipendente', 24], ['Locale', 26], ['Servizio', 12], ['Inizio', 8], ['Fine', 8], ['Ore', 8], ['Tipo', 12], ['Note', 48]]);
    detail.sort((x, y) => x[2].localeCompare(y[2]) || x[0] - y[0]).forEach(r => w3.addRow(r)); zebra(w3);
    w3.getColumn(1).numFmt = 'dd/mm/yyyy'; w3.getColumn(8).numFmt = '0.00';
    const buf = await wb.xlsx.writeBuffer();
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    link.download = 'Presenze ' + label + ' - Balance.xlsx'; document.body.appendChild(link); link.click(); link.remove();
    toast('File per l\'ufficio paghe scaricato');
  } catch (e) { toast(errMsg(e)); }
  finally { btn.disabled = false; btn.textContent = old; }
}

/* ---------------- calendario (.ics) ---------------- */
function icsFor(list) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const dt = (day, t) => day.replace(/-/g, '') + 'T' + t5(t).replace(':', '') + '00';
  const ev = list.filter(s => s.start_time && s.end_time).map(s => {
    const endDay = t5(s.end_time) <= t5(s.start_time) ? iso(addDays(parse(s.day), 1)) : s.day;
    return ['BEGIN:VEVENT', 'UID:' + s.id + '@turni.balancefandb.it', 'DTSTAMP:' + stamp,
      'DTSTART;TZID=Europe/Rome:' + dt(s.day, s.start_time), 'DTEND;TZID=Europe/Rome:' + dt(endDay, s.end_time),
      'SUMMARY:Turno ' + (venueById(s.venue_id)?.short_name || ''), 'END:VEVENT'].join('\r\n');
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Balance//Turni//IT', ...ev, 'END:VCALENDAR'].join('\r\n');
}
function downloadIcs(list, name) {
  const blob = new Blob([icsFor(list)], { type: 'text/calendar' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- azioni ---------------- */
/* in anteprima (amministratore che guarda come un dipendente) non si scrive niente */
function previewBlock() { if (!S.preview) return false; toast('Anteprima: in questa vista non viene inviato niente'); closeSheet(); return true; }
async function rpc(name, args, okMsg) {
  if (previewBlock()) return {};
  const { data, error } = await sb.rpc(name, args);
  if (error) { toast(errMsg(error)); return { error }; }
  if (okMsg) toast(okMsg);
  closeSheet(); scheduleReload();
  return { data };
}
async function write(p, okMsg) {
  if (previewBlock()) return false;
  const { error } = await p;
  if (error) { toast(errMsg(error)); return false; }
  if (okMsg) toast(okMsg);
  closeSheet(); scheduleReload(); return true;
}

/* ---------------- trascinamento nella griglia (amministrazione) ---------------- */
function applyPreset(b) {
  const [key, a, z] = b.dataset.preset.split('|');
  $('#ed-svc').value = key; $('#ed-a').value = a; $('#ed-b').value = z;
  document.querySelectorAll('#ed-presets button').forEach(x => x.setAttribute('aria-pressed', x === b));
}
const DRAG = { s: null, src: null, ghost: null, x0: 0, y0: 0, on: false, copy: false, target: null, timer: 0, touch: false, wrap: null };
let suppressClick = false;
function dropInfo(cellEl, s) {
  if (!cellEl) return null;
  let p = null, day, key, open = false;
  if (cellEl.dataset.cell) [p, day, key] = cellEl.dataset.cell.split('|');
  else if (cellEl.dataset.openc) { [day, key] = cellEl.dataset.openc.split('|'); open = true; }
  else return null;
  if (!open && s.staff_id === p && s.day === day && s.service_key === key) return null;
  if (open && s.status === 'open' && s.day === day && s.service_key === key) return null;
  const other = !open ? S.shifts.find(x => x.venue_id === s.venue_id && x.staff_id === p && x.day === day && x.service_key === key && x.status === 'assigned' && x.id !== s.id) : null;
  const what = open ? 'Rendi aperto' : DRAG.copy ? 'Copia' : other ? (s.status === 'assigned' ? 'Scambia' : 'Occupata') : 'Sposta';
  return { p, day, key, open, other, what, ok: what !== 'Occupata' && !(DRAG.copy && other) };
}
function startDrag(e) {
  const r = DRAG.src.getBoundingClientRect();
  const g = DRAG.src.cloneNode(true);
  g.className += ' ghost'; g.removeAttribute('data-drag');
  g.style.width = r.width + 'px'; g.style.left = r.left + 'px'; g.style.top = r.top + 'px';
  g.dataset.dx = e.clientX - r.left; g.dataset.dy = e.clientY - r.top;
  g.insertAdjacentHTML('beforeend', '<em></em>');
  document.body.append(g);
  DRAG.ghost = g; DRAG.on = true; DRAG.src.classList.add('lifted'); document.body.classList.add('dragging');
  DRAG.wrap = DRAG.src.closest('.grid-wrap');
}
function moveDrag(e) {
  const g = DRAG.ghost;
  g.style.left = (e.clientX - g.dataset.dx) + 'px'; g.style.top = (e.clientY - g.dataset.dy) + 'px';
  DRAG.copy = e.altKey;
  const under = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-cell],[data-openc]');
  if (DRAG.target && DRAG.target !== under) DRAG.target.classList.remove('drop', 'nodrop');
  DRAG.target = under || null;
  const info = dropInfo(under, DRAG.s);
  g.querySelector('em').textContent = info ? info.what : '';
  g.classList.toggle('has-hint', !!info);
  if (under && info) under.classList.add(info.ok ? 'drop' : 'nodrop'), under.classList.remove(info.ok ? 'nodrop' : 'drop');
  const w = DRAG.wrap?.getBoundingClientRect();
  if (w) { if (e.clientX > w.right - 48) DRAG.wrap.scrollLeft += 14; else if (e.clientX < w.left + 228) DRAG.wrap.scrollLeft -= 14; }
}
function endDrag(commit) {
  clearTimeout(DRAG.timer);
  const was = DRAG.on, s = DRAG.s, target = DRAG.target;
  DRAG.ghost?.remove(); DRAG.src?.classList.remove('lifted'); target?.classList.remove('drop', 'nodrop');
  document.body.classList.remove('dragging');
  Object.assign(DRAG, { s: null, src: null, ghost: null, on: false, target: null, timer: 0 });
  if (!was) return;
  suppressClick = true; setTimeout(() => suppressClick = false, 300);
  if (commit && s && target) applyDrop(s, dropInfo(target, s));
}
async function applyDrop(s, info) {
  if (!info) return;
  if (!info.ok) return toast(DRAG.copy ? 'La casella è già occupata' : 'La casella è già occupata: trascina prima l’altro turno');
  const v = venueById(s.venue_id);
  const svcOf = key => servicesOn(v, parse(info.day || s.day)).find(x => x.key === key) || (v.services || []).find(x => x.key === key) || {};
  /* orari: se cambia il servizio prende quelli del nuovo servizio, altrimenti restano */
  const times = (from, key) => from.service_key === key ? { start_time: from.start_time, end_time: from.end_time } : { start_time: svcOf(key).start || null, end_time: svcOf(key).end || null };
  const fields = x => ({ staff_id: x.staff_id, status: x.status, job_role: x.job_role, day: x.day, service_key: x.service_key, start_time: x.start_time, end_time: x.end_time });
  const to = info.open
    ? { staff_id: null, status: 'open', job_role: s.job_role || staffById(s.staff_id)?.job_role || 'cameriere', day: info.day, service_key: info.key, ...times(s, info.key) }
    : { staff_id: info.p, status: 'assigned', job_role: staffById(info.p)?.job_role || s.job_role, day: info.day, service_key: info.key, ...times(s, info.key) };
  const before = [], ops = [];
  if (DRAG.copy) {
    const row = { venue_id: s.venue_id, note: s.note, ...to };
    const tmp = { ...row, id: 'tmp-' + Date.now() };
    S.shifts.push(tmp); render();
    const { data, error } = await sb.from('shifts').insert(row).select().single();
    if (error) { toast(errMsg(error)); return scheduleReload(); }
    Object.assign(tmp, data);
    return afterDrop(to.staff_id, data?.id, 'Copiato', () => write(sb.from('shifts').delete().eq('id', data.id), 'Annullato'));
  }
  before.push([s.id, fields(s)]); ops.push([s, to]);
  if (info.other) {
    const o = info.other;
    before.push([o.id, fields(o)]);
    ops.push([o, { staff_id: s.staff_id, status: 'assigned', job_role: staffById(s.staff_id)?.job_role || o.job_role, day: s.day, service_key: s.service_key, ...times(o, s.service_key) }]);
  }
  ops.forEach(([x, f]) => Object.assign(x, f)); render();
  for (const [x, f] of ops) {
    const { error } = await sb.from('shifts').update(f).eq('id', x.id);
    if (error) { toast(errMsg(error)); return scheduleReload(); }
  }
  const undo = async () => {
    for (const [id, f] of before) { const x = shiftById(id); if (x) Object.assign(x, f); }
    render();
    for (const [id, f] of before) { const { error } = await sb.from('shifts').update(f).eq('id', id); if (error) { toast(errMsg(error)); break; } }
    toast('Annullato'); scheduleReload();
  };
  afterDrop(to.staff_id, s.id, info.open ? 'Ora è un turno aperto' : info.other ? 'Turni scambiati' : 'Spostato', undo);
}
async function afterDrop(who, id, msg, undo) {
  let warn = '';
  if (who && id) {
    const [{ data: c }, { data: w }] = await Promise.all([
      sb.rpc('can_work', { p_staff: who, p_shift: id, p_ignore: [id] }),
      sb.rpc('rest_warning', { p_staff: who, p_shift: id, p_ignore: [] })]);
    warn = [c, w].filter(Boolean).join(' · ');
  }
  toast(warn ? msg + '. Attenzione: ' + warn.toLowerCase() : msg, { label: 'Annulla', fn: undo });
  scheduleReload();
}
document.addEventListener('pointerdown', e => {
  if (!S.admin || e.button !== 0 || DRAG.s) return;
  const b = e.target.closest('.blk[data-drag]'); if (!b) return;
  const s = shiftById(b.dataset.drag); if (!s) return;
  Object.assign(DRAG, { s, src: b, x0: e.clientX, y0: e.clientY, copy: e.altKey, touch: e.pointerType !== 'mouse' });
  /* al tocco serve una pressione prolungata, così la griglia resta scorrevole */
  if (DRAG.touch) DRAG.timer = setTimeout(() => { if (DRAG.s) { startDrag(e); navigator.vibrate?.(10); } }, 350);
});
document.addEventListener('pointermove', e => {
  if (!DRAG.s) return;
  if (!DRAG.on) {
    const far = Math.hypot(e.clientX - DRAG.x0, e.clientY - DRAG.y0) > 5;
    if (!far) return;
    if (DRAG.touch) { clearTimeout(DRAG.timer); DRAG.s = DRAG.src = null; return; }
    startDrag(e);
  }
  e.preventDefault(); moveDrag(e);
});
document.addEventListener('touchmove', e => { if (DRAG.on) e.preventDefault(); }, { passive: false });
document.addEventListener('pointerup', () => endDrag(true));
document.addEventListener('pointercancel', () => endDrag(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && DRAG.on) { e.stopImmediatePropagation(); endDrag(false); } }, true);
document.addEventListener('click', e => { if (suppressClick) { e.stopImmediatePropagation(); e.preventDefault(); suppressClick = false; } }, true);

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act],[data-role],[data-feed-hide],[data-join-decide],[data-join-pick],[data-tab],[data-venue],[data-mode],[data-nav],[data-mine],[data-openall],[data-mgmt],[data-del-day],[data-shift],[data-cell],[data-extra],[data-openc],[data-add-day],[data-day],[data-week],[data-claim],[data-swap],[data-swapwith],[data-cover],[data-give],[data-permit],[data-actual],[data-ics],[data-edit],[data-new],[data-mkopen],[data-del-shift],[data-peer],[data-withdraw],[data-decide],[data-publish],[data-unpublish],[data-del-rule],[data-del-exc],[data-staff],[data-invite],[data-preset],[data-abs-del]');
  if (!el) return;
  const d = el.dataset;
  if (d.preset !== undefined) return applyPreset(el);
  if (d.act === 'backup-dl') {
    if (previewBlock()) return;
    const { data, error } = await sb.rpc('backup_export'); if (error) return toast(errMsg(error));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = 'balance-turni-copia-' + iso(new Date()) + '.json'; document.body.appendChild(a); a.click(); a.remove();
    return toast('Copia scaricata');
  }
  if (d.act === 'abs-new') return sheetAbsence();
  if (d.absDel) { if (previewBlock()) return; if (!confirm('Togliere questa assenza?')) return; return write(sb.from('availability_exceptions').delete().eq('id', d.absDel), 'Assenza tolta'); }
  if (d.act === 'pay-export') { if (previewBlock()) return; return payExport($('#pay-m').value, el); }
  if (d.act === 'close-sheet') { if (e.target === el || el.tagName === 'BUTTON') closeSheet(); return; }
  if (d.act === 'kitchen') { S.showKitchen = el.checked; lsSet('kitchen', S.showKitchen); return render(); }
  if (d.act === 'pw-ok') { S.pwSaved = false; return render(); }
  if (d.act === 'logout') { await sb.auth.signOut(); location.reload(); return; }
  if (d.act === 'auth-reset') { S.authMode = 'reset'; return render(); }
  if (d.act === 'auth-login') { S.authMode = 'login'; return render(); }
  if (d.act === 'notifs') return sheetNotifs();
  if (d.feedHide) {
    if (!confirm('Togliere questa riga dalla bacheca? I turni non cambiano: sparisce solo l\'avviso.')) return;
    const ids = d.feedHide.split(',').map(Number).filter(Boolean);
    const r = await rpc('feed_hide', { p_ids: ids }, 'Tolta dalla bacheca'); if (!r.error) { S.feed = S.feed.filter(x => !ids.includes(+x.id)); render(); } return;
  }
  if (d.joinPick) { const p = (S.joinList || []).find(x => x.id === d.joinPick); if (p) { $('#jn-name').value = p.name; joinSuggest(); } return; }
  if (d.act === 'join-refresh') { S.myJoin = undefined; await refreshRange(); return render(); }
  if (d.act === 'join-copy') { try { await navigator.clipboard.writeText(S.joinLink); toast('Link copiato'); } catch { prompt('Copia il link', S.joinLink); } return; }
  if (d.act === 'join-rotate') { if (!confirm('Cambiare il link? Quello vecchio smette di funzionare.')) return; const { data, error } = await sb.rpc('join_link_rotate'); if (error) return toast(errMsg(error)); S.joinLink = joinUrl(data); toast('Nuovo link pronto'); return render(); }
  if (d.joinDecide) { const [id, ok] = d.joinDecide.split('|'); if (ok !== '1' && !confirm('Rifiutare questa richiesta di accesso?')) return; const r = await rpc('decide_join', { p_request: id, p_approve: ok === '1' }, ok === '1' ? 'Accesso approvato' : 'Richiesta rifiutata'); return; }
  if (d.act === 'push-on') return pushEnable();
  if (d.act === 'push-off') return pushDisable();
  if (d.act === 'push-later') { lsSet('pushAsk', true); return render(); }
  if (d.act === 'install-ok') { lsSet('installHint', true); return render(); }
  if (d.act === 'preview') { S.preview = !S.preview; lsSet('preview', S.preview); S.admin = S.realAdmin && !S.preview; if (!S.admin && S.tab === 'gestione') S.tab = 'home'; window.scrollTo(0, 0); return render(); }
  if (d.act === 'leave') return sheetLeave();
  if (d.act === 'actual-clear') return rpc('set_my_actual_time', { p_shift: d.id, p_start: null, p_end: null }, 'Torna a valere l\'orario previsto');
  if (d.act === 'add-rule') return sheetRule();
  if (d.act === 'add-exc') return sheetExc();
  if (d.act === 'ics-month') { const l = myShifts(iso(today())); if (!l.length) return toast('Nessun turno da aggiungere'); return downloadIcs(l, 'turni.ics'); }
  if (d.act === 'staff-new') return sheetStaff(null);
  if (d.act === 'role-new') return sheetRole(null);
  if (d.act === 'role-edit') { const k = $('#role-pick')?.value; return sheetRole((S.roles || []).find(r => r.key === k)); }
  if (d.act === 'toggle-off') { S.showOff = !S.showOff; return render(); }
  if (d.act === 'new-open' && S.venue !== ALL) return sheetEditor({ venue_id: S.venue, day: iso(S.week), open: true });
  if (d.tab) { S.tab = d.tab; lsSet('tab', S.tab); window.scrollTo(0, 0); return render(); }
  if (d.venue) { if (d.venue !== S.venue) venueSplash(d.venue); S.venue = d.venue; lsSet('venue', S.venue); return render(); }
  if (d.mode) { S.mode = d.mode; lsSet('mode', S.mode); if (S.mode === 'month') S.month = monthStart(S.week); await refreshRange(); return render(); }
  if (d.nav) {
    const n = +d.nav;
    if (S.mode === 'week' && S.tab !== 'aperti') S.week = n === 0 ? weekStartOf(today()) : addDays(S.week, 7 * n);
    else S.month = n === 0 ? monthStart(today()) : new Date(S.month.getFullYear(), S.month.getMonth() + n, 1);
    await refreshRange(); return render();
  }
  if (d.mine) { S.mine = d.mine === '1'; lsSet('mine', S.mine); return render(); }
  if (d.openall) { S.openAll = d.openall === '1'; return render(); }
  if (d.mgmt) { S.mgmt = d.mgmt; return render(); }
  if (d.delDay) { const [vid, kind, day, key] = d.delDay.split('|'); return saveDay(vid, kind, day, key, false); }
  if (d.week) { S.week = weekStartOf(parse(d.week)); S.mode = 'week'; lsSet('mode', 'week'); await refreshRange(); return render(); }
  if (d.shift) { const s = shiftById(d.shift); if (s) sheetShift(s); return; }
  if (d.cell) { const [sid, day, key] = d.cell.split('|'); const list = S.shifts.filter(s => s.staff_id === sid && s.day === day && s.service_key === key && s.venue_id === S.venue); return list.length === 1 ? sheetEditor({ id: list[0].id }) : sheetEditor({ staff_id: sid, day, venue_id: S.venue, service_key: key }); }
  if (d.extra) { const [day, key] = d.extra.split('|'); const ros = new Set(roster(S.venue).map(p => p.id)); const list = S.shifts.filter(s => s.venue_id === S.venue && s.day === day && s.service_key === key && s.status === 'assigned' && !ros.has(s.staff_id)); return sheetCellList(list, 'Extra · ' + dayLabel(parse(day)), { day, venue_id: S.venue, service_key: key }); }
  if (d.openc) { const [day, key] = d.openc.split('|'); const list = S.shifts.filter(s => s.venue_id === S.venue && s.day === day && s.service_key === key && s.status === 'open'); return sheetCellList(list, 'Turni aperti · ' + dayLabel(parse(day)), { day, venue_id: S.venue, service_key: key, open: true }); }
  if (d.addDay) return sheetEditor({ venue_id: S.venue, day: d.addDay });
  if (d.edit) return sheetEditor({ id: d.edit });
  if (d.new) return sheetEditor(JSON.parse(d.new));
  if (d.claim) { const s = shiftById(d.claim); if (s && !confirm('Chiedi il turno di ' + longDay(parse(s.day)) + ' · ' + (venueById(s.venue_id)?.short_name || '') + ' ' + range(s) + '?')) return; return rpc('request_shift', { p_shift: d.claim, p_message: null }, 'Richiesta inviata: la conferma arriva da un amministratore'); }
  if (d.swap) return sheetSwap(shiftById(d.swap));
  if (d.swapwith) return sheetSwap(null, shiftById(d.swapwith));
  if (d.cover) return sheetCover(shiftById(d.cover));
  if (d.give) { if (!confirm('Cedi questo turno? Dopo la conferma diventa un turno aperto.')) return; return rpc('request_give', { p_my_shift: d.give }, 'Richiesta inviata'); }
  if (d.permit) return sheetPermit(shiftById(d.permit));
  if (d.actual) { const s = shiftById(d.actual); return canSetActual(s) ? sheetActual(s) : toast('Questo orario lo può correggere solo un amministratore'); }
  if (d.ics) { const s = shiftById(d.ics); return downloadIcs([s], 'turno-' + s.day + '.ics'); }
  if (d.mkopen) { const s = shiftById(d.mkopen); return write(sb.from('shifts').update({ staff_id: null, status: 'open', job_role: s.job_role || staffById(s.staff_id)?.job_role }).eq('id', s.id), 'Ora è un turno aperto'); }
  if (d.delShift) { if (!confirm('Eliminare questo turno?')) return; return write(sb.from('shifts').delete().eq('id', d.delShift), 'Turno eliminato'); }
  if (d.peer) { const [id, ok] = d.peer.split('|'); return rpc('peer_respond', { p_request: id, p_accept: ok === '1' }, ok === '1' ? 'Accettato: manca la conferma finale' : 'Rifiutato'); }
  if (d.withdraw) return rpc('withdraw_request', { p_request: d.withdraw }, 'Richiesta ritirata');
  if (d.decide) {
    const [id, ok] = d.decide.split('|');
    const r = await rpc('decide_request', { p_request: id, p_approve: ok === '1' }, ok === '1' ? 'Confermata' : 'Rifiutata');
    if (r.data > 0) toast(r.data + (r.data > 1 ? ' turni' : ' turno') + ' nel periodo di ferie: da riassegnare');
    return;
  }
  if (d.publish) { if (!confirm('Rendere definitivi i turni di ' + MESI[parse(d.publish).getMonth()] + '? Chi ha turni riceve un avviso.')) return; return rpc('publish_month', { p_month: d.publish }, 'Mese definitivo'); }
  if (d.unpublish) return rpc('unpublish_month', { p_month: d.unpublish }, 'Mese riportato in bozza');
  if (d.delRule) return write(sb.from('availability_rules').delete().eq('id', d.delRule), 'Tolta');
  if (d.delExc) return write(sb.from('availability_exceptions').delete().eq('id', d.delExc), 'Tolta');
  if (d.staff) return sheetStaff(staffById(d.staff));
  if (d.role) return sheetRole((S.roles || []).find(r => r.key === d.role));
  if (d.invite) {
    el.disabled = true;
    const { data, error } = await sb.functions.invoke('invita', { body: { staff_id: d.invite, redirect_to: location.origin + location.pathname } });
    let msg = error ? null : data?.error;
    if (error) { try { msg = (await error.context.json()).error; } catch { msg = errMsg(error); } }
    el.disabled = false;
    if (msg) return toast(msg);
    toast('Invito inviato'); closeSheet(); scheduleReload(); return;
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('#sheet').innerHTML) return closeSheet();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.g-c[role="button"]')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('input', e => { if (e.target.id === 'jn-name') joinSuggest(); });
document.addEventListener('change', async e => {
  if (e.target.id === 'ex-k') { const f = $('#ex-n-f'); if (f) f.hidden = e.target.value !== 'malattia'; return; }
  if (e.target.id === 'ab-k') { const pm = e.target.value === 'permesso'; $('#ab-h').hidden = !pm; $('#ab-b-f').hidden = pm; return; }
  if (e.target.id === 'st-c') { const d = document.getElementById('st-cdot'); if (d) d.style.background = e.target.value; return; }
  if (e.target.name === 'venue' && e.target.closest('#st-v')) { e.target.closest('#st-v').querySelector('summary').textContent = venueSummary([...document.querySelectorAll('#st-v input:checked')].map(x => x.value)); return; }
  if (e.target.matches('[data-venue-sel]')) { venueSplash(e.target.value); S.venue = e.target.value; lsSet('venue', S.venue); return render(); }
  if (e.target.matches('[data-mgmt-sel]')) { S.mgmt = e.target.value; return render(); }
  if (e.target.matches('[data-mode-sel]')) { S.mode = e.target.value; lsSet('mode', S.mode); if (S.mode === 'month') S.month = monthStart(S.week); await refreshRange(); return render(); }
  if (e.target.matches('[data-mine-sel]')) { S.mine = e.target.value === '1'; lsSet('mine', S.mine); return render(); }
  if (e.target.matches('[data-openall-sel]')) { S.openAll = e.target.value === '1'; return render(); }
  if (e.target.matches('[data-person]')) { S.person = e.target.value; lsSet('person', S.person); return render(); }
  if (e.target.id === 'dy-v' || e.target.id === 'dy-k') { S.dayForm = { venue: $('#dy-v').value, kind: $('#dy-k').value }; return render(); }
  if (e.target.id === 'ed-who') $('#ed-role-f').hidden = !!e.target.value;
  if (e.target.id === 'ed-day' && e.target.value) {
    const v = venueById($('#f-shift')?.dataset.venue), svcs = v ? servicesOn(v, parse(e.target.value)) : [];
    if (!svcs.length) return toast('In quel giorno il locale non ha servizi');
    const cur = $('#ed-svc').value, keep = svcs.some(x => x.key === cur) ? cur : svcs[0].key;
    $('#ed-svc').innerHTML = svcs.map(x => `<option value="${x.key}" ${x.key === keep ? 'selected' : ''}>${esc(x.label)}</option>`).join('');
    $('#ed-presets').innerHTML = svcs.map(x => `<button type="button" data-preset="${x.key}|${t5(x.start)}|${t5(x.end)}" aria-pressed="false">${esc(x.label)}<span>${t5(x.start)}–${t5(x.end)}</span></button>`).join('');
    return;
  }
  if (e.target.id === 'ed-svc') { const b = $(`[data-preset^="${e.target.value}|"]`); if (b) applyPreset(b); }
});

document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  if (f.dataset.busy) return;   /* doppio tocco: una sola richiesta */
  f.dataset.busy = '1';
  const btns = [...f.querySelectorAll('button:not([type=button])')].filter(b => !b.disabled); btns.forEach(b => b.disabled = true);
  try { await onSubmit(e, f); } finally { delete f.dataset.busy; btns.forEach(b => b.disabled = false); }
});
async function onSubmit(e, f) {
  const val = id => (f.querySelector('#' + id)?.value || '').trim();
  if (f.id === 'f-login') {
    S.authEmail = val('email').toLowerCase();
    const { error } = await sb.auth.signInWithPassword({ email: S.authEmail, password: f.querySelector('#pw').value });
    if (error) return toast('Email o password non corrette');
    return;
  }
  if (f.id === 'f-join') {
    const staff = val('jn-who'), email = val('jn-mail').toLowerCase(), a = f.querySelector('#jn-p1').value, b = f.querySelector('#jn-p2').value;
    if (!staff) return toast('Scrivi il tuo nome e tocca quello giusto tra i suggerimenti');
    const gender = val('jn-g'); if (!gender) return toast('Scegli come vuoi essere indicato/a');
    if (a.length < 8) return toast('Almeno 8 caratteri');
    if (a !== b) return toast('Le due password non coincidono');
    const { error } = await sb.auth.signUp({ email, password: a, options: { emailRedirectTo: location.origin + location.pathname, data: { join_code: JOIN_CODE, staff_id: staff, gender } } });
    if (error) return toast(errMsg(error));
    S.authEmail = email; S.joinDone = true; return render();
  }
  if (f.id === 'f-reset') {
    S.authEmail = val('email').toLowerCase();
    await sb.auth.resetPasswordForEmail(S.authEmail, { redirectTo: location.origin + location.pathname });
    toast('Se l\'email è registrata, arriva un link per la nuova password');
    S.authMode = 'login'; return render();
  }
  if (f.id === 'f-newpass') {
    const a = f.querySelector('#np1').value, b = f.querySelector('#np2').value;
    if (a.length < 8) return toast('Almeno 8 caratteri');
    if (a !== b) return toast('Le due password non coincidono');
    const { error } = await sb.auth.updateUser({ password: a });
    if (error) return toast(errMsg(error));
    S.needPassword = false; history.replaceState(null, '', location.pathname);
    S.pwSaved = true; return render();
  }
  if (f.id === 'f-swap') {
    const mine = f.querySelector('input[name=mine]:checked')?.value, theirs = f.querySelector('input[name=theirs]:checked')?.value;
    if (!mine || !theirs) return;
    return rpc('request_swap', { p_my_shift: mine, p_their_shift: theirs, p_message: val('sw-msg') || null }, 'Richiesta inviata al collega');
  }
  if (f.id === 'f-cover') {
    const peer = f.querySelector('input[name=peer]:checked')?.value; if (!peer) return;
    return rpc('request_cover', { p_my_shift: f.dataset.shift, p_peer: peer, p_message: val('cv-msg') || null }, 'Richiesta inviata al collega');
  }
  if (f.id === 'f-actual') {
    if (!val('ac-a') || !val('ac-b')) return toast('Servono entrata e uscita');
    return rpc('set_my_actual_time', { p_shift: f.dataset.shift, p_start: val('ac-a'), p_end: val('ac-b') }, 'Orario salvato');
  }
  if (f.id === 'f-permit') return rpc('request_permit', { p_my_shift: f.dataset.shift, p_start: val('pm-a'), p_end: val('pm-b') }, 'Richiesta inviata');
  if (f.id === 'f-leave') {
    if (val('lv-b') < val('lv-a')) return toast('La data di fine è prima di quella di inizio');
    return rpc('request_leave', { p_from: val('lv-a'), p_to: val('lv-b') }, 'Richiesta di ferie inviata');
  }
  if (f.id === 'f-rule') {
    let end = val('ru-b'); if (val('ru-a') === '00:00' && end === '00:00') end = '23:59';
    return write(sb.from('availability_rules').insert({ staff_id: S.me.id, weekday: +val('ru-d'), start_time: val('ru-a'), end_time: end, valid_from: val('ru-f') || null, valid_to: val('ru-t') || null }), 'Salvata');
  }
  if (f.id === 'f-exc') {
    if (val('ex-b') < val('ex-a')) return toast('La data di fine è prima di quella di inizio');
    const mot = val('ex-k') || null;
    if (!mot && val('ex-a') < iso(today())) return toast('Non disponibile vale da oggi in poi');
    return write(sb.from('availability_exceptions').insert({ staff_id: S.me.id, date_from: val('ex-a'), date_to: val('ex-b'), kind: 'unavailable', motivo: mot, note: mot ? (val('ex-n') || null) : null }), mot ? 'Malattia segnalata' : 'Assenza segnata');
  }
  if (f.id === 'f-abs') {
    const mot = val('ab-k'), a = val('ab-a'), b = mot === 'permesso' ? a : val('ab-b');
    if (b < a) return toast('La data di fine è prima di quella di inizio');
    const row = { staff_id: val('ab-p'), date_from: a, date_to: b, kind: 'unavailable', motivo: mot, note: val('ab-n') || null };
    if (mot === 'permesso') { row.start_time = val('ab-ha'); row.end_time = val('ab-hb'); if (!row.start_time || !row.end_time) return toast('Indica dalle e alle'); }
    return write(sb.from('availability_exceptions').insert(row), 'Assenza registrata');
  }
  if (f.id === 'f-shift') {
    const who = val('ed-who') || null;
    const row = { venue_id: f.dataset.venue, day: val('ed-day'), service_key: val('ed-svc'), start_time: val('ed-a') || null, end_time: val('ed-b') || null,
      staff_id: who, status: who ? 'assigned' : 'open', job_role: who ? (staffById(who)?.job_role || null) : val('ed-role'), note: val('ed-note') || null };
    if (!row.day || !row.service_key) return toast('Scegli giorno e servizio');
    if (f.querySelector('#ed-xa')) {
      const xa = val('ed-xa'), xb = val('ed-xb');
      if (!!xa !== !!xb) return toast('Per l\'orario effettivo servono entrata e uscita');
      const same = xa && t5(xa) === t5(row.start_time) && t5(xb) === t5(row.end_time);
      row.actual_start = xa && !same && who ? xa : null; row.actual_end = xb && !same && who ? xb : null;
    }
    const id = f.dataset.id;
    const { data, error } = id ? await sb.from('shifts').update(row).eq('id', id).select().single() : await sb.from('shifts').insert(row).select().single();
    if (error) return toast(errMsg(error));
    if (who) {
      const { data: w } = await sb.rpc('rest_warning', { p_staff: who, p_shift: data.id, p_ignore: [] });
      const { data: c } = await sb.rpc('can_work', { p_staff: who, p_shift: data.id, p_ignore: [data.id] });
      const msg = [c, w].filter(Boolean).join(' · ');
      toast(msg ? 'Salvato. Attenzione: ' + msg.toLowerCase() : 'Salvato');
    } else toast('Salvato');
    closeSheet(); scheduleReload(); return;
  }
  if (f.id === 'f-day') {
    const vid = val('dy-v'), kind = val('dy-k'), a = val('dy-a'), b = val('dy-b') || a, key = val('dy-s');
    if (!vid || !a) return toast('Scegli locale e giorno');
    if (b < a) return toast('La data di fine è prima di quella di inizio');
    if (kind === 'extra' && !key) return toast('Scegli il servizio');
    const days = []; for (let d = parse(a); iso(d) <= b; d = addDays(d, 1)) days.push(iso(d));
    if (days.length > 62) return toast('Al massimo due mesi alla volta');
    S.dayForm = { venue: vid, kind };
    return saveDay(vid, kind, days, key, true);
  }
  if (f.id === 'f-role') {
    const label = val('ro-l'); if (!label) return toast('Serve un nome');
    const row = { label, label_f: val('ro-f') || null, area: val('ro-a') };
    const old = (S.roles || []).find(r => r.key === f.dataset.key);
    if (!old || old.label !== label) row.plural = pluralIt(label);
    if (!old) row.sort = Math.max(0, ...(S.roles || []).map(r => r.sort || 0)) + 10;
    if (f.dataset.key) { row.active = val('ro-act') === '1'; return write(sb.from('job_roles').update(row).eq('key', f.dataset.key), 'Salvata'); }
    const key = norm(label).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    if (!key) return toast('Nome non valido');
    if ((S.roles || []).some(r => r.key === key)) return toast('Esiste già');
    return write(sb.from('job_roles').insert({ key, ...row }), 'Mansione aggiunta');
  }
  if (f.id === 'f-staff') {
    const row = { name: val('st-n'), email: val('st-e').toLowerCase() || null, phone: val('st-p').replace(/\s+/g, '') || null,
      job_role: val('st-r'), gender: val('st-g') || null, weekly_hours: val('st-h') === '' ? null : +val('st-h'),
      venues: [...f.querySelectorAll('input[name=venue]:checked')].map(x => x.value),
      app_role: val('st-adm'), active: val('st-act') === '1', active_to: val('st-to') || null };
    const col = val('st-c'); if (col) row.color = col;
    if (!row.name) return toast('Serve un nome');
    if (f.dataset.id === S.me.id && row.app_role !== 'admin' && !confirm('Stai togliendo a te stessa i permessi di amministratore. Continuare?')) return;
    return write(f.dataset.id ? sb.from('staff').update(row).eq('id', f.dataset.id) : sb.from('staff').insert(row), 'Salvato');
  }
}

async function refreshRange() { try { await loadAll(); } catch (e) { toast(errMsg(e)); } }

/* ---------------- avvio ---------------- */
async function start() {
  intro();
  if (!CFG.supabaseUrl || CFG.supabaseUrl.includes('PROGETTO')) { $('#app').innerHTML = '<div class="auth"><h1>Configurazione mancante</h1><p>Manca l\'indirizzo del database in config.js.</p></div>'; return; }
  const { data } = await sb.auth.getSession();
  S.session = data.session;
  sb.auth.onAuthStateChange(async (_ev, session) => {
    if (_ev === 'PASSWORD_RECOVERY') S.needPassword = true;
    const changed = (session?.user?.id || null) !== (S.session?.user?.id || null);
    S.session = session;
    if (changed && session) { S.ready = false; render(); await boot(); }
    else if (!session) { S.ready = false; render(); }
  });
  if (S.session) await boot(); else render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
let booted = false;
async function boot() {
  try { await loadAll(); S.ready = true; render(); if (!booted) { subscribe(); booted = true; pushSync(); } }
  catch (e) { $('#app').innerHTML = `<div class="auth"><h1>Qualcosa non va</h1><p>${esc(errMsg(e))}</p><button class="btn" onclick="location.reload()">Riprova</button></div>`; }
}
addEventListener('resize', () => { if (S.ready && S.tab === 'turni') { clearTimeout(window.__rz); window.__rz = setTimeout(render, 150); } });
start();
