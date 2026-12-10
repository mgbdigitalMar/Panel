import { notificationPresentation } from '../../shared/services/notificationPresentation.js';
import { GLASS_STORAGE_KEY, normalizeGlass } from '../../shared/config/glass.js';
import { createContext, useContext, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react'
import { flushSync } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { hasPage } from '../pageLoaders'
import { supabase } from '../utils/supabase'
import {
  showSystemNotification, playNotificationSound, notificationsEnabled,
  enablePush, disablePush, getRegistration, listenForNotificationClicks,
} from '../services/webPush'
import {
  workModeSyncUpdate, changeWorkMode as changeWorkModeSvc, REQUEST_WORK_MODE, localISODate,
} from '../../shared/services/workMode.js'
import { mapProfile, fetchDnis, withDni } from '../../shared/services/profiles.js'
import { signIn, isFirstAccess } from '../../shared/services/auth.js'
import {
  fetchReservations as fetchReservationsSvc, fetchRooms as fetchRoomsSvc, fetchVehicles as fetchVehiclesSvc,
  updateReservationStatus as updateReservationStatusSvc, deleteResource as deleteResourceSvc,
} from '../../shared/services/reservations.js'
import { fetchRequests as fetchRequestsSvc } from '../../shared/services/requests.js'
import {
  fetchNotifications as fetchNotificationsSvc, fetchUnreadCount, markNotifRead as markNotifReadSvc,
  markAllNotifsRead as markAllNotifsReadSvc, mergeNotification, subscribeToNotifications,
  NOTIFICATIONS_PAGE_SIZE,
} from '../../shared/services/notifications.js'
import { safeFileUrl } from '../../shared/utils/urls.js'
import {
  signFileUrls, storageRefUrl, removeStorageFile as removeStorageFileSvc,
  DOCUMENTS_BUCKET, SIGNED_URL_REFRESH_MS,
} from '../../shared/services/storageFiles.js'
import { toUserMessage } from '../../shared/utils/errors.js'
import { clearDrafts } from '../utils/drafts'
import { applyAccessibility, normalizeAccessibility, readAccessibility, saveAccessibility } from '../utils/accessibility'
import { startLiquidRefraction } from '../glass/liquidRefraction'
import { supportsWebGLGlass } from '../glass/webglSupport'

export const ThemeCtx = createContext()

function resolveTheme(mode) {
  if (mode === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return mode;
}

export function ThemeProvider({ children }) {
  // mode = 'light' | 'dark' | 'system'
  const [mode, setModeState] = useState(() => {
    try { return localStorage.getItem('app-theme-mode') || 'dark'; } catch { return 'dark'; }
  })
  const [glassIntensity, setGlassState] = useState(() => {
    try { return normalizeGlass(localStorage.getItem(GLASS_STORAGE_KEY)); } catch { return 'normal'; }
  });
  useEffect(() => {
    document.documentElement.dataset.glassIntensity = glassIntensity;
    try { localStorage.setItem(GLASS_STORAGE_KEY, glassIntensity); } catch {}
  }, [glassIntensity]);
  const setGlassIntensity = (value) => setGlassState(normalizeGlass(value));

  // «Accesibilidad» in Ajustes: text size, contrast and movement, on this device
  const [accessibility, setAccessibilityState] = useState(readAccessibility);
  useLayoutEffect(() => { applyAccessibility(accessibility); }, [accessibility]);
  const setAccessibility = (changes) => setAccessibilityState((prev) => {
    const next = normalizeAccessibility({ ...prev, ...changes });
    saveAccessibility(next);
    return next;
  });

  // The refraction engine (glass/liquidRefraction.js): the chrome (header buttons, dock, rail) bends
  // what is behind it with a composited backdrop-filter, all the time, scroll included. «Intenso»
  // adds the WebGL glass under the cards (Wallpaper.jsx). liquid-glass-react was tried as a layer
  // under every surface and removed: its filter was redrawn on the main thread on every frame
  // something moved behind it, and on a desktop GPU (Brave, RTX 3050) hovering the cards fell to
  // ~20 fps and changing section to ~25 fps, against ~140 fps with this engine.
  useEffect(() => {
    if (glassIntensity === 'off' || accessibility.contrast) return undefined;
    // «Intenso» bends the chrome's rim more than twice as much as «Normal» (1.6 against 0.72)
    const options = glassIntensity === 'strong'
      ? (supportsWebGLGlass() ? { only: '[data-liquid]', strength: 1.6 } : { strength: 1.6 })
      : {
        only: glassIntensity === 'normal' ? '[data-liquid]' : '[data-liquid="dock"]',
        strength: glassIntensity === 'normal' ? 0.72 : 0.4,
      };
    const reduced = window.matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)');
    let stop = () => {};
    const sync = () => {
      stop();
      stop = reduced.matches ? () => {} : startLiquidRefraction(options);
    };
    sync();
    reduced.addEventListener?.('change', sync);
    return () => { reduced.removeEventListener?.('change', sync); stop(); };
  }, [glassIntensity, accessibility.contrast]);

  const applyMode = (m) => {
    const resolved = resolveTheme(m);
    document.documentElement.setAttribute('data-theme', resolved);
    try { localStorage.setItem('app-theme-mode', m); } catch {}
  }

  useEffect(() => { applyMode(mode); }, []);

  useEffect(() => { applyMode(mode); }, [mode]);

  // Listen to OS preference changes when mode === 'system'
  useEffect(() => {
    if (mode !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => applyMode('system');
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [mode]);

  // Remember where the last press happened so the theme reveal starts there
  useEffect(() => {
    const track = (e) => {
      const root = document.documentElement;
      root.style.setProperty('--vt-x', `${e.clientX}px`);
      root.style.setProperty('--vt-y', `${e.clientY}px`);
      const r = Math.hypot(Math.max(e.clientX, innerWidth - e.clientX), Math.max(e.clientY, innerHeight - e.clientY));
      root.style.setProperty('--vt-r', `${Math.ceil(r)}px`);
    };
    window.addEventListener('pointerdown', track, { passive: true });
    return () => window.removeEventListener('pointerdown', track);
  }, []);

  // Theme changes that alter the resolved theme play a circular reveal (a short crossfade under
  // reduced motion, global.scss)
  // React renders the new theme inside the transition (flushSync): deferring it to after the
  // capture saved nothing at the start and put a ~150 ms frame in the middle of the reveal
  const withThemeTransition = (update) => {
    if (!document.startViewTransition) { update(); return; }
    const root = document.documentElement;
    // Colour transitions would make the new snapshot start from the old palette
    root.classList.add('theme-switching');
    const vt = document.startViewTransition(() => {
      flushSync(update);
    });
    vt.finished.finally(() => root.classList.remove('theme-switching'));
  };

  const setMode = (m) => {
    if (resolveTheme(m) === resolveTheme(mode)) { setModeState(m); return; }
    withThemeTransition(() => { setModeState(m); applyMode(m); });
  };
  const theme = resolveTheme(mode);

  return <ThemeCtx.Provider value={{ theme, mode, setMode, glassIntensity, setGlassIntensity, accessibility, setAccessibility }}>{children}</ThemeCtx.Provider>
}
export function useTheme() { return useContext(ThemeCtx) }

export const DataCtx = createContext()
export const RequestsCtx = createContext()
export const ReservationsCtx = createContext()
export const DocumentsCtx = createContext()
export const HoursCtx = createContext()
export const PersonalDaysCtx = createContext()
export const NewsCtx = createContext()
export const NotifsCtx = createContext()
export const DataSyncCtx = createContext()

// ── Lists ───────────────────────────────────────────────────────────────────────────────────────
// The queries behind DataProvider, at module level so the start-up prefetch can run them before
// React has drawn anything. Each resolves to the rows ready for the screen, or null on failure.

async function loadDocuments() {
  const { data, error } = await supabase
    .from('documents')
    .select(`
      id, title, description, file_url, status, created_at, updated_at,
      sender_id, recipient_id,
      sender:profiles!documents_sender_id_fkey(name),
      recipient:profiles!documents_recipient_id_fkey(name)
    `)
    .order('created_at', { ascending: false })
  if (error || !data) {
    if (error) console.error('documents:', error)
    return null
  }
  // Private bucket: each file gets a signed URL for this person (fileRef keeps the reference)
  return signFileUrls(supabase, data.map(d => ({
    id: d.id,
    title: d.title,
    description: d.description,
    fileUrl: safeFileUrl(d.file_url),
    status: d.status,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    senderId: d.sender_id,
    senderName: d.sender?.name || null,
    recipientId: d.recipient_id,
    recipientName: d.recipient?.name || null,
  })))
}

async function loadHourCompensations() {
  const { data, error } = await supabase
    .from('hour_compensations')
    .select(`
      id, date, reason, hours, type, status, created_at, reviewed_at,
      employee_id, reviewed_by,
      employee:profiles!hour_compensations_employee_id_fkey(name),
      reviewer:profiles!hour_compensations_reviewed_by_fkey(name)
    `)
    .order('created_at', { ascending: false })
  if (error || !data) {
    if (error) console.error('hour_compensations:', error)
    return null
  }
  return data.map(h => ({
    id: h.id,
    employeeId: h.employee_id,
    employeeName: h.employee?.name || null,
    reviewerId: h.reviewed_by,
    reviewerName: h.reviewer?.name || null,
    date: h.date,
    reason: h.reason,
    hours: parseFloat(h.hours),
    type: h.type,
    status: h.status,
    reviewedAt: h.reviewed_at,
    createdAt: h.created_at,
  }))
}

// Employees load only their own personal days; admins load everyone's
async function loadPersonalDays(user) {
  let query = supabase
    .from('personal_days')
    .select(`
      id, date, reason, file_url, status, created_at, reviewed_at,
      employee_id, reviewed_by,
      employee:profiles!personal_days_employee_id_fkey(name),
      reviewer:profiles!personal_days_reviewed_by_fkey(name)
    `)
    .order('created_at', { ascending: false })
  if (user.role !== 'admin') query = query.eq('employee_id', user.id)
  const { data, error } = await query
  if (error || !data) {
    if (error) console.error('personal_days:', error)
    return null
  }
  return signFileUrls(supabase, data.map(p => ({
    id: p.id,
    employeeId: p.employee_id,
    employeeName: p.employee?.name || null,
    reviewerId: p.reviewed_by,
    reviewerName: p.reviewer?.name || null,
    date: p.date,
    reason: p.reason,
    fileUrl: safeFileUrl(p.file_url),
    status: p.status,
    reviewedAt: p.reviewed_at,
    createdAt: p.created_at,
  })))
}

async function loadNews() {
  const { data, error } = await supabase
    .from('news')
    .select('*, author:profiles!news_author_id_fkey(name, avatar_initials)')
    .order('published_at', { ascending: false })
  if (error || !data) {
    if (error) console.error('news:', error)
    return null
  }
  return data.map(n => ({
    id: n.id,
    type: n.type,
    title: n.title,
    content: n.content,
    authorId: n.author_id,
    authorName: n.author?.name || 'Usuario eliminado',
    authorAvatar: n.author?.avatar_initials || '??',
    date: n.published_at,
    pinned: n.pinned,
    category: n.category,
    isActive: n.is_active,
    createdAt: n.created_at
  }))
}

// Same queries as the app (shared/services): requests carry who reviewed them, and rooms and
// vehicles whether they can be booked (an admin can hide one from the app or the web). The
// reservations_full view has no employee_id. Employees load only their own requests.
const LIST_LOADERS = {
  requests: (user) => fetchRequestsSvc(supabase, user.role === 'admin' ? {} : { employeeId: user.id }),
  reservations: () => fetchReservationsSvc(supabase),
  rooms: async () => (await fetchRoomsSvc(supabase))?.map(r => ({ ...r, equipment: r.equipment || [] })) ?? null,
  vehicles: () => fetchVehiclesSvc(supabase),
  documents: loadDocuments,
  hours: loadHourCompensations,
  personalDays: loadPersonalDays,
  news: loadNews,
}
// What these return depends on the person's role
const ROLE_BOUND = new Set(['requests', 'personalDays'])

const loadNotifications = (userId) => Promise.all([
  fetchNotificationsSvc(supabase, userId),
  fetchUnreadCount(supabase, userId),
])

// ── Start-up prefetch ───────────────────────────────────────────────────────────────────────────
// Restoring a session or signing in, the lists are asked for together with the person's profile,
// not after the app has drawn its frame: the first screen waits one round trip less. DataProvider
// takes each one once (takeBoot); anything later asks the database again.
// After this long without activity the session is closed (AuthProvider)
const IDLE_TIMEOUT = 60 * 1000
const BOOT_TTL = 20 * 1000
let boot = null // { userId, at, lists: { name: Promise<{ data, role? } | null> } }
let restoreBoot = null // { userId, sessionData: Promise }

/** `role` may be a promise (signing in: it arrives with the profile) */
function prefetchUserData(userId, role) {
  const roleReady = Promise.resolve(role).catch(() => null)
  const lists = {}
  for (const [name, load] of Object.entries(LIST_LOADERS)) {
    const pending = ROLE_BOUND.has(name)
      ? roleReady.then(r => (r ? load({ id: userId, role: r }).then(data => ({ data, role: r })) : null))
      : load().then(data => ({ data }))
    // A prefetch that throws is simply asked for again by DataProvider
    lists[name] = pending.catch(() => null)
  }
  lists.notifications = loadNotifications(userId).then(data => ({ data })).catch(() => null)
  boot = { userId, at: Date.now(), lists }
}

/** The prefetched rows of `name` for `user`, once; null when there is nothing to take */
function takeBoot(name, user) {
  if (!boot || !user?.id || boot.userId !== user.id || Date.now() - boot.at > BOOT_TTL) return null
  const pending = boot.lists[name]
  if (!pending) return null
  delete boot.lists[name]
  // undefined = ask again (the prefetch threw, or the role turned out different)
  return pending.then(res => (res && (!res.role || res.role === user.role) ? res.data : undefined))
}

/**
 * Resolves when the prefetched lists of `userId` have arrived, or after `ms` at most. Showing the
 * app only then, its first frame already holds the page: otherwise the whole shell is drawn once
 * around a loader and again a moment later with the page, which on a mid-range phone cost ~300 ms.
 */
function bootSettled(userId, ms = 1500) {
  if (!boot || boot.userId !== userId) return Promise.resolve()
  return Promise.race([
    Promise.all(Object.values(boot.lists)),
    new Promise(resolve => setTimeout(resolve, ms)),
  ])
}

function clearBoot() {
  boot = null
  restoreBoot = null
}

/**
 * Called as the app's code starts (App.tsx), before anything is drawn. A browser that was active
 * in the last minute will restore its session (AuthProvider), so its profile and lists are asked
 * for now; AuthProvider and DataProvider then pick them up.
 */
export function startBootPrefetch() {
  let stored = null
  try { stored = JSON.parse(localStorage.getItem('margube_session') || 'null') } catch { /* corrupt entry */ }
  if (!stored?.id || Date.now() - stored.lastActivity > IDLE_TIMEOUT) return
  const session = supabase.auth.getSession()
    .then(({ data }) => (data?.session?.user?.id === stored.id ? data.session : null))
    .catch(() => null)
  const sessionData = session.then(s => (s ? loadSessionData(s.user.id) : null)).catch(() => null)
  restoreBoot = { userId: stored.id, sessionData }
  session.then(s => {
    // The role saved with the session is a guess: a list that depends on it is asked for again
    // when the profile says otherwise (takeBoot)
    if (s) prefetchUserData(s.user.id, stored.role || sessionData.then(d => d?.profile?.role))
  })
}

function takeRestoreBoot(userId) {
  const pending = restoreBoot?.userId === userId ? restoreBoot.sessionData : null
  restoreBoot = null
  return pending
}

// The person's profile, the employee list and the DNIs do not depend on each other: asked for
// together, signing in and restoring a session wait for one round trip to Supabase instead of
// three in a row before the first page can load.
async function loadSessionData(id) {
  const [own, all, dnis] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', id).maybeSingle(),
    supabase.from('profiles').select('*').order('name'),
    // The DNI is private (profile_private): the person sees their own, admins every one
    fetchDnis(supabase),
  ])
  if (all.error) console.error('employees:', all.error)
  return {
    profile: own.error || !own.data ? null : withDni([mapProfile(own.data)], dnis)[0],
    employees: all.error ? null : withDni(all.data.map(mapProfile), dnis),
  }
}

export function DataProvider({ children }) {
  const [requests, setRequestsState]         = useState([])
  const [reservations, setReservationsState] = useState([])
  const [rooms, setRooms]                    = useState([])
  const [vehicles, setVehicles]              = useState([])
  const [documents, setDocuments]            = useState([])
  const [hourCompensations, setHourCompensations] = useState([])
  const [news, setNews]                      = useState([])
  const [personalDays, setPersonalDays]      = useState([])
  const [notifications, setNotifications]    = useState([]) // Persistent DB notifications
  const [unreadCount, setUnreadCount]        = useState(0)  // All of them, not only the loaded page
  const [notifHasMore, setNotifHasMore]      = useState(false)
  const [loadingData, setLoadingData]        = useState(true)
  // A list could not be loaded: Layout offers to retry instead of showing it as empty
  const [loadFailed, setLoadFailed]          = useState(false)
const [readIds, setReadIds] = useState(() => {
  try {
    return new Set(JSON.parse(localStorage.getItem('margube_readNotifs') || '[]'));
  } catch {
    return new Set();
  }
})
  const [liveNotifs, setLiveNotifs]        = useState([])  // Real-time toasts

  // Removes the object behind a row's file (its stored reference, or the signed URL) from the bucket
  const removeStorageFile = (row) => removeStorageFileSvc(supabase, row?.fileRef || row?.fileUrl)

  // A list asked for at start-up (startBootPrefetch / login) is taken from there the first time;
  // every later load (retry, reconnect, sync event) asks the database again
  const loadList = async (name) => {
    const early = takeBoot(name, user)
    const data = early ? await early : undefined
    return data === undefined ? LIST_LOADERS[name](user) : data
  }

  // The database is the source of truth: this runs on login, on reconnecting and on sync events.
  // Older pages the person opened in the history stay until the next login.
  const fetchNotifications = async (userId) => {
    if (!userId) return
    const early = userId === user?.id ? takeBoot('notifications', user) : null
    const [rows, unread] = (early && await early) || await loadNotifications(userId)
    if (unread !== null) setUnreadCount(unread)
    if (!rows) return
    setNotifications(prev => {
      const fresh = new Set(rows.map(n => n.id))
      const oldest = rows[rows.length - 1]?.created_at
      const older = oldest ? prev.filter(n => !fresh.has(n.id) && n.created_at < oldest) : []
      return [...rows, ...older]
    })
    setNotifHasMore(current => current || rows.length === NOTIFICATIONS_PAGE_SIZE)
  }

  // Historial: the next page after the oldest one on screen
  const loadMoreNotifications = async () => {
    const oldest = notifications[notifications.length - 1]?.created_at
    if (!user?.id || !oldest) return
    const rows = await fetchNotificationsSvc(supabase, user.id, { before: oldest })
    if (!rows) return
    setNotifications(prev => [...prev, ...rows.filter(r => !prev.some(n => n.id === r.id))])
    setNotifHasMore(rows.length === NOTIFICATIONS_PAGE_SIZE)
  }

  const markNotifRead = async (id) => {
    let wasUnread = false
    setNotifications(prev => prev.map(n => {
      if (String(n.id) !== String(id)) return n
      wasUnread = !n.read
      return { ...n, read: true }
    }))
    if (wasUnread) setUnreadCount(c => Math.max(0, c - 1))
    await markNotifReadSvc(supabase, id)
  }

  const markAllNotifsRead = async (userId) => {
    if (!userId) return
    setNotifications(prev => prev.map(n => ({ ...n, read: true })))
    setUnreadCount(0)
    await markAllNotifsReadSvc(supabase, userId)
  }

  // The queries live in LIST_LOADERS (shared with the start-up prefetch). A list that could not be
  // loaded keeps what is on screen (showing sample data would look real) and offers a retry.
  async function fetchRequests() {
    if (!user?.id) { setRequestsState([]); return }
    const data = await loadList('requests')
    if (data) setRequestsState(data)
    else setLoadFailed(true)
  }

  async function fetchReservations() {
    const data = await loadList('reservations')
    if (data) setReservationsState(data)
    else setLoadFailed(true)
  }

  async function fetchRooms() {
    const data = await loadList('rooms')
    if (data) setRooms(data)
    else setLoadFailed(true)
  }

  async function fetchVehicles() {
    const data = await loadList('vehicles')
    if (data) setVehicles(data)
    else setLoadFailed(true)
  }

  async function fetchDocuments() {
    const data = await loadList('documents')
    if (data) setDocuments(data)
    else setLoadFailed(true)
  }

  async function fetchHourCompensations() {
    const data = await loadList('hours')
    if (data) setHourCompensations(data)
    else setLoadFailed(true)
  }

  async function fetchPersonalDays() {
    if (!user?.id) { setPersonalDays([]); return }
    const data = await loadList('personalDays')
    if (data) setPersonalDays(data)
    else setLoadFailed(true)
  }

  async function fetchNews() {
    const data = await loadList('news')
    if (data) setNews(data)
    else setLoadFailed(true)
  }

  const auth = useContext(AuthCtx)
  const user = auth?.user
  const employees = auth?.employees || []

  useEffect(() => {
    if (!user?.id) {
      setNotifications([])
      setUnreadCount(0)
      setNotifHasMore(false)
    }
  }, [user?.id])

  // Icon badge of the installed PWA (the service worker sets it when a push arrives)
  useEffect(() => {
    if (!('setAppBadge' in navigator)) return
    if (unreadCount > 0) navigator.setAppBadge(unreadCount).catch(() => {})
    else navigator.clearAppBadge().catch(() => {})
  }, [unreadCount])

  // A tapped push opens /ruta?notif=<id>: mark it read and leave a clean URL
  const location = useLocation()
  const navigateInApp = useNavigate()
  useEffect(() => {
    if (!user?.id) return
    const params = new URLSearchParams(location.search)
    const id = params.get('notif')
    if (!id) return
    markNotifRead(id)
    params.delete('notif')
    const search = params.toString()
    navigateInApp(`${location.pathname}${search ? `?${search}` : ''}`, { replace: true })
  }, [user?.id, location.search])

  const refetchAll = () => {
    setLoadFailed(false)
    return Promise.all([
    fetchRequests(), fetchReservations(), fetchRooms(), fetchVehicles(),
    fetchDocuments(), fetchHourCompensations(), fetchPersonalDays(), fetchNews(),
    ])
  }

  useEffect(() => {
    // Signed out (login screen, after logout): the tables are closed to the anon role, so loading
    // would only fill the console with 401 / "permission denied". Clear what the last person saw.
    if (!user?.id) {
      setRequestsState([]); setReservationsState([]); setRooms([]); setVehicles([]); setDocuments([])
      setHourCompensations([]); setNews([]); setPersonalDays([]); setLiveNotifs([])
      setLoadFailed(false)
      setLoadingData(false)
      return undefined
    }
    setLoadingData(true)
    refetchAll().finally(() => setLoadingData(false))
    // Not left to the channel's first sync: the inbox must load even if the socket can't connect
    fetchNotifications(user.id)

    // One table change often produces two events (e.g. the request UPDATE and
    // its row in `notifications`): the blip plays once per burst.
    let lastSoundAt = 0
    const pushNotif = (icon, msg) => {
      const id = Date.now() + Math.random()
      setLiveNotifs(prev => [{ id, icon, msg, ms: 6000 }, ...prev.slice(0, 4)])

      if (Date.now() - lastSoundAt > 1500) {
        lastSoundAt = Date.now()
        playNotificationSound()
      }
    }

    // System notification while the intranet is not in front of the person. It shares the
    // `margube-<id>` tag with Web Push, so nothing shows twice.
    const notifyInBackground = (row) => {
      if (document.visibilityState === 'visible' && document.hasFocus()) return
      showSystemNotification({ ...notificationPresentation(row, user.name), id: row.id, entityType: row.entity_type, entityId: row.entity_id, type: row.type })
    }

    // New requests, reviews and documents for one person already arrive as a row of
    // `notifications` (toast + system notification below, push on other devices). The table
    // channels only refresh the lists: toasting them too showed every event twice, and any
    // later update of an approved request (e.g. back at the office) toasted "aprobada" again.
    const requestChannel = supabase
      .channel('realtime-requests')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'requests' }, () => {
        fetchRequests()
      })
      .subscribe()

    const reservationChannel = supabase
      .channel('realtime-reservations')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reservations' }, () => {
        fetchReservations()
      })
      .subscribe()

    const roomChannel = supabase
      .channel('realtime-rooms')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms' }, (payload) => {
        fetchRooms()
        if (payload.eventType === 'INSERT') pushNotif('🏢', 'Nueva sala disponible')
        else if (payload.eventType === 'UPDATE') pushNotif('🏢', 'Sala actualizada')
        else if (payload.eventType === 'DELETE') pushNotif('🏢', 'Una sala ha sido eliminada')
      })
      .subscribe()

    const vehicleChannel = supabase
      .channel('realtime-vehicles')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vehicles' }, (payload) => {
        fetchVehicles()
        if (payload.eventType === 'INSERT') pushNotif('🚗', 'Nuevo vehículo disponible')
        else if (payload.eventType === 'UPDATE') pushNotif('🚗', 'Vehículo actualizado')
        else if (payload.eventType === 'DELETE') pushNotif('🚗', 'Un vehículo ha sido eliminado')
      })
      .subscribe()

    const documentChannel = supabase
      .channel('realtime-documents')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'documents' }, (payload) => {
        fetchDocuments()
        // A document sent to one person comes with its notification; a general one
        // (no recipient) has none, so it is announced here
        if (payload.eventType === 'INSERT' && payload.new.sender_id !== user?.id && !payload.new.recipient_id
          && payload.new.title !== '__ONBOARDING_DOC__') {
          pushNotif('📄', `Nuevo documento disponible: ${payload.new?.title || ''}`)
        }
      })
      .subscribe()

    const hoursChannel = supabase
      .channel('realtime-hours')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'hour_compensations' }, () => {
        fetchHourCompensations()
      })
      .subscribe()

    const personalDaysChannel = supabase
      .channel('realtime-personal-days')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'personal_days' }, () => {
        fetchPersonalDays()
      })
      .subscribe()

    const newsChannel = supabase
      .channel('realtime-news')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'news' }, () => {
        fetchNews()
      })
      .subscribe()

    // Private Broadcast channel of this person; joining (again) re-reads the table
    const closeNotifChannel = subscribeToNotifications(supabase, user.id, {
      onCreated: (row, unread) => {
        setNotifications(prev => mergeNotification(prev, row))
        if (typeof unread === 'number') setUnreadCount(unread)
        const icon = row.type === 'success' ? '✅' : row.type === 'error' ? '❌' : '🔔'
        pushNotif(icon, `${row.title} — ${notificationPresentation(row, user.name).body}`)
        notifyInBackground(row)
      },
      onUpdated: ({ id, read, unread }) => {
        setNotifications(prev => prev.map(n => n.id === id ? { ...n, read } : n))
        if (typeof unread === 'number') setUnreadCount(unread)
      },
      onSync: () => fetchNotifications(user.id),
    })

    // Back in the foreground: refetch what the socket may have missed
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refetchAll()
        if (user?.id) fetchNotifications(user.id)
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)

    // Network came back → reopen the realtime socket and catch up
    const handleOnline = () => {
      supabase.realtime.connect()
      refetchAll()
      if (user?.id) fetchNotifications(user.id)
    }
    window.addEventListener('online', handleOnline)

    // Signed file URLs expire (storageFiles.js): the lists holding them are signed again before
    const resignTimer = setInterval(() => {
      fetchDocuments()
      fetchPersonalDays()
    }, SIGNED_URL_REFRESH_MS)

    return () => {
      clearInterval(resignTimer)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('online', handleOnline)
      supabase.removeChannel(requestChannel)
      supabase.removeChannel(reservationChannel)
      supabase.removeChannel(roomChannel)
      supabase.removeChannel(vehicleChannel)
      supabase.removeChannel(documentChannel)
      supabase.removeChannel(hoursChannel)
      supabase.removeChannel(personalDaysChannel)
      supabase.removeChannel(newsChannel)
      closeNotifChannel()
    }
  }, [user?.id])

  // Work mode follows the telework schedule and the approved remote / external requests (shared/services/workMode.js)
  const [syncingMode, setSyncingMode] = useState(null)
  useEffect(() => {
    if (!user?.id || loadingData || syncingMode) return;
    const update = workModeSyncUpdate(requests, user);
    if (!update) return;
    setSyncingMode(update);
    supabase.from('profiles').update(update).eq('id', user.id).then(({ error }) => {
      if (error) console.error('syncWorkMode:', error);
      else auth?.patchUser?.({
        ...(update.work_mode && { workMode: update.work_mode }),
        ...(update.telework_applied_on && { teleworkAppliedOn: update.telework_applied_on }),
      });
      setSyncingMode(null);
    });
  }, [user?.id, user?.workMode, user?.teleworkAppliedOn, requests, loadingData]);

  // Employee (own profile) or admin (directory) changes a work mode
  const changeWorkMode = async (employeeId, mode) => {
    const employee = employees.find(e => e.id === employeeId) || (user?.id === employeeId ? user : { id: employeeId })
    const res = await changeWorkModeSvc(supabase, { employee, mode, requests, actorId: user?.id })
    if (!res.error && employeeId === user?.id) auth?.patchUser?.({ workMode: mode })
    await Promise.all([fetchRequests(), auth?.refreshEmployees?.()])
    return res
  }

  // The create actions return { data } or { error } with a message for the person (the database
  // checks write theirs in Spanish): the form shows it and keeps what was typed.
  const createRequest = async (employeeId, payload) => {
    const { data, error } = await supabase.from('requests').insert([{
      employee_id: employeeId,
      ...payload,
    }]).select().single()
    if (error) { console.error('createRequest:', error); return { error: toUserMessage(error) } }
    await fetchRequests()
    return { data }
  }

  const updateRequestStatus = async (id, status, reviewedBy, employeeId) => {
    const { data: reqData } = await supabase.from('requests').select('type, start_date, end_date').eq('id', id).single();
    
    const { error } = await supabase.from('requests').update({
      status, reviewed_by: reviewedBy, reviewed_at: new Date().toISOString(),
    }).eq('id', id)
    if (error) { console.error(error); return reportError(error) }

    // Approving a remote / external request that covers today changes the work mode at once
    if (status === 'approved' && REQUEST_WORK_MODE[reqData?.type] && employeeId) {
      const today = localISODate();
      if (today >= reqData.start_date && today <= reqData.end_date) {
        await supabase.from('profiles').update({ work_mode: REQUEST_WORK_MODE[reqData.type] }).eq('id', employeeId);
      }
    }

    await fetchRequests()
    return { error: null }
  }

  const deleteRequest = async (id, type) => {
    if (type === 'asuntos_propios') {
      const p = personalDays.find(d => String(d.id) === String(id));
      const { error } = await supabase.from('personal_days').delete().eq('id', id);
      if (error) { console.error('deleteRequest (personal_day):', error); return reportError(error) }
      // The file goes last: a delete that fails must not leave the row pointing at a file that is gone
      await removeStorageFile(p)
      await fetchPersonalDays();
    } else {
      const { error } = await supabase.from('requests').delete().eq('id', id);
      if (error) { console.error('deleteRequest:', error); return reportError(error) }
      await fetchRequests();
    }
    return { error: null }
  }

  const createPersonalDay = async ({ employeeId, date, reason, fileUrl }) => {
    const { data, error } = await supabase.from('personal_days').insert([{
      employee_id: employeeId,
      date,
      reason,
      file_url: fileUrl || null,
      status: 'pending',
    }]).select().single()
    if (error) { console.error('createPersonalDay:', error); return { error: toUserMessage(error) } }
    await fetchPersonalDays()
    return { data }
  }

  const updatePersonalDayStatus = async (id, status, reviewedBy) => {
    const { error } = await supabase.from('personal_days').update({
      status,
      reviewed_by: reviewedBy,
      reviewed_at: new Date().toISOString(),
    }).eq('id', id)
    if (error) { console.error('updatePersonalDayStatus:', error); return reportError(error) }
    await fetchPersonalDays()
    return { error: null }
  }

  const createReservation = async (employeeId, payload) => {
    const rName = payload.resourceName
      || (payload.type === 'room'
        ? rooms.find(r => String(r.id) === String(payload.room_id))?.name || 'Sala'
        : vehicles.find(v => String(v.id) === String(payload.vehicle_id))?.model || 'Vehículo')

    const roomId = payload.type === 'room' && payload.room_id ? parseInt(payload.room_id, 10) : null;
    const vehicleId = payload.type === 'vehicle' && payload.vehicle_id ? parseInt(payload.vehicle_id, 10) : null;
    const purpose = payload.purpose?.trim() || (payload.type === 'room' ? 'Reserva de sala' : 'Uso de vehículo');

    // Same resource, same day, overlapping times (start < other end and end > other start).
    // Asked to the database right before inserting, so the list on screen can't be stale.
    const resourceCol = payload.type === 'room' ? 'room_id' : 'vehicle_id'
    const { data: clash, error: clashErr } = await supabase.from('reservations')
      .select('time_start, time_end')
      .eq(resourceCol, payload.type === 'room' ? roomId : vehicleId)
      .eq('date', payload.date)
      .neq('status', 'cancelled') // reservation_status has no 'rejected'
      .lt('time_start', payload.time_end)
      .gt('time_end', payload.time_start)
      .limit(1)
    if (clashErr) {
      console.error('createReservation (overlap check):', clashErr)
      return { error: 'No se pudo comprobar la disponibilidad. Inténtalo de nuevo.' }
    }
    if (clash?.length) {
      const c = clash[0]
      return { error: `${rName} ya está reservado de ${c.time_start?.slice(0, 5)} a ${c.time_end?.slice(0, 5)} ese día. Elige otra franja u otro recurso.` }
    }

    const { data, error } = await supabase.from('reservations').insert([{
      employee_id: employeeId,
      type: payload.type,
      room_id: roomId,
      vehicle_id: vehicleId,
      date: payload.date,
      time_start: payload.time_start,
      time_end: payload.time_end,
      purpose,
      status: payload.status || 'pending'
    }]).select().single()
    if (error) { 
      console.error('createReservation error:', error); 
      return { error: toUserMessage(error, 'Error al crear la reserva') }
    }
    await fetchReservations()
    return { data }
  }

  // Shared with the app
  const updateReservationStatus = async (id, status, reviewedBy) => {
    const { error } = await updateReservationStatusSvc(supabase, id, status, reviewedBy)
    if (error) return reportError(error)
    await fetchReservations()
    return { error: null }
  }

  const deleteReservation = async (id) => {
    const { error } = await supabase.from('reservations').delete().eq('id', id)
    if (error) { console.error(error); return reportError(error) }
    await fetchReservations()
    return { error: null }
  }

  // Admin: a room or vehicle goes with its reservations (same rule as the app)
  const deleteResource = async (type, id) => {
    const { error } = await deleteResourceSvc(supabase, type, id)
    await Promise.all([type === 'vehicle' ? fetchVehicles() : fetchRooms(), fetchReservations()])
    if (error) return reportError(error)
    return { error: null }
  }

  const sendDocument = async ({ title, description, fileUrl, senderId, recipientId }) => {
    const { data, error } = await supabase.from('documents').insert([{
      title,
      description,
      file_url: fileUrl || null,
      sender_id: senderId,
      recipient_id: recipientId,
      status: 'pending',
    }]).select().single()
    
    if (error) { 
      console.error('sendDocument error:', error); 
      return { error } 
    }
    
    await fetchDocuments()
    return { data }
  }

  // Upload a File object to the private bucket → the reference to save in file_url (the lists sign
  // it for each person). Without Storage it falls back to a base64 data URL, as before.
  const uploadDocumentFile = async (file) => {
    if (!file) return { url: null }

    if (file.size > 15 * 1024 * 1024) {
      return { error: 'El archivo supera el tamaño máximo permitido (15 MB).' }
    }

    try {
      const ext  = file.name.split('.').pop()
      const path = `docs/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`
      const { error: upErr } = await supabase.storage
        .from(DOCUMENTS_BUCKET)
        .upload(path, file, { cacheControl: '3600', upsert: false })

      if (!upErr) return { url: storageRefUrl(supabase, path) }

      console.warn('Supabase Storage no disponible:', upErr.message)
    } catch (e) {
      console.warn('Storage error:', e)
    }

    // Fallback without a bucket: a base64 data URL
    return new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = (e) => resolve({ url: e.target.result })
      reader.onerror = () => resolve({ error: 'Error leyendo archivo localmente' })
      reader.readAsDataURL(file)
    })
  }

  const updateDocumentStatus = async (id, status) => {
    const { error } = await supabase.from('documents').update({
      status,
      updated_at: new Date().toISOString(),
    }).eq('id', id)
    if (error) { console.error('updateDocumentStatus:', error); return reportError(error) }
    await fetchDocuments()
    return { error: null }
  }

  const deleteDocument = async (id) => {
    const doc = documents.find(d => String(d.id) === String(id));
    const { error } = await supabase.from('documents').delete().eq('id', id)
    if (error) { console.error('deleteDocument:', error); return reportError(error) }
    await removeStorageFile(doc) // last, as above
    await fetchDocuments()
    return { error: null }
  }

  const createHourCompensation = async ({ employeeId, date, reason, hours, type }) => {
    // 'ya' and 'debe' are auto-approved; 'bolsa' waits for admin
    const status = type === 'bolsa' ? 'pending' : 'approved'
    const { data, error } = await supabase.from('hour_compensations').insert([{
      employee_id: employeeId,
      date,
      reason,
      hours: parseFloat(hours),
      type,
      status,
      reviewed_at: type === 'ya' ? new Date().toISOString() : null,
    }]).select().single()
    if (error) { console.error('createHourCompensation:', error); return { error: toUserMessage(error) } }
    await fetchHourCompensations()
    return { data }
  }

  const updateHourCompensationStatus = async (id, status, reviewedBy) => {
    const { error } = await supabase.from('hour_compensations').update({
      status,
      reviewed_by: reviewedBy,
      reviewed_at: new Date().toISOString(),
    }).eq('id', id)
    if (error) { console.error('updateHourCompensationStatus:', error); return reportError(error) }
    await fetchHourCompensations()
    return { error: null }
  }

  const deleteHourCompensation = async (id) => {
    const { error } = await supabase.from('hour_compensations').delete().eq('id', id);
    if (error) { console.error('deleteHourCompensation:', error); return reportError(error) }
    await fetchHourCompensations();
    return { error: null }
  }

  const createNews = async (payload) => {
    const { error } = await supabase.from('news').insert([payload])
    if (error) { console.error('createNews:', error); return reportError(error) }
    await fetchNews()
    return { error: null }
  }
  const updateNews = async (id, payload) => {
    const { error } = await supabase.from('news').update(payload).eq('id', id)
    if (error) { console.error('updateNews:', error); return reportError(error) }
    await fetchNews()
    return { error: null }
  }
  const deleteNews = async (id) => {
    const { error } = await supabase.from('news').delete().eq('id', id)
    if (error) { console.error('deleteNews:', error); return reportError(error) }
    await fetchNews()
    return { error: null }
  }

  const deleteEmployeeData = async (employeeId) => {
    const empDocs = documents.filter(d => String(d.senderId) === String(employeeId) || String(d.recipientId) === String(employeeId));
    for (const doc of empDocs) {
      await removeStorageFile(doc)
    }
    const empDays = personalDays.filter(p => String(p.employeeId) === String(employeeId));
    for (const p of empDays) {
      await removeStorageFile(p)
    }
  }

  // Confirms the person's own action (no sound: they just did it)
  const announce = (icon, msg, ms = 4000) => {
    const id = Date.now() + Math.random()
    setLiveNotifs(prev => [{ id, icon, msg, ms }, ...prev.slice(0, 4)])
  }
  // Each toast counts its own time on screen (LiveToastContainer), which stops while it is being read
  const dismissNotif = useCallback((id) => setLiveNotifs(prev => prev.filter(n => n.id !== id)), [])

  // A write that failed (permissions, a database check, the network) is said on
  // screen: the pages calling these actions used to show nothing at all
  const reportError = (error) => {
    const msg = toUserMessage(error)
    // Longer than a confirmation: the person has to read what went wrong
    announce('❌', msg, 7000)
    return { error: msg }
  }

  const markRead = (id) => setReadIds(prev => {
    const next = new Set([...prev, id]);
    localStorage.setItem('margube_readNotifs', JSON.stringify(Array.from(next)));
    return next;
  });

  const markAllRead = (ids) => setReadIds(prev => {
    const next = new Set([...prev, ...ids]);
    localStorage.setItem('margube_readNotifs', JSON.stringify(Array.from(next)));
    return next;
  });

  useEffect(() => {
    localStorage.setItem('margube_readNotifs', JSON.stringify(Array.from(readIds)));
  }, [readIds]);

  // The actions read `employees` and `user` from this render: without them in the deps,
  // a value memoized before the employees loaded would notify no admin.
  const requestValue = useMemo(() => ({ requests, createRequest, updateRequestStatus, deleteRequest, changeWorkMode }), [requests, personalDays, employees, user]);
  const resValue = useMemo(() => ({ reservations, rooms, vehicles, createReservation, updateReservationStatus, deleteReservation, deleteResource }), [reservations, rooms, vehicles, employees]);
  const docValue = useMemo(() => ({ documents, sendDocument, updateDocumentStatus, uploadDocumentFile, deleteDocument, onboardingDocUrl: documents?.find(d => d.title === '__ONBOARDING_DOC__')?.fileUrl || null, deleteEmployeeData }), [documents, personalDays]);
  const hourValue = useMemo(() => ({ hourCompensations, createHourCompensation, updateHourCompensationStatus, deleteHourCompensation }), [hourCompensations, employees]);
  const pdValue = useMemo(() => ({ personalDays, createPersonalDay, updatePersonalDayStatus }), [personalDays, employees]);
  const newsValue = useMemo(() => ({ news, createNews, updateNews, deleteNews }), [news]);
  const notifValue = useMemo(() => ({ notifications, unreadCount, notifHasMore, loadMoreNotifications, markNotifRead, markAllNotifsRead, readIds, markRead, markAllRead, liveNotifs, announce, dismissNotif }), [notifications, unreadCount, notifHasMore, readIds, liveNotifs, user?.id]);
  const syncValue = useMemo(() => ({ loadingData, loadFailed, refresh: refetchAll }), [loadingData, loadFailed]);

  const contextValue = useMemo(() => ({
    ...requestValue, ...resValue, ...docValue, ...hourValue, ...pdValue, ...newsValue, ...notifValue, ...syncValue
  }), [requestValue, resValue, docValue, hourValue, pdValue, newsValue, notifValue, syncValue]);

  return (
    <DataSyncCtx.Provider value={syncValue}>
      <NotifsCtx.Provider value={notifValue}>
        <NewsCtx.Provider value={newsValue}>
          <PersonalDaysCtx.Provider value={pdValue}>
            <HoursCtx.Provider value={hourValue}>
              <DocumentsCtx.Provider value={docValue}>
                <ReservationsCtx.Provider value={resValue}>
                  <RequestsCtx.Provider value={requestValue}>
                    <DataCtx.Provider value={contextValue}>
                      {children}
                    </DataCtx.Provider>
                  </RequestsCtx.Provider>
                </ReservationsCtx.Provider>
              </DocumentsCtx.Provider>
            </HoursCtx.Provider>
          </PersonalDaysCtx.Provider>
        </NewsCtx.Provider>
      </NotifsCtx.Provider>
    </DataSyncCtx.Provider>
  )
}
export function useData() { return useContext(DataCtx) }
export function useRequests() { return useContext(RequestsCtx) }
export function useReservations() { return useContext(ReservationsCtx) }
export function useDocuments() { return useContext(DocumentsCtx) }
export function useHours() { return useContext(HoursCtx) }
export function usePersonalDays() { return useContext(PersonalDaysCtx) }
export function useNews() { return useContext(NewsCtx) }
export function useNotifs() { return useContext(NotifsCtx) }
export function useDataSync() { return useContext(DataSyncCtx) }

