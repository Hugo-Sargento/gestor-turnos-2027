-- Alta atómica de empresa: crea la empresa (crear_empresa_limpia) y guarda sus datos fiscales y de contrato
-- en una sola transacción. Solo la puede ejecutar el servidor (service_role).
create or replace function public.crear_empresa_con_datos(
  p_nombre text, p_admin_user_id uuid, p_plan text,
  p_max_centros integer, p_dias_prueba integer,
  p_max_empleados integer, p_max_usuarios integer, p_max_departamentos integer, p_max_pv integer,
  p_razon_social text, p_nif text, p_direccion text, p_codigo_postal text, p_ciudad text, p_provincia text, p_pais text,
  p_telefono text, p_email_facturacion text, p_contacto_nombre text,
  p_cuota numeric, p_notas text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  v_id := public.crear_empresa_limpia(
    p_nombre, p_admin_user_id, p_plan, p_max_centros, 2027, 'CUSTOM_CUTOFF', 16, 15, true,
    '[{"nombre": "Centro Principal", "codigo_corto": "CP"}]'::jsonb,
    p_dias_prueba, p_max_empleados, p_max_usuarios, p_max_departamentos, p_max_pv);
  insert into public.empresa_datos (empresa_id, razon_social, nif, direccion, codigo_postal, ciudad, provincia, pais,
    telefono, email_facturacion, contacto_nombre)
  values (v_id, p_razon_social, p_nif, p_direccion, p_codigo_postal, p_ciudad, p_provincia, coalesce(nullif(p_pais, ''), 'España'),
    nullif(p_telefono, ''), p_email_facturacion, nullif(p_contacto_nombre, ''));
  insert into public.empresa_contrato (empresa_id, cuota_implantacion, notas_internas)
  values (v_id, coalesce(p_cuota, 0), nullif(p_notas, ''));
  return v_id;
end $$;

revoke all on function public.crear_empresa_con_datos(text, uuid, text, integer, integer, integer, integer, integer, integer,
  text, text, text, text, text, text, text, text, text, text, numeric, text) from public, anon, authenticated;
grant execute on function public.crear_empresa_con_datos(text, uuid, text, integer, integer, integer, integer, integer, integer,
  text, text, text, text, text, text, text, text, text, text, numeric, text) to service_role;
