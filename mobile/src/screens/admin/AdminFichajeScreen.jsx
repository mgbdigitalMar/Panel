// Fichaje for RR. HH. in the app (the web's Fichaje → Equipo / Horarios / Festivos): who is working
// today, each person's entry and exit times (from today or a later day) and the holidays.
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { UserCog, CalendarHeart, Sparkles, Plus, Trash2, RotateCcw, Clock, ChevronLeft, ChevronRight } from 'lucide-react-native';
import { toUserMessage } from '@shared/utils/errors.js';
import {
  FALLBACK_SCHEDULE, WEEKDAYS, CLOCK_STATES, HOLIDAY_SCOPES,
  fetchTimeEntries, fetchWorkSchedules, fetchScheduleHistory, fetchHolidays, makeScheduleResolver, holidayMap,
  pendingScheduleChanges, summarizeRange, clockState, scheduleSummary, scheduleError, weeklyMinutes, formatMinutes,
  setPersonalSchedule, clearPersonalSchedule, addHolidays, deleteHoliday, nationalHolidays, longDayLabel,
  madridDayKey, madridTime,
} from '@shared/services/timeTracking.js';
import { supabase } from '../../lib/supabase';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useData } from '../../context/DataContext';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { Screen } from '../../components/common/Screen';
import { Header } from '../../components/common/Header';
import { GlassCard } from '../../components/common/GlassCard';
import { GlassButton } from '../../components/common/GlassButton';
import { GlassInput, DateField, TimeField } from '../../components/common/GlassInput';
import { PressScale } from '../../components/common/Pressable';
import { Tag } from '../../components/common/StatusBadge';
import { T } from '../../components/common/Text';
import { Avatar, ChipRail, EmptyState, Loading, Segmented, Sheet, Checkbox, Stepper, Banner } from '../../components/common/UI';

const TONE = { neutral: 'neutral', success: 'green', warning: 'amber', accent: 'accent', purple: 'purple' };
const dayLabel = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function toDays(schedule) {
  return Object.fromEntries(WEEKDAYS.map((w) => {
    const slot = schedule?.days?.[w.day] || schedule?.days?.[String(w.day)];
    return [w.day, slot ? { on: true, start: slot.start, end: slot.end, break: Number(slot.break) || 0 } : { on: false, start: '08:00', end: '17:00', break: 60 }];
  }));
}

