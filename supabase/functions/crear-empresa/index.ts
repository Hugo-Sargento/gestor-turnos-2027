// Función de servidor: solo un superadmin de GestiTurno puede dar de alta una empresa nueva
// (acción "crear"), ver la lista de empresas (acción "listar") o marcar la cuota de implantación como cobrada ("cobro").
// "crear": valida los datos fiscales (NIF/CIF/NIE), invita por correo al director y crea la empresa,
// sus datos y su contrato en una sola operación de base de datos.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const WEB_PERMITIDAS = ["https://app.gestiturno.com", "https://app.gestur.com.co"];
const WEB_POR_DEFECTO = "https://app.gestiturno.com";
const PLANES = ["starter", "pro", "enterprise"];
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });
const fallo = (error: string) => json({ ok: false, error });

function entero(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}
const txt = (v: unknown, max: number) => String(v == null ? "" : v).trim().slice(0, max);

// Normaliza un NIF/CIF/NIE: mayúsculas, sin espacios ni guiones
function normalizarNif(v: unknown): string {
  return String(v == null ? "" : v).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Valida DNI, NIE y CIF españoles con su dígito o letra de control
function nifValido(nif: string): boolean {
  const LETRAS = "TRWAGMYFPDXBNJZSQVHLCKE";
  if (/^[0-9]{8}[A-Z]$/.test(nif)) return LETRAS[Number(nif.slice(0, 8)) % 23] === nif[8];
  if (/^[XYZ][0-9]{7}[A-Z]$/.test(nif)) {
    const n = Number("XYZ".indexOf(nif[0]) + nif.slice(1, 8));
    return LETRAS[n % 23] === nif[8];
  }
  if (/^[ABCDEFGHJNPQRSUVW][0-9]{7}[0-9A-J]$/.test(nif)) {
    const d = nif.slice(1, 8).split("").map(Number);
    let par = 0, impar = 0;
    d.forEach((x, i) => {
      if (i % 2 === 1) par += x;
      else { const y = x * 2; impar += Math.floor(y / 10) + (y % 10); }
    });
    const c = (10 - ((par + impar) % 10)) % 10;
    const letra = "JABCDEFGHI"[c];
    const ult = nif[8];
    if ("PQRSNW".indexOf(nif[0]) !== -1) return ult === letra;
    if ("ABEH".indexOf(nif[0]) !== -1) return ult === String(c);
    return ult === String(c) || ult === letra;
  }
  return false;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const srv = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const userClient = createClient(url, anon, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
    const { data: u, error: ue } = await userClient.auth.getUser();
    if (ue || !u || !u.user) return fallo("Sesión no válida. Vuelve a iniciar sesión.");

    const admin = createClient(url, srv);
    const sa = await admin.from("superadmins").select("user_id").eq("user_id", u.user.id).limit(1);
    if (sa.error) return fallo("Error técnico al comprobar tu acceso: " + sa.error.message);
    if (!sa.data || !sa.data.length) return fallo("Solo un administrador de GestiTurno puede hacer esto.");

    const body = await req.json().catch(() => ({}));
    const accion = String(body.accion || "");

    if (accion === "listar") {
      const emp = await admin.from("empresas")
        .select("id, nombre, plan_suscripcion, estado_suscripcion, fecha_fin_prueba, max_empleados, max_usuarios, max_centros, activa, created_at")
        .order("created_at", { ascending: false });
      if (emp.error) return fallo("No se pudo leer la lista: " + emp.error.message);
      const acc = await admin.from("usuarios_accesos").select("empresa_id, activo").eq("soporte", false);
      if (acc.error) return fallo("No se pudo leer los usuarios: " + acc.error.message);
      const dat = await admin.from("empresa_datos").select("empresa_id, razon_social, nif");
      if (dat.error) return fallo("No se pudo leer los datos de las empresas: " + dat.error.message);
      const con = await admin.from("empresa_contrato").select("empresa_id, cuota_implantacion, implantacion_cobrada, fecha_cobro");
      if (con.error) return fallo("No se pudo leer los contratos: " + con.error.message);
      const sop = await admin.from("soporte_autorizaciones").select("empresa_id, hasta");
      if (sop.error) return fallo("No se pudo leer los permisos de soporte: " + sop.error.message);
      const soporteHasta: Record<string, string> = {};
      (sop.data || []).forEach((r: { empresa_id: string; hasta: string }) => { if (new Date(r.hasta).getTime() > Date.now()) soporteHasta[r.empresa_id] = r.hasta; });
      const usuarios: Record<string, number> = {};
      (acc.data || []).forEach((r: { empresa_id: string; activo: boolean }) => { if (r.activo) usuarios[r.empresa_id] = (usuarios[r.empresa_id] || 0) + 1; });
      const datos: Record<string, Record<string, unknown>> = {};
      (dat.data || []).forEach((r: Record<string, unknown>) => { datos[r.empresa_id as string] = r; });
      const contratos: Record<string, Record<string, unknown>> = {};
      (con.data || []).forEach((r: Record<string, unknown>) => { contratos[r.empresa_id as string] = r; });
      const empresas = (emp.data || []).map((e: Record<string, unknown>) => ({
        ...e,
        usuarios_activos: usuarios[e.id as string] || 0,
        soporte_hasta: soporteHasta[e.id as string] || null,
        razon_social: (datos[e.id as string] || {}).razon_social || null,
        nif: (datos[e.id as string] || {}).nif || null,
        cuota_implantacion: (contratos[e.id as string] || {}).cuota_implantacion ?? null,
        implantacion_cobrada: (contratos[e.id as string] || {}).implantacion_cobrada ?? null,
        fecha_cobro: (contratos[e.id as string] || {}).fecha_cobro ?? null,
      }));
      return json({ ok: true, empresas });
    }

    if (accion === "cobro") {
      const empresaId = txt(body.empresa_id, 60);
      if (!/^[0-9a-f-]{36}$/i.test(empresaId)) return fallo("Empresa no válida.");
      const cobrada = body.cobrada === true;
      const up = await admin.from("empresa_contrato")
        .update({ implantacion_cobrada: cobrada, fecha_cobro: cobrada ? new Date().toISOString().slice(0, 10) : null })
        .eq("empresa_id", empresaId).select("empresa_id");
      if (up.error) return fallo("No se pudo actualizar el cobro: " + up.error.message);
      if (!up.data || !up.data.length) return fallo("Esa empresa no tiene contrato registrado.");
      return json({ ok: true });
    }

    if (accion !== "crear") return fallo("Acción no válida.");

    const nombreEmpresa = txt(body.empresa, 80);
    const razonSocial = txt(body.razon_social, 120);
    const nif = normalizarNif(body.nif);
    const direccion = txt(body.direccion, 160);
    const codigoPostal = txt(body.codigo_postal, 10);
    const ciudad = txt(body.ciudad, 80);
    const provincia = txt(body.provincia, 80);
    const pais = txt(body.pais, 60) || "España";
    const telefono = txt(body.telefono, 30);
    const emailFact = txt(body.email_facturacion, 120).toLowerCase();
    const nombreDirector = txt(body.director_nombre, 60);
    const email = txt(body.director_email, 120).toLowerCase();
    const plan = String(body.plan || "");
    const notas = txt(body.notas_internas, 1000);
    const reCorreo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (nombreEmpresa.length < 2) return fallo("Escribe el nombre comercial de la empresa.");
    if (razonSocial.length < 2) return fallo("Escribe la razón social.");
    if (!nif) return fallo("Escribe el NIF/CIF de la empresa.");
    if (!nifValido(nif)) return fallo("El NIF/CIF no es válido. Revisa los números y la letra de control.");
    if (direccion.length < 3) return fallo("Escribe la dirección fiscal.");
    if (!/^[0-9A-Za-z -]{3,10}$/.test(codigoPostal)) return fallo("El código postal no es válido.");
    if (!ciudad) return fallo("Escribe la ciudad.");
    if (!provincia) return fallo("Escribe la provincia.");
    if (!reCorreo.test(emailFact)) return fallo("El correo de facturación no es válido.");
    if (!nombreDirector) return fallo("Escribe el nombre del director.");
    if (!reCorreo.test(email)) return fallo("El correo del director no es válido.");
    if (PLANES.indexOf(plan) === -1) return fallo("El plan no es válido.");
    const dias = entero(body.dias_prueba, 1, 365);
    const maxCentros = entero(body.max_centros, 1, 1000);
    const maxEmpleados = entero(body.max_empleados, 1, 100000);
    const maxUsuarios = entero(body.max_usuarios, 1, 10000);
    const maxDepartamentos = entero(body.max_departamentos, 1, 1000);
    const maxPv = entero(body.max_pv_por_departamento, 1, 1000);
    if (dias === null) return fallo("Los días de prueba deben ser un número entre 1 y 365.");
    if (maxCentros === null || maxEmpleados === null || maxUsuarios === null || maxDepartamentos === null || maxPv === null) {
      return fallo("Los topes del plan (centros, empleados, usuarios, departamentos y puntos de venta) deben ser números enteros positivos.");
    }
    const cuota = Number(body.cuota_implantacion);
    if (!isFinite(cuota) || cuota < 0 || cuota > 1000000) return fallo("La cuota de implantación debe ser un importe en euros (0 o más).");

    // Evita dar de alta dos veces la misma empresa antes de enviar ninguna invitación
    const dup = await admin.from("empresa_datos").select("empresa_id").eq("nif", nif).limit(1);
    if (dup.error) return fallo("Error técnico al comprobar el NIF/CIF: " + dup.error.message);
    if (dup.data && dup.data.length) return fallo("Ya existe una empresa con ese NIF/CIF.");

    const origen = String(body.redirectTo || "");
    const redirectTo = WEB_PERMITIDAS.indexOf(origen) !== -1 ? origen : WEB_POR_DEFECTO;

    const inv = await admin.auth.admin.inviteUserByEmail(email, { data: { nombre: nombreDirector }, redirectTo });
    if (inv.error || !inv.data || !inv.data.user) {
      const m = String(inv.error && inv.error.message || "");
      if (/already|registered|exists/i.test(m)) return fallo("Ese correo ya tiene una cuenta. Usa otro correo para el director.");
      return fallo("No se pudo enviar la invitación: " + m);
    }
    const directorId = inv.data.user.id;

    const rpc = await admin.rpc("crear_empresa_con_datos", {
      p_nombre: nombreEmpresa, p_admin_user_id: directorId, p_plan: plan,
      p_max_centros: maxCentros, p_dias_prueba: dias,
      p_max_empleados: maxEmpleados, p_max_usuarios: maxUsuarios, p_max_departamentos: maxDepartamentos, p_max_pv: maxPv,
      p_razon_social: razonSocial, p_nif: nif, p_direccion: direccion, p_codigo_postal: codigoPostal,
      p_ciudad: ciudad, p_provincia: provincia, p_pais: pais, p_telefono: telefono,
      p_email_facturacion: emailFact, p_contacto_nombre: nombreDirector,
      p_cuota: cuota, p_notas: notas,
    });
    if (rpc.error || !rpc.data) {
      await admin.auth.admin.deleteUser(directorId); // deshace la invitación; la base ya deshizo la empresa
      return fallo("No se pudo crear la empresa: " + (rpc.error ? rpc.error.message : "sin respuesta"));
    }
    const empresaId = rpc.data as string;

    // El acceso del director sale con el nombre genérico "Administrador"; lo ponemos con su nombre real
    await admin.from("usuarios_accesos").update({ nombre_visible: nombreDirector }).eq("user_id", directorId).eq("empresa_id", empresaId);

    return json({ ok: true, empresa_id: empresaId, director_id: directorId });
  } catch (e) {
    return fallo("Error inesperado: " + (e && (e as Error).message ? (e as Error).message : String(e)));
  }
});
