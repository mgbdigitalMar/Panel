-- ================================================================
-- HORARIOS PERSONALIZADOS POR EMPLEADO
-- (después de 20261201120000_clock_stops.sql)
-- Ejecutar en Supabase Dashboard -> SQL Editor (o `supabase db push`),
-- primero en staging.
--
-- RR. HH. puede cambiar la hora de entrada y salida (y la pausa) de cada día
-- para una persona concreta sin tocar los horarios compartidos:
--   1. work_schedules.employee_id: un horario con persona es el personalizado
--      de esa persona (uno como máximo). Los compartidos tienen null.
--   2. set_personal_schedule(persona, días, tolerancia): crea o actualiza su
--      horario personalizado y se lo asigna, en una sola operación.
--   3. clear_personal_schedule(persona): vuelve al horario predeterminado y
--      borra el personalizado (el cambio queda en el historial de RR. HH.).
--   4. Cada persona ve los horarios compartidos y el suyo; RR. HH., todos.
-- Las horas ya fichadas no cambian: el nuevo horario se aplica al calcular
-- las horas previstas, también de días pasados.
-- ================================================================

begin;

alter table public.work_schedules
  add column if not exists employee_id uuid unique references public.profiles (id) on delete cascade;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'work_schedules_personal_not_default') then
    alter table public.work_schedules add constraint work_schedules_personal_not_default
      check (not (is_default and employee_id is not null));
  end if;
end $$;

drop policy if exists work_schedules_select on public.work_schedules;
create policy work_schedules_select on public.work_schedules for select to authenticated
  using (public.is_employee() and (employee_id is null or employee_id = auth.uid() or public.is_admin()));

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

  -- Tolerancia: la indicada, o la del horario que tenía
  v_tolerance := coalesce(p_tolerance, (
    select s.tolerance_minutes from public.work_schedules s
    where s.id = (select work_schedule_id from public.profiles where id = p_employee)
  ), (select s.tolerance_minutes from public.work_schedules s where s.is_default limit 1), 10);
  if v_tolerance < 0 or v_tolerance > 120 then
    raise exception 'La tolerancia debe estar entre 0 y 120 minutos.';
  end if;

  update public.work_schedules
  set days = p_days, tolerance_minutes = v_tolerance
  where employee_id = p_employee
  returning id into v_id;

  if v_id is null then
    insert into public.work_schedules (name, days, tolerance_minutes, is_default, employee_id)
    values (
      -- Nombre único aunque dos personas se llamen igual
      left('Personal · ' || v_name, 60) || ' · ' || left(p_employee::text, 8),
      p_days, v_tolerance, false, p_employee
    )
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
  delete from public.work_schedules where employee_id = p_employee;
end;
$$;

revoke all on function public.set_personal_schedule(uuid, jsonb, integer) from public, anon;
revoke all on function public.clear_personal_schedule(uuid) from public, anon;
grant execute on function public.set_personal_schedule(uuid, jsonb, integer) to authenticated;
grant execute on function public.clear_personal_schedule(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';
