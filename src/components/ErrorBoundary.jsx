import { Component } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Button } from './ui';
import styles from './ErrorBoundary.module.scss';

const RELOAD_KEY = 'margube-chunk-reload';
const RELOAD_GUARD = 60 * 1000;

/** A page whose code could not be downloaded: after a deploy, an open tab asks for files that no longer exist. */
const isChunkError = (error) => /dynamically imported module|importing a module script failed|unable to preload css|failed to fetch/i.test(String(error?.message || error));

/** Reloads once to pick up the new version; false if it was already tried a moment ago. */
function reloadOnce() {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOAD_KEY) || 0) < RELOAD_GUARD) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false; // without storage there is no way to stop a reload loop
  }
  window.location.reload();
  return true;
}

/**
 * Catches what breaks while drawing, so one page's failure never leaves the whole screen blank.
 * `resetKey`: a change (another section) tries again. `full`: the fallback fills the window.
 */
export class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('ErrorBoundary:', error, info?.componentStack);
    if (isChunkError(error)) reloadOnce();
  }

  componentDidUpdate(prev) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stale = isChunkError(error);
    return (
      <div className={this.props.full ? styles.full : styles.inline}>
        <section className={styles.card} role="alert" data-motion-panel>
          <span className={styles.mark} aria-hidden="true"><AlertTriangle size={22} /></span>
          <h2>{stale ? 'No se ha podido abrir esta página' : 'Algo ha fallado en esta página'}</h2>
          <p>
            {stale
              ? 'Puede que haya una versión nueva de la intranet o que no tengas conexión. Recarga para continuar.'
              : 'Tus datos guardados no se han perdido. Inténtalo otra vez; si sigue fallando, recarga la página.'}
          </p>
          <div className={styles.actions}>
            <Button icon={RotateCcw} onClick={() => window.location.reload()}>Recargar</Button>
            {!stale && <Button variant="secondary" onClick={() => this.setState({ error: null })}>Intentar otra vez</Button>}
          </div>
        </section>
      </div>
    );
  }
}
