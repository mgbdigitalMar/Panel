-- ================================================================
-- FICHAJE: PARADAS JUSTIFICADAS Y HORAS EXTRA A LA BOLSA
-- (después de 20261124120000_time_tracking.sql)
-- Ejecutar en Supabase Dashboard -> SQL Editor (o `supabase db push`),
-- primero en staging.
--
-- Además del descanso, se puede hacer una parada por cualquier otro motivo,
-- siempre justificada, que se refleja en Tiempo a compensar:
--   1. Parada (stop_start / stop_end) con motivo obligatorio y tipo:
--      - 'personal' (médico, gestión propia…): no es tiempo trabajado. Al
--        volver (o al fichar la salida durante la parada) el servidor anota su
--        duración en hour_compensations como horas que se deben ('debe'),
--        RESTANDO del saldo, con el motivo.
--      - 'work' (gestión, visita o recado de la empresa): cuenta como tiempo
--        trabajado y no resta.
--      La duración la calcula el servidor con sus propias horas.
--   2. bank_overtime(día): pasa a la bolsa las horas extra de un día ya
--      cerrado (SUMA tras la aprobación de RR. HH., como cualquier 'bolsa').
--      El servidor calcula lo trabajado y el horario: nadie escribe la cifra.
--      Lo ya pasado de ese día no se vuelve a pasar.
--   3. Las horas anotadas por una parada no se pueden editar ni borrar desde
--      Tiempo a compensar: se corrigen corrigiendo el fichaje. Si una
--      corrección anula la parada, su anotación desaparece (queda en el
--      historial de RR. HH.).
-- ================================================================

begin;

-- 1. Columnas y tipos -------------------------------------------------------------

alter table public.time_entries drop constraint if exists time_entries_kind_check;
alter table public.time_entries add constraint time_entries_kind_check
  check (kind in ('in', 'break_start', 'break_end', 'stop_start', 'stop_end', 'out'));

alter table public.time_entries add column if not exists stop_type text
  check (stop_type in ('personal', 'work'));

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'time_entries_stop_type_only_on_start') then
    alter table public.time_entries add constraint time_entries_stop_type_only_on_start
      check ((kind = 'stop_start') = (stop_type is not null));
  end if;
end $$;

-- Mismo tipo que hour_compensations.id (no está en las migraciones del repositorio)
do $$
declare
  v_type text;
begin
  select format_type(a.atttypid, a.atttypmod) into v_type
  from pg_attribute a
  where a.attrelid = 'public.hour_compensations'::regclass and a.attname = 'id' and not a.attisdropped;
  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.time_entries'::regclass and attname = 'hour_compensation_id' and not attisdropped
  ) then
    execute format(
      'alter table public.time_entries add column hour_compensation_id %s references public.hour_compensations (id) on delete set null',
      v_type
    );
  end if;
end $$;

create index if not exists time_entries_compensation_idx on public.time_entries (hour_compensation_id)
  where hour_compensation_id is not null;

-- 2. Minutos trabajados de un día (mismas reglas que summarizeDay en shared/services/timeTracking.js)
-- null si el día está abierto o tiene fichajes fuera de orden: no se adivina.
create or replace function hr_private.worked_minutes(p_employee uuid, p_day date)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  e record;
  v_state text := 'off';
  v_mark timestamptz;
  v_worked double precision := 0;
