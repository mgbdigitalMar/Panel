-- ================================================================
-- AJUSTES DEL FICHAJE: CAMBIOS PROGRAMADOS, CIERRE MENSUAL FIRMADO Y
-- PREFERENCIA DE RECORDATORIOS
-- (después de 20261202120000_schedule_history_holidays.sql)
-- Ejecutar en Supabase Dashboard -> SQL Editor (o `supabase db push`),
-- primero en staging.
--
--   1. Cambios de horario programados: RR. HH. elige desde qué día vale un
--      cambio (hoy o más adelante, nunca el pasado):
--      - change_work_schedule(horario, días, tolerancia, desde) para los
--        compartidos.
--      - set_personal_schedule(persona, días, tolerancia, desde) para el de
--        una persona (sustituye a la versión de 3 argumentos).
--      Un cambio futuro queda en el historial y se aplica solo ese día
--      (pg_cron cada hora: hr_private.apply_due_schedules()).
--   2. Cierre mensual: cada persona firma su registro de un mes ya cerrado
--      (sign_time_month). Se guarda la firma (trazos, como la de las normas
--      internas), un resumen calculado por el
--      servidor y una huella de los fichajes. Si después una corrección cambia
--      ese mes, la firma queda marcada como desactualizada (outdated_at) y se
--      puede firmar de nuevo.
--   3. Los recordatorios de fichaje tienen categoría propia ('clock'): cada
--      persona puede silenciarlos sin silenciar el resto de avisos.
-- ================================================================

begin;

-- 1. Cambios de horario programados ------------------------------------------------

