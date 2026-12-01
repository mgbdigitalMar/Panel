// Today and this week from the person's real clock events, for Inicio (the «Tu jornada» card and
// the week's capsules), instead of a fixed 08:00–17:00. Same rules as the web (src/hooks/useMyWorkday.js).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import {
  fetchTimeEntries, fetchWorkSchedules, fetchScheduleHistory, fetchHolidays, makeScheduleResolver, holidayMap,
  workdayStatus, summarizeRange, madridDayKey, weekStart, addDays, onClockChange, FALLBACK_SCHEDULE,
} from '@shared/services/timeTracking.js';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';

export function useMyWorkday() {
  const { user } = useAuth();
  const { personalDays = [] } = useData();
  const [data, setData] = useState({ entries: [], resolver: null, holidays: {}, loaded: false, missing: false });
  const [now, setNow] = useState(() => new Date());

  const userId = user?.id;
  const load = useCallback(async () => {
    if (!userId) return;
    const today = madridDayKey();
    const monday = weekStart(today);
    const [entries, schedules, history, holidays] = await Promise.all([
      fetchTimeEntries(supabase, { employeeId: userId, from: monday, to: today }),
      fetchWorkSchedules(supabase),
      fetchScheduleHistory(supabase, { employeeId: userId }),
      fetchHolidays(supabase, { from: monday, to: addDays(monday, 6) }),
    ]);
    setData((prev) => ({
      entries: entries.rows || prev.entries,
      resolver: makeScheduleResolver({ schedules: schedules || [FALLBACK_SCHEDULE], ...history }),
      holidays: holidays ? holidayMap(holidays) : prev.holidays,
      loaded: true,
      missing: !!entries.missing,
    }));
    setNow(new Date());
  }, [userId]);

  useEffect(() => {
    // Asked for once the screen is up (the state is set when the answer arrives)
    const first = setTimeout(load, 0);
    const tick = setInterval(() => setNow(new Date()), 60 * 1000);
    const refresh = setInterval(load, 5 * 60 * 1000); // a clock event from the web on another device
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') load(); });
    const off = onClockChange(load); // clocked in Fichaje: Inicio follows at once
    return () => { clearTimeout(first); clearInterval(tick); clearInterval(refresh); sub.remove(); off(); };
  }, [load]);

  const today = madridDayKey(now);
  const daysOff = useMemo(
    () => personalDays.filter((p) => p.status === 'approved' && String(p.employeeId) === String(userId)).map((p) => p.date),
    [personalDays, userId],
  );

  return useMemo(() => {
    const scheduleFor = (day) => (data.resolver && user ? data.resolver(user, day) : FALLBACK_SCHEDULE);
    const status = workdayStatus(data.entries, scheduleFor(today), { now, holiday: data.holidays[today] || null, dayOff: daysOff.includes(today) });
    const monday = weekStart(today);
    const week = summarizeRange(data.entries, { from: monday, to: addDays(monday, 6), scheduleFor, holidays: data.holidays, daysOff, now }).days;
    return { ...status, week, loaded: data.loaded, missing: data.missing, refresh: load };
  }, [data, user, today, now, daysOff, load]);
}