/** One person's entry and exit times per weekday, from today or a later day. Remounted on each opening. */
function ScheduleSheet({ visible, onClose, person, current, personal, onDone }) {
  const { colors } = useTheme();
  const confirm = useConfirm();
  const today = madridDayKey();
  const [days, setDays] = useState(() => toDays(current));
  const [tolerance, setTolerance] = useState(current?.toleranceMinutes ?? 10);
  const [validFrom, setValidFrom] = useState(today);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const setDay = (day, patch) => { setDays((d) => ({ ...d, [day]: { ...d[day], ...patch } })); setError(''); };

  const chosen = Object.fromEntries(Object.entries(days).filter(([, d]) => d.on).map(([k, d]) => [k, { start: d.start, end: d.end, break: d.break }]));
  const problem = !Object.keys(chosen).length ? 'Marca al menos un día de trabajo.' : scheduleError(chosen);

  const save = async () => {
    if (saving) return;
    if (problem) { setError(problem); return; }
    if (validFrom < today) { setError('Elige hoy o un día posterior.'); return; }
    setSaving(true);
    const res = await setPersonalSchedule(supabase, person.id, chosen, tolerance, validFrom);
    setSaving(false);
    if (res.error) { setError(toUserMessage(res.error)); return; }
    onDone(validFrom > today ? `Desde el ${longDayLabel(validFrom)}: ${scheduleSummary({ days: chosen })}` : `Horario de ${person.name} actualizado`);
    onClose();
  };

  const backToGeneral = async () => {
    if (!(await confirm({ title: 'Volver al horario general', message: `${person.name} pasará al horario predeterminado desde hoy. Sus fichajes no cambian.`, confirmText: 'Volver al general', tone: 'accent' }))) return;
    const res = await clearPersonalSchedule(supabase, person.id);
    if (res.error) { setError(toUserMessage(res.error)); return; }
    onDone(`${person.name} vuelve al horario general`);
    onClose();
  };

  return (
    <Sheet visible={visible} onClose={saving ? () => {} : onClose} title={person ? `Horario de ${person.name}` : 'Horario'}
      footer={<GlassButton title={validFrom > today ? 'Programar el cambio' : 'Guardar su horario'} size="lg" loading={saving} onPress={save} />}>
      <View style={{ gap: 12 }}>
        <T size={13.5} color={colors.text2}>Solo para esta persona: el resto del equipo no cambia. Los días anteriores conservan el horario que tenían.</T>
        {WEEKDAYS.map((w) => {
          const d = days[w.day];
          return (
            <GlassCard key={w.day} padding={12} style={{ gap: 8 }}>
              <Checkbox checked={d.on} onChange={(on) => setDay(w.day, { on })} label={w.label} />
              {d.on ? (
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TimeField label="Entrada" value={d.start} onChange={(v) => setDay(w.day, { start: v })} style={{ flex: 1 }} />
                    <TimeField label="Salida" value={d.end} onChange={(v) => setDay(w.day, { end: v })} style={{ flex: 1 }} />
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <T size={13} color={colors.text2}>Pausa</T>
                    <Stepper value={d.break} min={0} max={240} step={5} format={(v) => `${v} min`} label={`Pausa del ${w.label}`} onChange={(v) => setDay(w.day, { break: v })} />
                  </View>
                </View>
              ) : null}
            </GlassCard>
          );
        })}
        {!problem ? <T size={13} color={colors.text3}>{scheduleSummary({ days: chosen })} · {formatMinutes(weeklyMinutes({ days: chosen }))} a la semana</T> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <T size={13} color={colors.text2}>Tolerancia diaria</T>
          <Stepper value={tolerance} min={0} max={120} step={5} format={(v) => `${v} min`} label="Tolerancia" onChange={setTolerance} />
        </View>
        <DateField label="Aplicar desde" value={validFrom} onChange={(v) => { setValidFrom(v); setError(''); }} minimumDate={new Date()} required />
        {validFrom > today ? <T size={12.5} color={colors.text3}>Hasta el {longDayLabel(validFrom)} sigue con el horario actual.</T> : null}
        {error ? <T size={13.5} weight="semibold" color={colors.dangerFg} accessibilityRole="alert">{error}</T> : null}
        {personal ? <GlassButton title="Volver al horario general" icon={RotateCcw} variant="ghost" onPress={backToGeneral} /> : null}
      </View>
    </Sheet>
  );
}

/** Add one holiday (regional, local or company). Remounted on each opening. */
function HolidaySheet({ visible, onClose, year, taken, onDone }) {
  const { colors } = useTheme();
  const [date, setDate] = useState(`${year}-01-01`);
  const [name, setName] = useState('');
  const [scope, setScope] = useState('local');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving) return;
    if (!name.trim()) { setError('Escribe el nombre del festivo.'); return; }
    if (taken.has(date)) { setError('Ese día ya es festivo.'); return; }
    setSaving(true);
    const res = await addHolidays(supabase, [{ date, name, scope }]);
    setSaving(false);
    if (res.error) { setError(toUserMessage(res.error)); return; }
    onDone(`Festivo añadido: ${name.trim()}`);
    onClose();
  };
  return (
    <Sheet visible={visible} onClose={saving ? () => {} : onClose} title="Añadir festivo"
      footer={<GlassButton title="Añadir festivo" size="lg" loading={saving} onPress={save} />}>
      <View style={{ gap: 12 }}>
        <DateField label="Fecha" value={date} onChange={(v) => { setDate(v); setError(''); }} required />
        <GlassInput label="Nombre" value={name} onChangeText={(v) => { setName(v); setError(''); }} maxLength={80} required placeholder="Por ejemplo: San Isidro" />
        <T size={13} weight="medium">Ámbito</T>
        <ChipRail value={scope} onChange={setScope} options={Object.entries(HOLIDAY_SCOPES).map(([value, label]) => ({ value, label }))} />
        {error ? <T size={13.5} weight="semibold" color={colors.dangerFg} accessibilityRole="alert">{error}</T> : null}
      </View>
    </Sheet>
  );
}

