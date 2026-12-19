// Función de servidor: el director de una empresa invita a un usuario nuevo (jefe, RRHH o solo lectura).
// Valida que quien llama es director activo, que la empresa no está vencida ni cancelada,
// crea la invitación por correo y la fila en usuarios_accesos. Los topes del plan los impone la base.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const WEB_PERMITIDAS = ["https://app.gestiturno.com", "https://app.gestur.com.co"];
const WEB_POR_DEFECTO = "https://app.gestiturno.com";
const ROLES = ["encargado_centro", "rrhh", "lectura"];
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });
const fallo = (error: string) => json({ ok: false, error });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const srv = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const userClient = createClient(url, anon, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
    const { data: u, error: ue } = await userClient.auth.getUser();
    if (ue || !u || !u.user) return fallo("Sesión no válida. Vuelve a iniciar sesión.");

    const body = await req.json().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase();
    const nombre = String(body.nombre || "").trim().slice(0, 60);
    const rol = String(body.rol || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fallo("El correo no es válido.");
    if (!nombre) return fallo("Escribe el nombre de la persona.");
    if (ROLES.indexOf(rol) === -1) return fallo("El rol no es válido.");

    const admin = createClient(url, srv);

    // La empresa sale del acceso del propio director, no de lo que envíe la página
    const acc = await admin.from("usuarios_accesos").select("empresa_id").eq("user_id", u.user.id).eq("rol", "admin_empresa").eq("activo", true).limit(1);
    if (acc.error) return fallo("Error técnico al comprobar tu acceso: " + acc.error.message);
    if (!acc.data || !acc.data.length) return fallo("Solo el director de la empresa puede invitar usuarios (usuario " + u.user.id + ").");
    const empresaId = acc.data[0].empresa_id as string;

    const est = await admin.rpc("estado_efectivo_empresa", { p_empresa: empresaId });
    if (est.error || est.data !== "activa") return fallo("La suscripción de la empresa no permite añadir usuarios ahora mismo.");

    const px: Record<string, unknown> = { ver_sueldos: false, cerrar_nomina: false };
    if (rol === "encargado_centro") {
      const deps = Array.isArray(body.departamentos) ? body.departamentos.filter((x: unknown) => typeof x === "string").slice(0, 50) : [];
      px.departamentos = deps;
      px.ver_sueldos = body.ver_sueldos === true;
      px.cerrar_nomina = body.cerrar_nomina === true;
    }

    const origen = String(body.redirectTo || "");
    const redirectTo = WEB_PERMITIDAS.indexOf(origen) !== -1 ? origen : WEB_POR_DEFECTO;

    // Comprobamos el tope antes de mandar el correo para no invitar a quien luego no cabe
    const lim = await admin.from("empresas").select("max_usuarios").eq("id", empresaId).maybeSingle();
    if (lim.data && lim.data.max_usuarios) {
      const n = await admin.from("usuarios_accesos").select("user_id", { count: "exact", head: true }).eq("empresa_id", empresaId).eq("activo", true).eq("soporte", false);
      if ((n.count || 0) >= lim.data.max_usuarios) return fallo("Tu plan permite como máximo " + lim.data.max_usuarios + " usuarios.");
    }

    const inv = await admin.auth.admin.inviteUserByEmail(email, { data: { nombre }, redirectTo });
    if (inv.error || !inv.data || !inv.data.user) {
      const m = String(inv.error && inv.error.message || "");
      if (/already|registered|exists/i.test(m)) return fallo("Ese correo ya tiene una cuenta. Pide a esa persona otro correo o contacta con GestiTurno.");
      return fallo("No se pudo enviar la invitación: " + m);
    }
    const nuevoId = inv.data.user.id;

    const ins = await admin.from("usuarios_accesos").insert({
      user_id: nuevoId, empresa_id: empresaId, rol, nombre_visible: nombre, activo: true,
      centros_permitidos_ids: null, permisos_extra: px,
    });
    if (ins.error) {
      await admin.auth.admin.deleteUser(nuevoId); // deshace la invitación si no se pudo dar el acceso
      return fallo("No se pudo dar el acceso: " + ins.error.message);
    }
    return json({ ok: true, user_id: nuevoId });
  } catch (e) {
    return fallo("Error inesperado: " + (e && (e as Error).message ? (e as Error).message : String(e)));
  }
});
