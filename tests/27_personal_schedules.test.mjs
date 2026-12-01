import fs from 'fs';
import path from 'path';
import {
  scheduleSummary, setPersonalSchedule, clearPersonalSchedule, assignWorkSchedule, resolveSchedule, mapSchedule,
  expectedMinutes, FALLBACK_SCHEDULE,
} from '../shared/services/timeTracking.js';
import { toUserMessage } from '../shared/utils/errors.js';

export async function runPersonalSchedulesTests() {
  console.log('\n🔵 [SUITE 27: Horario personalizado de cada persona]');
  let passed = 0;
  let failed = 0;
  const assert = (desc, condition) => {
    if (condition) { console.log(`  ✅ ${desc}`); passed++; } else { process.stdout.write(`  ❌ FAIL: ${desc}\n`); failed++; }
  };
  const { error: logError } = console;
  console.error = () => {};

  function fake(results = {}, calls = []) {
    const q = {};
    for (const m of ['update', 'eq']) q[m] = (...a) => { calls.push([m, ...a]); return q; };
    q.then = (res) => res(results.update || { error: null });
    return {
      from: (t) => { calls.push(['from', t]); return q; },
      rpc: async (fn, args) => { calls.push(['rpc', fn, args]); return results[fn] || { data: 'sid', error: null }; },
    };
  }

  // 1. Resumen legible
  assert('Resumen del horario general', scheduleSummary(FALLBACK_SCHEDULE) === 'L–J 08:00–17:00 · V 08:00–14:30');
  assert('Días sueltos con horas distintas', scheduleSummary({ days: { 1: { start: '09:00', end: '15:00' }, 3: { start: '09:00', end: '15:00' } } }) === 'L 09:00–15:00 · X 09:00–15:00');
  assert('Sin días de trabajo', scheduleSummary({ days: {} }) === 'Sin días de trabajo');

  // 2. Cambiar la entrada y la salida de una persona
  const days = { 1: { start: '07:30', end: '15:30', break: 30 }, 5: { start: '07:30', end: '13:30', break: 0 } };
  const calls = [];
  const ok = await setPersonalSchedule(fake({}, calls), 'emp-1', days, 5);
  assert('Se guarda en el servidor para esa persona', ok.id === 'sid' && calls[0][1] === 'set_personal_schedule' && calls[0][2].p_employee === 'emp-1' && calls[0][2].p_days === days && calls[0][2].p_tolerance === 5);
  const bad = await setPersonalSchedule(fake({}, []), 'emp-1', { 1: { start: '15:00', end: '08:00', break: 0 } });
  assert('Una salida anterior a la entrada no se envía', !!bad.error && toUserMessage(bad.error).includes('posterior'));
  const none = await setPersonalSchedule(fake({}, []), 'emp-1', {});
  assert('Hace falta al menos un día', toUserMessage(none.error) === 'Marca al menos un día de trabajo.');
  const noTol = [];
  await setPersonalSchedule(fake({}, noTol), 'emp-1', days, '');
  assert('Sin tolerancia se conserva la que tenía', noTol[0][2].p_tolerance === null);

  // 3. Volver a un horario compartido
  const clearCalls = [];
  await clearPersonalSchedule(fake({}, clearCalls), 'emp-1');
  assert('Volver al general usa la función del servidor', clearCalls[0][1] === 'clear_personal_schedule' && clearCalls[0][2].p_employee === 'emp-1');
  const assignCalls = [];
  await assignWorkSchedule(fake({}, assignCalls), 'emp-1', 'shared-2', { hadPersonal: true });
  assert('Pasar a uno compartido quita antes el personalizado', assignCalls[0][1] === 'clear_personal_schedule' && assignCalls.some((c) => c[0] === 'update' && c[1].work_schedule_id === 'shared-2'));
  const failClear = await assignWorkSchedule(fake({ clear_personal_schedule: { error: { code: '42501', message: 'x' } } }, []), 'emp-1', 's', { hadPersonal: true });
  assert('Si no se puede quitar, no se cambia nada más', failClear.error?.code === '42501');

  // 4. Se aplica al cálculo
  const general = mapSchedule({ id: 'g', name: 'Jornada general', days: FALLBACK_SCHEDULE.days, tolerance_minutes: 10, is_default: true, employee_id: null });
  const own = mapSchedule({ id: 'p', name: 'Personal · Ana · 12345678', days, tolerance_minutes: 5, is_default: false, employee_id: 'emp-1' });
  assert('El horario personalizado sabe de quién es', own.employeeId === 'emp-1' && general.employeeId === null);
  const ana = resolveSchedule([general, own], { id: 'emp-1', workScheduleId: 'p' });
  assert('La persona usa su horario personalizado', ana === own && expectedMinutes(ana, '2026-11-23') === 450 && expectedMinutes(ana, '2026-11-24') === 0);
  assert('El resto sigue con el general', resolveSchedule([general, own], { id: 'emp-2' }) === general);

  console.error = logError;

  // 5. Migración
  const root = process.cwd();
  const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
  const sql = read('supabase', 'migrations', '20261201130000_personal_schedules.sql');
  assert('Un horario personalizado por persona como máximo', sql.includes('add column if not exists employee_id uuid unique references public.profiles (id) on delete cascade'));
  assert('Un personalizado no puede ser el predeterminado', sql.includes('check (not (is_default and employee_id is not null))'));
  assert('Solo RR. HH. cambia el horario de una persona', (sql.match(/Solo RR\. HH\. puede cambiar el horario de una persona/g) || []).length === 2);
  assert('El horario se valida en el servidor', sql.includes('public.valid_work_schedule_days(p_days)'));
  assert('Crear o actualizar y asignar, en una operación', sql.includes('where employee_id = p_employee') && sql.includes('update public.profiles set work_schedule_id = v_id'));
  assert('Cada persona ve los compartidos y el suyo; RR. HH., todos', sql.includes('(employee_id is null or employee_id = auth.uid() or public.is_admin())'));
  assert('Migración transaccional y sin borrar tablas', sql.includes('begin;') && sql.includes('commit;') && !/\bdrop\s+table\b|\btruncate\b/i.test(sql));

  // 6. Interfaz
  const panel = read('src', 'pages', 'fichaje', 'SchedulesPanel.jsx');
  assert('Horarios: cambiar entrada y salida de cada persona', panel.includes('Cambiar entrada y salida') && panel.includes('setPersonalSchedule(supabase, form.person.id, days, tolerance, form.validFrom)'));
  assert('Horarios: parte del horario que ya tiene la persona', panel.includes('resolver(emp, today)'));
  assert('Horarios: se puede volver al general', panel.includes('clearPersonalSchedule(supabase, emp.id)') && panel.includes('Volver al general'));
  assert('Horarios: los personalizados no se mezclan con los compartidos', panel.includes('schedules.filter((s) => s.id && !s.employeeId)'));

  return { passed, failed };
}
