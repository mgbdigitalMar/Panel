import { History } from 'lucide-react';
import styles from './DraftNote.module.scss';

/** On a form that opened with what the person had left half-written. */
export function DraftNote({ onDiscard }) {
  return (
    <div className={styles.note} role="status">
      <History size={16} aria-hidden="true" />
      <span>Hemos guardado lo que estabas escribiendo.</span>
      <button type="button" onClick={onDiscard}>Empezar de cero</button>
    </div>
  );
}