export default function AdminFichajeScreen() {
  const { colors } = useTheme();
  const toast = useToast();
  const confirm = useConfirm();
  const { employees = [], refreshEmployees } = useAuth();
  const { personalDays = [] } = useData();
  const today = madridDayKey();
  const [tab, setTab] = useState('team');
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const [reload, setReload] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState({ loaded: false, error: false, entries: [], schedules: [FALLBACK_SCHEDULE], history: { versions: [], assignments: [] }, holidays: [] });
  const [scheduleFor, setScheduleFor] = useState(null); // { person, key }
  const [holidayOpen, setHolidayOpen] = useState(0); // >0: open (also its key)

  useEffect(() => {
    let live = true;
    Promise.all([
      fetchTimeEntries(supabase, { from: today, to: today }),
      fetchWorkSchedules(supabase),
      fetchScheduleHistory(supabase),
      fetchHolidays(supabase),
    ]).then(([entries, schedules, history, holidays]) => {
      if (!live) return;
      setData({
        loaded: true,
        error: !!entries.error,
        entries: entries.rows || [],
        schedules: schedules?.length ? schedules : [FALLBACK_SCHEDULE],
        history: history.error ? { versions: [], assignments: [] } : { versions: history.versions, assignments: history.assignments },
        holidays: holidays || [],
      });
      setRefreshing(false);
    });
    return () => { live = false; };
  }, [today, reload]);

  const refreshAll = () => setReload((n) => n + 1);
  const done = (msg) => { toast.success(msg); refreshAll(); refreshEmployees?.(); };
  const resolver = useMemo(() => makeScheduleResolver({ schedules: data.schedules, ...data.history }), [data]);
  const holidays = useMemo(() => holidayMap(data.holidays), [data.holidays]);
  const pending = useMemo(() => pendingScheduleChanges(data.history, today), [data.history, today]);
  const people = useMemo(() => [...employees].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es')), [employees]);

  const teamRows = useMemo(() => people.map((emp) => {
    const own = data.entries.filter((e) => String(e.employeeId) === String(emp.id));
    const off = personalDays.filter((p) => p.status === 'approved' && String(p.employeeId) === String(emp.id)).map((p) => p.date);
    const [d] = summarizeRange(own, { from: today, to: today, scheduleFor: (k) => resolver(emp, k), holidays, daysOff: off }).days;
    const st = clockState(own);
    const noShow = d.expectedMinutes > 0 && !d.events.length;
    return { emp, d, st, noShow };
  }), [people, data.entries, personalDays, resolver, holidays, today]);
  const count = (fn) => teamRows.filter(fn).length;

  const yearHolidays = data.holidays.filter((h) => h.date.startsWith(String(year)));
  const taken = new Set(data.holidays.map((h) => h.date));
  const addNational = async () => {
    const missing = nationalHolidays(year).filter((h) => !taken.has(h.date));
    if (!missing.length) { toast.success(`Las fiestas nacionales de ${year} ya están añadidas`); return; }
    if (!(await confirm({
      title: `Fiestas nacionales de ${year}`,
      message: `${missing.map((h) => `${dayLabel(h.date)}: ${h.name}`).join('\n')}\n\nRevisa las que caen en domingo (algunas comunidades las trasladan al lunes) y añade aparte las autonómicas y locales.`,
      confirmText: `Añadir ${missing.length}`, tone: 'accent',
    }))) return;
    const res = await addHolidays(supabase, missing);
    if (res.error) toast.error(toUserMessage(res.error));
    else done(`${res.added} festivos nacionales añadidos`);
  };
  const removeHoliday = async (h) => {
    if (!(await confirm({ title: 'Quitar festivo', message: `${h.name} (${dayLabel(h.date)}) volverá a ser laborable.`, confirmText: 'Quitar' }))) return;
    const res = await deleteHoliday(supabase, h.id);
    if (res.error) toast.error(toUserMessage(res.error));
    else done(`Festivo quitado: ${h.name}`);
  };

  const editing = scheduleFor?.person;
  const editingCurrent = editing ? resolver(editing, today) : null;

  return (
    <Screen onRefresh={() => { setRefreshing(true); refreshAll(); }} refreshing={refreshing}>
      <Header back eyebrow="Administración" title="Fichaje del equipo" />
      <Segmented value={tab} onChange={setTab} options={[
        { value: 'team', label: 'Hoy' }, { value: 'schedules', label: 'Horarios' }, { value: 'holidays', label: 'Festivos' },
      ]} />

      {!data.loaded ? <Loading /> : data.error && tab === 'team' ? (
        <EmptyState icon={Clock} title="No se han podido cargar los fichajes" message="Si acabas de actualizar, puede que falte aplicar la migración del fichaje." action={<GlassButton title="Reintentar" size="sm" onPress={refreshAll} />} />
      ) : tab === 'team' ? (
        <>
          {holidays[today] ? <Banner tone="accent" title="Hoy es festivo">{holidays[today]}</Banner> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {[
              ['Trabajando', count((r) => r.st.state === 'working')],
              ['En pausa', count((r) => r.st.state === 'break' || r.st.state === 'stop')],
              ['Sin fichar', count((r) => r.noShow)],
              ['Terminada', count((r) => r.st.state === 'done')],
            ].map(([label, value]) => (
              <GlassCard key={label} padding={12} style={{ flexBasis: '47%', flexGrow: 1, gap: 2 }}>
                <T size={12} weight="semibold" color={colors.text3}>{label}</T>
                <T size={20} weight="bold">{value}</T>
              </GlassCard>
            ))}
          </View>
          <GlassCard padding={0}>
            {teamRows.map(({ emp, d, st, noShow }, i) => {
              const status = noShow ? ['Sin fichar', 'amber'] : [CLOCK_STATES[st.state].label, TONE[CLOCK_STATES[st.state].tone]];
              return (
                <View key={emp.id} accessible accessibilityLabel={`${emp.name}: ${status[0]}, ${formatMinutes(d.workedMinutes)} trabajadas`}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderTopWidth: i ? 1 : 0, borderTopColor: colors.divider }}>
                  <Avatar name={emp.name} initials={emp.avatar} src={emp.avatarUrl} size={38} />
                  <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
                    <T size={14.5} weight="semibold" numberOfLines={1}>{emp.name}</T>
                    <T size={12.5} color={colors.text3} numberOfLines={1}>
                      {d.firstIn ? `Entrada ${madridTime(d.firstIn)} · ` : ''}{formatMinutes(d.workedMinutes)}{d.expectedMinutes ? ` de ${formatMinutes(d.expectedMinutes)}` : ''}
                    </T>
                  </View>
                  <Tag label={status[0]} tone={status[1]} />
                </View>
              );
            })}
          </GlassCard>
        </>
      ) : tab === 'schedules' ? (
        <GlassCard padding={0}>
          {people.map((emp, i) => {
            const current = resolver(emp, today);
            const personal = current?.employeeId && String(current.employeeId) === String(emp.id);
            const next = (pending.people[emp.id] || [])[0] || (personal ? (pending.schedules[current.id] || [])[0] : null);
            return (
              <PressScale key={emp.id} scaleTo={0.985} onPress={() => setScheduleFor({ person: emp, key: Date.now() })} accessibilityRole="button"
                accessibilityLabel={`${emp.name}: ${scheduleSummary(current)}. Pulsa para cambiar su entrada y salida`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 60, borderTopWidth: i ? 1 : 0, borderTopColor: colors.divider }}>
                <Avatar name={emp.name} initials={emp.avatar} src={emp.avatarUrl} size={38} />
                <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
                  <T size={14.5} weight="semibold" numberOfLines={1}>{emp.name}</T>
                  <T size={12.5} color={colors.text3} numberOfLines={2}>{scheduleSummary(current)}</T>
                  {next ? <T size={12} color={colors.accentFg} numberOfLines={1}>Cambio programado desde el {longDayLabel(next.validFrom)}</T> : null}
                </View>
                {personal ? <Tag label="Personalizado" tone="purple" /> : <UserCog size={18} color={colors.text3} />}
              </PressScale>
            );
          })}
        </GlassCard>
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <PressScale onPress={() => setYear((y) => y - 1)} accessibilityRole="button" accessibilityLabel="Año anterior"
              style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.glassStrong }}>
              <ChevronLeft size={20} color={colors.text} />
            </PressScale>
            <T size={18} weight="semibold" accessibilityRole="header">Festivos de {year}</T>
            <PressScale onPress={() => setYear((y) => y + 1)} accessibilityRole="button" accessibilityLabel="Año siguiente"
              style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.glassStrong }}>
              <ChevronRight size={20} color={colors.text} />
            </PressScale>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <GlassButton title="Nacionales" icon={Sparkles} variant="glass" size="sm" onPress={addNational} style={{ flex: 1 }} />
            <GlassButton title="Añadir" icon={Plus} size="sm" onPress={() => setHolidayOpen((n) => n + 1)} style={{ flex: 1 }} />
          </View>
          {yearHolidays.length ? (
            <GlassCard padding={0}>
              {yearHolidays.map((h, i) => (
                <View key={h.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderTopWidth: i ? 1 : 0, borderTopColor: colors.divider }}>
                  <CalendarHeart size={20} color={colors.accentFg} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <T size={14.5} weight="semibold">{h.name}</T>
                    <T size={12.5} color={colors.text3} style={{ textTransform: 'capitalize' }}>{longDayLabel(h.date)} · {HOLIDAY_SCOPES[h.scope]}</T>
                  </View>
                  <PressScale onPress={() => removeHoliday(h)} accessibilityRole="button" accessibilityLabel={`Quitar ${h.name}`}
                    style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                    <Trash2 size={18} color={colors.dangerFg} />
                  </PressScale>
                </View>
              ))}
            </GlassCard>
          ) : (
            <EmptyState icon={CalendarHeart} title={`Sin festivos en ${year}`} message="Añade las fiestas nacionales de una vez y después las autonómicas y locales." />
          )}
        </>
      )}

      {editing ? (
        <ScheduleSheet key={`sched-${scheduleFor.key}`} visible onClose={() => setScheduleFor(null)} person={editing}
          current={editingCurrent} personal={!!(editingCurrent?.employeeId && String(editingCurrent.employeeId) === String(editing.id))} onDone={done} />
      ) : null}
      {holidayOpen ? (
        <HolidaySheet key={`hol-${holidayOpen}`} visible onClose={() => setHolidayOpen(0)} year={year} taken={taken} onDone={done} />
      ) : null}
    </Screen>
  );
}
