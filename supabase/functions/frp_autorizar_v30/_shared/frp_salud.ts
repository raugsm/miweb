// _shared/frp_salud.ts — salud del proveedor FRP (pre-check SIN cobro). Lo usan frp_autorizar (antes de la llamada
// que cobra) y frp_salud (cron cada 2 min). Regla de Peter 26-oct: "que sí o sí funcione con el proveedor
// seleccionado": acá NO se cambia de proveedor; solo se comprueba que el elegido puede, y si no, se avisa antes de cobrar.
// Sondeos gratis: XFP cekcredit (saldo) + getServers (público; frp "Online"); BD Auth cekcredit (saldo entero).
// MultiProTool no tiene llamada gratis: su salud sale del primer "DAILY LIMIT" del día (agotado N horas, no cobra).
// Best-effort: cualquier error de sondeo => ok:true (nunca se bloquea el servicio por un fallo propio).

const TELEGRAM_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const TELEGRAM_CHAT = Deno.env.get("TELEGRAM_CHAT_ID") ?? "";
const SONDEO_MS = 8000;
const UA = "Mozilla/5.0 (compatible; AriadFRP)";
const BASES: Record<string, string> = { xfp: "https://api.xiaomiflasherpro.com", bd_auth: "https://api.xiaomibdteam.net" };

export type Salud = {
  proveedor: string; precheck: boolean; existe: boolean; ok: boolean; motivo: string | null; saldo: number | null;
  costo: number | null; servidores_online: number | null; agotado_hasta: string | null; agotado: boolean;
  visto_en: string | null; fresco: boolean;
};

// deno-lint-ignore no-explicit-any
type Db = any;

export async function telegram(texto: string) {
  if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT) return false;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT, text: texto, disable_web_page_preview: true }),
    });
    return true;
  } catch (e) { console.error("telegram", String((e as Error)?.message ?? e)); return false; }
}

// v22.6 (28-oct, caso 190: XFP paso el pre-check con saldo = costo exacto): margen en COSTOS por encima del costo de una
// liberacion (negocio.parametro frp_precheck_margen, default 1 => se exige saldo para 2 liberaciones). Best-effort.
export async function leerMargen(db: Db): Promise<number> {
  try {
    const { data } = await db.schema("negocio").from("parametro").select("valor")
      .eq("clave", "frp_precheck_margen").eq("estado", "activo").limit(1).maybeSingle();
    const m = Number((data as { valor?: string } | null)?.valor ?? 1);
    return Number.isFinite(m) && m >= 0 ? m : 1;
  } catch { return 1; }
}

export async function leerSalud(db: Db, proveedor: string | null): Promise<Salud | null> {
  try {
    const { data, error } = await db.schema("frp").rpc("proveedor_salud_leer", { p_proveedor: proveedor });
    if (error) { console.error("proveedor_salud_leer", JSON.stringify(error)); return null; }
    return data as Salud;
  } catch (e) { console.error("proveedor_salud_leer", String((e as Error)?.message ?? e)); return null; }
}

// Guarda la lectura y avisa por Telegram si corresponde (la SQL decide `avisar` con anti-spam por proveedor).
// 11-nov: tambien `avisar_saldo_bajo` (todavia libera, pero quedan menos liberaciones que frp_saldo_bajo_liberaciones).
// La SQL lo marca avisado al devolverlo en true, sea quien sea el que llama: por eso lo manda cualquiera que lo reciba
// (frp_salud y frp_autorizar), igual que `avisar`. Si no, una llamada de frp_autorizar se lo comeria por 60 min.
export async function guardarSalud(db: Db, proveedor: string, ok: boolean, motivo: string | null,
  saldo: number | null, online: number | null, detalle: Record<string, unknown> | null, agotadoHasta: string | null = null) {
  try {
    const { data, error } = await db.schema("frp").rpc("proveedor_salud_set", {
      p_proveedor: proveedor, p_ok: ok, p_motivo: motivo, p_saldo: saldo, p_servidores_online: online,
      p_agotado_hasta: agotadoHasta, p_detalle: detalle });
    if (error) { console.error("proveedor_salud_set", JSON.stringify(error)); return null; }
    const r = data as {
      avisar?: boolean; costo?: number | null; agotado_hasta?: string | null;
      avisar_saldo_bajo?: boolean; liberaciones_restantes?: number | null; liberaciones_minimas?: number | null;
    } | null;
    if (r?.avisar_saldo_bajo) {
      await telegram(`🔔 FRP: ${proveedor} con saldo bajo: quedan ${r.liberaciones_restantes ?? "?"} liberaciones (mínimo ${r.liberaciones_minimas ?? "?"})\n`
        + (saldo != null ? `Saldo: ${saldo}${r.costo != null ? ` (costo ${r.costo})` : ""}\n` : "")
        + `Hora: ${new Date().toISOString().slice(11, 16)} UTC\nTodavía libera. Recargar en el proveedor antes de que se corte.`);
    }
    if (r?.avisar) {
      await telegram(`⚠️ FRP: ${proveedor} NO puede liberar ahora (${motivo ?? "sin_capacidad"})\n`
        + (saldo != null ? `Saldo: ${saldo}${r.costo != null ? ` (costo ${r.costo})` : ""}\n` : "")
        + (online != null ? `Servidores FRP online: ${online}\n` : "")
        + (r.agotado_hasta ? `Agotado hasta: ${String(r.agotado_hasta).slice(0, 16)} UTC\n` : "")
        + `Hora: ${new Date().toISOString().slice(11, 16)} UTC\nLos clientes NO pagan ni se cobra al proveedor hasta que vuelva. Recargar o cambiar el proveedor en el panel.`);
    }
    return r;
  } catch (e) { console.error("proveedor_salud_set", String((e as Error)?.message ?? e)); return null; }
}

