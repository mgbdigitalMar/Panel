// Fichaje against a TEST Supabase project (staging), with real accounts: the server sets the time,
// enforces the order, keeps every record, and nobody reads or changes anyone else's.
//
// Runs only with RUN_LIVE_DB_TESTS=1 and the same variables as suite 24 (STAGING_*). It never runs
// against production. WARNING: it leaves real clock events on STAGING_EMPLOYEE_A (they cannot be
// deleted, by design: the record must be kept): use test accounts only.
import { createClient } from '@supabase/supabase-js';
import { clockState, madridDayKey, addDays } from '../shared/services/timeTracking.js';

const ENV = [
  'STAGING_SUPABASE_URL', 'STAGING_SUPABASE_PUBLISHABLE_KEY',
  'STAGING_ADMIN_EMAIL', 'STAGING_ADMIN_PASSWORD',
  'STAGING_EMPLOYEE_A_EMAIL', 'STAGING_EMPLOYEE_A_PASSWORD',
  'STAGING_EMPLOYEE_B_EMAIL', 'STAGING_EMPLOYEE_B_PASSWORD',
];

export async function runLiveFichajeTests() {
  console.log('\n🔵 [SUITE 30: Fichaje real en staging]');
  let passed = 0;
  let failed = 0;
  const assert = (desc, condition) => {
    if (condition) { console.log(`  ✅ ${desc}`); passed++; } else { console.error(`  ❌ FAIL: ${desc}`); failed++; }
  };
  const missing = ENV.filter((k) => !process.env[k]);
  if (missing.length) { console.error(`  ❌ Faltan variables: ${missing.join(', ')}`); return { passed, failed: 1 }; }
  const url = process.env.STAGING_SUPABASE_URL;
  if (/exaggikhxozcfsifwxeq/.test(url)) { console.error('  ❌ STAGING_SUPABASE_URL apunta a producción: usa un proyecto de pruebas.'); return { passed, failed: 1 }; }
  const key = process.env.STAGING_SUPABASE_PUBLISHABLE_KEY;
  const signIn = async (prefix) => {
    const c = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await c.auth.signInWithPassword({ email: process.env[`STAGING_${prefix}_EMAIL`], password: process.env[`STAGING_${prefix}_PASSWORD`] });
    if (error) throw new Error(`No se pudo entrar como ${prefix}: ${error.message}`);
    return { c, id: data.user.id };
  };
  const admin = await signIn('ADMIN');
  const a = await signIn('EMPLOYEE_A');
  const b = await signIn('EMPLOYEE_B');
  const today = madridDayKey();
  const clock = (who, kind, extra = {}) => who.c.rpc('clock_event', { p_kind: kind, p_source: 'web', p_note: extra.note || null, ...(kind === 'stop_start' ? { p_stop_type: extra.stopType || null } : {}) });
  const todays = async (who) => {
    const { data } = await who.c.from('time_entries').select('*').eq('employee_id', who.id).gte('occurred_at', `${addDays(today, -1)}T00:00:00Z`);
    return (data || []).map((r) => ({ id: r.id, kind: r.kind, at: r.occurred_at, voided: !!r.voided_at, stopType: r.stop_type }));
  };

  // 0. Start from a closed day (an earlier run may have left it open)
  const st = clockState(await todays(a));
  if (st.state === 'working' || st.state === 'break' || st.state === 'stop') await clock(a, 'out');

  // 1. The server sets the time and checks the order
  const before = Date.now();
  const entry = await clock(a, 'in');
  assert('Fichar la entrada funciona', !entry.error && entry.data?.kind === 'in');
  assert('La hora la pone el servidor (± 2 min)', entry.data && Math.abs(new Date(entry.data.occurred_at).getTime() - before) < 120000);
  const twice = await clock(a, 'in');
  assert('Dos entradas seguidas se rechazan', !!twice.error && /Ya has fichado la entrada/.test(twice.error.message));
  const noReason = await clock(a, 'stop_start', { stopType: 'personal' });
  assert('Una parada sin motivo se rechaza', !!noReason.error);
  const stop = await clock(a, 'stop_start', { stopType: 'personal', note: 'Prueba automática de parada' });
  assert('Una parada personal con motivo se registra', !stop.error && stop.data?.stop_type === 'personal');
  const breakInStop = await clock(a, 'break_start');
  assert('En parada no se puede empezar un descanso', !!breakInStop.error);
  await new Promise((r) => setTimeout(r, 61000)); // more than a minute, so the stop leaves a record
  const back = await clock(a, 'stop_end');
  assert('Volver de una parada personal la anota en Tiempo a compensar', !back.error && back.data?.hour_compensation_id != null);
  const compId = back.data?.hour_compensation_id;
  const { data: comp } = await a.c.from('hour_compensations').select('type, status, reason').eq('id', compId).maybeSingle();
  assert('La anotación resta (debe) y lleva el motivo', comp?.type === 'debe' && /Prueba automática de parada/.test(comp?.reason || ''));
  const del = await a.c.from('hour_compensations').delete().eq('id', compId).select();
  assert('Esas horas no se pueden borrar desde Tiempo a compensar', !!del.error || (del.data || []).length === 0);
  await clock(a, 'out');

  // 2. Nobody edits, deletes or reads someone else's record
  const forge = await a.c.from('time_entries').insert({ employee_id: a.id, kind: 'in' });
  assert('No se pueden insertar fichajes a mano', !!forge.error);
  const edit = await a.c.from('time_entries').update({ occurred_at: '2020-01-01T08:00:00Z' }).eq('id', entry.data?.id).select();
  assert('No se puede cambiar la hora de un fichaje', !!edit.error || (edit.data || []).length === 0);
  const wipe = await a.c.from('time_entries').delete().eq('id', entry.data?.id).select();
  assert('No se puede borrar un fichaje', !!wipe.error || (wipe.data || []).length === 0);
  const peek = await a.c.from('time_entries').select('id').eq('employee_id', b.id);
  assert('A no ve los fichajes de B', !peek.error && peek.data.length === 0);
  const forOther = await a.c.rpc('request_time_correction', { p_kind: 'in', p_at: new Date().toISOString(), p_reason: 'Intento ajeno', p_target_entry: null, p_employee_id: b.id });
  assert('A no puede pedir correcciones en nombre de B', !!forOther.error);

  // 3. A correction voids, never deletes (and takes its hours away with it)
  const req = await a.c.rpc('request_time_correction', { p_kind: 'void', p_at: null, p_reason: 'Prueba: la parada sobra', p_target_entry: stop.data?.id, p_employee_id: null });
  assert('A pide anular su parada', !req.error && !!req.data);
  const selfReview = await a.c.rpc('review_time_correction', { p_id: req.data, p_approve: true, p_note: null });
  assert('A no puede aprobarse su propia corrección', !!selfReview.error);
  const review = await admin.c.rpc('review_time_correction', { p_id: req.data, p_approve: true, p_note: 'Prueba automática' });
  assert('RR. HH. la aprueba', !review.error);
  const { data: voided } = await a.c.from('time_entries').select('voided_at').eq('id', stop.data?.id).maybeSingle();
  assert('La parada queda anulada, no borrada', !!voided?.voided_at);
  const { data: gone } = await admin.c.from('hour_compensations').select('id').eq('id', compId);
  assert('Y su anotación en Tiempo a compensar desaparece', (gone || []).length === 0);

  // 4. Horas extra, horarios, festivos, firma y preferencias
  const future = await a.c.rpc('bank_overtime', { p_day: addDays(today, 3) });
  assert('No se pasan a la bolsa horas de un día futuro', !!future.error);
  const sched = await a.c.rpc('set_personal_schedule', { p_employee: a.id, p_days: { 1: { start: '06:00', end: '08:00', break: 0 } }, p_tolerance: 0, p_valid_from: null });
  assert('Un empleado no puede cambiarse el horario', !!sched.error);
  const past = await admin.c.rpc('change_work_schedule', { p_schedule: '00000000-0000-0000-0000-000000000000', p_days: { 1: { start: '08:00', end: '15:00', break: 0 } }, p_tolerance: 0, p_valid_from: addDays(today, -3) });
  assert('Ningún cambio de horario va a días pasados (ni para RR. HH.)', !!past.error);
  const ver = await a.c.from('work_schedule_versions').insert({ schedule_id: '00000000-0000-0000-0000-000000000000', valid_from: today, days: {}, tolerance_minutes: 0 });
  assert('El historial de horarios no se escribe a mano', !!ver.error);
  const hol = await a.c.from('holidays').insert({ date: '2099-12-31', name: 'Prueba' });
  assert('Un empleado no puede crear festivos', !!hol.error);
  const adminHol = await admin.c.from('holidays').insert({ date: '2099-12-31', name: 'Prueba automática', scope: 'empresa' }).select().single();
  assert('RR. HH. sí', !adminHol.error);
  if (adminHol.data?.id) await admin.c.from('holidays').delete().eq('id', adminHol.data.id);
  const strokes = [Array.from({ length: 12 }, (_, i) => [100 + i * 20, 200])];
  const signNow = await a.c.rpc('sign_time_month', { p_month: `${today.slice(0, 7)}-01`, p_strokes: strokes, p_signer_name: 'Prueba', p_source: 'web' });
  assert('No se firma el mes en curso', !!signNow.error);
  const peekSig = await a.c.from('time_month_signoffs').select('id').eq('employee_id', b.id);
  assert('A no ve las firmas de B', !peekSig.error && peekSig.data.length === 0);
  const pref = await a.c.from('notification_preferences').upsert({ user_id: a.id, category: 'clock', push_enabled: true, updated_at: new Date().toISOString() });
  assert('Cada uno puede silenciar sus recordatorios de fichaje', !pref.error);

  await Promise.all([admin.c.auth.signOut(), a.c.auth.signOut(), b.c.auth.signOut()]);
  return { passed, failed };
}
