// Registro de jornada (fichaje): supabase/migrations/20261124120000_time_tracking.sql.
// Shared by the web and the app: no DOM or React Native imports.
//
// The database stores each clock event with the server's time; everything here only reads them
// and works out the day: time worked, breaks, whether it was left open, and the difference with
// the person's schedule. Days are Spain's calendar days (Europe/Madrid), whatever the device's zone.

import { isSignatureComplete } from './policy.js';

export const CLOCK_KINDS = {
  in: { label: 'Entrada', action: 'Fichar entrada', past: 'Entrada fichada' },
  break_start: { label: 'Inicio de descanso', action: 'Iniciar descanso', past: 'Descanso iniciado' },
  break_end: { label: 'Fin de descanso', action: 'Volver del descanso', past: 'Descanso terminado' },
  stop_start: { label: 'Inicio de parada', action: 'Hacer una parada', past: 'Parada iniciada' },
  stop_end: { label: 'Fin de parada', action: 'Volver de la parada', past: 'Parada terminada' },
  out: { label: 'Salida', action: 'Fichar salida', past: 'Salida fichada' },
};

/**
 * A stop (parada) for anything other than the break, always with a reason. Personal: not working
 * time, and when it ends the server writes its length in Tiempo a compensar as hours owed. Work:
 * an errand or visit for the company, counted as time worked.
 */
export const STOP_TYPES = {
  personal: {
    label: 'Asunto personal',
    short: 'Personal',
    effect: 'Resta: al volver, su duración se anota en Tiempo a compensar como horas que debes.',
  },
  work: {
    label: 'Por trabajo',
    short: 'Trabajo',
    effect: 'No resta: cuenta como tiempo trabajado (gestión, visita o recado de la empresa).',
  },
};

/** Reason typed for a stop: trimmed; null when valid, else what is wrong (same rule as clock_event). */
export function stopError(stopType, reason) {
  if (!STOP_TYPES[stopType]) return 'Indica si la parada es por un asunto personal o por trabajo.';
  const text = String(reason || '').trim();
  if (text.length < 5) return 'Explica el motivo de la parada (al menos 5 caracteres).';
  if (text.length > 300) return 'El motivo puede tener como máximo 300 caracteres.';
  return null;
}

export const CORRECTION_KINDS = {
  in: 'Añadir entrada',
  break_start: 'Añadir inicio de descanso',
  break_end: 'Añadir fin de descanso',
  out: 'Añadir salida',
  void: 'Este fichaje sobra',
};

export const CORRECTION_STATUS = {
  pending: { tone: 'warning', text: 'Pendiente' },
  approved: { tone: 'success', text: 'Aprobada' },
  rejected: { tone: 'danger', text: 'Rechazada' },
  cancelled: { tone: 'neutral', text: 'Cancelada' },
};

export const CLOCK_STATES = {
  off: { label: 'Sin fichar', tone: 'neutral' },
  working: { label: 'Trabajando', tone: 'success' },
  break: { label: 'En descanso', tone: 'warning' },
  stop: { label: 'En parada', tone: 'purple' },
  done: { label: 'Jornada terminada', tone: 'accent' },
};

export const WEEKDAYS = [
  { day: 1, short: 'L', label: 'Lunes' },
  { day: 2, short: 'M', label: 'Martes' },
  { day: 3, short: 'X', label: 'Miércoles' },
  { day: 4, short: 'J', label: 'Jueves' },
  { day: 5, short: 'V', label: 'Viernes' },
  { day: 6, short: 'S', label: 'Sábado' },
  { day: 7, short: 'D', label: 'Domingo' },
];

// The schedule the intranet always assumed (src/utils/workday.js), used until RR. HH. sets one
export const FALLBACK_SCHEDULE = {
  id: null,
  name: 'Jornada general',
  toleranceMinutes: 10,
  isDefault: true,
  days: {
    1: { start: '08:00', end: '17:00', break: 60 },
    2: { start: '08:00', end: '17:00', break: 60 },
    3: { start: '08:00', end: '17:00', break: 60 },
    4: { start: '08:00', end: '17:00', break: 60 },
    5: { start: '08:00', end: '14:30', break: 0 },
  },
};

const TZ = 'Europe/Madrid';
const MISSING_TABLE = new Set(['42P01', 'PGRST205', 'PGRST202']);
const MINUTE = 60 * 1000;

// ── Dates (Spain's calendar) ─────────────────────────────────────────────────────────────────

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFormat = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });

/** YYYY-MM-DD of an instant in Spain. */
export function madridDayKey(at = new Date()) {
  return dayFormat.format(at instanceof Date ? at : new Date(at));
}

/** HH:MM of an instant in Spain. */
export function madridTime(at) {
  return timeFormat.format(at instanceof Date ? at : new Date(at));
}