async function postForm(url: string, campos: Record<string, string>) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), SONDEO_MS);
  try {
    const params = new URLSearchParams(); for (const [k, v] of Object.entries(campos)) params.set(k, v);
    const r = await fetch(url, { method: "POST", signal: ctrl.signal,
      headers: { "accept": "*/*", "user-agent": UA, "content-type": "application/x-www-form-urlencoded" }, body: params.toString() });
    return { ok: r.ok, status: r.status, texto: await r.text() };
  } catch (e) { return { ok: false, status: 0, texto: String((e as Error)?.name ?? e) }; }
  finally { clearTimeout(t); }
}

async function getTexto(url: string) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), SONDEO_MS);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { "accept": "*/*", "user-agent": UA } });
    return { ok: r.ok, status: r.status, texto: await r.text() };
  } catch (e) { return { ok: false, status: 0, texto: String((e as Error)?.name ?? e) }; }
  finally { clearTimeout(t); }
}

// Cuenta servidores XFP con frp "Online" (cubre "Online|Limit"). -1 si la respuesta no se entiende.
export function contarServidoresOnline(texto: string): number {
  try {
    const arr = JSON.parse(texto);
    if (!Array.isArray(arr)) return -1;
    return arr.filter((s) => String((s as { frp?: string })?.frp ?? "").toLowerCase().includes("online")).length;
  } catch { return -1; }
}

export function parsearSaldo(texto: string): number | null {
  const n = Number(String(texto ?? "").trim());
  return Number.isFinite(n) ? n : null;
}

export type Sondeo = { ok: boolean; motivo: string | null; saldo: number | null; online: number | null; detalle: Record<string, unknown> };

// Sondea SIN cobrar. Solo xfp y bd_auth tienen ruta gratis util; el resto => ok (sin sondeo).
export async function sondear(proveedor: string, credUser: string, credPass: string, costo: number | null, margen = 1): Promise<Sondeo> {
  const c0 = costo ?? (proveedor === "xfp" ? 2 : proveedor === "bd_auth" ? 4 : 0);
  const c = c0 * (1 + Math.max(0, margen));   // v22.6: saldo requerido = costo + margen
  if (proveedor === "xfp") {
    const [cred, srv] = await Promise.all([
      postForm(BASES.xfp + "/cekcredit.php", { username: credUser, password: credPass }),
      getTexto(BASES.xfp + "/getServers.php"),
    ]);
    const saldo = cred.ok ? parsearSaldo(cred.texto) : null;
    const online = srv.ok ? contarServidoresOnline(srv.texto) : -1;
    const detalle = { cekcredit_status: cred.status, cekcredit: cred.texto.slice(0, 80), getservers_status: srv.status, online };
    if (saldo == null && online < 0) return { ok: true, motivo: "sondeo_fallido", saldo: null, online: null, detalle };
    if (saldo != null && saldo < c) return { ok: false, motivo: "sin_saldo", saldo, online: online < 0 ? null : online, detalle };
    if (online === 0) return { ok: false, motivo: "sin_servidores", saldo, online, detalle };
    return { ok: true, motivo: null, saldo, online: online < 0 ? null : online, detalle };
  }
  if (proveedor === "bd_auth") {
    const cred = await postForm(BASES.bd_auth + "/cekcredit.php", { username: credUser, password: credPass });
    const saldo = cred.ok ? parsearSaldo(cred.texto) : null;
    const detalle = { cekcredit_status: cred.status, cekcredit: cred.texto.slice(0, 80) };
    if (saldo == null) return { ok: true, motivo: "sondeo_fallido", saldo: null, online: null, detalle };
    if (saldo < c) return { ok: false, motivo: "sin_saldo", saldo, online: null, detalle };
    return { ok: true, motivo: null, saldo, online: null, detalle };
  }
  return { ok: true, motivo: "sin_sondeo", saldo: null, online: null, detalle: {} };
}

