-- ================================================================
-- HISTORIAL DE HORARIOS, FESTIVOS Y RECORDATORIOS DE FICHAJE
-- (después de 20261201130000_personal_schedules.sql)
-- Ejecutar en Supabase Dashboard -> SQL Editor (o `supabase db push`),
-- primero en staging.
--
--   1. Cambiar un horario ya no reescribe el pasado. Cada día se calcula con
--      el horario que estaba vigente ese día:
--      - work_schedule_versions: las horas de cada horario desde una fecha.
--      - work_schedule_assignments: el horario de cada persona desde una fecha.
--      Los dos se rellenan solos (triggers) al editar un horario, al asignarlo
--      o al cambiar el predeterminado, y empiezan con lo que hay hoy (desde
--      el 01/01/2000). Un horario personalizado ya no se borra al volver al
--      general: se archiva (archived_at) y conserva su historia.
--   2. holidays: festivos (nacionales, autonómicos, locales o de empresa).
--      Un festivo no espera horas de trabajo ni avisa de fichajes.
--   3. bank_overtime() usa el horario vigente ese día y los festivos.
--   4. Recordatorios (pg_cron cada 10 min): «¿Has fichado la entrada?» 30 min
--      después de la hora de entrada si no consta, y «¿Has fichado la
--      salida?» 30 min después de la hora de salida si la jornada sigue
--      abierta. Uno de cada al día como máximo; sin datos sensibles.
-- ================================================================

begin;

create or replace function hr_private.madrid_today()
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Europe/Madrid')::date;
$$;

-- 1. Historial de horarios -------------------------------------------------------------

alter table public.work_schedules add column if not exists archived_at timestamptz;

create table if not exists public.work_schedule_versions (
  id                uuid primary key default gen_random_uuid(),
  schedule_id       uuid not null references public.work_schedules (id) on delete cascade,
  valid_from        date not null,
  days              jsonb not null check (public.valid_work_schedule_days(days)),
  tolerance_minutes integer not null check (tolerance_minutes between 0 and 120),
  created_at        timestamptz not null default now(),
  created_by        uuid default auth.uid(),
  unique (schedule_id, valid_from)
);

create table if not exists public.work_schedule_assignments (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.profiles (id) on delete cascade,
  schedule_id uuid not null references public.work_schedules (id) on delete restrict,
  valid_from  date not null,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  unique (employee_id, valid_from)
);

create index if not exists work_schedule_assignments_schedule_idx on public.work_schedule_assignments (schedule_id);

-- Solo lectura desde la API (los rellenan los triggers): cada persona lo suyo
-- y los horarios que puede ver; RR. HH., todo
alter table public.work_schedule_versions enable row level security;
alter table public.work_schedule_assignments enable row level security;
revoke all on public.work_schedule_versions, public.work_schedule_assignments from anon, authenticated;
grant select on public.work_schedule_versions, public.work_schedule_assignments to authenticated;

drop policy if exists work_schedule_versions_select on public.work_schedule_versions;
create policy work_schedule_versions_select on public.work_schedule_versions for select to authenticated
  using (exists (select 1 from public.work_schedules s where s.id = schedule_id)); -- aplica el RLS de work_schedules
drop policy if exists work_schedule_assignments_select on public.work_schedule_assignments;
create policy work_schedule_assignments_select on public.work_schedule_assignments for select to authenticated
  using (employee_id = auth.uid() or public.is_admin());

-- Lo que hay hoy, desde siempre
insert into public.work_schedule_versions (schedule_id, valid_from, days, tolerance_minutes, created_by)
select id, date '2000-01-01', days, tolerance_minutes, null from public.work_schedules
on conflict (schedule_id, valid_from) do nothing;

insert into public.work_schedule_assignments (employee_id, schedule_id, valid_from, created_by)
select p.id, coalesce(p.work_schedule_id, d.id), date '2000-01-01', null
from public.profiles p
left join lateral (select id from public.work_schedules where is_default limit 1) d on true
where coalesce(p.work_schedule_id, d.id) is not null
on conflict (employee_id, valid_from) do nothing;

