import fs from 'fs';
import path from 'path';
import {
  madridInstant, clockState, summarizeDay, summarizeRange, stopError, bankedOvertimeDays, bankOvertime, clockEvent,
  timeReportRows, TIME_REPORT_HEADERS, STOP_TYPES, FALLBACK_SCHEDULE,
} from '../shared/services/timeTracking.js';

export async function runClockStopsTests() {
  console.log('\n🔵 [SUITE 26: Paradas justificadas y horas extra a la bolsa]');
  let passed = 0;
  let failed = 0;
  const assert = (desc, condition) => {
    if (condition) { console.log(`  ✅ ${desc}`); passed++; } else { process.stdout.write(`  ❌ FAIL: ${desc}\n`); failed++; }
  };
  const { error: logError } = console;
  console.error = () => {};

  const D = '2026-11-23';
  const e = (kind, hhmm, extra = {}) => ({ id: `${kind}${hhmm}`, kind, at: madridInstant(D, hhmm), voided: false, ...extra });
  const after = new Date(madridInstant('2026-11-24', '09:00'));

  // 1. Justificación
  assert('Hay dos tipos de parada: personal (resta) y por trabajo (no resta)', STOP_TYPES.personal.effect.startsWith('Resta') && STOP_TYPES.work.effect.startsWith('No resta'));
  assert('Una parada sin tipo no vale', !!stopError('', 'cita médica'));
  assert('Una parada sin motivo no vale', !!stopError('personal', '  ok '));
  assert('Una parada con tipo y motivo vale', stopError('personal', 'Cita médica') === null);

  // 2. Estado
  const now = new Date(madridInstant(D, '11:00'));
  const st = clockState([e('in', '08:00'), e('stop_start', '10:00', { stopType: 'personal', note: 'Cita médica' })], now);
  assert('En parada: se vuelve de ella o se ficha la salida', st.state === 'stop' && JSON.stringify(st.allowed) === '["stop_end","out"]');
  assert('El estado lleva el tipo y el motivo de la parada', st.stopType === 'personal' && st.reason === 'Cita médica');
  assert('En parada no se puede empezar un descanso', !st.allowed.includes('break_start'));

  // 3. Cálculo
  const personal = summarizeDay([
    e('in', '08:00'), e('stop_start', '10:00', { stopType: 'personal' }), e('stop_end', '11:30'), e('out', '17:00'),
  ], { now: after, dayKey: D });
  assert('Parada personal: no es tiempo trabajado', personal.workedMinutes === 450 && personal.stopMinutes === 90 && !personal.incomplete);
  const work = summarizeDay([
    e('in', '08:00'), e('stop_start', '10:00', { stopType: 'work' }), e('stop_end', '11:30'), e('out', '17:00'),
  ], { now: after, dayKey: D });
  assert('Parada por trabajo: cuenta como trabajado y no resta', work.workedMinutes === 540 && work.stopMinutes === 0 && work.workStopMinutes === 90);
  const outDuring = summarizeDay([e('in', '08:00'), e('stop_start', '16:00', { stopType: 'personal' }), e('out', '17:00')], { now: after, dayKey: D });
  assert('Fichar la salida durante una parada personal la cierra', outDuring.workedMinutes === 480 && outDuring.stopMinutes === 60 && !outDuring.incomplete);
  const outWork = summarizeDay([e('in', '08:00'), e('stop_start', '16:00', { stopType: 'work' }), e('out', '17:00')], { now: after, dayKey: D });
  assert('Salida durante una parada por trabajo: todo trabajado', outWork.workedMinutes === 540);
  const live = summarizeDay([e('in', '08:00'), e('stop_start', '10:00', { stopType: 'personal' })], { now, dayKey: D });
  assert('Parada personal en curso: cuenta como parada hasta ahora', live.open && live.state === 'stop' && live.stopMinutes === 60 && live.workedMinutes === 120);
  const liveWork = summarizeDay([e('in', '08:00'), e('stop_start', '10:00', { stopType: 'work' })], { now, dayKey: D });
  assert('Parada por trabajo en curso: sigue sumando trabajo', liveWork.workedMinutes === 180 && liveWork.state === 'stop');
  const wrong = summarizeDay([e('in', '08:00'), e('stop_start', '10:00', { stopType: 'personal' }), e('break_start', '10:30'), e('out', '17:00')], { now: after, dayKey: D });
  assert('Un descanso dentro de una parada se marca como incompleto', wrong.incomplete);

  const range = summarizeRange([
    e('in', '08:00'), e('stop_start', '10:00', { stopType: 'personal' }), e('stop_end', '11:00'), e('out', '17:00'),
  ], { from: D, to: D, schedule: FALLBACK_SCHEDULE, now: after });
  assert('El mes suma las paradas personales', range.totals.stops === 60 && range.days[0].counts);
  const rows = timeReportRows(range.days, 'Ana');
  assert('El informe incluye las paradas personales', TIME_REPORT_HEADERS[5] === 'Paradas personales' && rows[0][5] === '1:00');

  // 4. Horas extra a la bolsa
  const records = [
    { employeeId: 'u', type: 'bolsa', status: 'pending', date: '2026-11-20', reason: 'Horas extra del fichaje del 20/11/2026' },
    { employeeId: 'u', type: 'bolsa', status: 'rejected', date: '2026-11-21', reason: 'Horas extra del fichaje del 21/11/2026' },
    { employeeId: 'u', type: 'bolsa', status: 'approved', date: '2026-11-22', reason: 'Reunión con cliente' },
    { employeeId: 'x', type: 'bolsa', status: 'approved', date: '2026-11-19', reason: 'Horas extra del fichaje del 19/11/2026' },
  ];
  const banked = bankedOvertimeDays(records, 'u');
  assert('Un día ya enviado a la bolsa no se ofrece otra vez', banked.has('2026-11-20'));
  assert('Si RR. HH. lo rechazó, se puede volver a enviar', !banked.has('2026-11-21'));
  assert('Solo cuentan las horas extra del fichaje de esa persona', !banked.has('2026-11-22') && !banked.has('2026-11-19'));

  const calls = [];
  const fake = (rpc) => ({ rpc: async (fn, args) => { calls.push([fn, args]); return rpc; } });
  const banking = await bankOvertime(fake({ data: 1.25, error: null }), '2026-11-23');
  assert('Pasar a la bolsa solo envía el día: el servidor calcula las horas', calls[0][0] === 'bank_overtime' && JSON.stringify(calls[0][1]) === '{"p_day":"2026-11-23"}' && banking.hours === 1.25);
  const refused = await bankOvertime(fake({ data: null, error: { code: 'P0001', message: 'Las horas extra de ese día ya están en tu bolsa.' } }), D);
  assert('Un rechazo del servidor llega con su motivo', refused.error?.message.includes('ya están en tu bolsa'));
  calls.length = 0;
  await clockEvent(fake({ data: { id: '1', kind: 'stop_start', occurred_at: '2026-11-23T09:00:00Z', stop_type: 'personal' }, error: null }), 'stop_start', { note: 'Cita médica', stopType: 'personal' });
  assert('Una parada envía su tipo y su motivo', calls[0][1].p_stop_type === 'personal' && calls[0][1].p_note === 'Cita médica');
  calls.length = 0;
  await clockEvent(fake({ data: { id: '2', kind: 'in', occurred_at: '2026-11-23T08:00:00Z' }, error: null }), 'in', { stopType: 'personal' });
  assert('Los demás fichajes no envían tipo de parada', !('p_stop_type' in calls[0][1]));

  console.error = logError;

  // 5. Migración
  const root = process.cwd();
  const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
  const sql = read('supabase', 'migrations', '20261201120000_clock_stops.sql');
  assert('Nuevos fichajes: inicio y fin de parada', sql.includes("check (kind in ('in', 'break_start', 'break_end', 'stop_start', 'stop_end', 'out'))"));
  assert('Una parada exige tipo y motivo en el servidor', sql.includes("Indica si la parada es por un asunto personal o por trabajo.") && sql.includes('Explica el motivo de la parada'));
  assert('El tipo solo va en el inicio de la parada', sql.includes("check ((kind = 'stop_start') = (stop_type is not null))"));
  assert('En parada solo se vuelve o se sale', sql.includes("(v_state = 'stop' and p_kind in ('stop_end', 'out'))"));
  assert('Parada personal: el servidor anota las horas debidas', sql.includes("if v_state = 'stop' and v_last.stop_type = 'personal' then") && /'debe', 'approved'/.test(sql) && sql.includes("'Parada: '"));
  assert('La duración se calcula con las horas del servidor', sql.includes('extract(epoch from v_row.occurred_at - v_last.occurred_at)'));
  assert('Se sustituye la función de 3 argumentos (sin ambigüedad)', sql.includes('drop function if exists public.clock_event(text, text, text);'));
  assert('Horas extra: el servidor calcula trabajado y horario', sql.includes('hr_private.worked_minutes(v_uid, p_day)') && sql.includes("v_schedule.days -> extract(isodow from p_day)::text"));
  assert('Horas extra: van a la bolsa pendientes de RR. HH.', sql.includes("'bolsa', 'pending'"));
  assert('Horas extra: un día abierto o incompleto no se pasa', sql.includes('Ese día está abierto o incompleto'));
  assert('Horas extra: no se pasan dos veces', sql.includes('Las horas extra de ese día ya están en tu bolsa.') && sql.includes("hashtextextended('bank:'"));
  assert('Las horas de una parada no se tocan desde Tiempo a compensar', sql.includes('hour_compensations_guard_stop') && sql.includes('pide una corrección del fichaje'));
  assert('Anular una parada quita su anotación', sql.includes('delete from public.hour_compensations where id::text = v_comp'));
  assert('Migración transaccional y sin borrar tablas', sql.includes('begin;') && sql.includes('commit;') && !/\bdrop\s+table\b|\btruncate\b/i.test(sql));

  // 6. Interfaz
  const card = read('src', 'pages', 'fichaje', 'ClockCard.jsx');
  assert('Web: la parada pide tipo y motivo antes de empezar', card.includes('¿Por qué paras?') && card.includes('stopError(stopForm.type, stopForm.reason)'));
  assert('Web: durante la parada se ve desde cuándo, por qué y su efecto', card.includes('Parada desde las') && card.includes('Tiempo a compensar como horas que debes'));
  const month = read('src', 'pages', 'fichaje', 'MonthHistory.jsx');
  assert('Web: las horas extra de un día cerrado se pasan a la bolsa una vez', month.includes('canBank(d)') && month.includes('En la bolsa'));
  const app = read('mobile', 'src', 'screens', 'FichajeScreen.jsx');
  assert('App: parada con tipo y motivo, y horas extra a la bolsa', app.includes('function StopSheet') && app.includes('Horas extra para tu bolsa') && app.includes("record('stop_start', { stopType: type, note: reason })"));

  return { passed, failed };
}
