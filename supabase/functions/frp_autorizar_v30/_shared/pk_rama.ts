// _shared/pk_rama.ts - Rama PK (Ari-Web, 23-nov-2026, EN SECO) para frp_autorizar v30.
// PK Unlocker V2 (relay2.php) como proveedor FRP, a traves de la edge frp-proveedor-pk (CKS->QRA->RST).
// Aqui viven SOLO las piezas puras/HTTP de la rama; la caneria de plata (candado/reserva/tope) la corre el handler.
// Separadas del index.ts para poder probarlas sin arrancar el server (serve()).

// Timeout de la llamada a la edge PK: por debajo del limite de la edge (150 s). Un unlock lento cae a Soporte (403),
// nunca doble cobro.
export const PK_MS = 120_000;

const env = (k: string, d = ""): string =>
  (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env?.get(k) ?? d;

// URL de la edge PK. Override opcional PK_EDGE_URL; por defecto, la misma instancia Supabase (ARIAD_URL).
export function pkBaseUrl(): string {
  const o = env("PK_EDGE_URL");
  if (o) return o.replace(/\/+$/, "");
  return `${env("ARIAD_URL")}/functions/v1/frp-proveedor-pk`;
}

// Cabeceras para llamar a la edge PK: auth de servicio + apikey + el secreto interno (guardia x-pk-internal).
export function pkHeaders(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const svc = env("ARIAD_SVC");
  const anonk = env("ARIAD_ANON_KEY");
  if (svc) h["authorization"] = `Bearer ${svc}`;
  if (anonk) h["apikey"] = anonk;
  const sec = env("PK_EDGE_SECRET");
  if (sec) h["x-pk-internal"] = sec;
  return h;
}

// Pre-check SIN gasto: GET /health de la edge (corre CKS). ok:false => cluster caido / sin nodos => no llamar.
export async function saludPk(): Promise<{ ok: boolean; reason: string }> {
  const r = await fetch(`${pkBaseUrl()}/health`, { method: "GET", headers: pkHeaders(), signal: AbortSignal.timeout(30_000) });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: j?.ok === true, reason: typeof j?.reason === "string" ? j.reason : "" };
}

// deno-lint-ignore no-explicit-any
type Params = Record<string, any>;

// Cuerpo que la edge PK espera (serial/modelo/mitoken + pcinfo). SIN credenciales del proveedor (viven en la edge).
export function pkPayload(b: { lote_id?: unknown; params?: Params }, loteId: string, ip: string | null) {
  const pr: Params = b.params ?? {};
  return {
    ordenId: loteId || String(b.lote_id ?? ""),
    servicio: String(pr.servicio ?? "xiaomi_frp"),
    serial: String(pr.serial ?? ""),
    modelo: String(pr.modelo ?? ""),
    mitoken: String(pr.mitoken ?? ""),
    pcinfo: {
      ip: ip ?? "",
      host: String(pr.host ?? ""),
      ciudad: String(pr.ciudad ?? ""),
      pais: String(pr.pais ?? ""),
      os: String(pr.os ?? ""),
    },
  };
}

// Decision PURA y money-safe a partir de (status, body) de la edge PK. NO depende del handler: testeable sola.
// Cobra SOLO en 200 con token. 409/400/401 = SIN cobro (pre-token; la edge es certera). TODO lo demas (403, 5xx,
// corte) = "pudo cobrar" => cobro=true, aceptado=null, va a Soporte, SIN reintento (evita el doble cobro).
export type DecisionPk =
  | { tipo: "ok"; resultado: string; cobro: true; aceptado: true; token: string; expira_en_segundos: number | null; referencia: string | null }
  | { tipo: "sin_capacidad"; resultado: string; cobro: false; aceptado: false; segundos: number | null }
  | { tipo: "autorizado_sin_terminar"; resultado: string; cobro: true; aceptado: null; codigo: string | null };

export function decidirPk(status: number, pj: Record<string, unknown>): DecisionPk {
  const ok = pj?.ok === true;
  const token = typeof pj?.token === "string" ? pj.token : "";
  const error = typeof pj?.error === "string" ? pj.error : "";
  const codigo = typeof pj?.codigo === "string" ? pj.codigo : null;
  const segundos = typeof pj?.segundos === "number" ? pj.segundos : null;
  if (status === 200 && ok && token) {
    return {
      tipo: "ok", resultado: "ok", cobro: true, aceptado: true, token,
      expira_en_segundos: typeof pj?.expira_en_segundos === "number" ? pj.expira_en_segundos : null,
      referencia: typeof pj?.referencia === "string" ? pj.referencia : null,
    };
  }
  if (status === 409) {
    return {
      tipo: "sin_capacidad",
      resultado: error === "rechazo_proveedor" ? "rechazo_proveedor" : "proveedor_sin_capacidad",
      cobro: false, aceptado: false, segundos,
    };
  }
  if (status === 400 || status === 401) {
    return { tipo: "sin_capacidad", resultado: `pk_${status}`, cobro: false, aceptado: false, segundos: null };
  }
  return { tipo: "autorizado_sin_terminar", resultado: "sin_respuesta", cobro: true, aceptado: null, codigo };
}
