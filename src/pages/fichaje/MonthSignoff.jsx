import { useId, useState } from 'react';
import { FileSignature, Printer, AlertTriangle } from 'lucide-react';
import { Button, Input, Modal } from '../../components/ui';
import { SignaturePad, SignatureView } from '../../components/SignaturePad';
import { canSignMonth } from '../../../shared/services/timeTracking.js';
import styles from './Fichaje.module.scss';

const monthTitle = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const when = (iso) => new Date(iso).toLocaleString('es-ES', { timeZone: 'Europe/Madrid', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/**
 * Monthly sign-off: the person confirms their record of a month already over with their signature
 * (the same pad as the internal rules). A later correction to that month leaves it outdated, and it
 * can be signed again. RR. HH. sees who signed and prints it. `canSign`: only on one's own record.
 */
export default function MonthSignoff({ month, signoff, canSign, defaultName, incompleteDays, onSign, onPrint }) {
  const [open, setOpen] = useState(false);
  const [strokes, setStrokes] = useState([]);
  const [name, setName] = useState(defaultName || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const padLabel = useId();
  const closed = canSignMonth(month);

  if (!closed && !signoff) return null;

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    const problem = await onSign({ strokes, signerName: name });
    setSaving(false);
    if (problem) { setError(problem); return; }
    setOpen(false);
  };

  let tone;
  let text;
  if (signoff && !signoff.outdated) {
    tone = 'ok';
    text = <>Firmado por <strong>{signoff.signerName}</strong> el {when(signoff.signedAt)}.</>;
  } else if (signoff?.outdated) {
    tone = 'warn';
    text = <>Una corrección posterior cambió este mes: <strong>hay que volver a firmarlo</strong>.</>;
  } else if (incompleteDays > 0) {
    tone = 'warn';
    text = <>Para firmar {monthTitle(month)}, primero pide la corrección de {incompleteDays === 1 ? 'su día incompleto' : `sus ${incompleteDays} días incompletos`}.</>;
  } else {
    text = canSign ? <>Confirma con tu firma tu registro de {monthTitle(month)}.</> : <>Aún sin firmar.</>;
  }

  return (
    <>
      <div className={styles.signoff} data-tone={tone} role="status">
        <p>{tone === 'warn' && <AlertTriangle size={15} aria-hidden="true" />} {text}</p>
        <span className={styles.toolbar}>
          <Button variant="ghost" size="sm" icon={Printer} onClick={onPrint}>Imprimir o PDF</Button>
          {canSign && closed && (!signoff || signoff.outdated) && !incompleteDays && (
            <Button size="sm" icon={FileSignature} onClick={() => { setOpen(true); setError(''); setStrokes([]); }}>
              {signoff?.outdated ? 'Firmar de nuevo' : 'Firmar el mes'}
            </Button>
          )}
        </span>
      </div>

      <Modal open={open} onClose={saving ? undefined : () => setOpen(false)} title={`Firmar ${monthTitle(month)}`}>
        <form className={styles.form} onSubmit={submit}>
          <p className={styles.hint}>
            Con tu firma confirmas que el registro de jornada de {monthTitle(month)} es correcto. Si más adelante se corrige algún
            día de ese mes, se te pedirá firmarlo de nuevo.
          </p>
          <Input label="Nombre completo" value={name} required onChange={(v) => { setName(v); setError(''); }} />
          <div className={styles.signPad}>
            <span id={padLabel}>Firma</span>
            <SignaturePad onChange={(s) => { setStrokes(s); setError(''); }} labelledBy={padLabel} disabled={saving} />
          </div>
          {signoff?.strokes && signoff.outdated && <SignatureView strokes={signoff.strokes} label="Firma anterior" />}
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>Cancelar</Button>
            <Button type="submit" icon={FileSignature} loading={saving}>Firmar</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
