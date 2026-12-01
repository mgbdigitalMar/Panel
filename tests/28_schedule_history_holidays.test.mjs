import fs from 'fs';
import path from 'path';
import {
  makeScheduleResolver, summarizeRange, expectedMinutes, workdayStatus, nationalHolidays, easterSunday, holidayMap,
  addHolidays, fetchScheduleHistory, madridInstant, onClockChange, emitClockChange, resolveSchedule, FALLBACK_SCHEDULE,
} from '../shared/services/timeTracking.js';
import { notificationWebPath } from '../shared/config/constants.js';

export async function runScheduleHistoryTests() {
  console.log('\n🔵 [SUITE 28: Horario vigente cada día, festivos, «Tu jornada» real y recordatorios]');
  let passed = 0;
  let failed = 0;
  const assert = (desc, condition) => {
    if (condition) { console.log(`  ✅ ${desc}`); passed++; } else { process.stdout.write(`  ❌ FAIL: ${desc}\n`); failed++; }
  };
  const { error: logError } = console;
  console.error = () => {};

  // 1. Cambiar un horario no reescribe el pasado
  const general = { id: 'g', name: 'General', isDefault: true, employeeId: null, toleranceMinutes: 10, days: { 1: { start: '08:00', end: '15:00', break: 0 } } };
  const tarde = { id: 't', name: 'Tarde', isDefault: false, employeeId: null, toleranceMinutes: 0, days: { 1: { start: '15:00', end: '21:00', break: 0 } } };
  const versions = [
    { scheduleId: 'g', validFrom: '2000-01-01', days: { 1: { start: '08:00', end: '17:00', break: 60 } }, toleranceMinutes: 10 },
    { scheduleId: 'g', validFrom: '2026-11-30', days: { 1: { start: '08:00', end: '15:00', break: 0 } }, toleranceMinutes: 10 },
    { scheduleId: 't', validFrom: '2026-12-01', days: tarde.days, toleranceMinutes: 0 },
  ];
  const assignments = [
    { employeeId: 'ana', scheduleId: 'g', validFrom: '2000-01-01' },
    { employeeId: 'ana', scheduleId: 't', validFrom: '2026-12-07' },
  ];
  const resolve = makeScheduleResolver({ schedules: [general, tarde], versions, assignments });
  const ana = { id: 'ana', workScheduleId: 't' };
  assert('Un lunes antiguo usa las horas que tenía entonces (8 h)', expectedMinutes(resolve(ana, '2026-11-23'), '2026-11-23') === 480);
  assert('Desde el cambio del horario, sus nuevas horas (7 h)', expectedMinutes(resolve(ana, '2026-11-30'), '2026-11-30') === 420);
  assert('Desde su nueva asignación, el otro horario (6 h de tarde)', expectedMinutes(resolve(ana, '2026-12-07'), '2026-12-07') === 360 && resolve(ana, '2026-12-07').id === 't');
  const noHistory = makeScheduleResolver({ schedules: [general, tarde] });
  assert('Sin historial (antes de la migración) se usa el horario de hoy', noHistory(ana, '2026-11-23').id === 't');
  const D = (d, h) => ({ id: `${d}${h}`, kind: h === '08:00' ? 'in' : 'out', at: madridInstant(d, h), voided: false });
  const month = summarizeRange([D('2026-11-23', '08:00'), D('2026-11-23', '16:00')], {
    from: '2026-11-23', to: '2026-11-23', scheduleFor: (k) => resolve(ana, k), now: new Date(madridInstant('2026-12-10', '12:00')),
  });
  assert('El mes calcula cada día con su horario vigente', month.days[0].expectedMinutes === 480 && month.days[0].diffMinutes === 0);
  const someoneElse = { id: 'x', name: 'Personal · X', employeeId: 'otro', isDefault: false, days: {} };
  assert('Nunca se usa el horario personalizado de otra persona como reserva', resolveSchedule([someoneElse, tarde], {}) === tarde && resolveSchedule([someoneElse], {}) === FALLBACK_SCHEDULE);

  // 2. Festivos
  assert('Domingo de Pascua (2026: 5 de abril; 2027: 28 de marzo)', easterSunday(2026) === '2026-04-05' && easterSunday(2027) === '2027-03-28');
  const nat = nationalHolidays(2026);
  assert('Fiestas nacionales no sustituibles, con Viernes Santo', nat.length === 9 && nat.some((h) => h.date === '2026-04-03' && h.name === 'Viernes Santo') && nat[0].date === '2026-01-01');
  const holidays = holidayMap([{ date: '2026-12-08', name: 'Inmaculada Concepción' }]);
  const r = summarizeRange([], { from: '2026-12-07', to: '2026-12-08', schedule: FALLBACK_SCHEDULE, holidays, now: new Date(madridInstant('2026-12-10', '12:00')) });
  const fest = r.days.find((d) => d.dayKey === '2026-12-08');
  assert('Un festivo no espera horas ni sale como «Sin fichar»', fest.holiday === 'Inmaculada Concepción' && fest.expectedMinutes === 0 && !fest.missing && fest.diffMinutes === 0);
  assert('El día laborable de al lado sí', r.days[0].missing && r.days[0].expectedMinutes === 480);
  const calls = [];
  const fake = { from: () => ({ upsert: (rows, opts) => { calls.push({ rows, opts }); return { select: async () => ({ data: rows.map((_, i) => ({ id: i })), error: null }) }; } }) };
  const added = await addHolidays(fake, nat);
  assert('Añadir festivos no duplica fechas ya presentes', calls[0].opts.onConflict === 'date' && calls[0].opts.ignoreDuplicates === true && added.added === 9);
  const invalid = await addHolidays(fake, [{ date: '2026-13', name: '' }]);
  assert('Un festivo sin fecha o nombre no se envía', !!invalid.error);

  // 3. «Tu jornada» con los fichajes reales
  const monday = '2026-11-23';
  const at10 = new Date(madridInstant(monday, '10:00'));
  const off = workdayStatus([], FALLBACK_SCHEDULE, { now: at10 });
  assert('Sin fichar en un día laborable: lo dice y da su horario', off.state === 'off' && off.label === 'Sin fichar' && off.hint === 'Tu horario de hoy: 08:00–17:00' && off.progress === 0);
  const working = workdayStatus([{ id: 'a', kind: 'in', at: madridInstant(monday, '08:00'), voided: false }], FALLBACK_SCHEDULE, { now: at10 });
  assert('Trabajando: progreso real (2 h de 8 h = 25 %)', working.state === 'working' && Math.round(working.progress) === 25 && working.hint.includes('Entrada a las 08:00'));
  const holiday = workdayStatus([], FALLBACK_SCHEDULE, { now: at10, holiday: 'Fiesta local' });
  assert('Festivo: sin horas previstas ni «Sin fichar»', holiday.label === 'Festivo' && holiday.expectedMinutes === 0 && holiday.hint === 'Fiesta local');
  const sat = workdayStatus([], FALLBACK_SCHEDULE, { now: new Date(madridInstant('2026-11-28', '10:00')) });
  assert('Fin de semana según el horario: día libre', sat.label === 'Día libre' && sat.expectedMinutes === 0);
  let heard = 0;
  const stop = onClockChange(() => { heard += 1; });
  emitClockChange(); stop(); emitClockChange();
  assert('Fichar avisa a Inicio y al anillo del avatar (y se puede dejar de escuchar)', heard === 1);

  // 4. Historial desde la base de datos
  const q = (data, error = null) => { const o = { select: () => o, order: () => o, eq: () => o, then: (res) => res({ data, error }) }; return o; };
  const db = { from: (t) => (t === 'work_schedule_versions'
    ? q([{ schedule_id: 'g', valid_from: '2000-01-01', days: {}, tolerance_minutes: 5 }])
    : q([{ employee_id: 'ana', schedule_id: 'g', valid_from: '2000-01-01' }])) };
  const hist = await fetchScheduleHistory(db, { employeeId: 'ana' });
  assert('Se leen versiones y asignaciones', hist.versions[0].toleranceMinutes === 5 && hist.assignments[0].employeeId === 'ana');
  const before = await fetchScheduleHistory({ from: () => q(null, { code: 'PGRST205', message: 'missing' }) });
  assert('Antes de la migración no falla (se usa el horario de hoy)', before.missing === true && before.versions.length === 0);

  // 5. Avisos
  assert('Los recordatorios de fichaje llevan a Fichaje', notificationWebPath({ entity_type: 'clock_reminder' }) === '/fichaje');

  console.error = logError;

  // 6. Migración
  const root = process.cwd();
  const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
  const sql = read('supabase', 'migrations', '20261202120000_schedule_history_holidays.sql');
  assert('Historial de horas de cada horario y de horario de cada persona', sql.includes('create table if not exists public.work_schedule_versions') && sql.includes('create table if not exists public.work_schedule_assignments'));
  assert('El historial empieza con lo que hay hoy', sql.includes("select id, date '2000-01-01', days, tolerance_minutes, null from public.work_schedules"));
  assert('Los cambios se aplican desde hoy, automáticamente', sql.includes('work_schedules_history') && sql.includes('profiles_schedule_history') && sql.includes('hr_private.madrid_today()'));
  assert('Historial de solo lectura desde la API', sql.includes('revoke all on public.work_schedule_versions, public.work_schedule_assignments from anon, authenticated;'));
  assert('Volver al general archiva el personalizado, no lo borra', sql.includes('set archived_at = now()') && !/delete from public\.work_schedules/.test(sql));
  assert('Horas extra con el horario de ese día y los festivos', sql.includes('from hr_private.schedule_on(v_uid, p_day)') && sql.includes('from public.holidays where date = p_day'));
  assert('Festivos: lectura para todos, gestión de RR. HH., con historial', sql.includes('holidays_write on public.holidays for all') && sql.includes('holidays_hr_audit'));
  assert('Recordatorios: entrada y salida, uno de cada al día', sql.includes("':in'") && sql.includes("':out'") && sql.includes('v_start + 30') && sql.includes('v_end + 30'));
  assert('Recordatorios: no en festivos ni asuntos propios', sql.includes('if exists (select 1 from public.holidays where date = v_today) then') && sql.includes("d.status::text = 'approved'"));
  assert('Recordatorios cada 10 minutos con pg_cron', sql.includes("cron.schedule('clock-reminders', '*/10 * * * *'"));

  // 7. Interfaz
  const layout = read('src', 'components', 'Layout.jsx');
  assert('Web: el anillo del avatar sigue la jornada real', layout.includes('progress={workday.progress}') && !layout.includes('workdayProgress('));
  const glass = read('src', 'pages', 'DashboardGlass.jsx');
  assert('Web: «Tu jornada» con el estado real y fichar desde Inicio', glass.includes("workday?.label") && glass.includes("'Fichar entrada'"));
  const app = read('mobile', 'src', 'screens', 'DashboardScreen.jsx');
  assert('App: sin caracteres rotos en Inicio', !app.includes('revisi?n') && !app.includes('8:00?') && !app.includes('{status} ?'));
  assert('App: «Tu jornada» y la semana con los fichajes reales', app.includes('useMyWorkday()') && app.includes('week={workday.week}') && !app.includes('workdayProgress('));
  assert('App: fichar la entrada desde Inicio', app.includes("clockEvent(supabase, 'in', { source: 'app' })"));
  const page = read('src', 'pages', 'FichajePage.jsx');
  assert('Web: cada día con su horario vigente y festivos', page.includes('makeScheduleResolver') && page.includes('scheduleFor={myScheduleFor}') && page.includes('<HolidaysPanel'));
  assert('Web: fichar avisa a Inicio', page.includes('emitClockChange();'));
  assert('Web: festivos gestionables (nacionales de una vez)', read('src', 'pages', 'fichaje', 'HolidaysPanel.jsx').includes('nationalHolidays(year)'));
  assert('App: festivos y horario vigente en Fichaje', read('mobile', 'src', 'screens', 'FichajeScreen.jsx').includes('makeScheduleResolver') && read('mobile', 'src', 'screens', 'FichajeScreen.jsx').includes("'Festivo'"));

  return { passed, failed };
}
