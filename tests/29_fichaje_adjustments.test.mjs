import fs from 'fs';
import path from 'path';
import {
  daySegments, pendingScheduleChanges, changeWorkSchedule, setPersonalSchedule, signTimeMonth, fetchMonthSignoffs,
  canSignMonth, madridInstant, madridMinutes,
} from '../shared/services/timeTracking.js';
import { NOTIFICATION_CATEGORIES, setAllNotificationPreferences } from '../shared/services/notifications.js';

export async function runFichajeAdjustmentsTests() {
  console.log('\n🔵 [SUITE 29: Ajustes del fichaje (web y app)]');
  let passed = 0;
  let failed = 0;
  const assert = (desc, condition) => {
    if (condition) { console.log(`  ✅ ${desc}`); passed++; } else { process.stdout.write(`  ❌ FAIL: ${desc}\n`); failed++; }
  };
  const { error: logError, warn } = console;
  console.error = () => {};
  console.warn = () => {};

  // 1. Línea de tiempo del equipo
  const D = '2026-11-23';
  const e = (kind, hhmm, extra = {}) => ({ id: `${kind}${hhmm}`, kind, at: madridInstant(D, hhmm), voided: false, ...extra });
  const segs = daySegments([
    e('in', '08:00'), e('break_start', '10:00'), e('break_end', '10:15'),
    e('stop_start', '12:00', { stopType: 'personal' }), e('stop_end', '13:00'), e('out', '17:00'),
  ], { now: new Date(madridInstant('2026-11-24', '09:00')), dayKey: D });
  assert('Tramos del día: trabajo, descanso, trabajo, parada, trabajo', segs.map((s) => s.kind).join(',') === 'work,break,work,stop,work');
  assert('Cada tramo con su hora de España', madridMinutes(segs[1].from) === 600 && madridMinutes(segs[1].to) === 615);
  const open = daySegments([e('in', '08:00')], { now: new Date(madridInstant(D, '09:30')), dayKey: D });
  assert('Hoy, el tramo abierto llega hasta ahora', open.length === 1 && open[0].open && madridMinutes(open[0].to) === 570);
  const pastOpen = daySegments([e('in', '08:00')], { now: new Date(madridInstant('2026-11-25', '09:30')), dayKey: D });
  assert('Un día pasado sin salida no inventa un tramo', pastOpen.length === 0);

  // 2. Cambios de horario programados
  const history = {
    versions: [{ scheduleId: 'g', validFrom: '2026-12-14', days: {} }, { scheduleId: 'g', validFrom: '2000-01-01', days: {} }],
    assignments: [{ employeeId: 'ana', scheduleId: 'p', validFrom: '2026-12-08' }, { employeeId: 'ana', scheduleId: 'g', validFrom: '2000-01-01' }],
  };
  const pending = pendingScheduleChanges(history, '2026-12-01');
  assert('Se listan solo los cambios futuros', pending.schedules.g.length === 1 && pending.people.ana.length === 1 && pending.people.ana[0].validFrom === '2026-12-08');
  const calls = [];
  const fake = (result = { data: 'x', error: null }) => ({ rpc: async (fn, args) => { calls.push([fn, args]); return result; } });
  await changeWorkSchedule(fake(), { id: 'g', days: { 1: { start: '09:00', end: '17:00', break: 60 } }, toleranceMinutes: 5, validFrom: '2026-12-14' });
  assert('Un horario compartido cambia desde el día elegido', calls[0][0] === 'change_work_schedule' && calls[0][1].p_valid_from === '2026-12-14' && calls[0][1].p_tolerance === 5);
  const bad = await changeWorkSchedule(fake(), { id: 'g', days: { 1: { start: '17:00', end: '09:00' } } });
  assert('Un horario no válido no se envía', !!bad.error);
  calls.length = 0;
  await setPersonalSchedule(fake(), 'ana', { 1: { start: '07:00', end: '15:00', break: 30 } }, 10, '2026-12-08');
  assert('El horario de una persona también se programa', calls[0][1].p_valid_from === '2026-12-08');
  calls.length = 0;
  await setPersonalSchedule(fake(), 'ana', { 1: { start: '07:00', end: '15:00', break: 30 } }, 10);
  assert('Sin fecha, desde hoy (no se envía)', !('p_valid_from' in calls[0][1]));

  // 3. Cierre mensual firmado
  assert('Solo se firma un mes terminado', canSignMonth('2026-11-01', '2026-12-01') && !canSignMonth('2026-12-01', '2026-12-15'));
  const shortSig = await signTimeMonth(fake(), { month: '2026-11-01', strokes: [[[10, 10], [12, 12]]], signerName: 'Ana Pérez' });
  assert('Una firma demasiado corta no se envía', !!shortSig.error);
  const strokes = [Array.from({ length: 12 }, (_, i) => [100 + i * 20, 200 + (i % 3) * 10])];
  calls.length = 0;
  const signed = await signTimeMonth(fake({ data: { id: 's', employee_id: 'ana', month: '2026-11-01', signed_at: 'x', signer_name: 'Ana Pérez', signature: strokes, summary: { worked_minutes: 9000 }, outdated_at: null }, error: null }),
    { month: '2026-11-01', strokes, signerName: ' Ana Pérez ' });
  assert('Firmar envía trazos y nombre; el resumen lo calcula el servidor', calls[0][0] === 'sign_time_month' && calls[0][1].p_strokes === strokes && calls[0][1].p_signer_name === 'Ana Pérez' && !('p_summary' in calls[0][1]));
  assert('La firma vuelve como trazos para dibujarla', signed.signoff.strokes === strokes && signed.signoff.outdated === false);
  const sel = [];
  const db = { from: () => { const q = { select: (c) => { sel.push(c); return q; }, order: () => q, eq: () => q, then: (r) => r({ data: [{ id: 's', employee_id: 'ana', month: '2026-11-01', outdated_at: '2026-12-02T10:00:00Z', summary: {} }], error: null }) }; return q; } };
  const list = await fetchMonthSignoffs(db, { employeeId: 'ana' });
  assert('La firma solo se descarga cuando se va a mostrar o imprimir', !sel[0].includes('signature') && list[0].outdated === true);

  // 4. Preferencia de recordatorios
  assert('Los recordatorios de fichaje se pueden silenciar aparte', NOTIFICATION_CATEGORIES.some((c) => c.id === 'clock'));
  const ups = [];
  const prefDb = { from: () => ({ upsert: async (rows) => { ups.push(rows.map((r) => r.category)); return ups.length === 1 ? { error: { code: '23514', message: 'check' } } : { error: null }; } }) };
  const all = await setAllNotificationPreferences(prefDb, 'ana', false);
  assert('Antes de la migración, «todas» se guarda sin la categoría nueva', !all.error && ups.length === 2 && !ups[1].includes('clock') && ups[1].includes('hours'));

  console.error = logError;
  console.warn = warn;

  // 5. Impresión segura (nombres y notas vienen de la base de datos)
  let written = '';
  const fakeWin = { document: { write: (h) => { written += h; }, close: () => {} } };
  globalThis.window = { open: () => fakeWin };
  const { printMonth } = await import('../src/pages/fichaje/monthPrint.js');
  const { summarizeRange } = await import('../shared/services/timeTracking.js');
  const evil = '<img src=x onerror=alert(1)>';
  const r = summarizeRange([e('in', '08:00', { note: evil }), e('out', '16:00')], { from: D, to: D, now: new Date(madridInstant('2026-12-10', '12:00')) });
  const okPrint = printMonth({ personName: evil, month: '2026-11-01', days: r.days, totals: r.totals, signoff: { signerName: evil, signedAt: '2026-12-01T10:00:00Z', strokes, outdated: false } });
  assert('Imprimir abre el documento con el registro y la firma', okPrint && written.includes('Registro de jornada') && written.includes('<svg'));
  assert('Nombres y textos de la base de datos se escapan (sin HTML ejecutable)', !written.includes('<img src=x') && written.includes('&lt;img src=x onerror=alert(1)&gt;'));
  globalThis.window = { open: () => null };
  assert('Con las ventanas emergentes bloqueadas lo dice (devuelve false)', printMonth({ personName: 'Ana', month: '2026-11-01', days: r.days, totals: r.totals }) === false);
  delete globalThis.window;

  // 6. Migración
  const root = process.cwd();
  const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
  const sql = read('supabase', 'migrations', '20261203120000_fichaje_adjustments.sql');
  assert('Ningún cambio de horario se aplica a días pasados', (sql.match(/Un cambio de horario no puede aplicarse a días pasados\./g) || []).length === 2);
  assert('Un cambio futuro espera en el historial; hoy se aplica ya', sql.includes('insert into public.work_schedule_versions (schedule_id, valid_from, days, tolerance_minutes)') && sql.includes('if v_from = hr_private.madrid_today() then'));
  assert('Los cambios programados se aplican solos (pg_cron cada hora)', sql.includes("cron.schedule('apply-due-schedules', '7 * * * *'") && sql.includes('hr_private.apply_due_schedules()'));
  assert('Se sustituye la versión de 3 argumentos (sin ambigüedad)', sql.includes('drop function if exists public.set_personal_schedule(uuid, jsonb, integer);'));
  assert('Firma: solo meses terminados, sin días incompletos', sql.includes('Solo se puede firmar un mes ya terminado.') && sql.includes('pide su corrección antes de firmar'));
  assert('Firma: misma validación de trazos que las normas internas', sql.includes('hr_private.check_signature_strokes(p_strokes)') && sql.includes('v_points < 10 or v_max_x - v_min_x < 60'));
  assert('Firma: resumen y huella calculados por el servidor', sql.includes("jsonb_build_object('worked_minutes', v_total, 'days_worked', v_days)") && sql.includes('md5(coalesce(string_agg('));
  assert('Firma: una corrección posterior la desactualiza', sql.includes('time_entries_outdate_signoff') && sql.includes('set outdated_at = now()'));
  assert('Firma: solo la persona y RR. HH. la ven; nadie la edita desde la API', sql.includes('revoke all on public.time_month_signoffs from anon, authenticated;') && sql.includes('using (employee_id = auth.uid() or public.is_admin())'));
  assert('Recordatorios con categoría propia', sql.includes("'requests', 'reservations', 'hours', 'documents', 'news', 'clock'") && (sql.match(/array\[r\.id\], 'clock'/g) || []).length === 2);
  assert('Migración transaccional y sin borrar tablas', sql.includes('begin;') && sql.includes('commit;') && !/\bdrop\s+table\b|\btruncate\b/i.test(sql));

  // 7. Web
  const team = read('src', 'pages', 'fichaje', 'TeamPanel.jsx');
  assert('Web: vista del equipo como línea de tiempo (recordada)', team.includes("value: 'timeline'") && team.includes('<DayTimeline') && team.includes("localStorage.setItem(VIEW_KEY, v)"));
  const month = read('src', 'pages', 'fichaje', 'MonthHistory.jsx');
  assert('Web: el mes como calendario, con palabras además del color', month.includes("view === 'calendar'") && month.includes('aria-label={`${words}'));
  assert('Web: firma del mes e impresión/PDF', month.includes('<MonthSignoff') && month.includes('printMonth('));
  const sched = read('src', 'pages', 'fichaje', 'SchedulesPanel.jsx');
  assert('Web: «Aplicar desde» en el editor y cambios programados a la vista', sched.includes('label="Aplicar desde"') && sched.includes('pendingText(') && sched.includes('changeWorkSchedule(supabase'));
  const layout = read('src', 'components', 'Layout.jsx');
  assert('Web: atajo F E para fichar la entrada (nunca la salida)', layout.includes("e.key.toLowerCase() === 'e'") && layout.includes("clockEvent(supabase, 'in', { source: 'web' })") && read('src', 'components', 'ShortcutsSheet.jsx').includes("keys: ['F', 'E']"));
  const page = read('src', 'pages', 'FichajePage.jsx');
  assert('Web: sin conexión se dice y se puede reintentar', page.includes("classifyError(res.error) === 'network'") && page.includes('onRetry={failed ?'));
  assert('Web: interruptor de recordatorios en Ajustes', read('src', 'pages', 'SettingsPage.jsx').includes("setNotificationPreference(supabase, user.id, 'clock', val)"));

  // 8. App
  const app = read('mobile', 'src', 'screens', 'FichajeScreen.jsx');
  assert('App: sin conexión se dice y se puede reintentar', app.includes("classifyError(res.error) === 'network'") && app.includes('onRetry={failed ?'));
  const adminApp = read('mobile', 'src', 'screens', 'admin', 'AdminFichajeScreen.jsx');
  assert('App: RR. HH. ve el equipo hoy, los horarios y los festivos', adminApp.includes("value: 'team'") && adminApp.includes("value: 'schedules'") && adminApp.includes("value: 'holidays'"));
  assert('App: RR. HH. cambia la entrada y salida de una persona (también programado)', adminApp.includes('setPersonalSchedule(supabase, person.id, chosen, tolerance, validFrom)') && adminApp.includes('label="Aplicar desde"'));
  assert('App: festivos (nacionales de una vez)', adminApp.includes('nationalHolidays(year)') && adminApp.includes('deleteHoliday(supabase'));
  assert('App: la pantalla está registrada y enlazada', read('mobile', 'src', 'navigation', 'RootNavigator.jsx').includes('name="AdminFichaje"') && read('mobile', 'src', 'screens', 'SettingsScreen.jsx').includes("navigate('AdminFichaje')"));
  assert('App: interruptor de recordatorios en Ajustes', read('mobile', 'src', 'screens', 'SettingsScreen.jsx').includes("setNotificationPreference(supabase, user.id, 'clock', enabled)"));

  // 9. Un solo nombre
  assert('«Tiempo a compensar» en preferencias, administración y la app', NOTIFICATION_CATEGORIES.find((c) => c.id === 'hours').label === 'Tiempo a compensar'
    && read('src', 'pages', 'AdminDesk.jsx').includes("label: 'Tiempo a compensar'") && read('mobile', 'src', 'screens', 'HorasScreen.jsx').includes('title="Tiempo a compensar"'));

  return { passed, failed };
}