create or replace function public.change_work_schedule(p_schedule uuid, p_days jsonb, p_tolerance integer, p_valid_from date default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from date := coalesce(p_valid_from, hr_private.madrid_today());
begin
  if not public.is_admin() then
    raise exception 'Solo RR. HH. puede cambiar los horarios' using errcode = '42501';
  end if;
  if not exists (select 1 from public.work_schedules where id = p_schedule) then
    raise exception 'Horario no encontrado';
  end if;
  if v_from < hr_private.madrid_today() then
    raise exception 'Un cambio de horario no puede aplicarse a días pasados.';
  end if;
  if p_days is null or p_days = '{}'::jsonb or not public.valid_work_schedule_days(p_days) then
    raise exception 'El horario no es válido: revisa las horas de entrada, salida y pausa de cada día.';
  end if;
  if p_tolerance is null or p_tolerance < 0 or p_tolerance > 120 then
    raise exception 'La tolerancia debe estar entre 0 y 120 minutos.';
  end if;

  if v_from = hr_private.madrid_today() then
    -- Hoy: el horario cambia ya (el trigger guarda la versión de hoy)
    update public.work_schedules set days = p_days, tolerance_minutes = p_tolerance where id = p_schedule;
  else
    insert into public.work_schedule_versions (schedule_id, valid_from, days, tolerance_minutes)
    values (p_schedule, v_from, p_days, p_tolerance)
    on conflict (schedule_id, valid_from) do update set days = excluded.days, tolerance_minutes = excluded.tolerance_minutes;
  end if;
end;
$$;

drop function if exists public.set_personal_schedule(uuid, jsonb, integer);

create or replace function public.set_personal_schedule(p_employee uuid, p_days jsonb, p_tolerance integer default null, p_valid_from date default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_id uuid;
  v_tolerance integer;
  v_today date := hr_private.madrid_today();
  v_from date := coalesce(p_valid_from, hr_private.madrid_today());
begin
  if not public.is_admin() then
    raise exception 'Solo RR. HH. puede cambiar el horario de una persona' using errcode = '42501';
  end if;
  select name into v_name from public.profiles where id = p_employee;
  if v_name is null then
    raise exception 'Empleado no encontrado';
  end if;
  if v_from < v_today then
    raise exception 'Un cambio de horario no puede aplicarse a días pasados.';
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

  select id into v_id from public.work_schedules where employee_id = p_employee;

  if v_from = v_today then
    if v_id is null then
      insert into public.work_schedules (name, days, tolerance_minutes, is_default, employee_id)
      values (left('Personal · ' || v_name, 60) || ' · ' || left(p_employee::text, 8), p_days, v_tolerance, false, p_employee)
      returning id into v_id;
    else
      update public.work_schedules set days = p_days, tolerance_minutes = v_tolerance, archived_at = null where id = v_id;
    end if;
    update public.profiles set work_schedule_id = v_id where id = p_employee and work_schedule_id is distinct from v_id;
  else
    -- Más adelante: hasta ese día sigue con el horario que tiene
    if v_id is null then
      insert into public.work_schedules (name, days, tolerance_minutes, is_default, employee_id)
      values (left('Personal · ' || v_name, 60) || ' · ' || left(p_employee::text, 8), p_days, v_tolerance, false, p_employee)
      returning id into v_id;
    end if;
    insert into public.work_schedule_versions (schedule_id, valid_from, days, tolerance_minutes)
    values (v_id, v_from, p_days, v_tolerance)
    on conflict (schedule_id, valid_from) do update set days = excluded.days, tolerance_minutes = excluded.tolerance_minutes;
    insert into public.work_schedule_assignments (employee_id, schedule_id, valid_from)
    values (p_employee, v_id, v_from)
    on conflict (employee_id, valid_from) do update set schedule_id = excluded.schedule_id;
  end if;
  return v_id;
end;
$$;

-- Lleva a las tablas lo que el historial dice que vale hoy (cambios programados)
create or replace function hr_private.apply_due_schedules()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := hr_private.madrid_today();
  v_default uuid := (select id from public.work_schedules where is_default limit 1);
begin
  update public.work_schedules s
  set days = v.days, tolerance_minutes = v.tolerance_minutes, archived_at = case when s.employee_id is not null then null else s.archived_at end
  from (
    select distinct on (schedule_id) schedule_id, days, tolerance_minutes
    from public.work_schedule_versions where valid_from <= v_today
    order by schedule_id, valid_from desc
  ) v
  where v.schedule_id = s.id and (s.days is distinct from v.days or s.tolerance_minutes is distinct from v.tolerance_minutes);

  update public.profiles p
  set work_schedule_id = a.schedule_id
  from (
    select distinct on (employee_id) employee_id, schedule_id
    from public.work_schedule_assignments where valid_from <= v_today
    order by employee_id, valid_from desc
  ) a
  where a.employee_id = p.id
    and p.work_schedule_id is distinct from a.schedule_id
    -- Sin horario propio = el predeterminado: no se fija para que siga al predeterminado
    and not (p.work_schedule_id is null and a.schedule_id = v_default);

  update public.work_schedules s set archived_at = null
  where s.employee_id is not null and s.archived_at is not null
    and exists (select 1 from public.profiles p where p.id = s.employee_id and p.work_schedule_id = s.id);
end;
$$;

revoke all on function public.change_work_schedule(uuid, jsonb, integer, date) from public, anon;
revoke all on function public.set_personal_schedule(uuid, jsonb, integer, date) from public, anon;
revoke all on function hr_private.apply_due_schedules() from public, anon, authenticated;
grant execute on function public.change_work_schedule(uuid, jsonb, integer, date) to authenticated;
grant execute on function public.set_personal_schedule(uuid, jsonb, integer, date) to authenticated;

-- 2. Cierre mensual firmado ------------------------------------------------------------

-- Misma regla que sign_internal_policy() y shared/services/policy.js: trazos en una caja de
-- 1000 x 400, al menos 10 puntos y 60 unidades de ancho
create or replace function hr_private.check_signature_strokes(p_strokes jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_stroke jsonb;
  v_point  jsonb;
  v_points integer := 0;
  v_min_x  numeric := 1000;
  v_max_x  numeric := 0;
begin
  if p_strokes is null or jsonb_typeof(p_strokes) <> 'array' or jsonb_array_length(p_strokes) > 300
     or pg_column_size(p_strokes) > 300000 then
    raise exception 'La firma no es válida. Bórrala y vuelve a firmar.';
  end if;
  for v_stroke in select * from jsonb_array_elements(p_strokes) loop
    if jsonb_typeof(v_stroke) <> 'array' then
      raise exception 'La firma no es válida. Bórrala y vuelve a firmar.';
    end if;
    for v_point in select * from jsonb_array_elements(v_stroke) loop
      if jsonb_typeof(v_point) <> 'array' or jsonb_array_length(v_point) <> 2
         or jsonb_typeof(v_point->0) <> 'number' or jsonb_typeof(v_point->1) <> 'number'
         or (v_point->>0)::numeric not between 0 and 1000
         or (v_point->>1)::numeric not between 0 and 400 then
        raise exception 'La firma no es válida. Bórrala y vuelve a firmar.';
      end if;
      v_points := v_points + 1;
      v_min_x := least(v_min_x, (v_point->>0)::numeric);
      v_max_x := greatest(v_max_x, (v_point->>0)::numeric);
    end loop;
  end loop;
  if v_points < 10 or v_max_x - v_min_x < 60 then
    raise exception 'La firma es demasiado corta. Firma como lo harías en papel.';
  end if;
end;
$$;

revoke all on function hr_private.check_signature_strokes(jsonb) from public, anon, authenticated;

create table if not exists public.time_month_signoffs (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.profiles (id) on delete restrict,
  month        date not null check (extract(day from month) = 1),
  signed_at    timestamptz not null default now(),
  signer_name  text not null check (char_length(signer_name) between 2 and 120),
  signature    jsonb not null check (jsonb_typeof(signature) = 'array' and pg_column_size(signature) < 300000),
  summary      jsonb not null,
  entries_hash text not null,
  source       text not null default 'web' check (source in ('web', 'app')),
  outdated_at  timestamptz,
  unique (employee_id, month)
);

alter table public.time_month_signoffs enable row level security;
revoke all on public.time_month_signoffs from anon, authenticated;
grant select on public.time_month_signoffs to authenticated;
drop policy if exists time_month_signoffs_select on public.time_month_signoffs;
create policy time_month_signoffs_select on public.time_month_signoffs for select to authenticated
  using (employee_id = auth.uid() or public.is_admin());

create or replace function public.sign_time_month(p_month date, p_strokes jsonb, p_signer_name text, p_source text default 'web')
returns public.time_month_signoffs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_month  date := date_trunc('month', p_month)::date;
  v_end    date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_day    date;
  v_worked integer;
  v_total  integer := 0;
  v_days   integer := 0;
  v_incomplete integer := 0;
  v_hash   text;
  v_row    public.time_month_signoffs;
begin
  if v_uid is null or not public.is_employee() then
    raise exception 'Inicia sesión para continuar' using errcode = '42501';
  end if;
  if p_month is null or v_end >= hr_private.madrid_today() then
    raise exception 'Solo se puede firmar un mes ya terminado.';
  end if;
  if char_length(btrim(coalesce(p_signer_name, ''))) < 2 then
    raise exception 'Escribe tu nombre completo para firmar.';
  end if;
  perform hr_private.check_signature_strokes(p_strokes);
  if exists (select 1 from public.time_month_signoffs where employee_id = v_uid and month = v_month and outdated_at is null) then
    raise exception 'Ya has firmado el registro de ese mes.';
  end if;

  -- Resumen y huella calculados aquí, con los fichajes tal y como están
  for v_day in select generate_series(v_month, v_end, interval '1 day')::date loop
    if exists (select 1 from public.time_entries e where e.employee_id = v_uid and e.voided_at is null
               and (e.occurred_at at time zone 'Europe/Madrid')::date = v_day) then
      v_worked := hr_private.worked_minutes(v_uid, v_day);
      if v_worked is null then
        v_incomplete := v_incomplete + 1;
      else
        v_total := v_total + v_worked;
        v_days := v_days + 1;
      end if;
    end if;
  end loop;
  if v_incomplete > 0 then
    raise exception 'Hay % días incompletos ese mes: pide su corrección antes de firmar.', v_incomplete;
  end if;

  select md5(coalesce(string_agg(e.id::text || e.kind || e.occurred_at::text || coalesce(e.voided_at::text, ''), ',' order by e.occurred_at, e.id), ''))
  into v_hash
  from public.time_entries e
  where e.employee_id = v_uid and (e.occurred_at at time zone 'Europe/Madrid')::date between v_month and v_end;

  insert into public.time_month_signoffs (employee_id, month, signer_name, signature, summary, entries_hash, source)
  values (
    v_uid, v_month, btrim(p_signer_name), p_strokes,
    jsonb_build_object('worked_minutes', v_total, 'days_worked', v_days),
    v_hash, case when p_source = 'app' then 'app' else 'web' end
  )
  on conflict (employee_id, month) do update
    set signed_at = now(), signer_name = excluded.signer_name, signature = excluded.signature,
        summary = excluded.summary, entries_hash = excluded.entries_hash, source = excluded.source, outdated_at = null
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function public.sign_time_month(date, jsonb, text, text) from public, anon;
grant execute on function public.sign_time_month(date, jsonb, text, text) to authenticated;

-- Una corrección que cambia un mes ya firmado deja la firma desactualizada
create or replace function hr_private.outdate_month_signoff()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.time_month_signoffs
  set outdated_at = now()
  where employee_id = new.employee_id
    and month = date_trunc('month', (new.occurred_at at time zone 'Europe/Madrid'))::date
    and outdated_at is null;
  return null;
end;
$$;

drop trigger if exists time_entries_outdate_signoff on public.time_entries;
create trigger time_entries_outdate_signoff
  after insert or update of voided_at, occurred_at on public.time_entries
  for each row execute function hr_private.outdate_month_signoff();

drop trigger if exists time_month_signoffs_hr_audit on public.time_month_signoffs;
create trigger time_month_signoffs_hr_audit
  after insert or update on public.time_month_signoffs
  for each row execute function hr_private.capture_audit('employee_id', 'signature', '');

-- 3. Preferencia propia para los recordatorios -----------------------------------------

alter table public.notification_preferences drop constraint if exists notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check
  check (category in ('requests', 'reservations', 'hours', 'documents', 'news', 'clock'));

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
        array[r.id], 'clock', '⏰ ¿Has fichado la entrada?',
        'Tu horario de hoy empieza a las ' || (v_slot ->> 'start') || ' y aún no consta tu entrada.',
        'info', 'clock_reminder', r.id::text, 'clock_reminder:' || r.id::text || ':' || v_today::text || ':in', null
      );
    elsif v_last is not null and v_last <> 'out' and v_now >= v_end + 30 then
      perform notif_private.emit(
        array[r.id], 'clock', '⏰ ¿Has fichado la salida?',
        'Tu horario de hoy terminaba a las ' || (v_slot ->> 'end') || ' y tu jornada sigue abierta.',
        'info', 'clock_reminder', r.id::text, 'clock_reminder:' || r.id::text || ':' || v_today::text || ':out', null
      );
    end if;
  end loop;
end;
$$;

revoke all on function hr_private.clock_reminders() from public, anon, authenticated;

commit;

select cron.schedule('apply-due-schedules', '7 * * * *', 'select hr_private.apply_due_schedules()');

notify pgrst, 'reload schema';
