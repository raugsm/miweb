// ============================================================================
// frp_credenciales — PROPUESTA, NO DEPLOYAR sin OK directo de Peter.
// Edita las credenciales usuario/clave de los 5 proveedores FRP desde el panel
// (Admin y G3). La clave viaja a este edge, se PRUEBA contra el proveedor y se
// guarda en Vault vía sop_config.frp_cred_guardar (service_role). Nunca vuelve
// la clave al panel; nunca se loguea la clave.
//
// Requiere la migración 20261019000002_frp_credenciales_PROPUESTA.sql aplicada.
// Acciones (POST { accion, proveedor?, usuario?, clave? }):
//   listar   -> { ok, items:[...] }                 (enmascarado; capacidad Admin/G3)
//   probar   -> { ok, prueba:{ ok, ms, soportado, auth_fallo } }   (no guarda)
//   guardar  -> prueba server-side (salvo MultiProTool) y si OK persiste en Vault
//   revertir -> vuelve a la credencial anterior (rollback 1 nivel)
// Capacidad: sop_config.frp_cred_puede() (config.gestion OR sop_frp.gestion) = Admin+G3.
// ============================================================================
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { admin, CORS, exigirSesion, resp } from "../_shared/seguridad.ts";

const URL_ = Deno.env.get("ARIAD_URL") ?? "";
const ANON = Deno.env.get("ARIAD_ANON_KEY") ?? "";
const PROBE_TIMEOUT_MS = 10_000;
const UA_FORM = "Mozilla/5.0 (compatible; AriadFRP)";
const PROVEEDORES = ["multiprotool", "bd_auth", "xfp", "rft", "frptoolpro", "pk"];

// Ruta de prueba SIN cobro por proveedor (valida usuario/clave). MultiProTool NO tiene.
const PROBE: Record<string, { base: string; ruta: string; tipo: "form" | "json"; ua: string }> = {
  bd_auth:    { base: "https://api.xiaomibdteam.net",    ruta: "/cekcredit.php",        tipo: "form", ua: UA_FORM },
  xfp:        { base: "https://api.xiaomiflasherpro.com", ruta: "/cekcredit.php",        tipo: "form", ua: UA_FORM },
  frptoolpro: { base: "https://frptoolpro.com",           ruta: "/login/api/login.php",  tipo: "json", ua: "frptoolpro/3.0" },
  rft:        { base: "https://rapidflashtool.com",        ruta: "/Api/V1/login.php",     tipo: "form", ua: UA_FORM },
};

function userClient(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return createClient(URL_, ANON, { global: { headers: { Authorization: `Bearer ${token}` } } });
}

