import { Avatar } from '../../components/ui';
import { daySegments, madridMinutes, madridTime, formatMinutes } from '../../../shared/services/timeTracking.js';
import styles from './Fichaje.module.scss';

const KIND = {
  work: { label: 'Trabajo', tone: 'work' },
  stopWork: { label: 'Parada por trabajo', tone: 'work' },
  break: { label: 'Descanso', tone: 'break' },
  stop: { label: 'Parada personal', tone: 'stop' },
};
const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
const hourLabel = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:00`;

/**
 * The team's day as one bar per person (RR. HH., «Equipo»): work, breaks and stops placed on the
 * day's hours over the person's schedule (the faint band), so who was in and when reads at a glance.
 * rows: [{ emp, entries, slot (schedule of the day: { start, end }), label }]
 */
export default function DayTimeline({ rows, dayKey, now = new Date(), onOpenPerson }) {
  // The window: from the earliest start to the latest end of schedules and events, by whole hours
  let from = 8 * 60;
  let to = 18 * 60;
  const prepared = rows.map((r) => {
    const segments = daySegments(r.entries, { now, dayKey });
    for (const s of segments) { from = Math.min(from, madridMinutes(s.from)); to = Math.max(to, madridMinutes(s.to)); }
    if (r.slot) { from = Math.min(from, toMin(r.slot.start)); to = Math.max(to, toMin(r.slot.end)); }
    return { ...r, segments };
  });
  from = Math.max(0, Math.floor(from / 60) * 60);
  to = Math.min(24 * 60, Math.ceil(to / 60) * 60);
  const span = Math.max(60, to - from);
  const pct = (min) => `${((Math.min(to, Math.max(from, min)) - from) / span) * 100}%`;
  const width = (a, b) => `${(Math.max(0, Math.min(to, b) - Math.max(from, a)) / span) * 100}%`;
  const hours = [];
  for (let m = from; m <= to; m += span > 12 * 60 ? 120 : 60) hours.push(m);

  return (
    <div className={styles.timelineDay}>
      <div className={styles.tlScale} aria-hidden="true">
        <span />
        <div>{hours.map((m) => <i key={m} style={{ left: pct(m) }}>{hourLabel(m)}</i>)}</div>
      </div>
      <ul className={styles.tlRows}>
        {prepared.map(({ emp, segments, slot, label }) => {
          const summary = segments.length
            ? segments.map((s) => `${KIND[s.kind].label} de ${madridTime(s.from)} a ${s.open ? 'ahora' : madridTime(s.to)}`).join('; ')
            : 'Sin fichajes';
          return (
            <li key={emp.id}>
              <button type="button" className={styles.tlWho} onClick={() => onOpenPerson?.(emp)} title={`Ver el mes de ${emp.name}`}>
                <Avatar initials={emp.avatar} src={emp.avatarUrl} size={26} />
                <span><strong>{emp.name}</strong><small>{label}</small></span>
              </button>
              <div className={styles.tlTrack} role="img" aria-label={`${emp.name}: ${summary}${slot ? `. Horario ${slot.start}–${slot.end}` : ''}`}>
                {slot && <span className={styles.tlSlot} style={{ left: pct(toMin(slot.start)), width: width(toMin(slot.start), toMin(slot.end)) }} />}
                {segments.map((s) => {
                  const a = madridMinutes(s.from);
                  const b = madridMinutes(s.to);
                  return (
                    <span key={`${s.kind}${s.from}`} className={styles.tlSeg} data-tone={KIND[s.kind].tone} data-open={s.open || undefined}
                      style={{ left: pct(a), width: width(a, Math.max(b, a + 2)) }}
                      title={`${KIND[s.kind].label}: ${madridTime(s.from)}–${s.open ? 'ahora' : madridTime(s.to)} (${formatMinutes(Math.max(0, b - a))})`} />
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
      <p className={styles.tlLegend} aria-hidden="true">
        <span data-tone="work">Trabajo</span><span data-tone="break">Descanso</span><span data-tone="stop">Parada personal</span><span data-tone="slot">Horario</span>
      </p>
    </div>
  );
}