/** ISO weekday (1 Monday … 7 Sunday) of a YYYY-MM-DD key. */
export function weekdayOf(dayKey) {
  const d = new Date(`${dayKey}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** The YYYY-MM-DD key `n` days after `dayKey` (negative goes back). */
export function addDays(dayKey, n) {
  const d = new Date(`${dayKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Every day key from `from` to `to`, both included. */
export function dayRange(from, to) {
  const out = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Monday of the week of `dayKey`. */
export const weekStart = (dayKey) => addDays(dayKey, 1 - weekdayOf(dayKey));
export const monthStart = (dayKey) => `${dayKey.slice(0, 7)}-01`;
export function monthEnd(dayKey) {
  const [y, m] = dayKey.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * The instant a Spain wall-clock time (YYYY-MM-DD + HH:MM) refers to, as an ISO string: what a
 * correction sends, whatever the zone of the device it is typed on.
 */
export function madridInstant(dayKey, hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  const guess = Date.UTC(...dayKey.split('-').map((v, i) => Number(v) - (i === 1 ? 1 : 0)), h, m);
  // Offset of Spain at that moment (+1 or +2): read the wall clock of the UTC guess there
  const wall = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(guess)).reduce((o, p) => ({ ...o, [p.type]: p.value }), {});
  const asUtc = Date.UTC(Number(wall.year), Number(wall.month) - 1, Number(wall.day), Number(wall.hour) % 24, Number(wall.minute));
  return new Date(guess - (asUtc - guess)).toISOString();
}

// ── Formatting ─────────────────────────────────────────────────────────────────────────────

/** 465 → «7 h 45 min»; 0 → «0 min»; negatives keep the sign. */
export function formatMinutes(total, { signed = false } = {}) {
  const value = Math.round(Number(total) || 0);
  const sign = value < 0 ? '−' : signed && value > 0 ? '+' : '';
  const abs = Math.abs(value);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (!h) return `${sign}${m} min`;
  return `${sign}${h} h${m ? ` ${m} min` : ''}`;
}

/** 465 → «7:45» (tables and CSV). */
export function formatClock(total) {
  const value = Math.round(Number(total) || 0);
  const abs = Math.abs(value);
  return `${value < 0 ? '-' : ''}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
}

// ── Schedules ──────────────────────────────────────────────────────────────────────────────

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};

export function mapSchedule(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    days: row.days || {},
    toleranceMinutes: row.tolerance_minutes ?? 10,
    isDefault: row.is_default === true,
    // Set: the personal schedule of that person (set_personal_schedule); null: shared
    employeeId: row.employee_id ?? null,
    // A personal schedule the person no longer has (kept for the days it applied to)
    archived: !!row.archived_at,
  };
}

/** The person's schedule: theirs, else the default one, else the intranet's usual hours. */
export function resolveSchedule(schedules, profile) {
  const list = Array.isArray(schedules) ? schedules : [];
  const own = profile?.workScheduleId && list.find((s) => s.id === profile.workScheduleId);
  // Never someone else's personal schedule as a fallback
  return own || list.find((s) => s.isDefault) || list.find((s) => !s.employeeId && !s.archived) || FALLBACK_SCHEDULE;
}

/**
 * Schedule history (supabase/migrations/20261202120000_schedule_history_holidays.sql): the hours of
 * each schedule from a date (versions) and each person's schedule from a date (assignments). RLS
 * gives an employee their own; RR. HH. everyone's. Resolves to { versions, assignments }, or
 * { versions: [], assignments: [], missing: true } before the migration (today's schedule is then
 * used for every day, as before).
 */
export async function fetchScheduleHistory(supabase, { employeeId } = {}) {
  let assignments = supabase.from('work_schedule_assignments').select('employee_id, schedule_id, valid_from').order('valid_from');
  if (employeeId) assignments = assignments.eq('employee_id', employeeId);
  const [v, a] = await Promise.all([
    supabase.from('work_schedule_versions').select('schedule_id, valid_from, days, tolerance_minutes').order('valid_from'),
    assignments,
  ]);
  const error = v.error || a.error;
  if (error) {
    if (MISSING_TABLE.has(error.code)) return { versions: [], assignments: [], missing: true };
    console.error('fetchScheduleHistory:', error);
    return { versions: [], assignments: [], error };
  }
  return {
    versions: v.data.map((r) => ({ scheduleId: r.schedule_id, validFrom: r.valid_from, days: r.days || {}, toleranceMinutes: r.tolerance_minutes ?? 10 })),
    assignments: a.data.map((r) => ({ employeeId: r.employee_id, scheduleId: r.schedule_id, validFrom: r.valid_from })),
  };
}

/**
 * The schedule that applied to a person on a day: their assignment then, with that schedule's
 * hours then. Without history for that day, their schedule today (resolveSchedule).
 * Same rule as hr_private.schedule_on() in the database.
 * Returns (profile, dayKey) => { id, name, days, toleranceMinutes }.
 */
export function makeScheduleResolver({ schedules = [], versions = [], assignments = [] } = {}) {
  const latest = (list, dayKey) => {
    let found = null;
    for (const item of list) if (item.validFrom <= dayKey && (!found || item.validFrom >= found.validFrom)) found = item;
    return found;
  };
  const byPerson = {};
  for (const a of assignments) (byPerson[a.employeeId] ||= []).push(a);
  const bySchedule = {};
  for (const v of versions) (bySchedule[v.scheduleId] ||= []).push(v);
  const cache = new Map();
  return (profile, dayKey) => {
    const key = `${profile?.id}|${dayKey}`;
    if (cache.has(key)) return cache.get(key);
    const current = resolveSchedule(schedules, profile);
    const assigned = latest(byPerson[profile?.id] || [], dayKey);
    const scheduleId = assigned?.scheduleId || current.id;
    const base = schedules.find((s) => s.id === scheduleId) || current;
    const version = latest(bySchedule[scheduleId] || [], dayKey);
    const out = version ? { ...base, id: scheduleId, days: version.days, toleranceMinutes: version.toleranceMinutes } : base;
    cache.set(key, out);
    return out;
  };
}

// ── Holidays ──────────────────────────────────────────────────────────────────────────────

export const HOLIDAY_SCOPES = {
  nacional: 'Nacional',
  autonomico: 'Autonómico',
  local: 'Local',
  empresa: 'De empresa',
};

/** Easter Sunday of a year (Anonymous Gregorian algorithm), as YYYY-MM-DD. */
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Spain's national holidays of a year that no autonomous community replaces (Viernes Santo and
 * the fixed-date ones). Regional and local ones, and those moved to a Monday when they fall on a
 * Sunday, differ by place: RR. HH. adds them.
 */
export function nationalHolidays(year) {
  const fixed = [
    ['01-01', 'Año Nuevo'], ['05-01', 'Fiesta del Trabajo'], ['08-15', 'Asunción de la Virgen'],
    ['10-12', 'Fiesta Nacional de España'], ['11-01', 'Todos los Santos'], ['12-06', 'Día de la Constitución'],
    ['12-08', 'Inmaculada Concepción'], ['12-25', 'Navidad'],
  ];
  return [
    ...fixed.map(([md, name]) => ({ date: `${year}-${md}`, name, scope: 'nacional' })),
    { date: addDays(easterSunday(year), -2), name: 'Viernes Santo', scope: 'nacional' },
  ].sort((x, y) => x.date.localeCompare(y.date));
}

const mapHoliday = (r) => ({ id: r.id, date: r.date, name: r.name, scope: r.scope || 'nacional' });

/** Holidays between two day keys (both included). [] before the migration; null on failure. */
export async function fetchHolidays(supabase, { from, to } = {}) {
  let query = supabase.from('holidays').select('id, date, name, scope').order('date');
  if (from) query = query.gte('date', from);
  if (to) query = query.lte('date', to);
  const { data, error } = await query;
  if (error) {
    if (MISSING_TABLE.has(error.code)) return [];
    console.error('fetchHolidays:', error);
    return null;
  }
  return data.map(mapHoliday);
}

/** { 'YYYY-MM-DD': 'Navidad' } for summarizeRange. */
export const holidayMap = (holidays) => Object.fromEntries((holidays || []).map((h) => [h.date, h.name]));

/** Adds holidays (RR. HH.); a date already there is left as it is. Resolves to { added } or { error }. */
export async function addHolidays(supabase, list) {
  const rows = (list || []).map((h) => ({ date: h.date, name: String(h.name || '').trim(), scope: h.scope || 'nacional' }));
  if (!rows.length || rows.some((r) => !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !r.name)) {
    return { error: { userFacing: true, message: 'Cada festivo necesita una fecha y un nombre.' } };
  }
  const { data, error } = await supabase.from('holidays').upsert(rows, { onConflict: 'date', ignoreDuplicates: true }).select('id');
  if (error) {
    console.error('addHolidays:', error);
    return { error };
  }
  return { added: (data || []).length };
}

export async function deleteHoliday(supabase, id) {
  const { error } = await supabase.from('holidays').delete().eq('id', id);
  if (error) console.error('deleteHoliday:', error);
  return { error: error || null };
}

/** Minutes to work on a day by the schedule (0 on a day off). */
export function expectedMinutes(schedule, dayKey) {
  const slot = schedule?.days?.[weekdayOf(dayKey)] || schedule?.days?.[String(weekdayOf(dayKey))];
  if (!slot) return 0;
  const start = toMinutes(slot.start);
  const end = toMinutes(slot.end);
  if (start == null || end == null || end <= start) return 0;
  return Math.max(0, end - start - (Number(slot.break) || 0));
}

/** Weekly hours of a schedule, in minutes. */
export const weeklyMinutes = (schedule) => WEEKDAYS.reduce((s, w) => s + expectedMinutes(schedule, addDays('2026-01-05', w.day - 1)), 0);

/** Same rules as public.valid_work_schedule_days(). Returns null when valid, or the reason. */
export function scheduleError(days) {
  for (const [key, slot] of Object.entries(days || {})) {
    const label = WEEKDAYS.find((w) => String(w.day) === String(key))?.label || key;
    const start = toMinutes(slot?.start);
    const end = toMinutes(slot?.end);
    const brk = Number(slot?.break) || 0;
    if (start == null || end == null) return `${label}: indica la hora de inicio y de fin.`;
    if (end <= start) return `${label}: la hora de fin debe ser posterior a la de inicio.`;
    if (brk < 0 || brk >= end - start) return `${label}: la pausa debe ser menor que la jornada.`;
  }
  return null;
}

// ── A day of clock events ───────────────────────────────────────────────────────────────────

export function mapEntry(row) {
  return {
    id: row.id,
    employeeId: row.employee_id,
    kind: row.kind,
    at: row.occurred_at,
    source: row.source,
    note: row.note || '',
    correctionId: row.correction_id || null,
    stopType: row.stop_type || null,
    hourCompensationId: row.hour_compensation_id ?? null,
    voided: !!row.voided_at,
    voidedAt: row.voided_at || null,
  };
}

const byTime = (a, b) => new Date(a.at) - new Date(b.at);

/**
 * Where a person stands now, from their valid events (any order, any days).
 * state: off (nothing open today), working, break, done (clocked out today).
 * A session left open on an earlier day does not count as open today (clock_event() does the same).
 */
export function clockState(entries, now = new Date()) {
  const today = madridDayKey(now);
  const valid = (entries || []).filter((e) => !e.voided).sort(byTime);
  const last = valid[valid.length - 1];
  const todays = valid.filter((e) => madridDayKey(e.at) === today);
  const firstIn = todays.find((e) => e.kind === 'in') || null;
  if (!last || madridDayKey(last.at) !== today) return { state: 'off', last: null, since: null, firstIn, allowed: ['in'] };
  if (last.kind === 'out') return { state: 'done', last, since: last.at, firstIn, allowed: ['in'] };
  if (last.kind === 'break_start') return { state: 'break', last, since: last.at, firstIn, allowed: ['break_end', 'out'] };
  if (last.kind === 'stop_start') return { state: 'stop', last, since: last.at, firstIn, stopType: last.stopType, reason: last.note, allowed: ['stop_end', 'out'] };
  return { state: 'working', last, since: last.at, firstIn, allowed: ['break_start', 'stop_start', 'out'] };
}

/**
 * One day's figures from its valid events: minutes worked and on break, first entry and last exit,
 * `open` (still running: today, counted up to `now`) and `incomplete` (left open on a past day, or
 * events out of order). Events in the wrong order are skipped and flagged, never guessed.
 */
export function summarizeDay(entries, { now = new Date(), dayKey } = {}) {
  const events = (entries || []).filter((e) => !e.voided).sort(byTime);
  const key = dayKey || (events[0] ? madridDayKey(events[0].at) : madridDayKey(now));
  const isToday = key === madridDayKey(now);
  let state = 'off';
  let worked = 0;
  let breaks = 0;
  let stops = 0; // personal stops (not worked)
  let workStops = 0; // stops for the company (counted as worked as well)
  let stopMark = null;
  let mark = null;
  let anomalies = 0;
  // Same rules as hr_private.worked_minutes() in supabase/migrations/20261201120000_clock_stops.sql
  for (const e of events) {
    const t = new Date(e.at).getTime();
    if (e.kind === 'in' && state === 'off') { state = 'working'; mark = t; }
    else if (e.kind === 'break_start' && state === 'working') { worked += t - mark; state = 'break'; mark = t; }
    else if (e.kind === 'stop_start' && state === 'working' && e.stopType === 'work') { state = 'stopWork'; stopMark = t; }
    else if (e.kind === 'stop_start' && state === 'working') { worked += t - mark; state = 'stop'; mark = t; }
    else if (e.kind === 'break_end' && state === 'break') { breaks += t - mark; state = 'working'; mark = t; }
    else if (e.kind === 'stop_end' && state === 'stop') { stops += t - mark; state = 'working'; mark = t; }
    else if (e.kind === 'stop_end' && state === 'stopWork') { workStops += t - stopMark; state = 'working'; }
    else if (e.kind === 'out' && state === 'working') { worked += t - mark; state = 'off'; mark = null; }
    else if (e.kind === 'out' && state === 'stopWork') { worked += t - mark; workStops += t - stopMark; state = 'off'; mark = null; }
    else if (e.kind === 'out' && state === 'break') { breaks += t - mark; state = 'off'; mark = null; }
    else if (e.kind === 'out' && state === 'stop') { stops += t - mark; state = 'off'; mark = null; }
    else anomalies += 1;
  }
  let open = false;
  let incomplete = anomalies > 0;
  if (state !== 'off') {
    if (isToday) {
      open = true;
      const elapsed = Math.max(0, now.getTime() - mark);
      if (state === 'working' || state === 'stopWork') worked += elapsed;
      if (state === 'stopWork') workStops += Math.max(0, now.getTime() - stopMark);
      if (state === 'break') breaks += elapsed;
      if (state === 'stop') stops += elapsed;
    } else {
      incomplete = true;
    }
  }
  const ins = events.filter((e) => e.kind === 'in');
  const outs = events.filter((e) => e.kind === 'out');
  return {
    dayKey: key,
    workedMinutes: Math.floor(worked / MINUTE),
    breakMinutes: Math.floor(breaks / MINUTE),
    stopMinutes: Math.floor(stops / MINUTE),
    workStopMinutes: Math.floor(workStops / MINUTE),
    firstIn: ins[0]?.at || null,
    lastOut: outs.length ? outs[outs.length - 1].at : null,
    open,
    incomplete,
    state: open ? (state === 'stopWork' ? 'stop' : state) : events.length ? 'done' : 'off',
    events,
  };
}

/**
 * Today at a glance, for Inicio and the avatar ring (web and app): where the day stands from the
 * real clock events against the schedule in force, instead of a fixed 08:00–17:00.
 * Returns { state, label, hint, progress (0–100), workedMinutes, expectedMinutes, firstIn, allowed, slot }.
 */
export function workdayStatus(entries, schedule, { now = new Date(), holiday = null, dayOff = false } = {}) {
  const today = madridDayKey(now);
  const status = clockState(entries, now);
  const day = summarizeDay((entries || []).filter((e) => madridDayKey(e.at) === today), { now, dayKey: today });
  const slot = schedule?.days?.[weekdayOf(today)] || schedule?.days?.[String(weekdayOf(today))] || null;
  const expected = holiday || dayOff ? 0 : expectedMinutes(schedule, today);
  const worked = day.workedMinutes;
  const progress = expected ? Math.min(100, (worked / expected) * 100) : status.state === 'done' ? 100 : 0;
  let label;
  let hint;
  if (status.state === 'off') {
    label = expected ? 'Sin fichar' : holiday ? 'Festivo' : 'Día libre';
    hint = expected ? `Tu horario de hoy: ${slot.start}–${slot.end}` : holiday || (dayOff ? 'Día de asuntos propios' : 'Hoy no tienes jornada');
  } else {
    label = CLOCK_STATES[status.state].label;
    const entry = status.firstIn ? `Entrada a las ${madridTime(status.firstIn.at)} · ` : '';
    hint = status.state === 'done'
      ? `${formatMinutes(worked)} trabajadas hoy`
      : `${entry}${formatMinutes(worked)}${expected ? ` de ${formatMinutes(expected)}` : ''}`;
  }
  return {
    state: status.state, label, hint, progress, workedMinutes: worked, expectedMinutes: expected,
    firstIn: status.firstIn, allowed: status.allowed, slot,
  };
}

// ── «Someone clocked» signal ───────────────────────────────────────────────────────────────
// Fichaje tells Inicio and the avatar ring (web) or the Inicio card (app) to read today again.
const clockListeners = new Set();
export function onClockChange(fn) {
  clockListeners.add(fn);
  return () => clockListeners.delete(fn);
}
export function emitClockChange() {
  clockListeners.forEach((fn) => { try { fn(); } catch { /* a listener's error is its own */ } });
}

/** Valid events grouped by Spain's day: { 'YYYY-MM-DD': [events] }. */
export function groupByDay(entries) {
  const out = {};
  for (const e of entries || []) {
    if (e.voided) continue;
    const key = madridDayKey(e.at);
    (out[key] ||= []).push(e);
  }
  return out;
}

/**
 * Days from `from` to `to` (both included) against the schedule, and their totals.
 * `daysOff`: day keys with nothing to work (approved personal days); `holidays`: { dayKey: name }.
 * `scheduleFor(dayKey)`: the schedule in force each day (else `schedule` for all). Future days
 * expect nothing yet. A difference within the schedule's tolerance counts as on time.
 * Returns { days: [...], totals: { worked, expected, balance, overtime, missing, incompleteDays, workedDays } }.
 */
export function summarizeRange(entries, {
  from, to, schedule = FALLBACK_SCHEDULE, scheduleFor, now = new Date(), daysOff = [], holidays = {},
} = {}) {
  const groups = groupByDay(entries);
  const off = new Set(daysOff);
  const today = madridDayKey(now);
  const days = dayRange(from, to).map((key) => {
    // The schedule in force that day (makeScheduleResolver), or one for the whole range
    const daySchedule = (scheduleFor && scheduleFor(key)) || schedule;
    const tolerance = Number(daySchedule?.toleranceMinutes) || 0;
    const holiday = holidays?.[key] || null;
    if (holiday) off.add(key);
    const summary = summarizeDay(groups[key] || [], { now, dayKey: key });
    const future = key > today;
    const expected = future || off.has(key) ? 0 : expectedMinutes(daySchedule, key);
    // Today only counts against the schedule once the person has clocked out: before that (not
    // clocked in yet, or still working) the day is in progress, not short
    const counts = !future && (key !== today || (summary.events.length > 0 && !summary.open));
    const raw = counts ? summary.workedMinutes - expected : 0;
    const diff = Math.abs(raw) <= tolerance ? 0 : raw;
    return {
      ...summary,
      expectedMinutes: expected,
      diffMinutes: diff,
      counts,
      dayOff: off.has(key),
      holiday,
      future,
      // A working day in the past with no clock event at all
      missing: counts && key !== today && expected > 0 && summary.events.length === 0 && !off.has(key),
    };
  });
  const totals = days.reduce((t, d) => {
    t.worked += d.workedMinutes;
    t.stops += d.stopMinutes || 0;
    if (d.counts) t.expected += d.expectedMinutes;
    t.balance += d.diffMinutes;
    if (d.diffMinutes > 0) t.overtime += d.diffMinutes;
    if (d.incomplete) t.incompleteDays += 1;
    if (d.missing) t.missingDays += 1;
    if (d.workedMinutes > 0) t.workedDays += 1;
    return t;
  }, { worked: 0, stops: 0, expected: 0, balance: 0, overtime: 0, incompleteDays: 0, missingDays: 0, workedDays: 0 });
  return { days, totals };
}

/** Rows of a time report (CSV): one per person and day with clock events or work expected. */
export function timeReportRows(days, personName) {
  return days
    .filter((d) => d.events.length || d.expectedMinutes)
    .map((d) => [
      personName,
      d.dayKey.split('-').reverse().join('/'),
      d.firstIn ? madridTime(d.firstIn) : '',
      d.lastOut ? madridTime(d.lastOut) : '',
      formatClock(d.breakMinutes),
      formatClock(d.stopMinutes || 0),
      formatClock(d.workedMinutes),
      formatClock(d.expectedMinutes),
      formatClock(d.diffMinutes),
      d.incomplete ? 'Incompleto' : d.open ? 'En curso' : d.missing ? 'Sin fichar' : d.dayOff ? 'Día libre' : '',
    ]);
}

export const TIME_REPORT_HEADERS = ['Persona', 'Fecha', 'Entrada', 'Salida', 'Descansos', 'Paradas personales', 'Trabajado', 'Previsto', 'Diferencia', 'Estado'];

// ── Database ──────────────────────────────────────────────────────────────────────────────

/**
 * Clock events between two day keys (Spain), oldest first. Without `employeeId` an admin gets
 * everyone's (RLS gives an employee only their own). Includes voided events (`voided: true`):
 * the screens show them struck out, the figures ignore them.
 * Resolves to { rows } or { error } (`missing: true` before the migration).
 */
export const TIME_ENTRIES_PAGE = 1000; // Supabase's default maximum rows per request

export async function fetchTimeEntries(supabase, { employeeId, from, to } = {}) {
  const rows = [];
  // Page by page: a month of the whole team can exceed one response
  for (let page = 0; page < 50; page += 1) {
    // A day before and after in UTC covers Spain's day boundaries; the grouping trims the rest
    let query = supabase
      .from('time_entries')
      // `*`: stop_type and hour_compensation_id only exist after the clock_stops migration
      .select('*')
      .gte('occurred_at', `${addDays(from, -1)}T00:00:00Z`)
      .lte('occurred_at', `${addDays(to, 1)}T23:59:59Z`)
      .order('occurred_at', { ascending: true })
      .order('id', { ascending: true })
      .range(page * TIME_ENTRIES_PAGE, (page + 1) * TIME_ENTRIES_PAGE - 1);
    if (employeeId) query = query.eq('employee_id', employeeId);
    const { data, error } = await query;
    if (error) {
      console.error('fetchTimeEntries:', error);
      return { error, missing: MISSING_TABLE.has(error.code) };
    }
    rows.push(...data);
    if (data.length < TIME_ENTRIES_PAGE) break;
  }
  return { rows: rows.map(mapEntry).filter((e) => { const k = madridDayKey(e.at); return k >= from && k <= to; }) };
}

/** Clocks the signed-in person in or out (the server sets the time). Resolves to { entry } or { error }. */
export async function clockEvent(supabase, kind, { source = 'web', note, stopType } = {}) {
  const args = { p_kind: kind, p_source: source, p_note: note || null };
  // Only a stop carries its type (the server checks it and the reason)
  if (kind === 'stop_start') args.p_stop_type = stopType || null;
  const { data, error } = await supabase.rpc('clock_event', args);
  if (error) {
    console.error('clockEvent:', error);
    return { error };
  }
  return { entry: mapEntry(Array.isArray(data) ? data[0] : data) };
}

/**
 * Sends a closed day's overtime to the hours bank (Tiempo a compensar), pending RR. HH.'s approval.
 * The server works out the minutes from the clock events and the schedule. Resolves to { hours } or { error }.
 */
export async function bankOvertime(supabase, dayKey) {
  const { data, error } = await supabase.rpc('bank_overtime', { p_day: dayKey });
  if (error) {
    console.error('bankOvertime:', error);
    return { error };
  }
  return { hours: Number(data) || 0 };
}

/** Days whose overtime is already in the bank (pending or approved), from the hours records. */
export function bankedOvertimeDays(hourCompensations, employeeId) {
  return new Set((hourCompensations || [])
    .filter((h) => String(h.employeeId) === String(employeeId) && h.type === 'bolsa' && h.status !== 'rejected'
      && String(h.reason || '').startsWith('Horas extra del fichaje'))
    .map((h) => h.date));
}

export function mapCorrection(row) {
  return {
    id: row.id,
    employeeId: row.employee_id,
    targetEntryId: row.target_entry_id || null,
    kind: row.kind,
    at: row.proposed_at || null,
    reason: row.reason,
    status: row.status,
    requestedBy: row.requested_by,
    reviewedBy: row.reviewed_by || null,
    reviewedAt: row.reviewed_at || null,
    reviewNote: row.review_note || '',
    createdAt: row.created_at,
  };
}

/** Corrections, newest first: the person's own, or everyone's for an admin (`status` filters). */
export async function fetchTimeCorrections(supabase, { employeeId, status, limit = 200 } = {}) {
  let query = supabase
    .from('time_corrections')
    .select('id, employee_id, target_entry_id, kind, proposed_at, reason, status, requested_by, reviewed_by, reviewed_at, review_note, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (employeeId) query = query.eq('employee_id', employeeId);
  if (status) query = query.eq('status', status);
  const { data, error } = await query;
  if (error) {
    console.error('fetchTimeCorrections:', error);
    return { error, missing: MISSING_TABLE.has(error.code) };
  }
  return { rows: data.map(mapCorrection) };
}

/**
 * Asks for a correction (an admin's is applied at once). `at` is an ISO instant (madridInstant),
 * not needed for 'void'. Resolves to { id } or { error }.
 */
export async function requestTimeCorrection(supabase, { kind, at, reason, targetEntryId, employeeId }) {
  const { data, error } = await supabase.rpc('request_time_correction', {
    p_kind: kind,
    p_at: kind === 'void' ? null : at,
    p_reason: reason,
    p_target_entry: targetEntryId || null,
    p_employee_id: employeeId || null,
  });
  if (error) {
    console.error('requestTimeCorrection:', error);
    return { error };
  }
  return { id: data };
}

export async function reviewTimeCorrection(supabase, id, approve, note) {
  const { error } = await supabase.rpc('review_time_correction', { p_id: id, p_approve: approve, p_note: note || null });
  if (error) console.error('reviewTimeCorrection:', error);
  return { error: error || null };
}

export async function cancelTimeCorrection(supabase, id) {
  const { error } = await supabase.rpc('cancel_time_correction', { p_id: id });
  if (error) console.error('cancelTimeCorrection:', error);
  return { error: error || null };
}

/** Schedules by name, or [FALLBACK_SCHEDULE] before the migration. null when the request fails. */
export async function fetchWorkSchedules(supabase) {
  // `*`: employee_id only exists after the personal_schedules migration
  const { data, error } = await supabase.from('work_schedules').select('*').order('name');
  if (error) {
    if (MISSING_TABLE.has(error.code)) return [FALLBACK_SCHEDULE];
    console.error('fetchWorkSchedules:', error);
    return null;
  }
  return data.map(mapSchedule);
}

/** Creates or updates a schedule (admins). Making one the default unsets the previous one first. */
export async function saveWorkSchedule(supabase, { id, name, days, toleranceMinutes, isDefault }) {
  const payload = { name: String(name || '').trim(), days, tolerance_minutes: Number(toleranceMinutes) || 0 };
  if (isDefault) {
    const { error } = await supabase.from('work_schedules').update({ is_default: false }).eq('is_default', true).neq('id', id || '00000000-0000-0000-0000-000000000000');
    if (error) { console.error('saveWorkSchedule:', error); return { error }; }
    payload.is_default = true;
  }
  const { data, error } = id
    ? await supabase.from('work_schedules').update(payload).eq('id', id).select().single()
    : await supabase.from('work_schedules').insert([payload]).select().single();
  if (error) {
    console.error('saveWorkSchedule:', error);
    return { error };
  }
  return { data: mapSchedule(data) };
}

/**
 * Assigns a shared schedule to a person (null = the default one). Admins only (guard_profile_update).
 * A personal schedule they had is removed (`hadPersonal`), so it does not linger unused.
 */
export async function assignWorkSchedule(supabase, employeeId, scheduleId, { hadPersonal = false } = {}) {
  if (hadPersonal) {
    const cleared = await clearPersonalSchedule(supabase, employeeId);
    if (cleared.error) return cleared;
  }
  const { error } = await supabase.from('profiles').update({ work_schedule_id: scheduleId || null }).eq('id', employeeId);
  if (error) console.error('assignWorkSchedule:', error);
  return { error: error || null };
}

/**
 * RR. HH. sets one person's own entry and exit times (and breaks) per weekday, without touching
 * the shared schedules: creates or updates their personal schedule and assigns it. `days` uses the
 * same shape as work_schedules.days. Resolves to { id } or { error }.
 */
export async function setPersonalSchedule(supabase, employeeId, days, toleranceMinutes, validFrom) {
  const problem = scheduleError(days);
  if (problem) return { error: { userFacing: true, message: problem } };
  if (!Object.keys(days || {}).length) return { error: { userFacing: true, message: 'Marca al menos un día de trabajo.' } };
  const { data, error } = await supabase.rpc('set_personal_schedule', {
    p_employee: employeeId,
    p_days: days,
    p_tolerance: toleranceMinutes == null || toleranceMinutes === '' ? null : Number(toleranceMinutes),
    // From today unless RR. HH. picks a later day (programmed change)
    ...(validFrom ? { p_valid_from: validFrom } : {}),
  });
  if (error) {
    console.error('setPersonalSchedule:', error);
    return { error };
  }
  return { id: data };
}

/** Back to the default schedule: the person's personal one is deleted. */
export async function clearPersonalSchedule(supabase, employeeId) {
  const { error } = await supabase.rpc('clear_personal_schedule', { p_employee: employeeId });
  if (error) console.error('clearPersonalSchedule:', error);
  return { error: error || null };
}

/** One line for a schedule's days: «L–J 08:00–17:00 · V 08:00–14:30». Consecutive equal days are joined. */
export function scheduleSummary(schedule) {
  const slots = WEEKDAYS.map((w) => ({ w, slot: schedule?.days?.[w.day] || schedule?.days?.[String(w.day)] })).filter((x) => x.slot);
  const groups = [];
  for (const { w, slot } of slots) {
    const text = `${slot.start}–${slot.end}`;
    const last = groups[groups.length - 1];
    if (last && last.text === text && last.to.day === w.day - 1) last.to = w;
    else groups.push({ from: w, to: w, text });
  }
  return groups.length
    ? groups.map((g) => `${g.from.short}${g.to.day !== g.from.day ? `–${g.to.short}` : ''} ${g.text}`).join(' · ')
    : 'Sin días de trabajo';
}

// ── Programmed schedule changes ───────────────────────────────────────────────────────────

/**
 * New hours for a shared schedule from a day (today or later). Today: the schedule changes now;
 * later: the change waits in the history and applies itself that day. Resolves to { error }.
 */
export async function changeWorkSchedule(supabase, { id, days, toleranceMinutes, validFrom }) {
  const problem = scheduleError(days);
  if (problem) return { error: { userFacing: true, message: problem } };
  const { error } = await supabase.rpc('change_work_schedule', {
    p_schedule: id, p_days: days, p_tolerance: Number(toleranceMinutes) || 0, p_valid_from: validFrom || null,
  });
  if (error) console.error('changeWorkSchedule:', error);
  return { error: error || null };
}

/**
 * Changes waiting for a later day: { schedules: { scheduleId: [{ validFrom, days }] }, people: { employeeId: [{ validFrom, scheduleId }] } }.
 */
export function pendingScheduleChanges({ versions = [], assignments = [] } = {}, today = madridDayKey()) {
  const schedules = {};
  for (const v of versions) if (v.validFrom > today) (schedules[v.scheduleId] ||= []).push(v);
  const people = {};
  for (const a of assignments) if (a.validFrom > today) (people[a.employeeId] ||= []).push(a);
  for (const list of [...Object.values(schedules), ...Object.values(people)]) list.sort((x, y) => x.validFrom.localeCompare(y.validFrom));
  return { schedules, people };
}

/** «lunes, 8 de diciembre» */
export const longDayLabel = (dayKey) => new Date(`${dayKey}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

// ── A day as a timeline ────────────────────────────────────────────────────────────────────

/**
 * The day's stretches for a timeline: [{ kind: 'work' | 'break' | 'stop' | 'stopWork', from, to, open }]
 * (ISO instants; an open one ends at `now` today). Events out of order are skipped, as in summarizeDay.
 */
export function daySegments(entries, { now = new Date(), dayKey } = {}) {
  const events = (entries || []).filter((e) => !e.voided).sort(byTime);
  const key = dayKey || (events[0] ? madridDayKey(events[0].at) : madridDayKey(now));
  const out = [];
  let state = 'off';
  let since = null;
  const close = (at) => { if (since) out.push({ kind: state === 'working' ? 'work' : state, from: since, to: at, open: false }); };
  for (const e of events) {
    if (e.kind === 'in' && state === 'off') { state = 'working'; since = e.at; }
    else if (e.kind === 'break_start' && state === 'working') { close(e.at); state = 'break'; since = e.at; }
    else if (e.kind === 'stop_start' && state === 'working') { close(e.at); state = e.stopType === 'work' ? 'stopWork' : 'stop'; since = e.at; }
    else if ((e.kind === 'break_end' && state === 'break') || (e.kind === 'stop_end' && (state === 'stop' || state === 'stopWork'))) { close(e.at); state = 'working'; since = e.at; }
    else if (e.kind === 'out' && state !== 'off') { close(e.at); state = 'off'; since = null; }
  }
  if (state !== 'off' && since && key === madridDayKey(now)) {
    out.push({ kind: state === 'working' ? 'work' : state, from: since, to: now.toISOString(), open: true });
  }
  return out;
}

/** Minutes after midnight (Spain) of an instant, for placing it on a day's timeline. */
export function madridMinutes(at) {
  const [h, m] = madridTime(at).split(':').map(Number);
  return h * 60 + m;
}

// ── Monthly sign-off ───────────────────────────────────────────────────────────────────────

const mapSignoff = (r) => ({
  id: r.id,
  employeeId: r.employee_id,
  month: r.month,
  signedAt: r.signed_at,
  signerName: r.signer_name,
  strokes: r.signature || null, // the signature as strokes (SignatureView draws them)
  summary: r.summary || {},
  source: r.source,
  outdated: !!r.outdated_at,
  outdatedAt: r.outdated_at || null,
});

/**
 * Signed months: the person's own (RLS), or everyone's for RR. HH. `month` (YYYY-MM-01) narrows it.
 * `withSignature` brings the signature image (only when it is going to be shown or printed).
 * [] before the migration; null on failure.
 */
export async function fetchMonthSignoffs(supabase, { employeeId, month, withSignature = false } = {}) {
  let query = supabase.from('time_month_signoffs')
    .select(`id, employee_id, month, signed_at, signer_name, summary, source, outdated_at${withSignature ? ', signature' : ''}`)
    .order('month', { ascending: false });
  if (employeeId) query = query.eq('employee_id', employeeId);
  if (month) query = query.eq('month', month);
  const { data, error } = await query;
  if (error) {
    if (MISSING_TABLE.has(error.code)) return [];
    console.error('fetchMonthSignoffs:', error);
    return null;
  }
  return data.map(mapSignoff);
}

/**
 * The person signs their record of a month already over. The server works out the summary from
 * the clock events and refuses a month with incomplete days. Resolves to { signoff } or { error }.
 */
export async function signTimeMonth(supabase, { month, strokes, signerName, source = 'web' }) {
  if (!isSignatureComplete(strokes)) return { error: { userFacing: true, message: 'Firma en el recuadro como lo harías en papel.' } };
  if (String(signerName || '').trim().length < 2) return { error: { userFacing: true, message: 'Escribe tu nombre completo para firmar.' } };
  const { data, error } = await supabase.rpc('sign_time_month', {
    p_month: month, p_strokes: strokes, p_signer_name: String(signerName).trim(), p_source: source,
  });
  if (error) {
    console.error('signTimeMonth:', error);
    return { error };
  }
  return { signoff: mapSignoff(Array.isArray(data) ? data[0] : data) };
}

/** A month can be signed once it is over (and every later day of it is closed). */
export const canSignMonth = (monthKey, today = madridDayKey()) => monthEnd(monthKey) < today;
