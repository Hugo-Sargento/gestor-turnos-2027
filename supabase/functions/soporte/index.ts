// Función de servidor: entrada y salida del modo soporte (solo lectura) del administrador de GestiTurno.
// Solo un superadmin puede usarla, y solo en empresas cuyo director haya activado el permiso de soporte.
// Crea un acceso temporal de rol "lectura" que caduca con el permiso, y deja registrada cada entrada.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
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
    const userId = u.user.id;

    const admin = createClient(url, srv);
    const sa = await admin.from("superadmins").select("user_id").eq("user_id", userId).limit(1);
    if (sa.error) return fallo("Error técnico al comprobar tu acceso: " + sa.error.message);
    if (!sa.data || !sa.data.length) return fallo("Solo un administrador de GestiTurno puede hacer esto.");

    const body = await req.json().catch(() => ({}));
    const accion = String(body.accion || "");
    const empresaId = String(body.empresa_id || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(empresaId)) return fallo("Empresa no válida.");

    if (accion === "entrar") {
      const propio = await admin.from("usuarios_accesos").select("soporte").eq("user_id", userId).eq("empresa_id", empresaId).limit(1);
      if (propio.error) return fallo("Error técnico al comprobar tu acceso: " + propio.error.message);
      if (propio.data && propio.data.length && propio.data[0].soporte !== true) {
        return fallo("Ya perteneces a esa empresa con tu propio acceso.");
      }
      const aut = await admin.from("soporte_autorizaciones").select("hasta").eq("empresa_id", empresaId).maybeSingle();
      if (aut.error) return fallo("Error técnico al comprobar el permiso de soporte: " + aut.error.message);
      if (!aut.data || new Date(aut.data.hasta).getTime() <= Date.now()) {
        return fallo("Esta empresa no ha activado el acceso de soporte, o ya ha caducado.");
      }
      const emp = await admin.from("empresas").select("nombre").eq("id", empresaId).maybeSingle();
      if (emp.error || !emp.data) return fallo("No se encontró la empresa.");

      const up = await admin.from("usuarios_accesos").upsert({
        user_id: userId, empresa_id: empresaId, nombre_visible: "Soporte GestiTurno", rol: "lectura",
        centros_permitidos_ids: null, permisos_extra: { ver_sueldos: false, cerrar_nomina: false },
        activo: true, soporte: true, expira_en: aut.data.hasta,
      }, { onConflict: "user_id,empresa_id" });
      if (up.error) return fallo("No se pudo crear el acceso de soporte: " + up.error.message);

      await admin.from("soporte_accesos").update({ salida: new Date().toISOString() })
        .eq("empresa_id", empresaId).eq("user_id", userId).is("salida", null);
      const lg = await admin.from("soporte_accesos").insert({ empresa_id: empresaId, user_id: userId, modo: "lectura" });
      if (lg.error) {
        await admin.from("usuarios_accesos").update({ activo: false, expira_en: new Date().toISOString() })
          .eq("user_id", userId).eq("empresa_id", empresaId).eq("soporte", true);
        return fallo("No se pudo registrar la entrada de soporte: " + lg.error.message);
      }
      return json({ ok: true, hasta: aut.data.hasta, empresa_nombre: emp.data.nombre });
    }

    if (accion === "salir") {
      const now = new Date().toISOString();
      const a = await admin.from("usuarios_accesos").update({ activo: false, expira_en: now })
        .eq("user_id", userId).eq("empresa_id", empresaId).eq("soporte", true);
      if (a.error) return fallo("No se pudo cerrar el acceso de soporte: " + a.error.message);
      const l = await admin.from("soporte_accesos").update({ salida: now })
        .eq("empresa_id", empresaId).eq("user_id", userId).is("salida", null);
      if (l.error) return fallo("No se pudo cerrar el registro de soporte: " + l.error.message);
      return json({ ok: true });
    }

    return fallo("Acción no válida.");
  } catch (e) {
    return fallo("Error inesperado: " + (e && (e as Error).message ? (e as Error).message : String(e)));
  }
});
