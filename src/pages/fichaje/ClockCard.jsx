import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useReducedMotion } from '../../motion/useReducedMotion';
import { LogIn, LogOut, Coffee, Play, CheckCircle2, PauseCircle, RotateCcw } from 'lucide-react';
import {
  CLOCK_KINDS, CLOCK_STATES, STOP_TYPES, clockState, summarizeDay, expectedMinutes, formatMinutes, madridDayKey, madridTime, stopError,
} from '../../../shared/services/timeTracking.js';
import { capitalize } from '../../utils/format';
import styles from './Fichaje.module.scss';

const ICONS = { in: LogIn, break_start: Coffee, break_end: Play, stop_start: PauseCircle, stop_end: RotateCcw, out: LogOut };
const dateLine = (now) => capitalize(now.toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid', weekday: 'long', day: 'numeric', month: 'long' }));

/** Ticks every second while mounted (only this card re-renders). */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') setNow(new Date()); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  return now;
}

/**
 * The clock panel: Spain's time, where the day stands (not clocked in, working, on a break, on a
 * stop, done), the first entry, time worked, breaks and stops counted live, progress against the
 * schedule, and the actions that make sense now. A stop (parada) asks first whether it is personal
 * (it is taken off Tiempo a compensar) or for work (it counts as worked) and why.
 * The time of each event is the server's, never this device's.
 */