create or replace function hr_private.on_work_schedule_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Horas nuevas: valen desde hoy (los días anteriores conservan las suyas)
  if tg_op = 'INSERT' or new.days is distinct from old.days or new.tolerance_minutes is distinct from old.tolerance_minutes then
    insert into public.work_schedule_versions (schedule_id, valid_from, days, tolerance_minutes)
    values (new.id, hr_private.madrid_today(), new.days, new.tolerance_minutes)
    on conflict (schedule_id, valid_from) do update set days = excluded.days, tolerance_minutes = excluded.tolerance_minutes;
  end if;
  -- Nuevo predeterminado: quien no tiene horario propio pasa a él desde hoy
  if tg_op = 'UPDATE' and new.is_default and not old.is_default then
    insert into public.work_schedule_assignments (employee_id, schedule_id, valid_from)
    select p.id, new.id, hr_private.madrid_today() from public.profiles p where p.work_schedule_id is null
    on conflict (employee_id, valid_from) do update set schedule_id = excluded.schedule_id;
  end if;
  return null;
end;
$$;

drop trigger if exists work_schedules_history on public.work_schedules;
create trigger work_schedules_history
  after insert or update on public.work_schedules
  for each row execute function hr_private.on_work_schedule_change();

create or replace function hr_private.on_profile_schedule_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sid uuid := coalesce(new.work_schedule_id, (select id from public.work_schedules where is_default limit 1));
begin
  if v_sid is null then return null; end if;
  if tg_op = 'UPDATE' and new.work_schedule_id is not distinct from old.work_schedule_id then return null; end if;
  insert into public.work_schedule_assignments (employee_id, schedule_id, valid_from)
  values (new.id, v_sid, hr_private.madrid_today())
  on conflict (employee_id, valid_from) do update set schedule_id = excluded.schedule_id;
  return null;
end;
$$;

drop trigger if exists profiles_schedule_history on public.profiles;
create trigger profiles_schedule_history
  after insert or update of work_schedule_id on public.profiles
  for each row execute function hr_private.on_profile_schedule_change();

