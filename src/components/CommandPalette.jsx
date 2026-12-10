import { useAssistant } from '../context/AssistantContext';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  LayoutDashboard, Calendar, Inbox, Newspaper, SlidersHorizontal,
  User, UsersRound, Timer, Search, ChevronRight, LogOut, DoorOpen, Car, FileText,
  CalendarPlus, FilePlus2, SunMoon, Keyboard, ShieldCheck, MessageSquareText, Clock
} from 'lucide-react';
import { useAuth, useDocuments, useNews, usePersonalDays, useRequests, useReservations, useTheme } from '../context';
import { useNavigate } from 'react-router-dom';
import { Avatar, Portal, useInertApp } from './ui';
import { fmtDate, fmtDayShort } from '../utils/format';
import styles from './CommandPalette.module.scss';

/* Pages (mirrors Layout.jsx) — `keys` is the G-shortcut letter */
const PAGES = [
  { id: 'assistant', label: 'Asistente', icon: MessageSquareText, desc: 'Chat para consultar y gestionar trámites' },
  { id: 'dashboard',    label: 'Inicio',             icon: LayoutDashboard, desc: 'Vista general de la empresa',        keys: 'D' },
  { id: 'fichaje',      label: 'Fichaje',            icon: Clock,           desc: 'Entrada, descansos y salida',        keys: 'F' },
  { id: 'reservations', label: 'Reservas',           icon: Calendar,        desc: 'Salas y vehículos',                  keys: 'R' },
  { id: 'requests',     label: 'Solicitudes',        icon: Inbox,           desc: 'Asuntos propios, remoto, compras',   keys: 'S' },
  { id: 'horas',        label: 'Tiempo a compensar', icon: Timer,           desc: 'Bolsa de horas',                     keys: 'H' },
  { id: 'news',         label: 'Noticias y Eventos', icon: Newspaper,       desc: 'Noticias del equipo',                keys: 'N' },
  { id: 'employees',    label: 'Equipo',             icon: UsersRound,      desc: 'Directorio de empleados',            keys: 'E' },
  { id: 'profile',      label: 'Mi perfil',          icon: User,            desc: 'Datos, documentos y contraseña',     keys: 'P' },
  { id: 'settings',     label: 'Ajustes',            icon: SlidersHorizontal, desc: 'Apariencia y notificaciones',     keys: 'A' },
  { id: 'admin',        label: 'Administración',     icon: ShieldCheck,        desc: 'Panel de gestión',                   keys: 'M', adminOnly: true },
];

const REQUEST_LABEL = { asuntos_propios: 'Asuntos propios', remoto: 'Trabajo en remoto', external: 'Trabajo externo', purchase: 'Compra' };
const STATUS_LABEL = { pending: 'pendiente', approved: 'aprobada', confirmed: 'confirmada', rejected: 'rechazada', cancelled: 'cancelada' };
// Results of each kind at most, so one kind never buries the rest
const MAX = 5;

const normalize = (s) => String(s ?? '').toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '');

