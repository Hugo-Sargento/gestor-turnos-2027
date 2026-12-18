// Función de servidor: solo un superadmin de GestiTurno puede dar de alta una empresa nueva
// (acción "crear") o ver la lista de empresas (acción "listar").
// "crear": invita por correo al director, crea la empresa con crear_empresa_limpia y le da acceso de director.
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
      const acc = await admin.from("usuarios_accesos").select("empresa_id, activo");
      if (acc.error) return fallo("No se pudo leer los usuarios: " + acc.error.message);
      const usuarios: Record<string, number> = {};
      (acc.data || []).forEach((r: { empresa_id: string; activo: boolean }) => { if (r.activo) usuarios[r.empresa_id] = (usuarios[r.empresa_id] || 0) + 1; });
      const empresas = (emp.data || []).map((e: Record<string, unknown>) => ({ ...e, usuarios_activos: usuarios[e.id as string] || 0 }));
      return json({ ok: true, empresas });
    }

    if (accion !== "crear") return fallo("Acción no válida.");

    const nombreEmpresa = String(body.empresa || "").trim().slice(0, 80);
    const nombreDirector = String(body.director_nombre || "").trim().slice(0, 60);
    const email = String(body.director_email || "").trim().toLowerCase();
    const plan = String(body.plan || "");
    if (nombreEmpresa.length < 2) return fallo("Escribe el nombre de la empresa.");
    if (!nombreDirector) return fallo("Escribe el nombre del director.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fallo("El correo del director no es válido.");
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

    const origen = String(body.redirectTo || "");
    const redirectTo = WEB_PERMITIDAS.indexOf(origen) !== -1 ? origen : WEB_POR_DEFECTO;

    const inv = await admin.auth.admin.inviteUserByEmail(email, { data: { nombre: nombreDirector }, redirectTo });
    if (inv.error || !inv.data || !inv.data.user) {
      const m = String(inv.error && inv.error.message || "");
      if (/already|registered|exists/i.test(m)) return fallo("Ese correo ya tiene una cuenta. Usa otro correo para el director.");
      return fallo("No se pudo enviar la invitación: " + m);
    }
    const directorId = inv.data.user.id;

    const rpc = await admin.rpc("crear_empresa_limpia", {
      p_nombre: nombreEmpresa,
      p_admin_user_id: directorId,
      p_plan: plan,
      p_max_centros: maxCentros,
      p_dias_prueba: dias,
      p_max_empleados: maxEmpleados,
      p_max_usuarios: maxUsuarios,
      p_max_departamentos: maxDepartamentos,
      p_max_pv_por_departamento: maxPv,
    });
    if (rpc.error || !rpc.data) {
      await admin.auth.admin.deleteUser(directorId); // deshace la invitación si no se pudo crear la empresa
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