// Prueba de login contra el proveedor. Timeout corto. NUNCA loguea la clave.
async function probarProveedor(proveedor: string, usuario: string, clave: string) {
  const spec = PROBE[proveedor];
  if (!spec) return { ok: false, ms: 0, soportado: false, auth_fallo: false };
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { accept: "*/*", "user-agent": spec.ua };
    let body: string;
    if (spec.tipo === "json") {
      headers["content-type"] = "application/json";
      body = JSON.stringify({ username: usuario, password: clave });
    } else {
      const p = new URLSearchParams();
      p.set("username", usuario);
      p.set("password", clave);
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = p.toString();
    }
    const r = await fetch(spec.base + spec.ruta, { method: "POST", headers, body, signal: ctrl.signal });
    const txt = (await r.text()).slice(0, 400).toLowerCase();
    const malo = /invalid|incorrect|wrong|denied|unauthor|login\s*fail|fail.*login|error/.test(txt)
      && !/success|"ok"|balance|credit|saldo/.test(txt);
    const ok = r.ok && !malo;
    return { ok, ms: Date.now() - t0, soportado: true, auth_fallo: !ok };
  } catch (_e) {
    return { ok: false, ms: Date.now() - t0, soportado: true, auth_fallo: false }; // timeout/red: no es fallo de auth
  } finally {
    clearTimeout(timer);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const s = await exigirSesion(req); // JWT válido + cuenta activa
    const uc = userClient(req);
    const { data: puede } = await uc.schema("sop_config").rpc("frp_cred_puede");
    if (puede !== true) return resp(403, { ok: false, error: "sin_capacidad" });

    const b = await req.json().catch(() => ({}));
    const accion = String(b.accion ?? "").toLowerCase();
    const proveedor = String(b.proveedor ?? "").toLowerCase();

    if (accion === "listar") {
      const { data, error } = await uc.schema("sop_config").rpc("frp_cred_listar");
      if (error) return resp(400, { ok: false, error: error.message });
      // El edge (no el SQL) sabe si la clave está en los env secrets → origen vault|env|ninguna.
      const ENVS: Record<string, [string, string]> = {
        multiprotool: ["FRP_MP_USER", "FRP_MP_PASS"], bd_auth: ["FRP_BD_USER", "FRP_BD_PASS"],
        xfp: ["FRP_XFP_USER", "FRP_XFP_PASS"], frptoolpro: ["FRP_FTP_USER", "FRP_FTP_PASS"],
        rft: ["FRP_RFT_USER", "FRP_RFT_PASS"], pk: ["PK_USER", "PK_PASS"],
      };
      const items = (data ?? []).map((row: Record<string, unknown>) => {
        const n = ENVS[String(row.proveedor)];
        const env = !!n && !!Deno.env.get(n[0]) && !!Deno.env.get(n[1]);
        const origen = row.tiene_vault ? "vault" : (env ? "env" : "ninguna");
        return { ...row, origen, probable: PROBE[String(row.proveedor)] ? true : false };
      });
      return resp(200, { ok: true, items });
    }

    if (!PROVEEDORES.includes(proveedor)) return resp(400, { ok: false, error: "proveedor_invalido" });

    if (accion === "probar") {
      const usuario = String(b.usuario ?? "");
      const clave = String(b.clave ?? "");
      if (!usuario || !clave) return resp(400, { ok: false, error: "faltan_datos" });
      return resp(200, { ok: true, prueba: await probarProveedor(proveedor, usuario, clave) });
    }

    if (accion === "guardar") {
      const usuario = String(b.usuario ?? "");
      const clave = String(b.clave ?? "");
      if (!usuario || !clave) return resp(400, { ok: false, error: "faltan_datos" });
      let probada = false;
      if (PROBE[proveedor]) {
        const r = await probarProveedor(proveedor, usuario, clave);
        if (!r.ok) return resp(200, { ok: false, error: "no_conecta", prueba: r }); // no guarda
        probada = true;
      } // MultiProTool: no se puede probar sin cobrar → se guarda y se valida en el 1er uso real.
      const db = admin();
      const { data, error } = await db.schema("sop_config").rpc("frp_cred_guardar", {
        p_proveedor: proveedor, p_usuario: usuario, p_clave: clave, p_probada: probada, p_actor: s.auth.id,
      });
      if (error) return resp(400, { ok: false, error: error.message });
      return resp(200, { ok: true, guardado: data, probada });
    }

    if (accion === "revertir") {
      const { data, error } = await uc.schema("sop_config").rpc("frp_cred_revertir", { p_proveedor: proveedor });
      if (error) return resp(400, { ok: false, error: error.message });
      return resp(200, { ok: true, revertido: data });
    }

    return resp(400, { ok: false, error: "accion_invalida" });
  } catch (e) {
    const m = (e as Error).message;
    if (m === "rechazo_autorizacion" || m === "sin_sesion" || m === "sesion_invalida") {
      return resp(403, { ok: false, error: "rechazo_autorizacion" });
    }
    console.error("frp_credenciales", m); // jamás la clave
    return resp(500, { ok: false, error: "fallo_interno" });
  }
});
