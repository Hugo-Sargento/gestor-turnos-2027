-- Datos fiscales, contrato interno y aceptación de condiciones. Aplicada en producción el 2026-12-19.
create table public.empresa_datos (
  empresa_id uuid primary key references public.empresas(id) on delete cascade,
  razon_social text not null,
  nif text not null,
  direccion text not null,
  codigo_postal text not null,
  ciudad text not null,
  provincia text not null,
  pais text not null default 'España',
  telefono text,
  email_facturacion text not null,
  contacto_nombre text,
  contacto_telefono text,
  created_at timestamptz not null default now()
);
create unique index empresa_datos_nif_unico
  on public.empresa_datos (upper(regexp_replace(nif, '[^A-Za-z0-9]', '', 'g')));
alter table public.empresa_datos enable row level security;
revoke all on public.empresa_datos from anon, authenticated;
grant select on public.empresa_datos to authenticated;
grant update (contacto_nombre, contacto_telefono) on public.empresa_datos to authenticated;
grant select, insert, update, delete on public.empresa_datos to service_role;
create policy empresa_datos_select on public.empresa_datos
  for select to authenticated using (public.es_admin_empresa(empresa_id));
create policy empresa_datos_update_contacto on public.empresa_datos
  for update to authenticated
  using (public.es_admin_empresa(empresa_id)) with check (public.es_admin_empresa(empresa_id));

create table public.empresa_contrato (
  empresa_id uuid primary key references public.empresas(id) on delete cascade,
  cuota_implantacion numeric(10,2) not null default 0,
  implantacion_cobrada boolean not null default false,
  fecha_cobro date,
  notas_internas text,
  created_at timestamptz not null default now()
);
alter table public.empresa_contrato enable row level security;
revoke all on public.empresa_contrato from anon, authenticated;
grant select, insert, update, delete on public.empresa_contrato to service_role;

create table public.aceptaciones_condiciones (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  version text not null,
  aceptado_en timestamptz not null default now(),
  unique (user_id, empresa_id, version)
);
alter table public.aceptaciones_condiciones enable row level security;
revoke all on public.aceptaciones_condiciones from anon, authenticated;
grant select, insert on public.aceptaciones_condiciones to authenticated;
grant select, insert, update, delete on public.aceptaciones_condiciones to service_role;
create policy aceptaciones_select_propia on public.aceptaciones_condiciones
  for select to authenticated using (user_id = auth.uid());
create policy aceptaciones_insert_propia on public.aceptaciones_condiciones
  for insert to authenticated
  with check (user_id = auth.uid() and public.es_miembro_empresa(empresa_id));
