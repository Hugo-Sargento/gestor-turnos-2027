-- Superadmins de GestiTurno y permiso del servidor para crear empresas. Aplicada en producción el 2026-12-18.
create table public.superadmins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.superadmins enable row level security;
create policy superadmins_select_propio on public.superadmins
  for select to authenticated using (user_id = auth.uid());
grant select on public.superadmins to authenticated, service_role;
-- insert into public.superadmins (user_id) values ('<id del usuario administrador de GestiTurno>');
grant execute on function public.crear_empresa_limpia(
  text, uuid, text, integer, integer, text, integer, integer, boolean,
  jsonb, integer, integer, integer, integer, integer
) to service_role;
