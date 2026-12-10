import { useAssistant } from '../context/AssistantContext';
import { useState, useRef, useEffect, useCallback, useMemo, Suspense, lazy } from 'react';
import { useAuth, useTheme, useNotifs, useDocuments, useRequests, useReservations, useHours, usePersonalDays, useDataSync } from '../context';
import { useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { useReducedMotion } from '../motion/useReducedMotion';
import clsx from 'clsx';
import {
  LayoutDashboard, Calendar, Inbox, Newspaper, Bell, UsersRound, Timer, AlertTriangle, UserRound, SlidersHorizontal, LayoutGrid, ShieldCheck, MessageSquareText, Clock
} from 'lucide-react';

import { Avatar, TopProgress, PageLoader } from './ui';
import { Wallpaper } from './Wallpaper';
import { GlassHeader, GlassTabBar, GlassRail, dockPosition } from './GlassChrome';
import { NotificationsDropdown } from './NotificationsDropdown';
import { LiveToastContainer } from './LiveToastContainer';
import { ConnectionStatus } from './ConnectionStatus';
import { IdleWarning } from './IdleWarning';
import { ErrorBoundary } from './ErrorBoundary';
import { capitalize, isUpcoming } from '../utils/format';
import { useMyWorkday } from '../hooks/useMyWorkday';
import { supabase } from '../utils/supabase';
import { clockEvent, emitClockChange, madridTime } from '../../shared/services/timeTracking.js';
import { toUserMessage } from '../../shared/utils/errors.js';
import { EASE, SPRING, DUR, TAB_SHIFT } from '../motion/tokens';
import { LIQUID_PAUSE_EVENT } from '../glass/liquidRefraction';
import { loadPage } from '../pageLoaders';
import styles from './Layout.module.scss';

// Shown on demand (a shortcut, a first visit, rules pending): their code downloads the first time
// they are needed instead of with every start of the app
const OnboardingModal = lazy(() => import('./OnboardingModal'));
const PolicyModal = lazy(() => import('./PolicyModal').then(m => ({ default: m.PolicyModal })));
const CommandPalette = lazy(() => import('./CommandPalette'));
const ShortcutsSheet = lazy(() => import('./ShortcutsSheet').then(m => ({ default: m.ShortcutsSheet })));

// A section's content on a section change; `custom` is { dir, reduce } (dir: -1, 0 or 1)
const SECTION_SHIFT = {
  enter: ({ dir }) => ({ opacity: 0, x: dir * TAB_SHIFT }),
  // Back at x 0 the wrapper has no transform at all (Framer writes `none`), so it never traps
  // position:fixed modals. An explicit transitionEnd `transform` would also freeze the exit's x.
  show: ({ reduce }) => ({
    opacity: 1, x: 0,
    transition: { duration: reduce ? DUR.reduced : DUR.tab, ease: EASE.out },
  }),
  leave: ({ dir, reduce }) => ({ opacity: 0, x: -dir * TAB_SHIFT, transition: { duration: reduce ? 0.08 : 0.1, ease: EASE.out } }),
};

/** True from the first time `on` is true: a lazy overlay stays mounted so it can animate out */
function useEverTrue(on) {
  const [ever, setEver] = useState(false);
  if (on && !ever) setEver(true);
  return ever || on;
}

const navItems = [
  { id: 'dashboard',    label: 'Inicio',             icon: LayoutDashboard },
  { id: 'fichaje',      label: 'Fichaje',            icon: Clock },
  { id: 'reservations', label: 'Reservas',           icon: Calendar,    badgeKey: 'reservations' },
  { id: 'requests',     label: 'Solicitudes',        icon: Inbox,       badgeKey: 'requests' },
  { id: 'horas',        label: 'Tiempo a compensar', icon: Timer },
  { id: 'news',         label: 'Noticias y Eventos', icon: Newspaper },
  { id: 'employees',    label: 'Equipo',             icon: UsersRound },
];
const adminItems = [
  { id: 'admin', label: 'Administración', icon: ShieldCheck, badgeKey: 'admin' },
];

/* Heading shown at the top of the content panel. The dashboard draws its own.
   `width`: pages laid out as a centred column; the heading lines up with it.
   `touch`: on phones and tablets the page composes its own screen, masthead included (Touch.jsx).
   `own`: the page draws its own header everywhere (title, description and actions).
   `desk`: on computers the page draws its own heading with its actions (Desk.jsx).
   `coverOwn`: on phones and tablets the page's own first panel is its cover (Mi perfil); the
   heading keeps only the date line.
   `icon`: the section's mark, beside today's date on every screen size. */
const PAGE_META = {
  assistant:    { title: 'Asistente', desc: 'Consulta tus trámites y prepara acciones desde el chat.', icon: MessageSquareText },
  reservations: { title: 'Reservas',           desc: 'Salas y vehículos de empresa: mira qué está libre y reserva en segundos.', touch: true, desk: true, icon: Calendar },
  requests:     { title: 'Solicitudes',        desc: 'Asuntos propios, trabajo en remoto o externo y compras.', touch: true, desk: true, icon: Inbox },
  horas:        { title: 'Tiempo a compensar', desc: 'Registra tus horas y consulta tu saldo con la empresa.', own: true, icon: Timer },
  fichaje:      { title: 'Fichaje',            desc: 'Registro de jornada: entrada, descansos y salida.', touch: true, desk: true, icon: Clock },
  mas:          { title: 'Más',                desc: 'Tu cuenta, el resto de secciones y tus preferencias.', own: true, icon: LayoutGrid },
  news:         { title: 'Noticias y Eventos', desc: 'Comunicados, novedades y próximos eventos de Margube.', icon: Newspaper, kicker: 'Comunicación interna' },
  employees:    { title: 'Equipo',             desc: 'Directorio del equipo y dónde trabaja cada persona, hoy y durante la semana.', touch: true, desk: true, icon: UsersRound },
  profile:      { title: 'Mi perfil',          desc: 'Tus datos, modo de trabajo, contraseña y documentos.', width: 1180, coverOwn: true, icon: UserRound, kicker: 'Tu ficha' },
  settings:     { title: 'Ajustes',            desc: 'Tema, notificaciones, sesión y preferencias de tu cuenta.', width: 1180, icon: SlidersHorizontal, kicker: 'Preferencias y entorno' },
  admin:        { title: 'Administración',     desc: 'Empleados, salas, vehículos, documentos y bolsa de horas.', touch: true, desk: true, icon: ShieldCheck },
};

// The clock shows hours and minutes: ticking on each minute (not every second) spares a
// re-render of the whole chrome sixty times a minute
function useClock() {
  const [time, setTime] = useState(() => new Date());
  useEffect(() => {
    let id;
    const schedule = () => {
      const now = new Date();
      id = setTimeout(() => { setTime(new Date()); schedule(); }, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
    };
    schedule();
    // Back from sleep or a background tab, the timer may be late: catch up at once
    const onVisible = () => { if (document.visibilityState === 'visible') setTime(new Date()); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearTimeout(id); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  return time;
}

const RAIL_KEY = 'margube-rail';
function railStartsOpen() {
  let saved = null;
  try { saved = localStorage.getItem(RAIL_KEY); } catch { /* private mode */ }
  return saved ? saved === 'open' : window.matchMedia('(min-width: 1600px)').matches;
}

/* Profile ring: the workday traced around the avatar, on the same leaf outline
   as the avatars (--shape-leaf: 60% 12% 60% 12%). */
function leafOutline(size, inset) {
  const x = inset, y = inset, w = size - inset * 2, h = w;
  const big = w * 0.6, small = w * 0.12;
  return [
    `M ${x + big} ${y}`,
    `H ${x + w - small}`, `A ${small} ${small} 0 0 1 ${x + w} ${y + small}`,
    `V ${y + h - big}`,   `A ${big} ${big} 0 0 1 ${x + w - big} ${y + h}`,
    `H ${x + small}`,     `A ${small} ${small} 0 0 1 ${x} ${y + h - small}`,
    `V ${y + big}`,       `A ${big} ${big} 0 0 1 ${x + big} ${y}`,
    'Z',
  ].join(' ');
}

function ProfileRing({ progress, size, children }) {
  const stroke = 3;
  const d = leafOutline(size, stroke / 2 + 0.5);
  return (
    <div className={styles.ring} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <defs>
          <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--accent-light)" />
            <stop offset="1" stopColor="var(--accent)" />
          </linearGradient>
        </defs>
        <path className={styles.ringTrack} d={d} strokeWidth={stroke} />
        <motion.path
          className={styles.ringValue}
          d={d}
          pathLength={1}
          strokeWidth={stroke}
          stroke="url(#ringGrad)"
          strokeDasharray="1 1"
          initial={{ strokeDashoffset: 1 }}
          animate={{ strokeDashoffset: 1 - progress / 100 }}
          transition={{ duration: 1.1, ease: EASE.out, delay: 0.2 }}
        />
      </svg>
      <div className={styles.ringInner}>{children}</div>
    </div>
  );
}

export default function Layout({ children }) {
  const reduceMotion = useReducedMotion();
  const { user, logout, needsOnboarding, setLastActivity, patchUser, refreshEmployees } = useAuth();
  const { theme, setMode } = useTheme();
  const navigate = useNavigate();
  const { openAssistant } = useAssistant();
  const location = useLocation();
  const page = location.pathname.replace(/^\/+|\/+$/g, '') || 'dashboard';
  const { liveNotifs = [], notifications = [], unreadCount = 0, notifHasMore, loadMoreNotifications, markNotifRead, markAllNotifsRead, announce, dismissNotif } = useNotifs();
  const { onboardingDocUrl } = useDocuments();
  const { requests = [] } = useRequests();
  const { reservations = [] } = useReservations();
  const { hourCompensations = [] } = useHours();
  const { personalDays = [] } = usePersonalDays() || {};
  const { loadingData = false, loadFailed = false, refresh } = useDataSync() || {};

  // The sections of the navigation, downloaded one by one while the browser is idle once the first
  // page is up: a section opened for the first time otherwise showed a blank frame (~175 ms on a
  // throttled phone) between the old page leaving and the new one arriving. A page already here is
  // drawn at once (App.tsx). Not on a connection that asked to save data.
  const prefetched = useRef(false);
  useEffect(() => {
    if (loadingData || prefetched.current || navigator.connection?.saveData) return undefined;
    prefetched.current = true;
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 200));
    const cancel = window.cancelIdleCallback || clearTimeout;
    // The dropdowns' react-aria goes first: evaluated the first time a page showed a dropdown, it
    // blocked that page's first frame for ~300 ms
    const queue = [
      () => import('./ui/Select/SelectMenu'),
      () => import('./ui/TimeInput/TimeInput'),
      ...['reservations', 'requests', 'horas', 'mas', 'fichaje', 'news', 'employees', 'profile', 'settings'].map((name) => () => loadPage(name)),
    ];
    let handle = 0;
    let stopped = false;
    const next = () => {
      const load = queue.shift();
      if (!load || stopped) return;
      handle = idle(() => { load().catch(() => {}).finally(next); }, { timeout: 4000 });
    };
    next();
    return () => { stopped = true; cancel(handle); };
  }, [loadingData]);
  const [retrying, setRetrying] = useState(false);
  const retryLoad = async () => { setRetrying(true); try { await refresh?.(); } finally { setRetrying(false); } };

  const now = useClock();
  // Today from the real clock events: the avatar ring and the header's workday figure
  const workday = useMyWorkday();
  const clockStr = now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  const isDark = theme === 'dark';

  // Nav badges: like reservations, an employee only counts their own requests and personal days
  const pendingRequestsCount = [...requests, ...personalDays]
    .filter(r => r.status === 'pending' && (user?.role === 'admin' || r.employeeId === user?.id)).length;
  const pendingReservationsCount = user?.role === 'admin'
    ? reservations.filter(r => r.status === 'pending').length
    : reservations.filter(r => r.status === 'pending' && r.employeeId === user?.id).length;
  const pendingAdminCount = hourCompensations.filter(h => h.status === 'pending').length;

  const navBadges = {
    requests: pendingRequestsCount,
    reservations: pendingReservationsCount,
    admin: pendingAdminCount
  };

  /* The signed-in person's own numbers (profile block) */
  const myUpcoming = useMemo(() =>
    reservations
      .filter(r => r.employeeId === user?.id && isUpcoming(r, now) && r.status !== 'rejected' && r.status !== 'cancelled')
      .sort((a, b) => (a.date + (a.timeStart || '')).localeCompare(b.date + (b.timeStart || ''))),
  [reservations, user?.id, now]);

  const myOpenRequests = useMemo(() =>
    requests.filter(r => r.employeeId === user?.id && r.status === 'pending').length
    + personalDays.filter(p => p.employeeId === user?.id && p.status === 'pending').length,
  [requests, personalDays, user?.id]);

  const [notiMenu, setNotiMenu] = useState(false);

  // The rail with the names of the sections: open from the start on wide screens, then as the
  // person leaves it. `moved`: they just changed it, so the page glides.
  const [rail, setRail] = useState(() => ({ open: railStartsOpen(), moved: false }));
  const toggleRail = useCallback(() => setRail(({ open }) => {
    try { localStorage.setItem(RAIL_KEY, open ? 'closed' : 'open'); } catch { /* only for this visit */ }
    return { open: !open, moved: true };
  }), []);

  const [policyRead, setPolicyRead] = useState(false);
  const [policyTimer, setPolicyTimer] = useState(5);

  // An admin can mark the rules as pending again: start the reading over
  useEffect(() => {
    if (user && user.policyAccepted !== true) {
      setPolicyRead(false);
      setPolicyTimer(5);
    }
  }, [user?.id, user?.policyAccepted]);

  useEffect(() => {
    if (user && user.policyAccepted !== true && policyTimer > 0) {
      const t = setTimeout(() => setPolicyTimer(p => p - 1), 1000);
      return () => clearTimeout(t);
    }
  }, [user, policyTimer]);

  const notiMenuRef = useRef(null);

  const resetIdle = useCallback(() => setLastActivity(Date.now()), [setLastActivity]);

  useEffect(() => {
    const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
    events.forEach(e => document.addEventListener(e, resetIdle, { passive: true }));
    return () => events.forEach(e => document.removeEventListener(e, resetIdle));
  }, [resetIdle]);

  useEffect(() => {
    function handler(e) {
      if (notiMenuRef.current && !notiMenuRef.current.contains(e.target))
        setNotiMenu(false);
    }
    document.addEventListener('mousedown', handler, { passive: true });
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const handleNavigate = useCallback((id) => {
    if (id === 'assistant') openAssistant();
    else navigate('/' + id);
  }, [navigate, openAssistant]);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const closeCmd = useCallback(() => setCmdOpen(false), []);
  const openShortcuts = useCallback(() => setShortcutsOpen(true), []);
  // Which way the content travels: towards the side of the new section's tab in the dock
  const [tabShift, setTabShift] = useState({ page, dir: 0 });
  if (tabShift.page !== page) setTabShift({ page, dir: Math.sign(dockPosition(page) - dockPosition(tabShift.page)) });
  const sectionMotion = useMemo(() => ({ dir: reduceMotion ? 0 : tabShift.dir, reduce: Boolean(reduceMotion) }), [reduceMotion, tabShift.dir]);
  const cmdMounted = useEverTrue(cmdOpen);
  const shortcutsMounted = useEverTrue(shortcutsOpen);
  const policyMounted = useEverTrue(Boolean(user) && user.policyAccepted !== true);

  useEffect(() => {
    const G_MAP = { d: 'dashboard', f: 'fichaje', r: 'reservations', s: 'requests', h: 'horas', n: 'news', e: 'employees', p: 'profile', a: 'settings', m: 'admin' };
    const isTyping = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    let gPending = false;
    let gTimer;
    let fPending = false;
    let fTimer;

    const onKey = (e) => {
      // Ctrl/⌘ K works everywhere, even while typing
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen(o => !o);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      // Letter shortcuts stay quiet while any dialog is open
      if (document.querySelector('[aria-modal="true"]')) return;

      if (gPending) {
        gPending = false;
        clearTimeout(gTimer);
        const id = G_MAP[e.key.toLowerCase()];
        if (id && (id !== 'admin' || user?.role === 'admin')) {
          e.preventDefault();
          handleNavigate(id);
        }
        return;
      }
      // F then E: clock in from anywhere when not clocked in yet; otherwise Fichaje opens
      // (clocking out stays a deliberate press there)
      if (fPending) {
        fPending = false;
        clearTimeout(fTimer);
        if (e.key.toLowerCase() === 'e') {
          e.preventDefault();
          if (workday.loaded && workday.state === 'off' && workday.expectedMinutes > 0) {
            clockEvent(supabase, 'in', { source: 'web' }).then((res) => {
              if (res.error) { announce?.('❌', toUserMessage(res.error), 7000); return; }
              announce?.('✅', `Entrada fichada a las ${madridTime(res.entry.at)}.`);
              emitClockChange();
            });
          } else {
            handleNavigate('fichaje');
          }
        }
        return;
      }
      if (e.key === '/') { e.preventDefault(); setCmdOpen(true); return; }
      if (e.key === '?') { e.preventDefault(); setShortcutsOpen(true); return; }
      if (e.key.toLowerCase() === 'g') {
        gPending = true;
        gTimer = setTimeout(() => { gPending = false; }, 1200);
      }
      if (e.key.toLowerCase() === 'f') {
        fPending = true;
        fTimer = setTimeout(() => { fPending = false; }, 1200);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); clearTimeout(gTimer); clearTimeout(fTimer); };
  }, [handleNavigate, user?.role, workday.loaded, workday.state, workday.expectedMinutes, announce]);

  const handleMarkAllRead = () => markAllNotifsRead?.(user?.id);
  const meta = PAGE_META[page];
  const docTitle = meta?.title || (page === 'dashboard' ? 'Inicio' : null);

  useEffect(() => {
    document.title = docTitle ? `${docTitle} · Margube` : 'Margube';
  }, [docTitle]);

  // Each page opens at the top (the panel scrolls on desktop, the window on phones). It happens
  // once the old page has faded out (AnimatePresence onExitComplete below): scrolling at the click
  // made the leaving page jump to its top while it was still on screen.
  const panelRef = useRef(null);
  // Real Liquid Glass («Intenso»): the cards stop refracting while the pages cross (liquidRefraction.js)
  const firstPage = useRef(true);
  useEffect(() => {
    if (firstPage.current) { firstPage.current = false; return; }
    window.dispatchEvent(new Event(LIQUID_PAUSE_EVENT));
  }, [page]);
  const scrollToTop = useCallback(() => {
    panelRef.current?.scrollTo(0, 0);
    window.scrollTo(0, 0);
    // What had the focus left with the old page: the new one takes it, so the keyboard and screen
    // readers carry on from there instead of from the top of the window
    if (!document.activeElement || document.activeElement === document.body) panelRef.current?.focus({ preventScroll: true });
  }, []);

  // A section change is said to screen readers: nothing else tells them the page is another one
  const [announcedPage, setAnnouncedPage] = useState('');
  const announcedRef = useRef(page);
  useEffect(() => {
    if (announcedRef.current === page) return;
    announcedRef.current = page;
    setAnnouncedPage(docTitle || '');
  }, [page, docTitle]);

  // Notifications bell + dropdown, in the top bar
  const bellNode = (
            <div className={styles.bellWrap} ref={notiMenuRef}>
              <button
                type="button"
                data-liquid
                className={clsx(styles.iconBtn, { [styles.iconBtnActive]: notiMenu })}
                onClick={() => setNotiMenu(v => !v)}
                aria-label={`Notificaciones${unreadCount > 0 ? ` (${unreadCount} sin leer)` : ''}`}
                aria-expanded={notiMenu}
              >
                <Bell size={18} aria-hidden="true" />
              </button>
              {unreadCount > 0 && (
                <motion.span
                  key={unreadCount}
                  initial={{ scale: 0.6, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={SPRING.badge}
                  className={styles.badge}
                  aria-hidden="true"
                >
                  {unreadCount > 9 ? '9+' : unreadCount}
                </motion.span>
              )}

              <NotificationsDropdown
                notiMenu={notiMenu}
                setNotiMenu={setNotiMenu}
                unreadCount={unreadCount}
                notifications={notifications}
                hasMore={notifHasMore}
                loadMore={loadMoreNotifications}
                handleMarkAllRead={handleMarkAllRead}
                markNotifRead={markNotifRead}
                navigate={navigate}
                user={user}
              />
            </div>
  );

  return (
    <div className={clsx(styles.layout, 'app-shell', rail.open && styles.railOpen, rail.moved && styles.railMoved)}>
      {/* The wallpaper the panels frost over */}
      <Wallpaper />

      {/* Computers: the sections in a floating rail on the left */}
      <GlassRail
        items={user?.role === 'admin' ? [...navItems, ...adminItems] : navItems}
        page={page}
        badges={navBadges}
        onNavigate={handleNavigate}
        onLogout={() => logout()}
        open={rail.open}
        onToggle={toggleRail}
      />

      <div className={styles.main}>
        <GlassHeader
          items={user?.role === 'admin' ? [...navItems, ...adminItems] : navItems}
          page={page}
          badges={navBadges}
          onNavigate={handleNavigate}
          onSearch={() => setCmdOpen(true)}
          section={page === 'dashboard' ? { label: 'Inicio', icon: LayoutDashboard } : meta && { label: meta.title, icon: meta.icon }}
          clockStr={clockStr}
          bell={bellNode}
          avatar={(
            <ProfileRing progress={workday.progress} size={46}>
              <Avatar initials={user?.avatar || '??'} src={user?.avatarUrl} size={38} />
            </ProfileRing>
          )}
          user={user}
          workday={Math.round(workday.progress)}
          upcomingCount={myUpcoming.length}
          openRequests={myOpenRequests}
          onLogout={() => logout()}
          isDark={isDark}
          onToggleTheme={() => setMode(isDark ? 'light' : 'dark')}
        >
          <TopProgress active={loadingData} />
        </GlassHeader>

        <main ref={panelRef} className={styles.panel} id="main-content" tabIndex={-1} role="main" aria-busy={loadingData}>
          {/* Changing section, as in the app's dock: the new section fades in while travelling
              TAB_SHIFT px from the side of its tab (a tab to the right comes in from the right) and
              the old one leaves towards its own side, so the content follows the dock's lens.
              Reduced motion keeps only the fade. The page's own panels then rise in their short
              cascade (.reference-motion [data-motion-panel], global.scss). */}
          <AnimatePresence mode="wait" initial={false} custom={sectionMotion} onExitComplete={scrollToTop}>
            <motion.div
              key={page}
              className={clsx(styles.panelInner, 'reference-motion', 'ui-zoom')}
              custom={sectionMotion}
              variants={SECTION_SHIFT}
              initial="enter"
              animate="show"
              exit="leave"
            >
              {meta && (
                <div className={clsx(styles.pageIntro, meta.touch && styles.pageIntroTouchOwn, meta.desk && styles.pageIntroDeskOwn, meta.own && styles.pageIntroOwn, meta.coverOwn && styles.pageIntroCoverOwn)} style={meta.width ? { maxWidth: meta.width, marginInline: 'auto' } : undefined}>
                  {/* The section's mark beside today's date, as on every page (a masthead on phones and tablets) */}
                  <p className={styles.introEyebrow}>
                    {meta.icon && <span className={styles.introMark} aria-hidden="true"><meta.icon size={15} /></span>}
                    <span>{meta.kicker ? `${meta.kicker} · ` : ''}{capitalize(now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }))}</span>
                  </p>
                  <h1 className={styles.pageTitle}>{meta.title}</h1>
                  <p className={styles.pageDesc}>{meta.desc}</p>
                </div>
              )}
              {/* First data sync shows the page skeleton instead of empty states */}
              {loadFailed && !loadingData && (
                <div className={styles.loadError} role="alert">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>Algunos datos no se han podido cargar. Lo que ves puede estar incompleto.</span>
                  <button type="button" onClick={retryLoad} disabled={retrying}>
                    {retrying ? 'Reintentando…' : 'Reintentar'}
                  </button>
                </div>
              )}
              {loadingData ? <PageLoader /> : (
                <ErrorBoundary resetKey={page}>
                  <Suspense fallback={<PageLoader />}>
                    {children}
                  </Suspense>
                </ErrorBoundary>
              )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* Phones: sections in a dock at the bottom (tablets and computers have them in the top bar) */}
      <GlassTabBar
        items={user?.role === 'admin' ? [...navItems, ...adminItems] : navItems}
        page={page}
        badges={navBadges}
        onNavigate={handleNavigate}
        onReselect={scrollToTop}
      />

      <p className="sr-only" role="status">{announcedPage}</p>

      <LiveToastContainer liveNotifs={liveNotifs} onDismiss={dismissNotif} />

      {cmdMounted && (
        <Suspense fallback={null}>
          <CommandPalette open={cmdOpen} onClose={closeCmd} onShowShortcuts={openShortcuts} />
        </Suspense>
      )}
      {shortcutsMounted && (
        <Suspense fallback={null}>
          <ShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} isAdmin={user?.role === 'admin'} />
        </Suspense>
      )}
      <ConnectionStatus />
      <IdleWarning />

      <AnimatePresence>
        {needsOnboarding && <Suspense key="onboarding" fallback={null}><OnboardingModal /></Suspense>}
      </AnimatePresence>

      {/* Blocks the app until the internal rules are read and signed */}
      {policyMounted && (
        <Suspense fallback={null}>
          <PolicyModal
            user={user}
            policyAccepted={user?.policyAccepted}
            policyTimer={policyTimer}
            policyRead={policyRead}
            setPolicyRead={setPolicyRead}
            onboardingDocUrl={onboardingDocUrl}
            onSigned={() => { patchUser({ policyAccepted: true }); refreshEmployees(); }}
          />
        </Suspense>
      )}
    </div>
  );
}