export const AuthCtx = createContext()

/** The open page's address, or null when it is not one of the app's pages (login, an unknown path) */
function currentPagePath() {
  const { pathname, search } = window.location
  const name = pathname.replace(/^\/+|\/+$/g, '')
  return hasPage(name) && name !== 'login' && name !== 'changePassword' ? pathname + search : null
}

export function AuthProvider({ children }) {
  const navigate = useNavigate();
  const [user, setUser]                     = useState(null)
  const [employees, setEmployeesState]      = useState([])
  const [needsOnboarding, setNeedsOnboarding] = useState(false)
  const [authLoading, setAuthLoading]       = useState(true)

  // The idle logout is announced this long before, so whatever is being typed can be kept
  const IDLE_WARNING = 15 * 1000
  // A ref, not state: activity events fire on every mouse move and must not re-render the app
  const lastActivityRef = useRef(Date.now())
  const markerWrittenRef = useRef(0)
  // Where to go once the session is restored or the person signs in: the page that was open (a
  // reload, a link, a tapped push /ruta?notif=<id>), or /dashboard when it was none of the app's
  const pendingPathRef = useRef(currentPagePath())
  const setLastActivity = useCallback((t = Date.now()) => { lastActivityRef.current = t }, [])
  const [idleLeft, setIdleLeft] = useState(null) // seconds shown in the warning; null = hidden

  // Signed in: show the app (or the first-access password page)
  async function startSession(profile, employees) {
    setUser(profile)
    const tabId = sessionStorage.getItem('margube_tabId') || 'tab_main'
    // The role lets the next visit ask for its lists before the profile arrives (startBootPrefetch)
    localStorage.setItem('margube_session', JSON.stringify({ id: profile.id, role: profile.role, tabId, lastActivity: Date.now() }))
    if (employees) setEmployeesState(employees)
    const pending = pendingPathRef.current
    pendingPathRef.current = null
    navigate(isFirstAccess(profile) ? '/changePassword' : pending || '/dashboard')
  }

  async function loadAllEmployees() {
    const [{ data, error }, dnis] = await Promise.all([
      supabase.from('profiles').select('*').order('name'),
      fetchDnis(supabase),
    ])
    if (error) { console.error('employees:', error); return }
    // Admins get every DNI, employees only their own
    setEmployeesState(withDni(data.map(mapProfile), dnis))
  }

  // Per-tab session + synchronized logout across tabs
  useEffect(() => {
    let tabId = sessionStorage.getItem('margube_tabId')
    if (!tabId) {
      tabId = 'tab_' + Math.random().toString(36).substr(2, 9)
      sessionStorage.setItem('margube_tabId', tabId)
    }
    
    const bc = new BroadcastChannel('margube_sessions')
    // React's StrictMode (dev) mounts this effect twice: the first run is torn down before its
    // restore finishes. It must then stop, or it posts to the closed channel and signs out a
    // second time (a 403 from /logout, as the first call already ended the session).
    let disposed = false
    const broadcastLogout = () => {
      if (disposed) return
      try { bc.postMessage({ type: 'logout' }) } catch { /* channel closed */ }
    }

    // Session restore: the identity comes from the Supabase Auth session, the
    // stored marker only says when this browser was last active.
    const restoreSession = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession()
        if (disposed) return
        if (!session) {
          localStorage.removeItem('margube_session')
          return
        }
        let stored = null
        try { stored = JSON.parse(localStorage.getItem('margube_session') || 'null') } catch { /* corrupt entry */ }
        if (!stored || Date.now() - stored.lastActivity > IDLE_TIMEOUT) {
          await clearSession()
          return
        }
        // Usually already on its way (startBootPrefetch, as the code loaded)
        const early = takeRestoreBoot(session.user.id)
        const { profile, employees } = (early && await early) || await loadSessionData(session.user.id)
        if (disposed) return
        if (profile) await bootSettled(profile.id)
        if (disposed) return
        if (profile) await startSession(profile, employees)
        else await clearSession()
      } catch (e) {
        if (disposed) return
        console.error('Error restoring session:', e)
        await clearSession().catch(() => {})
      } finally {
        if (!disposed) setAuthLoading(false)
      }
    }

    const clearSession = async () => {
      clearBoot()
      localStorage.removeItem('margube_session')
      sessionStorage.removeItem('margube_tabId')
      broadcastLogout()
      setUser(null)
      navigate('/login')
      // Ends the session on the server too. An expired or already-ended session answers 403;
      // supabase-js still clears the local copy, so that response is not an error here.
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
    }

    restoreSession()

    // Session ended elsewhere (another tab, or it could not be refreshed)
    const { data: { subscription: authSub } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        localStorage.removeItem('margube_session')
        setUser(null)
        navigate('/login')
      }
    })
    
    const handleBCMessage = (ev) => {
      if (ev.data.type === 'logout') {
        localStorage.removeItem('margube_session')
        sessionStorage.removeItem('margube_tabId')
        setUser(null)
        navigate('/login')
      }
    }
    
    bc.addEventListener('message', handleBCMessage)
    
    return () => {
      disposed = true
      bc.removeEventListener('message', handleBCMessage)
      bc.close()
      authSub.unsubscribe()
    }
  }, [])

  useEffect(() => {
    const profilesChannel = supabase
      .channel('realtime-profiles')
      .on('postgres_changes', 
        { 
          event: 'UPDATE', 
          schema: 'public', 
          table: 'profiles'
        }, 
        (payload) => {
          loadAllEmployees()
          // Own row (e.g. work mode set by an approved request): refresh the session user
          // profiles.phone no longer carries the DNI: keep the one already loaded
          setUser(prev => (prev && payload.new?.id === prev.id ? { ...prev, ...mapProfile(payload.new), phone: mapProfile(payload.new).phone || prev.phone } : prev))
        }
      )
      .subscribe()

    // Back from the background: catch profile changes the socket may have missed
    const handleVisibility = async () => {
      if (document.visibilityState !== 'visible') return
      let id = null
      try { id = JSON.parse(localStorage.getItem('margube_session') || 'null')?.id } catch { /* corrupt entry */ }
      // Signed out: profiles are closed to the anon role, nothing to refresh
      if (!id) return
      loadAllEmployees()
      const { data } = await supabase.from('profiles').select('*').eq('id', id).single()
      if (data) setUser(prev => (prev && prev.id === data.id ? { ...prev, ...mapProfile(data), phone: mapProfile(data).phone || prev.phone } : prev))
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      supabase.removeChannel(profilesChannel)
    }
  }, [])

  // Idle logout, paused while the tab is hidden. Checked every second so the warning can count down.
  useEffect(() => {
    if (!user) { setIdleLeft(null); return undefined }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') lastActivityRef.current = Date.now()
    }
    document.addEventListener('visibilitychange', onVisibility)

    const tick = () => {
      if (document.visibilityState !== 'visible') return
      // Reading inside an iframe (e.g. the mandatory policy PDF) sends no
      // mouse or key events to this page: don't count it as inactivity
      if (user.policyAccepted !== true || document.activeElement?.tagName === 'IFRAME') {
        lastActivityRef.current = Date.now()
        setIdleLeft(null)
        return
      }
      const last = lastActivityRef.current
      const left = IDLE_TIMEOUT - (Date.now() - last)
      // Automatic logout: this is still the person's device, and pushes must keep arriving
      if (left <= 0) { setIdleLeft(null); logout({ keepDevice: true }); return }
      setIdleLeft(left <= IDLE_WARNING ? Math.ceil(left / 1000) : null)

      // restoreSession treats a marker older than IDLE_TIMEOUT as stale: without this,
      // a reload a minute after signing in would log every tab out.
      if (last - markerWrittenRef.current > 5000) {
        markerWrittenRef.current = last
        try {
          const stored = JSON.parse(localStorage.getItem('margube_session') || 'null')
          if (stored?.id === user.id) localStorage.setItem('margube_session', JSON.stringify({ ...stored, lastActivity: last }))
        } catch { /* corrupt or blocked storage */ }
      }
    }
    const interval = setInterval(tick, 1000)

    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [user])

  const stayActive = useCallback(() => { lastActivityRef.current = Date.now(); setIdleLeft(null) }, [])
  const idleValue = useMemo(() => ({ secondsLeft: idleLeft, stayActive }), [idleLeft, stayActive])

  // Signed in + "Alertas de escritorio" on → link this browser's Web Push
  // subscription to the current person (idempotent, safe on every load).
  useEffect(() => {
    if (!user?.id || !notificationsEnabled()) return
    getRegistration().then(() => enablePush(user.id))
  }, [user?.id])

  // Clicking a system notification focuses this tab on the right page
  useEffect(() => listenForNotificationClicks(path => navigate(path)), [])

  // Supabase Auth checks the password on the server; the browser never sees a hash.
  const login = async (email, pass) => {
    const res = await signIn(supabase, email, pass)
    if (!res.ok) return res

    // The lists go out with the profile instead of after the first page has been drawn
    const sessionData = loadSessionData(res.userId)
    prefetchUserData(res.userId, sessionData.then(d => d.profile?.role))
    const { profile, employees } = await sessionData
    if (!profile) {
      clearBoot()
      await supabase.auth.signOut({ scope: 'local' })
      return { ok: false, msg: 'Tu cuenta no tiene ficha de empleado. Contacta con RRHH.' }
    }
    await bootSettled(profile.id)
    setLastActivity(Date.now())
    await startSession(profile, employees)
    return { ok: true }
  }

  const logout = async ({ keepDevice = false } = {}) => {
    // Unregister this browser's pushes first: the call needs the session
    if (!keepDevice) await disablePush({ keepBrowserSubscription: true }).catch(() => {})
    supabase.auth.signOut({ scope: 'local' })
    clearBoot()
    localStorage.removeItem('margube_session')
    localStorage.removeItem('margube_tabId')
    sessionStorage.removeItem('margube_tabId')
    localStorage.removeItem('margube_readNotifs')
    const bc = new BroadcastChannel('margube_sessions')
    bc.postMessage({ type: 'logout' })
    bc.close()
    // Signed out for being idle: signing in again returns to the same page
    pendingPathRef.current = keepDevice ? currentPagePath() : null
    if (!keepDevice) clearDrafts()
    setUser(null)
    setEmployeesState([])
    setNeedsOnboarding(false)
    navigate('/login')
  }

  const setCurrentUser = async (updates) => {
    if (updates.firstLogin === false) {
      await supabase.from('profiles').update({ first_login: false }).eq('id', updates.id)
    }
    if (updates.workMode) {
      await supabase.from('profiles').update({ work_mode: updates.workMode }).eq('id', updates.id)
    }
    if (updates.policyAccepted === true) {
      await supabase.from('profiles').update({ policy_accepted: true }).eq('id', updates.id)
    }
    setUser(prev => ({ ...prev, ...updates }))
    await loadAllEmployees()
  }

  const setEmployees = (updater) => {
    if (typeof updater === 'function') {
      setEmployeesState(updater)
    } else {
      setEmployeesState(updater)
    }
  }

  // Local-only update of the session user (the row was already written)
  const patchUser = (updates) => setUser(prev => (prev ? { ...prev, ...updates } : prev))

  const contextValue = useMemo(() => ({
    user, login, logout, setLastActivity,
    employees, setEmployees,
    setCurrentUser, patchUser,
    refreshEmployees: loadAllEmployees,
    needsOnboarding, setNeedsOnboarding,
    authLoading,
  }), [user, employees, needsOnboarding, authLoading])

  return (
    <AuthCtx.Provider value={contextValue}>
      {/* Its own context: the countdown re-renders only the warning, not the app */}
      <IdleCtx.Provider value={idleValue}>
        {children}
      </IdleCtx.Provider>
    </AuthCtx.Provider>
  )
}
export function useAuth() { return useContext(AuthCtx) }

export const IdleCtx = createContext({ secondsLeft: null, stayActive: () => {} })
export function useIdle() { return useContext(IdleCtx) }

export const AppCtx = createContext()
