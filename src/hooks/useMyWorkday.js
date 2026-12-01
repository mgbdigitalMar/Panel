import { useEffect, useMemo, useReducer, useState } from 'react';
import { useAuth, usePersonalDays } from '../context';
import { supabase } from '../utils/supabase';
import {
  fetchTimeEntries, fetchWorkSchedules, fetchScheduleHistory, fetchHolidays, makeScheduleResolver,
  workdayStatus, madridDayKey, onClockChange, FALLBACK_SCHEDULE,
} from '../../shared/services/timeTracking.js';

// One store for every component that shows today's workday (the avatar ring, Inicio): the data is
// asked for once, shared, and read again when someone clocks, the tab comes back, or every 5 min
// (a clock event from the app on another device).
const REFRESH_MS = 5 * 60 * 1000;
let store = { userId: null, day: null, entries: [], resolver: null, holiday: null, at: 0 };
let inflight = null;
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());

async function load(user) {
  if (!user?.id) return;
  if (inflight) return inflight;
  const day = madridDayKey();
  inflight = (async () => {
    const [entries, schedules, history, holidays] = await Promise.all([
      fetchTimeEntries(supabase, { employeeId: user.id, from: day, to: day }),
      fetchWorkSchedules(supabase),
      fetchScheduleHistory(supabase, { employeeId: user.id }),
      fetchHolidays(supabase, { from: day, to: day }),
    ]);
    store = {
      userId: user.id,
      day,
      // Before the fichaje migration there are no events: the day reads as not clocked in
      entries: entries.rows || (store.userId === user.id ? store.entries : []),
      resolver: makeScheduleResolver({ schedules: schedules || [FALLBACK_SCHEDULE], ...history }),
      holiday: holidays?.[0]?.name || null,
      at: Date.now(),
    };
    notify();
  })().finally(() => { inflight = null; });
  return inflight;
}

/** Today's workday of the signed-in person from their real clock events (workdayStatus). */
export function useMyWorkday() {
  const { user } = useAuth() || {};
  const { personalDays = [] } = usePersonalDays() || {};
  const [, rerender] = useReducer((n) => n + 1, 0);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    listeners.add(rerender);
    return () => { listeners.delete(rerender); };
  }, []);

  useEffect(() => {
    if (!user?.id) return undefined;
    const stale = () => store.userId !== user.id || store.day !== madridDayKey() || Date.now() - store.at > REFRESH_MS;
    if (stale()) load(user);
    // Progress moves with the clock; the data is asked for again only when stale
    const tick = setInterval(() => {
      setNow(new Date());
      if (stale()) load(user);
    }, 60 * 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') { setNow(new Date()); load(user); } };
    document.addEventListener('visibilitychange', onVisible);
    const off = onClockChange(() => { setNow(new Date()); load(user); });
    return () => { clearInterval(tick); document.removeEventListener('visibilitychange', onVisible); off(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const today = madridDayKey(now);
  const dayOff = personalDays.some((p) => p.status === 'approved' && String(p.employeeId) === String(user?.id) && p.date === today);
  return useMemo(() => {
    const schedule = store.resolver && user ? store.resolver(user, today) : FALLBACK_SCHEDULE;
    const entries = store.userId === user?.id ? store.entries : [];
    return { ...workdayStatus(entries, schedule, { now, holiday: store.holiday, dayOff }), loaded: store.userId === user?.id };
    // store.at changes whenever the store is reloaded (the reducer re-renders this hook)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.at, now, user, today, dayOff]);
}
