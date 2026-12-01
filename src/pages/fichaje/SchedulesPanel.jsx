import { useState } from 'react';
import { CalendarClock, Plus, Pencil, Star, UserCog, RotateCcw } from 'lucide-react';
import { Avatar, Button, Input, Modal, ConfirmModal } from '../../components/ui';
import { DeskPanel, DeskTable, CellStack, RowAction, RowActions, DeskEmpty, DeskSelect, TypeTile, StatusPill, DeskSearch } from '../../components/Desk';
import { FeedGroup, FeedItem, ItemAction, TouchEmpty, TouchButton, LeafIcon, Toolbar } from '../../components/Touch';
import {
  WEEKDAYS, weeklyMinutes, formatMinutes, scheduleError, scheduleSummary, resolveSchedule,
  saveWorkSchedule, assignWorkSchedule, setPersonalSchedule, clearPersonalSchedule,
  changeWorkSchedule, pendingScheduleChanges, longDayLabel, madridDayKey,
} from '../../../shared/services/timeTracking.js';
import { toUserMessage } from '../../../shared/utils/errors.js';
import { supabase } from '../../utils/supabase';
import styles from './Fichaje.module.scss';

const blankDays = () => Object.fromEntries(WEEKDAYS.map((w) => [w.day, { on: w.day <= 5, start: '08:00', end: w.day === 5 ? '14:30' : '17:00', break: w.day === 5 ? 0 : 60 }]));
const toForm = (s, extra = {}) => ({
  id: s?.id || null,
  validFrom: madridDayKey(),
  name: s?.name || '',
  tolerance: String(s?.toleranceMinutes ?? 10),
  isDefault: !!s?.isDefault,
  days: s
    ? Object.fromEntries(WEEKDAYS.map((w) => {
      const slot = s.days?.[w.day] || s.days?.[String(w.day)];
      return [w.day, slot ? { on: true, start: slot.start, end: slot.end, break: slot.break ?? 0 } : { on: false, start: '08:00', end: '17:00', break: 60 }];
    }))
    : blankDays(),
  ...extra,
});
const formDays = (form) => Object.fromEntries(Object.entries(form.days).filter(([, d]) => d.on)
  .map(([k, d]) => [k, { start: d.start, end: d.end, break: Number(d.break) || 0 }]));
const fold = (v) => String(v || '').toLocaleLowerCase('es');

/**
 * Horarios (RR. HH.). Two levels:
 *  - Shared schedules (Jornada general, Tarde…): the hours of each weekday, the break and the
 *    tolerance a day can differ by without counting as overtime or a shortfall; one is the default.
 *  - Each person's schedule: a shared one, or their own entry and exit times
 *    (set_personal_schedule), changed here without touching anyone else's.
 * Time worked is always compared with the person's schedule.
 */