begin
  for e in
    select kind, occurred_at, stop_type from public.time_entries
    where employee_id = p_employee and voided_at is null
      and (occurred_at at time zone 'Europe/Madrid')::date = p_day
    order by occurred_at, created_at
  loop
    if e.kind = 'in' and v_state = 'off' then
      v_state := 'working'; v_mark := e.occurred_at;
    elsif e.kind = 'break_start' and v_state = 'working' then
      v_worked := v_worked + extract(epoch from e.occurred_at - v_mark); v_state := 'break';
    elsif e.kind = 'stop_start' and v_state = 'working' and e.stop_type = 'work' then
      v_state := 'stop_work';
    elsif e.kind = 'stop_start' and v_state = 'working' then
      v_worked := v_worked + extract(epoch from e.occurred_at - v_mark); v_state := 'stop';
    elsif e.kind = 'break_end' and v_state = 'break' then
      v_state := 'working'; v_mark := e.occurred_at;
    elsif e.kind = 'stop_end' and v_state = 'stop' then
      v_state := 'working'; v_mark := e.occurred_at;
    elsif e.kind = 'stop_end' and v_state = 'stop_work' then
      v_state := 'working';
    elsif e.kind = 'out' and v_state in ('working', 'stop_work') then
      v_worked := v_worked + extract(epoch from e.occurred_at - v_mark); v_state := 'off';
    elsif e.kind = 'out' and v_state in ('break', 'stop') then
      v_state := 'off';
    else
      return null;
    end if;
  end loop;
  if v_state <> 'off' then
    return null;
  end if;
  return floor(v_worked / 60)::integer;
end;
$$;

revoke all on function hr_private.worked_minutes(uuid, date) from public, anon, authenticated;

-- 3. Fichar (sustituye a la versión de 3 argumentos) ---------------------------------

drop function if exists public.clock_event(text, text, text);

create or replace function public.clock_event(
  p_kind text,
  p_source text default 'web',
  p_note text default null,
  p_stop_type text default null
)
returns public.time_entries
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_last   public.time_entries;
  v_stop   public.time_entries;
  v_row    public.time_entries;
  v_today  date := (now() at time zone 'Europe/Madrid')::date;
  v_state  text;
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_minutes integer;
  v_comp   text;
begin
  if v_uid is null or not public.is_employee() then
    raise exception 'Inicia sesión para fichar' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('in', 'break_start', 'break_end', 'stop_start', 'stop_end', 'out') then
    raise exception 'Tipo de fichaje no válido';
  end if;
  if char_length(coalesce(v_note, '')) > 300 then
    raise exception 'La observación puede tener como máximo 300 caracteres';
  end if;
  if p_kind = 'stop_start' then
    if p_stop_type is null or p_stop_type not in ('personal', 'work') then
      raise exception 'Indica si la parada es por un asunto personal o por trabajo.';
    end if;
    if char_length(coalesce(v_note, '')) < 5 then
      raise exception 'Explica el motivo de la parada (al menos 5 caracteres).';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('clock:' || v_uid::text, 0));

  select * into v_last
  from public.time_entries
  where employee_id = v_uid and voided_at is null
  order by occurred_at desc, created_at desc
  limit 1;

  v_state := case
    when v_last.id is null or v_last.kind = 'out' then 'off'
    when (v_last.occurred_at at time zone 'Europe/Madrid')::date < v_today then 'off'
    when v_last.kind = 'break_start' then 'break'
    when v_last.kind = 'stop_start' then 'stop'
    else 'working'
  end;

  if not ((v_state = 'off' and p_kind = 'in')
       or (v_state = 'working' and p_kind in ('break_start', 'stop_start', 'out'))
       or (v_state = 'break' and p_kind in ('break_end', 'out'))
       or (v_state = 'stop' and p_kind in ('stop_end', 'out'))) then
    raise exception '%', case
      when v_state = 'off' then 'Aún no has fichado la entrada.'
      when v_state = 'working' and p_kind = 'in' then 'Ya has fichado la entrada.'
      when v_state = 'working' then 'No estás en un descanso ni en una parada.'
      when v_state = 'break' and p_kind in ('break_start', 'stop_start') then 'Ya estás en un descanso.'
      when v_state = 'break' then 'Estás en un descanso: termínalo o ficha la salida.'
      when p_kind in ('break_start', 'stop_start') then 'Ya estás en una parada.'
      else 'Estás en una parada: vuelve de ella o ficha la salida.'
    end;
  end if;

  insert into public.time_entries (employee_id, kind, source, note, stop_type)
  values (
    v_uid, p_kind, case when p_source = 'app' then 'app' else 'web' end, v_note,
    case when p_kind = 'stop_start' then p_stop_type end
  )
  returning * into v_row;

  -- Fin de una parada personal: su duración se debe (Tiempo a compensar)
  if v_state = 'stop' and v_last.stop_type = 'personal' then
    v_minutes := floor(extract(epoch from v_row.occurred_at - v_last.occurred_at) / 60)::integer;
    if v_minutes >= 1 then
      insert into public.hour_compensations (employee_id, date, reason, hours, type, status, reviewed_at)
      values (
        v_uid, v_today,
        left('Parada: ' || coalesce(v_last.note, 'asunto personal'), 300),
        round(v_minutes / 60.0, 2), 'debe', 'approved', now()
      )
      returning id::text into v_comp;
      -- La anotación queda enlazada al inicio y al fin de la parada
      update public.time_entries
      set hour_compensation_id = (select h.id from public.hour_compensations h where h.id::text = v_comp)
      where id in (v_last.id, v_row.id);
      select * into v_row from public.time_entries where id = v_row.id;
    end if;
  end if;

  return v_row;
