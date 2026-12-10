import { useMemo, useState } from 'react';
import { CalendarHeart, Plus, Trash2, Sparkles, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, Input, Modal, Select, ConfirmModal } from '../../components/ui';
import { DeskPanel, DeskTable, CellStack, StatusPill, RowAction, DeskEmpty, TypeTile } from '../../components/Desk';
import { FeedGroup, FeedItem, ItemAction, TouchEmpty, TouchButton, DateStamp } from '../../components/Touch';
import {
  HOLIDAY_SCOPES, nationalHolidays, addHolidays, deleteHoliday, madridDayKey,
} from '../../../shared/services/timeTracking.js';
import { toUserMessage } from '../../../shared/utils/errors.js';
import { supabase } from '../../utils/supabase';
import { capitalize } from '../../utils/format';
import styles from './Fichaje.module.scss';

const longDate = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

/**
 * Festivos (RR. HH.): a holiday expects no work, raises no «Sin fichar» and sends no clock
 * reminder. National ones can be added in one go (those no autonomous community replaces);
 * regional, local and company ones are added by hand, since they depend on where Margube works.
 */
export default function HolidaysPanel({ touch, holidays, announce, onChanged }) {
  const thisYear = Number(madridDayKey().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null); // national holidays to add, for review
  const [confirm, setConfirm] = useState(null);

  const list = useMemo(() => holidays.filter((h) => h.date.startsWith(String(year))), [holidays, year]);
  const taken = new Set(holidays.map((h) => h.date));

  const save = async () => {
    if (saving) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date || '')) { setError('Elige la fecha.'); return; }
    if (!form.name.trim()) { setError('Escribe el nombre del festivo.'); return; }
    if (taken.has(form.date)) { setError('Ese día ya es festivo.'); return; }
    setSaving(true);
    const res = await addHolidays(supabase, [form]);
    setSaving(false);
    if (res.error) { setError(toUserMessage(res.error)); return; }
    announce?.('✅', `Festivo añadido: ${form.name.trim()}.`);
    setForm(null);
    onChanged?.();
  };

  const openNational = () => {
    const missing = nationalHolidays(year).filter((h) => !taken.has(h.date));
    setPreview(missing);
  };
  const addNational = async () => {
    if (saving || !preview?.length) return;
    setSaving(true);
    const res = await addHolidays(supabase, preview);
    setSaving(false);
    if (res.error) { announce?.('❌', toUserMessage(res.error), 7000); return; }
    announce?.('✅', `${res.added} festivos nacionales de ${year} añadidos. Añade también los autonómicos y locales.`);
    setPreview(null);
    onChanged?.();
  };

  const askDelete = (h) => setConfirm({
    title: 'Quitar festivo',
    message: `${h.name} (${longDate(h.date)}) volverá a ser un día laborable para quien tenga horario ese día.`,
    action: async () => {
      const res = await deleteHoliday(supabase, h.id);
      if (res.error) { announce?.('❌', toUserMessage(res.error), 7000); return; }
      announce?.('🗑️', `Festivo quitado: ${h.name}.`);
      onChanged?.();
    },
  });

  const nav = (
    <span className={styles.monthNav}>
      <button type="button" className={styles.iconBtn} onClick={() => setYear((y) => y - 1)} aria-label="Año anterior"><ChevronLeft size={18} aria-hidden="true" /></button>
      <strong aria-live="polite">{year}</strong>
      <button type="button" className={styles.iconBtn} onClick={() => setYear((y) => y + 1)} disabled={year > thisYear} aria-label="Año siguiente"><ChevronRight size={18} aria-hidden="true" /></button>
    </span>
  );
  const actions = touch ? (
    <>
      <TouchButton icon={Sparkles} onClick={openNational}>Nacionales</TouchButton>
      <TouchButton primary icon={Plus} onClick={() => { setForm({ date: `${year}-01-01`, name: '', scope: 'local' }); setError(''); }}>Añadir</TouchButton>
    </>
  ) : (
    <>
      <Button variant="secondary" icon={Sparkles} onClick={openNational}>Fiestas nacionales de {year}</Button>
      <Button icon={Plus} onClick={() => { setForm({ date: `${year}-01-01`, name: '', scope: 'local' }); setError(''); }}>Añadir festivo</Button>
    </>
  );

  const empty = {
    title: `Sin festivos en ${year}`,
    text: 'Añade las fiestas nacionales de una vez y después las autonómicas y locales de tu centro de trabajo.',
  };
  const body = list.length === 0 ? (
    touch
      ? <TouchEmpty compact icon={CalendarHeart} {...empty} action={<TouchButton primary icon={Sparkles} onClick={openNational}>Añadir las nacionales</TouchButton>} />
      : <DeskEmpty icon={CalendarHeart} {...empty} action={<Button icon={Sparkles} onClick={openNational}>Añadir las fiestas nacionales</Button>} />
  ) : touch ? (
    <FeedGroup>
      {list.map((h) => (
        <FeedItem key={h.id} lead={<DateStamp iso={h.date} tone="accent" />} title={h.name}
          meta={`${longDate(h.date)} · ${HOLIDAY_SCOPES[h.scope]}`}
          actions={<ItemAction icon={Trash2} tone="danger" onClick={() => askDelete(h)}>Quitar</ItemAction>} />
      ))}
    </FeedGroup>
  ) : (
    <DeskTable label={`Festivos de ${year}`} head={[{ label: 'Festivo' }, { label: 'Fecha' }, { label: 'Ámbito' }, { label: 'Acciones', end: true }]}>
      {list.map((h) => (
        <tr key={h.id}>
          <td><CellStack lead={<TypeTile icon={CalendarHeart} tone="accent" />} title={h.name} /></td>
          <td>{capitalize(longDate(h.date))}</td>
          <td><StatusPill tone={h.scope === 'nacional' ? 'accent' : 'neutral'}>{HOLIDAY_SCOPES[h.scope]}</StatusPill></td>
          <td><RowAction iconOnly icon={Trash2} onClick={() => askDelete(h)} label={`Quitar ${h.name}`} /></td>
        </tr>
      ))}
    </DeskTable>
  );

  return (
    <>
      {touch ? (
        <section className={styles.page} aria-label="Festivos">
          <div className={styles.sectionBar}><p>Festivos: no esperan horas ni envían recordatorios de fichaje.</p>{nav}</div>
          <div className={styles.toolbar}>{actions}</div>
          {body}
        </section>
      ) : (
        <DeskPanel flush title="Festivos" sub={`${list.length} en ${year} · no esperan horas ni envían recordatorios de fichaje`}
          tools={<>{nav}{actions}</>}>
          {body}
        </DeskPanel>
      )}

      <Modal open={!!form} onClose={saving ? undefined : () => setForm(null)} title="Añadir festivo">
        {form && (
          <form className={styles.form} onSubmit={(e) => { e.preventDefault(); save(); }}>
            <div className={styles.formRow}>
              <Input label="Fecha" type="date" value={form.date} required onChange={(v) => { setForm({ ...form, date: v }); setError(''); }} />
              <Select label="Ámbito" value={form.scope} onChange={(v) => setForm({ ...form, scope: v })}
                options={Object.entries(HOLIDAY_SCOPES).map(([value, label]) => ({ value, label }))} />
            </div>
            <Input label="Nombre" value={form.name} maxLength={80} required placeholder="Por ejemplo: San Isidro"
              onChange={(v) => { setForm({ ...form, name: v }); setError(''); }} />
            {error && <p className={styles.formError} role="alert">{error}</p>}
            <div className={styles.formActions}>
              <Button variant="ghost" onClick={() => setForm(null)} disabled={saving}>Cancelar</Button>
              <Button type="submit" loading={saving}>Añadir festivo</Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={!!preview} onClose={saving ? undefined : () => setPreview(null)} title={`Fiestas nacionales de ${year}`}>
        {preview && (
          <div className={styles.form}>
            {preview.length ? (
              <>
                <p className={styles.hint}>
                  Se añadirán las fiestas nacionales que ninguna comunidad sustituye. Revisa las que caen en domingo: algunas
                  comunidades las trasladan al lunes. Las autonómicas y locales dependen de tu centro de trabajo: añádelas aparte.
                </p>
                <ul className={styles.timeline}>
                  {preview.map((h) => (
                    <li key={h.date}><time dateTime={h.date}>{h.date.slice(8)}/{h.date.slice(5, 7)}</time><i aria-hidden="true" /><span style={{ textTransform: 'none' }}>{h.name}<small>{longDate(h.date)}</small></span></li>
                  ))}
                </ul>
              </>
            ) : <p className={styles.hint}>Las fiestas nacionales de {year} ya están añadidas.</p>}
            <div className={styles.formActions}>
              <Button variant="ghost" onClick={() => setPreview(null)} disabled={saving}>Cerrar</Button>
              {preview.length > 0 && <Button icon={Sparkles} loading={saving} onClick={addNational}>Añadir {preview.length}</Button>}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmModal isOpen={!!confirm} onClose={() => setConfirm(null)} onConfirm={confirm?.action}
        title={confirm?.title} message={confirm?.message} confirmText="Quitar" />
    </>
  );
}