// Salud del proveedor para decidir ANTES de cobrar. Usa la lectura cacheada si está dentro del TTL;
// si no, sondea (xfp/bd_auth) y guarda. MultiProTool: solo memoria (agotado_hasta). Nunca lanza.
export async function saludProveedor(db: Db, proveedor: string, credUser: string, credPass: string, forzar = false): Promise<Salud> {
  const base: Salud = { proveedor, precheck: true, existe: false, ok: true, motivo: null, saldo: null, costo: null,
    servidores_online: null, agotado_hasta: null, agotado: false, visto_en: null, fresco: false };
  const s = await leerSalud(db, proveedor);
  if (!s) return base;
  if (!s.precheck) return { ...s, ok: true, motivo: "precheck_off" };
  if (proveedor === "multiprotool") {
    if (!s.agotado) return { ...s, ok: true, motivo: null };
    // v22.2 (27-oct, regla de Peter: no frenar al cliente a ciegas): con "agotado" se deja pasar UNA muestra cada
    // frp_mp_muestra_min (10) minutos. Si pasa, aprenderDeRespuesta limpia el agotado; si vuelve DAILY LIMIT, sigue
    // agotado hasta la proxima muestra. Costo de equivocarse: un intento fallido sin cobro (DAILY LIMIT no cobra).
    try {
      const { data: pm } = await db.schema("negocio").from("parametro").select("valor")
        .eq("clave", "frp_mp_muestra_min").eq("estado", "activo").limit(1).maybeSingle();
      const min = Math.max(1, Number(pm?.valor ?? 10) || 10);
      const desde = new Date(Date.now() - min * 60_000).toISOString();
      const { count } = await db.schema("frp").from("auth_intento").select("codigo", { count: "exact", head: true })
        .eq("proveedor", "multiprotool").eq("cobro", true).gte("fecha_registro", desde);
      if ((count ?? 0) === 0) { console.log("multiprotool_muestra", desde); return { ...s, ok: true, motivo: "muestra" }; }
    } catch (e) { console.error("muestra", String((e as Error)?.message ?? e)); }
    return { ...s, ok: false, motivo: s.motivo ?? "tope_diario" };
  }
  if (s.fresco && !forzar) return { ...s, ok: s.ok && !s.agotado };
  if (!["xfp", "bd_auth"].includes(proveedor)) return { ...s, ok: true, motivo: "sin_sondeo" };
  const r = await sondear(proveedor, credUser, credPass, s.costo, await leerMargen(db));
  await guardarSalud(db, proveedor, r.ok, r.motivo, r.saldo, r.online, r.detalle);
  return { ...s, ok: r.ok, motivo: r.motivo, saldo: r.saldo, servidores_online: r.online, fresco: true, existe: true };
}

// Después de la llamada que cobra: aprende de la respuesta cruda del proveedor (no altera lo que recibe la app).
export async function aprenderDeRespuesta(db: Db, proveedor: string, texto: string) {
  try {
    const t = (texto ?? "").toLowerCase();
    if (proveedor === "multiprotool") {
      if (t.includes("daily limit")) {
        const m = t.match(/"credit"\s*:\s*"?([0-9.]+)/); const saldo = m ? Number(m[1]) : null;
        await guardarSalud(db, proveedor, false, "tope_diario", saldo, null, { respuesta: texto.slice(0, 160) });
      } else if (t.includes("\"status\":\"success\"") || t.includes("\"status\": \"success\"")) {
        const m = t.match(/"credit"\s*:\s*"?([0-9.]+)/); const saldo = m ? Number(m[1]) : null;
        await guardarSalud(db, proveedor, true, null, saldo, null, null);
      }
      return;
    }
    if (t.includes("not enough") || t.includes("insufficient")) {
      await guardarSalud(db, proveedor, false, "sin_saldo", null, null, { respuesta: texto.slice(0, 160) });
    }
  } catch (e) { console.error("aprenderDeRespuesta", String((e as Error)?.message ?? e)); }
}
