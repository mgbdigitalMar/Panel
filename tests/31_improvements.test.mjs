import fs from 'fs';
import path from 'path';
import { csvCell, csvText } from '../src/utils/csv.js';
import { capitalize, isUpcoming } from '../src/utils/format.js';
import { normalizeAccessibility } from '../src/utils/accessibility.js';
import { deleteDocument } from '../shared/services/documents.js';
import { deletePersonalDay } from '../shared/services/personalDays.js';

/** A Supabase stand-in that notes the order of what is deleted. */
function fakeSupabase({ rowError = null } = {}) {
  const calls = [];
  return {
    calls,
    from: () => ({ delete: () => ({ eq: async () => { calls.push('row'); return { error: rowError }; } }) }),
    storage: { from: () => ({ remove: async () => { calls.push('file'); return { error: null }; } }) },
  };
}

export async function runImprovementsTests() {
  console.log('\n🔵 [SUITE 31: Errores, accesibilidad y mejoras de uso]');
  let passed = 0;
  let failed = 0;
  const assert = (desc, condition) => {
    if (condition) { console.log(`  ✅ ${desc}`); passed++; } else { process.stdout.write(`  ❌ FAIL: ${desc}\n`); failed++; }
  };
  const { error: logError } = console;
  console.error = () => {};
  const read = (...p) => fs.readFileSync(path.join(process.cwd(), ...p), 'utf8').replace(/\r\n/g, '\n');

  // 1. Excel
  assert('Excel: un motivo que parece una fórmula se queda en texto', csvCell('=HYPERLINK("x")') === '"\'=HYPERLINK(""x"")"' && csvCell('@cmd') === '"\'@cmd"');
  assert('Excel: los números, las horas y el guion no cambian', csvCell('-1,5') === '"-1,5"' && csvCell('+2:30') === '"+2:30"' && csvCell('—') === '"—"' && csvCell(null) === '""');
  assert('Excel: columnas separadas por punto y coma', csvText(['A', 'B'], [['1', 'x;y']]) === '"A";"B"\r\n"1";"x;y"');
  const exporters = ['AdminPage.jsx', 'HorasPage.jsx', 'RequestsPage.jsx', 'ReservationsPage.jsx', 'admin/AuditPanel.jsx', 'fichaje/MonthHistory.jsx', 'fichaje/TeamPanel.jsx'];
  assert('Excel: todas las descargas usan la misma utilidad', exporters.every((f) => read('src', 'pages', f).includes('utils/csv') && !read('src', 'pages', f).includes('text/csv')));

  // 2. Reservas
  const now = new Date(2026, 10, 10, 12, 30);
  assert('Una reserva de hoy que ya ha terminado no es «próxima»', !isUpcoming({ date: '2026-11-10', timeEnd: '10:30' }, now));
  assert('Una reserva en curso o futura sí', isUpcoming({ date: '2026-11-10', timeEnd: '13:00' }, now) && isUpcoming({ date: '2026-11-11', timeEnd: '08:00' }, now) && !isUpcoming({ date: '2026-11-09', timeEnd: '23:00' }, now));
  assert('Fechas con una sola mayúscula', capitalize('jueves, 10 de diciembre') === 'Jueves, 10 de diciembre');

  // 3. Borrados: primero la fila, después el archivo
  const fileRef = 'https://x.supabase.co/storage/v1/object/authenticated/documents/ana/a.pdf';
  for (const [name, run] of [['documento', deleteDocument], ['día de asuntos propios', deletePersonalDay]]) {
    const ok = fakeSupabase();
    await run(ok, 1, fileRef);
    const refused = fakeSupabase({ rowError: { message: 'no' } });
    await run(refused, 1, fileRef);
    assert(`Borrar un ${name}: si la base de datos lo rechaza, el archivo se conserva`, ok.calls.join() === 'row,file' && refused.calls.join() === 'row');
  }

  // 4. Errores en pantalla
  const layout = read('src', 'components', 'Layout.jsx');
  assert('Un fallo en una página no deja la intranet en blanco', layout.includes('<ErrorBoundary resetKey={page}>') && read('src', 'App.tsx').includes('<ErrorBoundary full>'));
  assert('Una versión nueva se recarga una sola vez', read('src', 'components', 'ErrorBoundary.jsx').includes('RELOAD_GUARD'));

  // 5. Accesibilidad
  assert('Preferencias desconocidas vuelven a los valores normales', JSON.stringify(normalizeAccessibility({ textSize: 'huge', contrast: 'yes' })) === JSON.stringify({ textSize: 'normal', contrast: false, reduceMotion: false }));
  const settings = read('src', 'pages', 'SettingsPage.jsx');
  assert('Ajustes: tamaño del texto, contraste y animaciones', ['Tamaño del texto', 'Más contraste', 'Reducir animaciones'].every((t) => settings.includes(t)));
  assert('Las preferencias se aplican antes de pintar', read('index.html').includes("localStorage.getItem('margube-accessibility')"));
  const jsx = fs.readdirSync(path.join(process.cwd(), 'src'), { recursive: true }).map(String).filter((f) => /\.jsx?$/.test(f));
  assert('Todo el movimiento respeta «Reducir animaciones»', jsx.every((f) => !/import \{[^}]*\buseReducedMotion\b[^}]*\} from 'motion\/react'/.test(read('src', f))));
  assert('El cambio de sección se anuncia y el contenido recibe el foco', layout.includes('tabIndex={-1}') && layout.includes('{announcedPage}'));

  // 6. Buscador, lotes y borradores
  const palette = read('src', 'components', 'CommandPalette.jsx');
  assert('El buscador encuentra salas, reservas, solicitudes, noticias y documentos', ['useReservations', 'useRequests', 'useNews', 'useDocuments'].every((h) => palette.includes(`${h}()`)));
  assert('Un empleado solo encuentra sus reservas y solicitudes', (palette.match(/isAdmin \|\| r\.employeeId === user\?\.id/g) || []).length === 2 && palette.includes('d.recipientId === user?.id'));
  assert('Aprobar varias a la vez pide confirmación', read('src', 'pages', 'RequestsPage.jsx').includes('isOpen={!!toApprove}'));
  const context = read('src', 'context', 'index.jsx');
  assert('Cerrar sesión a mano borra los borradores', context.includes('if (!keepDevice) clearDrafts()'));
  assert('La declaración aceptada nunca se guarda en el borrador', read('src', 'pages', 'RequestsPage.jsx').includes('const { acceptedTerms: _accepted, ...written } = form;'));

  // 7. Avisos
  const toasts = read('src', 'components', 'LiveToastContainer.jsx');
  assert('Los avisos se pueden cerrar y esperan mientras se leen', toasts.includes('aria-label="Cerrar aviso"') && toasts.includes('onMouseEnter={pause}') && toasts.includes('onFocus={pause}'));

  // 8. Claves
  assert('El ejemplo de configuración no lleva claves', !/gsk_/.test(read('.env.example')) && /GROQ_API_KEY=your_/.test(read('.env.example')));

  console.error = logError;
  return { passed, failed };
}