export default function CommandPalette({ open, onClose, onShowShortcuts }) {
  const navigate = useNavigate();
  const { openAssistant } = useAssistant();
  const { user, employees = [], logout } = useAuth();
  const { theme, setMode } = useTheme();
  const { reservations = [], rooms = [], vehicles = [] } = useReservations();
  const { requests = [] } = useRequests();
  const { personalDays = [] } = usePersonalDays() || {};
  const { news = [] } = useNews() || {};
  const { documents = [] } = useDocuments();
  const isAdmin = user?.role === 'admin';
  // The app behind can't be clicked or reached with Tab while the search is open
  useInertApp(open);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const go = useCallback((path) => { if (path === '/assistant') openAssistant(); else navigate(path); onClose(); }, [navigate, onClose, openAssistant]);

  /* Every result is { key, section, label, desc, icon|avatar, keys?, run } */
  const results = useMemo(() => {
    const q = normalize(query.trim());
    // Every word typed has to appear somewhere, in any order («sala norte», «norte sala»)
    const words = q.split(/\s+/).filter(Boolean);
    const match = (...fields) => {
      const text = fields.map(normalize).join(' ');
      return words.every(w => text.includes(w));
    };

    const actions = [
      { key: 'a-res', label: 'Nueva reserva', desc: 'Reservar una sala o un vehículo', icon: CalendarPlus, run: () => go('/reservations?nueva=1') },
      { key: 'a-req', label: 'Nueva solicitud', desc: 'Asuntos propios, remoto, trabajo externo o compra', icon: FilePlus2, run: () => go('/requests?nueva=1') },
      { key: 'a-hours', label: 'Registrar horas', desc: 'Tiempo a compensar', icon: Timer, run: () => go('/horas?nueva=1') },
      {
        key: 'a-theme',
        label: theme === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro',
        desc: 'Apariencia de la intranet', icon: SunMoon,
        run: () => { setMode(theme === 'dark' ? 'light' : 'dark'); onClose(); },
      },
      { key: 'a-keys', label: 'Atajos de teclado', desc: 'Todas las teclas rápidas', icon: Keyboard, keys: '?', run: () => { onClose(); onShowShortcuts?.(); } },
    ].filter(a => match(a.label, a.desc)).map(a => ({ ...a, section: 'Acciones' }));

    const pages = PAGES
      .filter(p => !p.adminOnly || isAdmin)
      .filter(p => match(p.label, p.desc))
      .map(p => ({ key: `p-${p.id}`, section: 'Páginas', label: p.label, desc: p.desc, icon: p.icon, keys: p.keys && `G ${p.keys}`, run: () => go('/' + p.id) }));

    // Everything else only once something is typed: the lists are long
    if (q.length < 2) return [...actions, ...pages];

    const people = employees
      .filter(e => match(e.name, e.dept, e.position, e.email))
      .slice(0, MAX)
      .map(e => ({
        key: `e-${e.id}`, section: 'Personas', label: e.name, desc: [e.position, e.dept].filter(Boolean).join(' · ') || 'Equipo Margube',
        avatar: e.avatar || (e.name || '?').split(' ').map(w => w[0]).slice(0, 2).join(''),
        run: () => go(`/employees?q=${encodeURIComponent(e.name)}`),
      }));

    const resource = (type, item, label, desc, icon) => ({
      key: `${type}-${item.id}`, section: 'Salas y vehículos', label, desc, icon,
      run: () => go(`/reservations?nueva=1&tipo=${type}&recurso=${item.id}`),
    });
    const resources = [
      ...rooms.filter(r => (isAdmin || r.isActive !== false) && match('sala', r.name, (r.equipment || []).join(' ')))
        .map(r => resource('room', r, r.name, ['Reservar', r.capacity && `${r.capacity} personas`].filter(Boolean).join(' · '), DoorOpen)),
      ...vehicles.filter(v => (isAdmin || v.isActive !== false) && match('vehículo coche', v.model, v.plate, v.type))
        .map(v => resource('vehicle', v, v.model, ['Reservar', v.plate].filter(Boolean).join(' · '), Car)),
    ].slice(0, MAX);

    const when = (a, b) => String(b.date || '').localeCompare(String(a.date || ''));
    const bookings = reservations
      .filter(r => (isAdmin || r.employeeId === user?.id) && match('reserva', r.resourceName, r.purpose, r.employeeName, fmtDayShort(r.date)))
      .sort(when).slice(0, MAX)
      .map(r => ({
        key: `r-${r.id}`, section: isAdmin ? 'Reservas' : 'Tus reservas', label: r.resourceName || 'Reserva', icon: Calendar,
        desc: [`${fmtDayShort(r.date)}, ${r.timeStart}–${r.timeEnd}`, isAdmin && r.employeeName, STATUS_LABEL[r.status]].filter(Boolean).join(' · '),
        run: () => go('/reservations?mias=1'),
      }));

    const nameOf = (r) => r.employeeName || employees.find(e => e.id === r.employeeId)?.name || '';
    const asked = [
      ...requests.map(r => ({ ...r, key: `rq-${r.id}`, at: r.startDate || r.createdAt })),
      ...personalDays.map(p => ({ ...p, key: `pd-${p.id}`, type: 'asuntos_propios', at: p.date })),
    ]
      .filter(r => (isAdmin || r.employeeId === user?.id) && match('solicitud', REQUEST_LABEL[r.type], nameOf(r), r.reason, r.item, STATUS_LABEL[r.status]))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, MAX)
      .map(r => ({
        key: r.key, section: isAdmin ? 'Solicitudes' : 'Tus solicitudes', icon: Inbox,
        label: [REQUEST_LABEL[r.type] || 'Solicitud', r.item].filter(Boolean).join(': '),
        desc: [isAdmin && nameOf(r), fmtDate(r.at), STATUS_LABEL[r.status]].filter(Boolean).join(' · '),
        run: () => go(`/requests?q=${encodeURIComponent(r.item || r.reason || REQUEST_LABEL[r.type])}`),
      }));

    const posts = news
      .filter(n => n.isActive !== false && match('noticia evento', n.title, n.content))
      .slice(0, MAX)
      .map(n => ({ key: `n-${n.id}`, section: 'Noticias y eventos', label: n.title, desc: fmtDate(n.date || n.createdAt), icon: Newspaper, run: () => go('/news') }));

    const files = documents
      .filter(d => d.title !== '__ONBOARDING_DOC__' && d.recipientId === user?.id && match('documento', d.title, d.description))
      .slice(0, MAX)
      .map(d => ({ key: `d-${d.id}`, section: 'Tus documentos', label: d.title, desc: d.description || 'En Mi perfil', icon: FileText, run: () => go('/profile') }));

    return [...actions, ...pages, ...people, ...resources, ...bookings, ...asked, ...posts, ...files];
  }, [query, theme, isAdmin, user?.id, employees, rooms, vehicles, reservations, requests, personalDays, news, documents, go, setMode, onClose, onShowShortcuts]);

  /* Reset on open; closing gives the focus back to what opened it */
  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    setQuery('');
    setSelected(0);
    const id = setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      clearTimeout(id);
      // After useInertApp's cleanup (declared first), so the opener is focusable again
      if (opener && opener !== document.body && document.contains(opener)) opener.focus?.({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => { setSelected(0); }, [query]);

  /* Keep the highlighted row in view */
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSelected(s => (s + 1) % Math.max(results.length, 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSelected(s => (s - 1 + results.length) % Math.max(results.length, 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); results[selected]?.run(); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };

  const sections = results.reduce((acc, r, i) => {
    (acc[r.section] ||= []).push({ ...r, index: i });
    return acc;
  }, {});

  return (
    // No open, close or highlight animation, on purpose: the palette is summoned from the keyboard
    // (Ctrl K, /) and walked with the arrows many times a day, and anything that delays the first
    // keystroke reads as lag. Same reasoning as Raycast and Linear.
    <>
      {open && (
        <Portal>
        <div className={`${styles.overlay} glass-scope`} role="dialog" aria-modal="true" aria-label="Buscar en la intranet">
          <div
            className={styles.backdrop}
            data-scrim
            onClick={onClose}
          />

          <div className={`${styles.panel} ui-zoom`}>
            <div className={styles.searchRow}>
              <Search size={16} className={styles.searchIcon} aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Busca personas, salas, solicitudes…"
                className={styles.searchInput}
                role="combobox"
                aria-label="Buscar en la intranet"
                aria-autocomplete="list"
                aria-expanded={results.length > 0}
                aria-controls="cmd-results"
                aria-activedescendant={results[selected] ? `cmd-${results[selected].key}` : undefined}
                autoComplete="off"
              />
              <span className="kbd" aria-hidden="true">Esc</span>
            </div>

            <p className="sr-only" role="status">
              {query.trim() ? `${results.length} ${results.length === 1 ? 'resultado' : 'resultados'}` : ''}
            </p>
            {results.length === 0 && (
              <div className={styles.empty}>
                <Search size={28} aria-hidden="true" />
                <p>Sin resultados para <strong>«{query}»</strong></p>
                <span>Prueba con una persona, una sala, una página o el motivo de una solicitud.</span>
              </div>
            )}
            <div className={styles.results} id="cmd-results" role="listbox" aria-label="Resultados" ref={listRef} hidden={!results.length}>
              {
                Object.entries(sections).map(([section, items]) => (
                  <div key={section} role="group" aria-label={section}>
                    <p className={styles.sectionLabel}>{section}</p>
                    {items.map(item => {
                      const Icon = item.icon;
                      const isSelected = item.index === selected;
                      return (
                        <button
                          key={item.key}
                          id={`cmd-${item.key}`}
                          data-index={item.index}
                          type="button"
                          tabIndex={-1}
                          role="option"
                          aria-selected={isSelected}
                          className={`${styles.item} ${isSelected ? styles.itemSelected : ''}`}
                          onClick={item.run}
                          onMouseMove={() => !isSelected && setSelected(item.index)}
                        >
                          {isSelected && <span className={styles.itemHighlight} aria-hidden="true" />}
                          {item.avatar ? (
                            <Avatar initials={item.avatar} size={34} />
                          ) : (
                            <span className={styles.itemIcon} aria-hidden="true"><Icon size={16} /></span>
                          )}
                          <span className={styles.itemContent}>
                            <span className={styles.itemLabel}>{item.label}</span>
                            <span className={styles.itemDesc}>{item.desc}</span>
                          </span>
                          {item.keys
                            ? <span className={styles.itemKeys} aria-hidden="true">{item.keys.split(' ').map(k => <span key={k} className="kbd">{k}</span>)}</span>
                            : <ChevronRight size={13} className={styles.itemArrow} aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                ))
              }
            </div>

            <div className={styles.footer}>
              <div className={styles.footerHints}>
                <span><span className="kbd">↑↓</span> moverse</span>
                <span><span className="kbd">↵</span> abrir</span>
                <span><span className="kbd">Esc</span> cerrar</span>
              </div>
              <button className={styles.footerLogout} onClick={() => { logout(); onClose(); }}>
                <LogOut size={12} aria-hidden="true" />
                Cerrar sesión
              </button>
            </div>
          </div>
        </div>
        </Portal>
      )}
    </>
  );
}
