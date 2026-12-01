import { timeReportRows, formatMinutes, TIME_REPORT_HEADERS } from '../../../shared/services/timeTracking.js';
import { strokesToPath, SIGNATURE_BOX } from '../../../shared/services/policy.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const monthTitle = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * The monthly record as a document to print or save as PDF (the browser's «Guardar como PDF»):
 * one row per day, the totals and, when the person signed it, their signature and when.
 * Everything is escaped: names and notes come from the database. Returns false if the window
 * could not open (a pop-up blocker).
 */
export function printMonth({ personName, month, days, totals, signoff }) {
  const win = window.open('', '_blank');
  if (!win) return false;
  const rows = timeReportRows(days.filter((d) => !d.future), personName || '');
  const signature = signoff && !signoff.outdated && signoff.strokes
    ? `<figure class="sig"><svg viewBox="0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}" role="img" aria-label="Firma"><path d="${esc(strokesToPath(signoff.strokes))}" fill="none" stroke="#11141B" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>
       <figcaption>Firmado por ${esc(signoff.signerName)} el ${esc(new Date(signoff.signedAt).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' }))}</figcaption></figure>`
    : `<p class="unsigned">${signoff?.outdated ? 'La firma de este mes quedó desactualizada por una corrección posterior.' : 'Sin firmar.'}</p>`;
  win.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<title>Registro de jornada · ${esc(personName)} · ${esc(monthTitle(month))}</title>
<style>
  body { font: 12px/1.45 -apple-system, 'Segoe UI', Inter, sans-serif; color: #11141B; margin: 28px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p.meta { margin: 0 0 16px; color: #4A5263; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 5px 6px; border-bottom: 1px solid #E3E6EC; text-align: left; font-variant-numeric: tabular-nums; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: .03em; color: #4A5263; }
  dl { display: flex; gap: 24px; margin: 16px 0; }
  dt { font-size: 11px; color: #4A5263; } dd { margin: 0; font-weight: 700; font-size: 14px; }
  .sig svg { width: 260px; height: 104px; border-bottom: 1px solid #11141B; }
  figcaption, .unsigned, .legal { color: #4A5263; font-size: 11px; }
  @media print { body { margin: 12mm; } button { display: none; } }
</style></head><body>
<h1>Registro de jornada · ${esc(monthTitle(month))}</h1>
<p class="meta">Margube · ${esc(personName)}</p>
<table><thead><tr>${TIME_REPORT_HEADERS.slice(1).map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${rows.map((r) => `<tr>${r.slice(1).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>
<dl><div><dt>Trabajado</dt><dd>${esc(formatMinutes(totals.worked))}</dd></div><div><dt>Según horario</dt><dd>${esc(formatMinutes(totals.expected))}</dd></div>
<div><dt>Diferencia</dt><dd>${esc(formatMinutes(totals.balance, { signed: true }))}</dd></div><div><dt>Horas extra</dt><dd>${esc(formatMinutes(totals.overtime))}</dd></div></dl>
${signature}
<p class="legal">Registro diario de jornada (art. 34.9 del Estatuto de los Trabajadores). Horas fijadas por el servidor; las correcciones conservan el registro original.</p>
<button onclick="window.print()">Imprimir o guardar como PDF</button>
<script>window.addEventListener('load', () => setTimeout(() => window.print(), 300));</script>
</body></html>`);
  win.document.close();
  return true;
}
