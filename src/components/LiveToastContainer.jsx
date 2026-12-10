import { useCallback, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { AlertTriangle, Check, X } from 'lucide-react';
import { useReducedMotion } from '../motion/useReducedMotion';
import styles from './LiveToastContainer.module.scss';
import { EASE } from '../motion/tokens';

// The app's own confirmations and errors get its icons; anything else keeps its emoji
const TONES = {
  '✅': { tone: 'success', Icon: Check, word: 'Hecho' },
  '❌': { tone: 'danger', Icon: X, word: 'Error' },
  '⚠️': { tone: 'warning', Icon: AlertTriangle, word: 'Aviso' },
};

/** Calls `onEnd` after `ms`; `pause` and `resume` stop and restart the count. */
function useCountdown(ms, onEnd) {
  const timer = useRef(0);
  const left = useRef(ms);
  const since = useRef(0);
  const end = useRef(onEnd);
  useEffect(() => { end.current = onEnd; });
  const pause = useCallback(() => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = 0;
    left.current -= Date.now() - since.current;
  }, []);
  const resume = useCallback(() => {
    if (timer.current) return;
    since.current = Date.now();
    timer.current = setTimeout(() => { timer.current = 0; end.current(); }, Math.max(left.current, 600));
  }, []);
  useEffect(() => { resume(); return pause; }, [resume, pause]);
  return { pause, resume };
}

function Toast({ toast, reduce, onDismiss }) {
  const { id, icon, msg, ms = 4000 } = toast;
  const { pause, resume } = useCountdown(ms, () => onDismiss(id));
  const known = TONES[icon];
  const Icon = known?.Icon;
  return (
    <motion.div
      data-liquid="dense"
      className={styles.toast}
      data-tone={known?.tone}
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocus={pause}
      onBlur={resume}
      layout={!reduce}
      initial={{ opacity: 0, transform: reduce ? 'none' : 'translateY(16px) scale(0.97)' }}
      animate={{ opacity: 1, transform: reduce ? 'none' : 'translateY(0px) scale(1)' }}
      exit={{ opacity: 0, transform: reduce ? 'none' : 'translateY(16px) scale(0.97)', transition: { duration: reduce ? 0.1 : 0.18 } }}
      transition={{ duration: reduce ? 0.12 : 0.25, ease: EASE.out }}
    >
      <span className={styles.mark} aria-hidden="true">{Icon ? <Icon size={18} /> : icon}</span>
      <span className={styles.msg}>{known && <span className="sr-only">{known.word}: </span>}{msg}</span>
      <button type="button" className={styles.close} onClick={() => onDismiss(id)} aria-label="Cerrar aviso">
        <X size={16} aria-hidden="true" />
      </button>
      {/* Time left on screen; it stops while the toast is being read */}
      <span className={styles.time} style={{ animationDuration: `${ms}ms` }} aria-hidden="true" />
    </motion.div>
  );
}

export function LiveToastContainer({ liveNotifs, onDismiss }) {
  const reduce = useReducedMotion();
  return (
    <div
      className={`glass-scope ${styles.stack}`}
      aria-live="polite"
      aria-relevant="additions"
      // --toast-bottom: lifted above the glass dock on phones (global.scss)
      style={{ bottom: 'calc(var(--toast-bottom, 24px) + env(safe-area-inset-bottom))' }}
    >
      <AnimatePresence initial={false}>
        {liveNotifs.map((n) => <Toast key={n.id} toast={n} reduce={reduce} onDismiss={onDismiss} />)}
      </AnimatePresence>
    </div>
  );
}
