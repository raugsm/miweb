// frp-proveedor-pk/index.ts — Edge que envuelve el adaptador PK V2 (relay2.php).
// Ari-Web, 23-nov-2026. EN SECO. NO desplegar sin OK escrito de Peter en el chat de Ari-Web.
// "Implementado != activo": PK_ENABLED=false por defecto; en modo 'pk' NO autoriza hasta que se encienda.
// La llama el backend (frp_autorizar / service_role), nunca el técnico directo (guardia x-pk-internal).
// Rutas: GET .../health -> {ok,reason,detail} (CKS, sin gastar); POST -> autorizar (mock o pk).
import { getProvider, ProviderError, type AutorizacionRequest, type PcInfo } from "./_shared/pk.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const env = (k: string, d = ""): string => (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env?.get(k) ?? d;

// Credenciales de PK desde el store cifrado del panel (sop_config.frp_cred_motor('pk'), service role ARIAD_SVC),
// con fallback a env PK_USER/PK_PASS (lo resuelve PkProvider.fromEnv). Nunca se loguea usuario ni clave.
async function obtenerCredsPk(): Promise<{ usuario?: string; password?: string } | undefined> {
  const url = env("ARIAD_URL");
  const svc = env("ARIAD_SVC");
  if (!url || !svc) return undefined;
  try {
    const db = createClient(url, svc, { auth: { persistSession: false } });
    const { data } = await db.schema("sop_config").rpc("frp_cred_motor", { p_proveedor: "pk" });
    const d = data as { usuario?: string; clave?: string } | null;
    if (d && d.clave) return { usuario: String(d.usuario ?? ""), password: String(d.clave) };
  } catch (e) {
    console.error("pk_cred_store", String((e as Error)?.message ?? e)); // nunca la clave
  }
  return undefined;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** ProviderError -> sobre de error del contrato (06 §4 / contrato-pk-ari-web §1). */
export function mapError(e: unknown): Response {
  if (e instanceof ProviderError) {
    const c = e.code;
    const det = String(e.message).slice(0, 300);
    // No se llegó al token -> sin cobro, reintentable (entra al enfriamiento de 5 min, "pago guardado")
    if (c === "PK_NO_CREDIT" || c === "PK_AUTH_FAILED" || c === "PK_NO_NODES" || c === "PK_NODE_REJECTED" || c === "PK_NO_NODE") {
      return json(409, { ok: false, error: "demasiados_intentos", motivo: "proveedor_sin_capacidad", codigo: c, segundos: 300, detalle: "Tu pago queda guardado." });
    }
    // Pudo cobrar (cortó durante/después del RST) -> va a Soporte, NO se reintenta
    if (c === "PK_TIMEOUT" || c.startsWith("PK_HTTP_") || c === "PK_UNKNOWN_RESPONSE" || c === "PK_BAD_RESPONSE" || c === "PK_UNEXPECTED") {
      return json(403, { ok: false, error: "liberacion_no_permitida", motivo: "autorizado_sin_terminar", codigo: c });
    }
    // Rechazo explícito del gateway / token vacío -> no cobró, sin reintento automático (Soporte decide)
    if (c === "PK_GATEWAY_REJECTED" || c === "PK_EMPTY_TOKEN") {
      return json(409, { ok: false, error: "rechazo_proveedor", codigo: c, reintentable: false, detalle: det });
    }
    // Datos del equipo incompletos / servicio no soportado
    if (c === "DEVICE_BLOB_INVALID") return json(400, { ok: false, error: "params_invalidos", codigo: "DEVICE_BLOB_INVALID" });
    if (c === "PK_SERVICIO_NO_SOPORTADO") return json(400, { ok: false, error: "params_invalidos", codigo: "SERVICIO_INVALIDO" });
    return json(502, { ok: false, error: "fallo_proveedor", codigo: c });
  }
  return json(500, { ok: false, error: "fallo_interno" });
}

export async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const modo = env("PK_MODO", "mock").toLowerCase();        // 'pk' real (relay2.php) | 'mock'
  const habilitado = env("PK_ENABLED", "false") === "true"; // implementado != activo

  // Guardia interna: solo el backend/admin. El técnico nunca llama esta edge directo.
  const secreto = env("PK_EDGE_SECRET", "");
  if (secreto && (req.headers.get("x-pk-internal") ?? "") !== secreto) {
    return json(401, { ok: false, error: "no_autorizado" });
  }

  // Credenciales desde el panel (store cifrado) para modo pk; en mock no hace falta. Fallback a env dentro de fromEnv.
  const credsPk = modo === "pk" ? await obtenerCredsPk() : undefined;

  // HEALTH: CKS sin gastar -> {ok,reason,detail}
  if (req.method === "GET" || url.pathname.endsWith("/health")) {
    try {
      const prov = getProvider(modo === "pk" ? "pk" : "mock", credsPk);
      const s = await prov.saludDetalle();
      return json(200, { provider: prov.codigo, modo, pk_enabled: habilitado, ok: s.ok, reason: s.reason, detail: s.detail });
    } catch (e) {
      return json(200, { provider: "pk", modo, pk_enabled: habilitado, ok: false, reason: "provider_error", detail: String((e as Error)?.message ?? e).slice(0, 200) });
    }
  }

  if (req.method !== "POST") return json(405, { ok: false, error: "metodo_no_permitido" });

  // AUTORIZAR
  if (modo === "pk" && !habilitado) {
    return json(409, { ok: false, error: "proveedor_apagado", codigo: "PK_DISABLED", detalle: "PK está implementado pero apagado (pk_enabled=false)." });
  }
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { ok: false, error: "json_invalido" }); }
  const pcinfoIn = (body?.pcinfo ?? {}) as Record<string, unknown>;
  const pc: PcInfo = {
    ip: String(pcinfoIn.ip ?? ""), host: String(pcinfoIn.host ?? ""),
    ciudad: String(pcinfoIn.ciudad ?? ""), pais: String(pcinfoIn.pais ?? ""), os: String(pcinfoIn.os ?? ""),
  };
  const reqAuth: AutorizacionRequest = {
    ordenId: String(body?.ordenId ?? body?.lote_id ?? ""),
    servicio: String(body?.servicio ?? "xiaomi_frp"),
    serial: String(body?.serial ?? ""), modelo: String(body?.modelo ?? ""),
    mitoken: String(body?.mitoken ?? ""), pcinfo: pc,
  };
  try {
    const prov = getProvider(modo === "pk" ? "pk" : "mock", credsPk);
    const r = await prov.autorizar(reqAuth);
    // token normalizado y opaco; nunca se loguea; la app lo usa una sola vez
    return json(200, { ok: true, modo: prov.codigo, token: r.token, expira_en_segundos: r.expiraEnSegundos, referencia: r.referencia });
  } catch (e) {
    return mapError(e);
  }
}

// Arranca el server solo fuera de las pruebas.
const D = (globalThis as { Deno?: { serve?: (h: (r: Request) => Promise<Response>) => unknown }; __PK_TEST__?: boolean }).Deno;
if (D && typeof D.serve === "function" && !(globalThis as { __PK_TEST__?: boolean }).__PK_TEST__) {
  D.serve(handler);
}