export default function ClockCard({ entries, schedule, holiday, onClock, onRetry, busy, error, unavailable }) {
  const now = useNow();
  const reduce = useReducedMotion();
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  const [stopForm, setStopForm] = useState(null); // { type, reason } while choosing a stop
  const [stopFormError, setStopFormError] = useState('');
  const [done, setDone] = useState(null); // kind just recorded, for the confirmation

  const today = madridDayKey(now);
  const status = clockState(entries, now);
  const day = summarizeDay((entries || []).filter((e) => madridDayKey(e.at) === today), { now, dayKey: today });
  const expected = holiday ? 0 : expectedMinutes(schedule, today);
  const pct = expected ? Math.min(100, Math.round((day.workedMinutes / expected) * 100)) : 0;
  const state = CLOCK_STATES[status.state];
  const stopping = status.state === 'stop';
  const stopMins = stopping ? Math.max(0, Math.floor((now - new Date(status.since)) / 60000)) : 0;

  // onClock resolves to the recorded entry (with the server's time) or null
  const record = async (kind, text, stopType) => {
    const entry = await onClock(kind, text, stopType);
    if (entry) {
      setNote('');
      setNoteOpen(false);
      setStopForm(null);
      setDone({ kind, at: entry.at, stopType: stopType || (stopping ? status.stopType : null) });
      setTimeout(() => setDone(null), reduce ? 900 : 1800);
    }
    return entry;
  };

  const press = (kind) => {
    if (kind === 'stop_start') { setStopForm({ type: '', reason: '' }); setStopFormError(''); return; }
    record(kind, noteOpen ? note : '');
  };

  const startStop = (e) => {
    e.preventDefault();
    const problem = stopError(stopForm.type, stopForm.reason);
    if (problem) { setStopFormError(problem); return; }
    record('stop_start', stopForm.reason.trim(), stopForm.type);
  };

  return (
    <section className={styles.clock} aria-labelledby="clock-title" data-haptic="medium">
      <div className={styles.clockTop}>
        <p className={styles.clockDate}>{dateLine(now)}</p>
        <span className={styles.statePill} data-state={status.state} role="status" aria-live="polite">
          <i aria-hidden="true" />{state.label}
        </span>
      </div>

      <h2 id="clock-title" className={styles.sr}>Fichaje de hoy</h2>
      <p className={styles.time} aria-label={`Son las ${madridTime(now)}`}>
        {madridTime(now)}<small>{String(now.getSeconds()).padStart(2, '0')}</small>
      </p>

      <dl className={styles.figures}>
        <div><dt>Entrada</dt><dd>{status.firstIn ? madridTime(status.firstIn.at) : '—'}</dd></div>
        <div><dt>Trabajado</dt><dd>{formatMinutes(day.workedMinutes)}</dd></div>
        <div><dt>Descansos</dt><dd>{formatMinutes(day.breakMinutes)}</dd></div>
        {(day.stopMinutes > 0 || stopping) && <div><dt>Paradas</dt><dd>{formatMinutes(day.stopMinutes)}</dd></div>}
      </dl>

      {stopping && (
        <div className={styles.stopNow} role="status">
          <strong>Parada desde las {madridTime(status.since)} · {formatMinutes(stopMins)}</strong>
          <span>{STOP_TYPES[status.stopType]?.label || 'Parada'}{status.reason ? ` · ${status.reason}` : ''}</span>
          <span>{status.stopType === 'personal'
            ? 'Al volver, este tiempo se anotará en Tiempo a compensar como horas que debes.'
            : 'Cuenta como tiempo trabajado.'}</span>
        </div>
      )}

      {holiday && <p className={styles.progressText}>Hoy es festivo: {holiday}.</p>}

      {expected > 0 && !stopping && (
        <>
          <div className={styles.progress} role="progressbar" aria-label="Jornada de hoy" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className={styles.progressText}>
            {day.workedMinutes >= expected
              ? `Jornada de hoy cumplida (${formatMinutes(expected)}).`
              : `Te quedan ${formatMinutes(expected - day.workedMinutes)} de ${formatMinutes(expected)} según tu horario.`}
          </p>
        </>
      )}

      {unavailable ? (
        <p className={styles.clockError} role="alert">El fichaje aún no está activado: falta aplicar su migración en Supabase.</p>
      ) : stopForm ? (
        <form className={styles.stopForm} onSubmit={startStop}>
          <fieldset>
            <legend>¿Por qué paras?</legend>
            {Object.entries(STOP_TYPES).map(([value, t]) => (
              <label key={value} data-on={stopForm.type === value || undefined}>
                <input type="radio" name="stop-type" value={value} checked={stopForm.type === value}
                  onChange={() => { setStopForm({ ...stopForm, type: value }); setStopFormError(''); }} />
                <span><strong>{t.label}</strong><small>{t.effect}</small></span>
              </label>
            ))}
          </fieldset>
          <div className={styles.note}>
            <label htmlFor="stop-reason">Motivo (obligatorio)</label>
            <input id="stop-reason" value={stopForm.reason} maxLength={300} autoComplete="off" autoFocus
              placeholder={stopForm.type === 'work' ? 'Por ejemplo: llevar documentación al cliente' : 'Por ejemplo: cita médica'}
              onChange={(e) => { setStopForm({ ...stopForm, reason: e.target.value }); setStopFormError(''); }} />
          </div>
          {stopFormError && <p className={styles.clockError} role="alert">{stopFormError}</p>}
          <div className={styles.actions}>
            <button type="submit" className={`${styles.clockBtn} ${styles.clockBtnPrimary}`} disabled={!!busy}>
              <PauseCircle size={20} aria-hidden="true" />{busy === 'stop_start' ? 'Registrando…' : 'Empezar la parada'}
            </button>
            <button type="button" className={styles.clockBtn} onClick={() => setStopForm(null)} disabled={!!busy}>Cancelar</button>
          </div>
        </form>
      ) : (
        <>
          <div className={styles.actions}>
            {status.allowed.map((kind, i) => {
              const Icon = ICONS[kind];
              return (
                <button key={kind} type="button" disabled={!!busy}
                  className={`${styles.clockBtn} ${i === 0 ? styles.clockBtnPrimary : ''}`}
                  onClick={() => press(kind)}>
                  <Icon size={20} aria-hidden="true" />
                  {busy === kind ? 'Registrando…' : CLOCK_KINDS[kind].action}
                </button>
              );
            })}
          </div>

          {noteOpen ? (
            <div className={styles.note}>
              <label htmlFor="clock-note">Observación (opcional)</label>
              <input id="clock-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)}
                placeholder="Por ejemplo: visita a cliente" autoComplete="off" />
            </div>
          ) : (
            <button type="button" className={styles.noteToggle} onClick={() => setNoteOpen(true)}>Añadir una observación</button>
          )}
        </>
      )}

      {error && !unavailable && (
        <div className={styles.clockError} role="alert">
          <p style={{ margin: 0 }}>{error}</p>
          {onRetry && (
            <button type="button" className={`${styles.clockBtn} ${styles.clockBtnPrimary}`} style={{ marginTop: 10 }} onClick={onRetry} disabled={!!busy}>
              <RotateCcw size={18} aria-hidden="true" />{busy ? 'Reintentando…' : 'Reintentar'}
            </button>
          )}
        </div>
      )}

      <AnimatePresence>
        {done && (
          <motion.div className={styles.done} role="status"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0.1 : 0.2 }}>
            <motion.span initial={reduce ? false : { scale: 0.6 }} animate={{ scale: 1 }}
              transition={{ type: 'spring', bounce: 0.45, visualDuration: 0.35 }}>
              <CheckCircle2 size={48} aria-hidden="true" />
            </motion.span>
            {CLOCK_KINDS[done.kind].past} a las {madridTime(done.at)}
            {done.stopType === 'personal' && done.kind !== 'stop_start' && <small>Anotada en Tiempo a compensar</small>}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