end;
$$;

revoke all on function public.clock_event(text, text, text, text) from public, anon;
grant execute on function public.clock_event(text, text, text, text) to authenticated;

-- 4. Horas extra a la bolsa -------------------------------------------------------

create or replace function public.bank_overtime(p_day date)
returns numeric
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
  v_today     date := (now() at time zone 'Europe/Madrid')::date;
  v_worked    integer;
  v_schedule  public.work_schedules;
  v_slot      jsonb;
  v_expected  integer := 0;
  v_banked    integer;
  v_extra     integer;
  v_hours     numeric;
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

  -- El horario de la persona, o el predeterminado
  select s.* into v_schedule from public.work_schedules s
  where s.id = (select p.work_schedule_id from public.profiles p where p.id = v_uid);
  if v_schedule.id is null then
    select s.* into v_schedule from public.work_schedules s where s.is_default limit 1;
  end if;

  -- Un día de asuntos propios aprobado no tiene horas previstas
  if not exists (select 1 from public.personal_days where employee_id = v_uid and date = p_day and status::text = 'approved') then
    v_slot := v_schedule.days -> extract(isodow from p_day)::text;
    if v_slot is not null then
      v_expected := (split_part(v_slot ->> 'end', ':', 1)::integer * 60 + split_part(v_slot ->> 'end', ':', 2)::integer)
                  - (split_part(v_slot ->> 'start', ':', 1)::integer * 60 + split_part(v_slot ->> 'start', ':', 2)::integer)
                  - coalesce((v_slot ->> 'break')::integer, 0);
    end if;
  end if;

  if v_worked - v_expected <= coalesce(v_schedule.tolerance_minutes, 0) then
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

-- 5. Anotaciones de una parada: solo se cambian corrigiendo el fichaje --------------

create or replace function public.guard_stop_compensation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return coalesce(new, old);
  end if;
  if exists (select 1 from public.time_entries where hour_compensation_id::text = old.id::text) then
    raise exception 'Estas horas vienen de una parada del fichaje: para cambiarlas, pide una corrección del fichaje.';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists hour_compensations_guard_stop on public.hour_compensations;
create trigger hour_compensations_guard_stop
  before update or delete on public.hour_compensations
  for each row execute function public.guard_stop_compensation();

-- Una corrección que anula una parada (o su fin) quita su anotación
create or replace function hr_private.apply_time_correction(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.time_corrections;
  v_comp text;
begin
  select * into c from public.time_corrections where id = p_id;
  if c.kind <> 'void' then
    insert into public.time_entries (employee_id, kind, occurred_at, source, note, correction_id)
    values (c.employee_id, c.kind, c.proposed_at, 'correction', left(c.reason, 300), c.id);
  end if;
  if c.target_entry_id is not null then
    update public.time_entries
    set voided_at = now(), voided_by_correction = c.id
    where id = c.target_entry_id and voided_at is null
    returning hour_compensation_id::text into v_comp;
    if v_comp is not null then
      update public.time_entries set hour_compensation_id = null where hour_compensation_id::text = v_comp;
      delete from public.hour_compensations where id::text = v_comp;
    end if;
  end if;
end;
$$;

revoke all on function hr_private.apply_time_correction(uuid) from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