-- Horario vigente de una persona un día (días y tolerancia)
create or replace function hr_private.schedule_on(p_employee uuid, p_day date)
returns table (days jsonb, tolerance_minutes integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sid uuid;
begin
  select a.schedule_id into v_sid from public.work_schedule_assignments a
  where a.employee_id = p_employee and a.valid_from <= p_day
  order by a.valid_from desc limit 1;
  if v_sid is null then
    v_sid := coalesce((select work_schedule_id from public.profiles where id = p_employee),
                      (select id from public.work_schedules where is_default limit 1));
  end if;
  return query
    select v.days, v.tolerance_minutes from public.work_schedule_versions v
    where v.schedule_id = v_sid and v.valid_from <= p_day
    order by v.valid_from desc limit 1;
  if not found then
    return query select s.days, s.tolerance_minutes from public.work_schedules s where s.id = v_sid;
  end if;
end;
$$;

revoke all on function hr_private.schedule_on(uuid, date) from public, anon, authenticated;

-- Horario personalizado: volver al general lo archiva (conserva su historia)
create or replace function public.set_personal_schedule(p_employee uuid, p_days jsonb, p_tolerance integer default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_id uuid;
  v_tolerance integer;
begin
  if not public.is_admin() then
    raise exception 'Solo RR. HH. puede cambiar el horario de una persona' using errcode = '42501';
  end if;
  select name into v_name from public.profiles where id = p_employee;
  if v_name is null then
    raise exception 'Empleado no encontrado';
  end if;
  if p_days is null or p_days = '{}'::jsonb then
    raise exception 'Marca al menos un día de trabajo.';
  end if;
  if not public.valid_work_schedule_days(p_days) then
    raise exception 'El horario no es válido: revisa las horas de entrada, salida y pausa de cada día.';
  end if;

  v_tolerance := coalesce(p_tolerance, (
    select s.tolerance_minutes from public.work_schedules s
    where s.id = (select work_schedule_id from public.profiles where id = p_employee)
  ), (select s.tolerance_minutes from public.work_schedules s where s.is_default limit 1), 10);
  if v_tolerance < 0 or v_tolerance > 120 then
    raise exception 'La tolerancia debe estar entre 0 y 120 minutos.';
  end if;

  update public.work_schedules
  set days = p_days, tolerance_minutes = v_tolerance, archived_at = null
  where employee_id = p_employee
  returning id into v_id;

  if v_id is null then
    insert into public.work_schedules (name, days, tolerance_minutes, is_default, employee_id)
    values (left('Personal · ' || v_name, 60) || ' · ' || left(p_employee::text, 8), p_days, v_tolerance, false, p_employee)
    returning id into v_id;
  end if;

  update public.profiles set work_schedule_id = v_id where id = p_employee and work_schedule_id is distinct from v_id;
  return v_id;
end;
$$;

create or replace function public.clear_personal_schedule(p_employee uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Solo RR. HH. puede cambiar el horario de una persona' using errcode = '42501';
  end if;
  update public.profiles set work_schedule_id = null
  where id = p_employee and work_schedule_id in (select id from public.work_schedules where employee_id = p_employee);
  update public.work_schedules set archived_at = now() where employee_id = p_employee and archived_at is null;
end;
$$;

-- 2. Festivos ----------------------------------------------------------------------------

create table if not exists public.holidays (
  id         uuid primary key default gen_random_uuid(),
  date       date not null unique,
  name       text not null check (name = btrim(name) and char_length(name) between 1 and 80),
  scope      text not null default 'nacional' check (scope in ('nacional', 'autonomico', 'local', 'empresa')),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid()
);

alter table public.holidays enable row level security;
revoke all on public.holidays from anon;
grant select, insert, update, delete on public.holidays to authenticated;

drop policy if exists holidays_select on public.holidays;
drop policy if exists holidays_write on public.holidays;
create policy holidays_select on public.holidays for select to authenticated using (public.is_employee());
create policy holidays_write on public.holidays for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop trigger if exists holidays_hr_audit on public.holidays;
create trigger holidays_hr_audit
  after insert or update or delete on public.holidays
  for each row execute function hr_private.capture_audit('', '', '');

-- 3. Horas extra con el horario vigente y los festivos ------------------------------------

create or replace function public.bank_overtime(p_day date)
returns numeric
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_today    date := hr_private.madrid_today();
  v_worked   integer;
  v_days     jsonb;
  v_tolerance integer := 0;
  v_slot     jsonb;
  v_expected integer := 0;
  v_banked   integer;
  v_extra    integer;
  v_hours    numeric;
begin
  if v_uid is null or not public.is_employee() then
    raise exception 'Inicia sesión para continuar' using errcode = '42501';
  end if;
  if p_day is null or p_day > v_today then
    raise exception 'Elige un día que ya haya pasado o el de hoy.';
  end if;
  if p_day < v_today - 62 then
    raise exception 'Solo puedes pasar a la bolsa horas de los dos últimos meses.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bank:' || v_uid::text || ':' || p_day::text, 0));

  v_worked := hr_private.worked_minutes(v_uid, p_day);
  if v_worked is null then
    raise exception 'Ese día está abierto o incompleto: ficha la salida o pide una corrección antes.';
  end if;

  select s.days, s.tolerance_minutes into v_days, v_tolerance from hr_private.schedule_on(v_uid, p_day) s;

  -- Festivo o asuntos propios aprobados: no hay horas previstas
  if not exists (select 1 from public.holidays where date = p_day)
     and not exists (select 1 from public.personal_days where employee_id = v_uid and date = p_day and status::text = 'approved') then
    v_slot := v_days -> extract(isodow from p_day)::text;
    if v_slot is not null then
      v_expected := (split_part(v_slot ->> 'end', ':', 1)::integer * 60 + split_part(v_slot ->> 'end', ':', 2)::integer)
                  - (split_part(v_slot ->> 'start', ':', 1)::integer * 60 + split_part(v_slot ->> 'start', ':', 2)::integer)
                  - coalesce((v_slot ->> 'break')::integer, 0);
    end if;
  end if;

  if v_worked - v_expected <= coalesce(v_tolerance, 0) then
    raise exception 'Ese día no tiene horas extra que pasar a la bolsa.';
  end if;

  select coalesce(round(sum(hours) * 60), 0)::integer into v_banked
  from public.hour_compensations
  where employee_id = v_uid and date = p_day and type::text = 'bolsa' and status::text <> 'rejected'
    and reason like 'Horas extra del fichaje%';

  v_extra := v_worked - v_expected - v_banked;
  if v_extra < 1 then
    raise exception 'Las horas extra de ese día ya están en tu bolsa.';
  end if;

  v_hours := round(v_extra / 60.0, 2);
  insert into public.hour_compensations (employee_id, date, reason, hours, type, status)
  values (v_uid, p_day, 'Horas extra del fichaje del ' || to_char(p_day, 'DD/MM/YYYY'), v_hours, 'bolsa', 'pending');
  return v_hours;
end;
$$;

revoke all on function public.bank_overtime(date) from public, anon;
grant execute on function public.bank_overtime(date) to authenticated;

-- 4. Recordatorios de fichaje ----------------------------------------------------------

do $$
declare
  v_type regtype;
begin
  select a.atttypid::regtype into v_type
  from pg_attribute a
  where a.attrelid = 'public.notifications'::regclass and a.attname = 'entity_type' and not a.attisdropped;
  if v_type is not null and exists (select 1 from pg_type t where t.oid = v_type and t.typtype = 'e') then
    execute format('alter type %s add value if not exists %L', v_type, 'clock_reminder');
  end if;
end $$;

-- Mismo mapa que notificationWebPath en shared/config/constants.js
create or replace function notif_private.web_path(p_entity_type text, p_is_admin boolean)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_entity_type
    when 'request' then '/requests'
    when 'personal_day' then '/requests'
    when 'document' then '/profile'
    when 'hour_compensation' then case when p_is_admin then '/admin' else '/horas' end
    when 'time_correction' then '/fichaje'
    when 'clock_reminder' then '/fichaje'
    when 'reservation' then '/reservations'
    when 'news' then '/news'
    when 'system' then '/settings'
    else '/dashboard'
  end;
$$;

create or replace function hr_private.clock_reminders()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := hr_private.madrid_today();
  v_now   integer := extract(hour from now() at time zone 'Europe/Madrid')::integer * 60
                   + extract(minute from now() at time zone 'Europe/Madrid')::integer;
  r       record;
  v_slot  jsonb;
  v_start integer;
  v_end   integer;
  v_last  text;
begin
  if exists (select 1 from public.holidays where date = v_today) then
    return;
  end if;
  for r in
    select p.id, s.days from public.profiles p
    cross join lateral hr_private.schedule_on(p.id, v_today) s
  loop
    v_slot := r.days -> extract(isodow from v_today)::text;
    continue when v_slot is null;
    continue when exists (select 1 from public.personal_days d where d.employee_id = r.id and d.date = v_today and d.status::text = 'approved');
    v_start := split_part(v_slot ->> 'start', ':', 1)::integer * 60 + split_part(v_slot ->> 'start', ':', 2)::integer;
    v_end   := split_part(v_slot ->> 'end', ':', 1)::integer * 60 + split_part(v_slot ->> 'end', ':', 2)::integer;

    select e.kind into v_last from public.time_entries e
    where e.employee_id = r.id and e.voided_at is null and (e.occurred_at at time zone 'Europe/Madrid')::date = v_today
    order by e.occurred_at desc limit 1;

    if v_last is null and v_now >= v_start + 30 and v_now < v_end then
      perform notif_private.emit(
        array[r.id], 'hours', '⏰ ¿Has fichado la entrada?',
        'Tu horario de hoy empieza a las ' || (v_slot ->> 'start') || ' y aún no consta tu entrada.',
        'info', 'clock_reminder', r.id::text, 'clock_reminder:' || r.id::text || ':' || v_today::text || ':in', null
      );
    elsif v_last is not null and v_last <> 'out' and v_now >= v_end + 30 then
      perform notif_private.emit(
        array[r.id], 'hours', '⏰ ¿Has fichado la salida?',
        'Tu horario de hoy terminaba a las ' || (v_slot ->> 'end') || ' y tu jornada sigue abierta.',
        'info', 'clock_reminder', r.id::text, 'clock_reminder:' || r.id::text || ':' || v_today::text || ':out', null
      );
    end if;
  end loop;
end;
$$;

revoke all on function hr_private.clock_reminders() from public, anon, authenticated;

commit;

-- Fuera de la transacción: pg_cron sustituye el trabajo si ya existe con ese nombre
select cron.schedule('clock-reminders', '*/10 * * * *', 'select hr_private.clock_reminders()');

notify pgrst, 'reload schema';
