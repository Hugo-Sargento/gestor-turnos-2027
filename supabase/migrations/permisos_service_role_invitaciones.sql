-- Permisos mínimos del rol interno del servidor (service_role) para la función invitar-usuario.
-- Aplicada en producción el 2026-12-18.
grant select, insert, update, delete on public.usuarios_accesos to service_role;
grant select on public.empresas to service_role;
grant execute on function public.estado_efectivo_empresa(uuid) to service_role;
