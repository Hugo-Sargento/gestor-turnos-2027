-- Acceso de soporte de GestiTurno en solo lectura.
-- El director de la empresa activa un permiso con duración; con él activo, el administrador de GestiTurno
-- puede entrar con un acceso de rol "lectura" que caduca solo. Todas las entradas quedan registradas
-- y el director las ve. Los accesos de soporte no cuentan para el tope de usuarios del plan y no
-- aparecen en la lista de usuarios del director.

-- 1. Marca de acceso de soporte y caducidad en usuarios_accesos
alter table public.usuarios_accesos
  add column soporte boolean not null default false,
  add column expira_en timestamptz;
alter table public.usuarios_accesos
  add constraint usuarios_accesos_soporte_chk
  check (soporte = false or (rol = 'lectura' and expira_en is not null));

-- 2. Permiso que activa el director (una fila por empresa)
create table public.soporte_autorizaciones (
  empresa_id uuid primary key references public.empresas(id) on delete cascade,
  hasta timestamptz not null,
  activada_por uuid references auth.users(id) on delete set null,
  activada_en timestamptz not null default now()
);
alter table public.soporte_autorizaciones enable row level security;
revoke all on public.soporte_autorizaciones from public, anon, authenticated;
grant select on public.soporte_autorizaciones to authenticated, service_role;
create policy soporte_autorizaciones_select_admin on public.soporte_autorizaciones
  for select to authenticated using (public.es_admin_empresa(empresa_id));

-- 3. Registro de entradas de soporte (lo ve el director; lo escribe solo el servidor)
create table public.soporte_accesos (
  id bigint generated always as identity primary key,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  entrada timestamptz not null default now(),
  salida timestamptz,
  modo text not null default 'lectura'
);
create index soporte_accesos_empresa_idx on public.soporte_accesos (empresa_id, entrada desc);
alter table public.soporte_accesos enable row level security;
revoke all on public.soporte_accesos from public, anon, authenticated;
grant select on public.soporte_accesos to authenticated;
grant select, insert, update on public.soporte_accesos to service_role;
create policy soporte_accesos_select_admin on public.soporte_accesos
  for select to authenticated using (public.es_admin_empresa(empresa_id));

-- 4. La caducidad se aplica solo a los accesos de soporte
create or replace function public.es_miembro_empresa(p_empresa_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from public.usuarios_accesos ua
    where ua.user_id = auth.uid()
      and ua.empresa_id = p_empresa_id
      and ua.activo = true
      and (ua.soporte = false or ua.expira_en > now())
  );
$$;

create or replace function public.puede_acceder_centro(p_empresa_id uuid, p_centro_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from public.usuarios_accesos ua
    where ua.user_id = auth.uid()
      and ua.empresa_id = p_empresa_id
      and ua.activo = true
      and (ua.soporte = false or ua.expira_en > now())
      and (
        ua.rol = 'admin_empresa'
        or ua.centros_permitidos_ids is null
        or p_centro_id = any(ua.centros_permitidos_ids)
      )
  );
$$;

create or replace function public.es_acceso_soporte(p_empresa_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from public.usuarios_accesos ua
    where ua.user_id = auth.uid() and ua.empresa_id = p_empresa_id and ua.soporte = true
  );
$$;
revoke all on function public.es_acceso_soporte(uuid) from public, anon;
grant execute on function public.es_acceso_soporte(uuid) to authenticated;

-- 5. Los accesos de soporte no cuentan para el tope de usuarios del plan
create or replace function public.validar_limite_usuarios()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v int; n int;
begin
  if new.soporte then return new; end if;
  if new.activo is not true then return new; end if;
  if tg_op = 'UPDATE' and old.activo is true then return new; end if;
  select max_usuarios into v from public.empresas where id = new.empresa_id;
  if v is null then return new; end if;
  select count(*) into n from public.usuarios_accesos
   where empresa_id = new.empresa_id and activo and not soporte and user_id <> new.user_id;
  if n + 1 > v then
    raise exception 'Límite del plan: máximo % usuarios con acceso.', v;
  end if;
  return new;
end $$;

-- 6. El director no ve ni toca los accesos de soporte; nadie puede crearse uno desde la app
drop policy usuarios_accesos_manage_admin on public.usuarios_accesos;
create policy usuarios_accesos_manage_admin on public.usuarios_accesos
  using (public.es_admin_empresa(empresa_id) and soporte = false)
  with check (public.es_admin_empresa(empresa_id) and soporte = false);
drop policy usuarios_accesos_select_propio_o_admin on public.usuarios_accesos;
create policy usuarios_accesos_select_propio_o_admin on public.usuarios_accesos
  for select using (user_id = auth.uid() or (public.es_admin_empresa(empresa_id) and soporte = false));

-- 7. El acceso de soporte no registra aceptaciones de condiciones
drop policy aceptaciones_insert_propia on public.aceptaciones_condiciones;
create policy aceptaciones_insert_propia on public.aceptaciones_condiciones
  for insert to authenticated
  with check (user_id = auth.uid() and public.es_miembro_empresa(empresa_id) and not public.es_acceso_soporte(empresa_id));

-- 8. El director activa y desactiva el permiso
create or replace function public.soporte_activar(p_empresa_id uuid, p_horas integer)
returns timestamptz language plpgsql security definer set search_path to 'public' as $$
declare v_hasta timestamptz;
begin
  if auth.uid() is null or not public.es_admin_empresa(p_empresa_id) then
    raise exception 'Solo el director de la empresa puede activar el acceso de soporte.';
  end if;
  if p_horas is null or p_horas not in (24, 168, 720) then
    raise exception 'La duración no es válida.';
  end if;
  v_hasta := now() + make_interval(hours => p_horas);
  insert into public.soporte_autorizaciones (empresa_id, hasta, activada_por, activada_en)
  values (p_empresa_id, v_hasta, auth.uid(), now())
  on conflict (empresa_id) do update
    set hasta = excluded.hasta, activada_por = excluded.activada_por, activada_en = excluded.activada_en;
  update public.usuarios_accesos set expira_en = v_hasta
   where empresa_id = p_empresa_id and soporte = true and activo = true;
  return v_hasta;
end $$;

create or replace function public.soporte_desactivar(p_empresa_id uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or not public.es_admin_empresa(p_empresa_id) then
    raise exception 'Solo el director de la empresa puede desactivar el acceso de soporte.';
  end if;
  delete from public.soporte_autorizaciones where empresa_id = p_empresa_id;
  update public.usuarios_accesos set activo = false, expira_en = now()
   where empresa_id = p_empresa_id and soporte = true;
  update public.soporte_accesos set salida = now()
   where empresa_id = p_empresa_id and salida is null;
end $$;

revoke all on function public.soporte_activar(uuid, integer) from public, anon;
revoke all on function public.soporte_desactivar(uuid) from public, anon;
grant execute on function public.soporte_activar(uuid, integer) to authenticated;
grant execute on function public.soporte_desactivar(uuid) to authenticated;

-- 9. Permisos del servidor sobre las tablas nuevas ya concedidos arriba; la función soporte usa
--    usuarios_accesos (ya concedido) y empresas (ya concedido).