export default function SchedulesPanel({ touch, schedules, employees, resolver, history, onChanged, onEmployeesChanged, announce }) {
  const today = madridDayKey();
  // Changes RR. HH. programmed for a later day (they apply themselves that day)
  const pending = pendingScheduleChanges(history, today);
  // The schedule each person has today (from the history when there is one)
  const currentOf = (emp) => (resolver ? resolver(emp, today) : resolveSchedule(schedules, emp));
  const [form, setForm] = useState(null); // a shared schedule, or { person } for someone's own
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [assigning, setAssigning] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [query, setQuery] = useState('');

  const editable = schedules.some((s) => s.id);
  const shared = schedules.filter((s) => s.id && !s.employeeId);
  const defaultId = shared.find((s) => s.isDefault)?.id || null;
  // Their personal schedule in force (an archived one only keeps the days it applied to)
  const personalOf = (emp) => {
    const current = currentOf(emp);
    return current?.employeeId && String(current.employeeId) === String(emp.id) ? current : null;
  };
  // «Desde el lunes 8 de diciembre: L–V 09:00–17:00», for what waits for a later day
  const pendingText = (scheduleId, emp) => {
    const lines = [];
    for (const v of pending.schedules[scheduleId] || []) lines.push(`Desde el ${longDayLabel(v.validFrom)}: ${scheduleSummary(v)}`);
    for (const a of (emp && pending.people[emp.id]) || []) {
      const target = schedules.find((s) => s.id === a.scheduleId);
      const version = (pending.schedules[a.scheduleId] || []).find((v) => v.validFrom === a.validFrom);
      lines.push(`Desde el ${longDayLabel(a.validFrom)}: ${target?.employeeId ? 'horario personalizado' : `«${target?.name || 'otro horario'}»`}${version ? ` (${scheduleSummary(version)})` : ''}`);
    }
    return [...new Set(lines)].join(' · ');
  };
  const usage = (id) => employees.filter((e) => (e.workScheduleId || defaultId) === id).length;
  const refresh = () => { onChanged?.(); onEmployeesChanged?.(); };

  const setDay = (day, patch) => setForm((f) => ({ ...f, days: { ...f.days, [day]: { ...f.days[day], ...patch } } }));

  const save = async () => {
    if (saving) return;
    const days = formDays(form);
    if (!Object.keys(days).length) { setError('Marca al menos un día de trabajo.'); return; }
    const problem = scheduleError(days);
    if (problem) { setError(problem); return; }
    const tolerance = Number(form.tolerance);
    if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 120) { setError('La tolerancia debe estar entre 0 y 120 minutos.'); return; }

    if (form.person) {
      setSaving(true);
      if (form.validFrom < today) { setSaving(false); setError('Elige hoy o un día posterior.'); return; }
      const res = await setPersonalSchedule(supabase, form.person.id, days, tolerance, form.validFrom);
      setSaving(false);
      if (res.error) { setError(toUserMessage(res.error)); return; }
      announce?.('✅', form.validFrom > today
        ? `Cambio programado: desde el ${longDayLabel(form.validFrom)}, ${form.person.name} tendrá ${scheduleSummary({ days })}.`
        : `Horario de ${form.person.name} actualizado: ${scheduleSummary({ days })}.`);
      setForm(null);
      refresh();
      return;
    }

    const name = form.name.trim();
    if (!name) { setError('Pon un nombre al horario.'); return; }
    if (schedules.some((s) => s.id !== form.id && s.name.localeCompare(name, 'es', { sensitivity: 'base' }) === 0)) { setError('Ya hay un horario con ese nombre.'); return; }
    if (form.id && form.validFrom < today) { setError('Elige hoy o un día posterior.'); return; }
    setSaving(true);
    const original = schedules.find((s) => s.id === form.id);
    let res;
    if (!original) {
      res = await saveWorkSchedule(supabase, { id: null, name, days, toleranceMinutes: tolerance, isDefault: form.isDefault });
    } else {
      // Name and default now; the hours from the chosen day (they never rewrite past days)
      res = await saveWorkSchedule(supabase, { id: original.id, name, days: original.days, toleranceMinutes: original.toleranceMinutes, isDefault: form.isDefault });
      const hoursChanged = JSON.stringify(days) !== JSON.stringify(formDays(toForm(original))) || tolerance !== original.toleranceMinutes;
      if (!res.error && hoursChanged) res = await changeWorkSchedule(supabase, { id: original.id, days, toleranceMinutes: tolerance, validFrom: form.validFrom });
    }
    setSaving(false);
    if (res.error) { setError(toUserMessage(res.error)); return; }
    announce?.('✅', !original ? 'Horario creado.' : form.validFrom > today ? `Cambio programado desde el ${longDayLabel(form.validFrom)}.` : 'Horario guardado.');
    setForm(null);
    onChanged?.();
  };

  const assign = async (emp, scheduleId) => {
    const personal = personalOf(emp);
    if (!personal && (emp.workScheduleId || defaultId) === scheduleId) return;
    setAssigning(emp.id);
    const res = await assignWorkSchedule(supabase, emp.id, scheduleId === defaultId ? null : scheduleId, { hadPersonal: !!personal });
    setAssigning(null);
    if (res.error) { announce?.('❌', toUserMessage(res.error), 7000); return; }
    announce?.('✅', `Horario de ${emp.name} actualizado.`);
    refresh();
  };

  // Their own times, starting from the schedule they have now
  const editPerson = (emp) => {
    const current = currentOf(emp);
    setForm(toForm(current, { id: null, person: emp, name: '' }));
    setError('');
  };

  const askClear = (emp) => setConfirm({
    title: 'Volver al horario general',
    message: `${emp.name} dejará de tener su horario personalizado y pasará al predeterminado. Sus fichajes no cambian; sus horas previstas se calcularán con el horario general.`,
    action: async () => {
      const res = await clearPersonalSchedule(supabase, emp.id);
      if (res.error) { announce?.('❌', toUserMessage(res.error), 7000); return; }
      announce?.('↩️', `${emp.name} vuelve al horario general.`);
      refresh();
    },
  });

  const daysText = (s) => WEEKDAYS.filter((w) => s.days?.[w.day] || s.days?.[String(w.day)]).map((w) => w.short).join(' ');
  const options = shared.map((s) => ({ value: s.id, label: s.isDefault ? `${s.name} (predeterminado)` : s.name }));
  const people = [...employees]
    .filter((e) => !query.trim() || [e.name, e.dept].some((v) => fold(v).includes(fold(query.trim()))))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es'));

  const list = !editable ? (
    touch
      ? <TouchEmpty compact icon={CalendarClock} title="Horarios no disponibles" text="Falta aplicar la migración del fichaje en Supabase. Mientras, se usa el horario de siempre." />
      : <DeskEmpty icon={CalendarClock} title="Horarios no disponibles" text="Falta aplicar la migración del fichaje en Supabase. Mientras, se usa el horario de siempre." />
  ) : touch ? (
    <FeedGroup title="Horarios compartidos">
      {shared.map((s) => (
        <FeedItem key={s.id}
          lead={<LeafIcon icon={CalendarClock} tone={s.isDefault ? 'accent' : 'neutral'} />}
          title={s.name}
          meta={`${formatMinutes(weeklyMinutes(s))} a la semana · ${daysText(s)}`}
          status={s.isDefault ? { tone: 'accent', text: 'Predeterminado' } : undefined}
          details={[
            ...WEEKDAYS.map((w) => {
              const slot = s.days?.[w.day] || s.days?.[String(w.day)];
              return { label: w.label, value: slot ? `${slot.start}–${slot.end}${slot.break ? ` · pausa ${slot.break} min` : ''}` : 'Libre' };
            }),
            { label: 'Tolerancia', value: `${s.toleranceMinutes} min` },
            { label: 'Personas', value: String(usage(s.id)) },
          ]}
          actions={<ItemAction icon={Pencil} tone="accent" onClick={() => { setForm(toForm(s)); setError(''); }}>Editar</ItemAction>}
        />
      ))}
    </FeedGroup>
  ) : (
    <DeskTable label="Horarios compartidos" head={[{ label: 'Horario' }, { label: 'Días y horas' }, { label: 'Horas semanales' }, { label: 'Tolerancia' }, { label: 'Personas' }, { label: 'Acciones', end: true }]}>
      {shared.map((s) => (
        <tr key={s.id}>
          <td><CellStack lead={<TypeTile icon={CalendarClock} tone={s.isDefault ? 'accent' : 'neutral'} />} title={s.name} sub={s.isDefault ? 'Predeterminado' : undefined} /></td>
          <td><CellStack title={scheduleSummary(s)} sub={pendingText(s.id) || undefined} /></td>
          <td className={styles.num}>{formatMinutes(weeklyMinutes(s))}</td>
          <td className={styles.num}>{s.toleranceMinutes} min</td>
          <td className={styles.num}>{usage(s.id)}</td>
          <td><RowAction icon={Pencil} onClick={() => { setForm(toForm(s)); setError(''); }}>Editar</RowAction></td>
        </tr>
      ))}
    </DeskTable>
  );

  const personRows = people.map((emp) => {
    const personal = personalOf(emp);
    const current = currentOf(emp);
    return { emp, personal, current, next: pendingText(personal?.id, emp) };
  });

  const assignment = editable && (touch ? (
    <>
      <Toolbar search={{ label: 'Buscar personas', icon: UserCog, value: query, onChange: setQuery, placeholder: 'Buscar persona' }} />
      <FeedGroup title="Horario de cada persona">
        {personRows.map(({ emp, personal, current, next }) => (
          <FeedItem key={emp.id}
            lead={<Avatar initials={emp.avatar} src={emp.avatarUrl} size={40} />}
            title={emp.name}
            meta={next ? `${scheduleSummary(current)} · ${next}` : scheduleSummary(current)}
            status={personal ? { tone: 'purple', text: 'Personalizado' } : undefined}
            details={[
              { label: 'Horario', value: personal ? 'Personalizado' : current.name, wide: true },
              ...WEEKDAYS.map((w) => {
                const slot = current.days?.[w.day] || current.days?.[String(w.day)];
                return { label: w.label, value: slot ? `${slot.start}–${slot.end}${slot.break ? ` · pausa ${slot.break} min` : ''}` : 'Libre' };
              }),
            ]}
            actions={(
              <>
                <ItemAction icon={UserCog} tone="accent" disabled={assigning === emp.id} onClick={() => editPerson(emp)}>Cambiar entrada y salida</ItemAction>
                {personal && <ItemAction icon={RotateCcw} disabled={assigning === emp.id} onClick={() => askClear(emp)}>Volver al general</ItemAction>}
                {options.filter((o) => personal || o.value !== (emp.workScheduleId || defaultId)).map((o) => (
                  <ItemAction key={o.value} disabled={assigning === emp.id} onClick={() => assign(emp, o.value)}>Usar «{o.label}»</ItemAction>
                ))}
              </>
            )}
          />
        ))}
      </FeedGroup>
    </>
  ) : (
    <DeskPanel flush title="Horario de cada persona"
      sub="Elige un horario compartido o cambia la entrada y la salida solo para esa persona"
      tools={<DeskSearch label="Buscar personas" value={query} onChange={setQuery} placeholder="Buscar persona" />}>
      <DeskTable label="Horario de cada persona" head={[{ label: 'Persona' }, { label: 'Entrada y salida' }, { label: 'Horario' }, { label: 'Acciones', end: true }]}>
        {personRows.map(({ emp, personal, current, next }) => (
          <tr key={emp.id}>
            <td><CellStack lead={<Avatar initials={emp.avatar} src={emp.avatarUrl} size={30} />} title={emp.name} sub={emp.dept} /></td>
            <td>
              <CellStack title={scheduleSummary(current)} sub={next || `${formatMinutes(weeklyMinutes(current))} a la semana`} />
            </td>
            <td>
              {personal
                ? <StatusPill tone="purple">Personalizado</StatusPill>
                : <DeskSelect label={`Horario de ${emp.name}`} value={emp.workScheduleId || defaultId} onChange={(v) => assign(emp, v)} options={options} />}
            </td>
            <td>
              <RowActions>
                <RowAction icon={UserCog} tone="accent" disabled={assigning === emp.id} onClick={() => editPerson(emp)}>Cambiar entrada y salida</RowAction>
                {personal && <RowAction iconOnly icon={RotateCcw} onClick={() => askClear(emp)} label={`Volver al horario general: ${emp.name}`} />}
              </RowActions>
            </td>
          </tr>
        ))}
      </DeskTable>
    </DeskPanel>
  ));

  const newButton = editable && (touch
    ? <TouchButton primary icon={Plus} onClick={() => { setForm(toForm(null)); setError(''); }}>Nuevo horario</TouchButton>
    : <Button icon={Plus} onClick={() => { setForm(toForm(null)); setError(''); }}>Nuevo horario</Button>);

  const isPerson = !!form?.person;
  return (
    <>
      {touch ? (
        <section className={styles.page} aria-label="Horarios">
          <div className={styles.sectionBar}><p>Las horas trabajadas se comparan con el horario de cada persona.</p>{newButton}</div>
          {list}
          {assignment}
        </section>
      ) : (
        <>
          <DeskPanel flush title="Horarios compartidos" sub="Las horas trabajadas se comparan con el horario de cada persona" tools={newButton}>{list}</DeskPanel>
          {assignment}
        </>
      )}

      <Modal open={!!form} onClose={saving ? undefined : () => setForm(null)}
        title={isPerson ? `Horario de ${form.person.name}` : form?.id ? 'Editar horario' : 'Nuevo horario'}>
        {form && (
          <form className={styles.form} onSubmit={(e) => { e.preventDefault(); save(); }}>
            {isPerson ? (
              <p className={styles.hint}>
                Cambia la hora de entrada y de salida (y la pausa) de cada día solo para {form.person.name}. El resto del equipo no cambia.
                Elige desde qué día vale: los días anteriores conservan el horario que tenían, y sus fichajes no cambian.
              </p>
            ) : (
              <>
                <Input label="Nombre" value={form.name} maxLength={80} required onChange={(v) => { setForm({ ...form, name: v }); setError(''); }} />
                {form.id && <p className={styles.hint}>Las horas nuevas valen desde el día que elijas para quien tenga este horario; los días anteriores conservan las que tenían.</p>}
              </>
            )}
            <div className={styles.scheduleDays} role="group" aria-label="Días de trabajo">
              {WEEKDAYS.map((w) => {
                const d = form.days[w.day];
                return (
                  <div key={w.day} className={styles.scheduleDay}>
                    <label><input type="checkbox" checked={d.on} onChange={(e) => { setDay(w.day, { on: e.target.checked }); setError(''); }} />{w.label}</label>
                    <label className={styles.fieldLabel}>Entrada<input type="time" value={d.start} disabled={!d.on} onChange={(e) => { setDay(w.day, { start: e.target.value }); setError(''); }} /></label>
                    <label className={styles.fieldLabel}>Salida<input type="time" value={d.end} disabled={!d.on} onChange={(e) => { setDay(w.day, { end: e.target.value }); setError(''); }} /></label>
                    <label className={styles.fieldLabel}>Pausa (min)<input type="number" min={0} max={600} step={5} value={d.break} disabled={!d.on} onChange={(e) => { setDay(w.day, { break: e.target.value }); setError(''); }} /></label>
                  </div>
                );
              })}
            </div>
            <p className={styles.hint} aria-live="polite">
              {(() => {
                const days = formDays(form);
                return scheduleError(days) ? '' : `${scheduleSummary({ days })} · ${formatMinutes(weeklyMinutes({ days }))} a la semana`;
              })()}
            </p>
            {(form.person || form.id) && (
              <Input label="Aplicar desde" type="date" value={form.validFrom} min={today} required
                onChange={(v) => { setForm({ ...form, validFrom: v || today }); setError(''); }}
                hint={form.validFrom > today ? `Hasta el ${longDayLabel(form.validFrom)} sigue el horario actual.` : 'Desde hoy.'} />
            )}
            <Input label="Tolerancia (minutos)" type="number" value={form.tolerance} onChange={(v) => setForm({ ...form, tolerance: v })}
              hint="Diferencia diaria que no cuenta como horas extra ni como falta." />
            {!isPerson && (
              <label className={styles.check}>
                <input type="checkbox" checked={form.isDefault} onChange={(e) => setForm({ ...form, isDefault: e.target.checked })} />
                <Star size={16} aria-hidden="true" /> Horario predeterminado (para quien no tenga otro)
              </label>
            )}
            {error && <p className={styles.formError} role="alert">{error}</p>}
            <div className={styles.formActions}>
              <Button variant="ghost" onClick={() => setForm(null)} disabled={saving}>Cancelar</Button>
              <Button type="submit" loading={saving}>{isPerson ? 'Guardar su horario' : form.id ? 'Guardar' : 'Crear horario'}</Button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmModal isOpen={!!confirm} onClose={() => setConfirm(null)} onConfirm={confirm?.action}
        title={confirm?.title} message={confirm?.message} confirmText="Volver al general" isDanger={false} icon={RotateCcw} />
    </>
  );
}
