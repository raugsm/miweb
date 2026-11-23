// frp_autorizar (sesion): autoriza una liberacion FRP contra el proveedor SIN exponer
// las credenciales del proveedor al cliente (salvo frptoolpro, que manda su sobre ya cifrado).
// v30 (23-nov, Ari-Web, EN SECO, sale de la v29 viva): RAMA PK. Acepta proveedor:"pk" (PK Unlocker V2) reusando TODA la
//   caneria de plata (candado por lote, reserva, tope, aceptacion pendiente, enfriamiento) y delegando SOLO la llamada al
//   proveedor en la edge frp-proveedor-pk (CKS->QRA->RST). Gate: sop_config.ajuste.pk_enabled='true'. Aislamiento por
//   correo: el chequeo proveedor_no_seleccionado + frp_proveedor_libre_cuentas (solo el correo de prueba). Cobra SOLO en
//   RST con token; money-safe: cualquier respuesta que no sea 409/400/401 va a Soporte (autorizado_sin_terminar) sin
//   reintento. costo = frp.proveedor.costo_usdt('pk') (hoy 0). Los otros 5 proveedores: CERO cambios. Se despliega apagado
//   con Â«ok desplegar pk apagadoÂ» de Peter en el chat de Ari-Web.
// v24 (10-nov, Ari-Web, EN SECO, sale de la v23 viva): frp.lote_terminal(lote, equipo_id) cuando la app manda equipo_id
// (app 1.1.47, el rediseño). Se publica en el slug frp_autorizar solo con OK de Peter, despues de «ok pedido guardado» en la base.
// ./_shared es COPIA de la _shared VIVA DE frp_autorizar (bajada sola el 12-nov: trae el margen v22.6 del pre-check y la
// muestra de MultiProTool, y su propia seguridad.ts de 82 lineas). OJO: la del 10-nov era la de frp_salud (se piso al bajar
// las dos en la misma carpeta). No usar ../_shared ni la de otra edge.
// v25 (11-nov, Ari-Web, EN SECO): IGUAL a la v24 salvo ./_shared/frp_salud.ts (guardarSalud), que avisa tambien el
// SALDO BAJO: la SQL lo marca avisado a quien lo reciba y, si esta edge lo ignorara, se perderia 60 min. Misma
// _shared que frp_salud v5. Sale DESPUES de la v24 (tanda 4) y ANTES de «ok aviso saldo bajo».
// v25 tambien (12-nov): XFP «Service not available» se anota cobro=false y aceptado=false (no cobra; ver xfpNoDisponible),
// y en general toda llamada que el proveedor RECHAZO (aceptado=false) va con cobro=false: no entrego llave ni cobro.
// Asi esos «cobros» de mas (27 por semana) dejan de inflar cobros_hora, el panel y frp.lote_gasto_proveedor
// (AT-261111-179 quedaba con devolver_solo=false por 2 «Service not available»). El candado (lote_aceptacion) no cambia.
// v26 (13-nov, Ari-Web, EN SECO, sale de la v25 viva = version 33): si el proveedor RECHAZO por capacidad (DAILY LIMIT de
// MultiProTool, sin saldo, XFP «Service not available»), la app recibe el MISMO 409 del pre-check (demasiados_intentos /
// proveedor_sin_capacidad) en vez del 200 con el cuerpo crudo: no cobro, el pago queda guardado y se reintenta. Caso
// AT-261113-158 (la 1.1.45 mostro «No se pudo terminar»). El resto de los rechazos (MDM, «couldn't be unlocked») sigue igual.
// v27 (13-nov, Ari-Web, EN SECO, sale de la v26; revision de seguridad de la 1.1.47):
//  - lote_id OBLIGATORIO en las rutas que cobran: sin el se saltaba todo el candado (pago, dueño, cupo). 403 falta_pedido.
//    Desde el 27-oct 01:48Z ninguna llamada llego sin lote_id.
//  - si la llamada al proveedor se corta (red o PROVEEDOR_MS) no se sabe si acepto: se anota sin_respuesta (cobro=true,
//    aceptado=null) y la app recibe el 403 autorizado_sin_terminar (va a Soporte, no reintenta). Antes: 500 y sin fila.
//    Para que un reintento posterior tambien frene, la base tiene que contar sin_respuesta como pendiente (Ari-Master).
//  - (14-nov) 5xx del proveedor en una ruta que cobra: 521/522/523 (Cloudflare no llego) -> 409 sin cobro; el resto -> como
//    el corte (sin_respuesta + 403). Antes: 200 con la pagina de error como body (AT-261114-030). 4xx sigue igual.
// v29 (16-nov, Ari-Web, EN SECO, sale de la v28 viva = version 35; Retomar FRP, Peter «Sí, que lo termine» #2147):
//  - El 409 del ENFRIAMIENTO trae `enfriamiento: true`. Es el freno de 5 min (sin llamar al proveedor), no un rechazo nuevo:
//    la 1.1.47 lo contaba como 2.º fallo del proveedor y pasaba a «Soporte revisa» (AT-261116-021). Una falla nueva queda igual.
//  - REINTENTO CON MULTIPROTOOL: si XFP acepto el pedido y despues dio gagal, o sigue en waiting a los 10 min sin llave,
//    UN pedido de MultiProTool de la app pasa aunque XFP sea el seleccionado y aunque el candado frene, con la reserva del
//    intento de XFP. El 403 autorizado_sin_terminar dice si lo hay: reintento_en_segundos (0 = ya) + reintento_proveedor.
//    Es lo que hoy Soporte hace a mano (62 de 71 pedidos frenados en 14 dias). La app no reintenta sola: es un boton.
//  - El checkStatus de XFP anota equipo_clave (para saber si ESE trabajo entrego la llave).
//  - PERMISO DE SOPORTE (Ari-Diseño, 16-nov, AT-261116-110): «Permitir otro intento» levantaba el candado, pero con el unico
//    caso ya «autorizado» la reserva daba 409 sin_cupo. Ahora, ante ese sin_cupo, si hay permiso sin usar posterior al
//    intento que dejo el candado y el pedido es del MISMO celular (equipo_id), sigue con esa reserva. Se usa UNA vez por
//    permiso: se marca antes de llamar; el segundo toque recibe 409 reintento_en_curso. Sin decision de costo nueva: decide
//    Soporte caso por caso (cada uso es una llave nueva del proveedor).
// Se publica solo con OK de Peter en el chat de Ari-Web.
//
// v28 (14-nov, Ari-Web, EN SECO, sale de la v27 viva = version 34; pedido de Peter via Ari-Diseño): ENFRIAMIENTO de 5 min.
//  - Si el pedido fallo hace menos de 5 min con ESTE proveedor por falta de capacidad (pre-check, rechazo por capacidad o
//    Cloudflare 521-523; en los tres no hubo cobro), no se vuelve a llamar: el mismo 409 con los segundos que faltan.
//    Con OTRO proveedor pasa (la 1.1.47 reintenta al cambiar frp_provider). Se anota resultado='enfriamiento', sin cobro.
//  - El 409 proveedor_sin_capacidad trae `segundos` (300 al fallar, lo que falta durante el enfriamiento): la app pone el contador.
// Se publica solo con OK de Peter en el chat de Ari-Web.
//
// POST { proveedor:"multiprotool", configblob }                        (una sola llamada)
// POST { proveedor:"bd_auth"|"xfp"|"rft"|"frptoolpro", ruta, params }  (relay por ruta)
//   -> 200 { ok:true, provider_status, body }   (body = respuesta CRUDA del proveedor; desde la v24 sin `salud`)
//   -> 400 { ok:false, error:"proveedor_no_soportado"|"configblob_invalido"|"ruta_no_permitida" }
//   -> 403 { ok:false, error:"rechazo_autorizacion" }
//   -> 403 { ok:false, error:"liberacion_no_permitida", motivo:"proveedor_no_seleccionado"|"autorizado_sin_terminar",
//            reintento_en_segundos?, reintento_proveedor? (v29, solo autorizado_sin_terminar con reintento) }
//   -> 409 { ok:false, error:"demasiados_intentos", motivo:"reintento_en_curso", minutos:2, segundos:120 } (v29, segundo toque
//            del reintento o del permiso de Soporte)
//   -> 409 { ok:false, error:"sin_cupo" }   (v29: salvo permiso de Soporte del mismo celular, que sigue con la reserva)
//   -> 409 { ok:false, error:"demasiados_intentos", minutos?, segundos? (v28, solo proveedor_sin_capacidad), enfriamiento? (v29, true solo en el enfriamiento), detalle, motivo:"proveedor_sin_capacidad"|"equipo_reintentado"|"equipo_tope_diario"|"equipo_no_soportado", causa?, por, ... }
//   -> 429 { ok:false, error:"demasiados_intentos", minutos }
//   -> 500 { ok:false, error:"faltan_secretos"|"fallo_interno" }
//
// v22.8 (2026-11-06, Ari-Web, OK Peter): CORTE POR TOKEN ILEGIBLE. Antes de llamar al proveedor, si el token del
// configblob es "failed_to_get_hardware" (o "(error) failed_to_get_hardware"), devuelve 409 reintentable
// motivo=retry_lectura_hardware sin pre-check, reserva ni llamada al proveedor. Si el proveedor contesta
// "Failed to parse cpuid or product from token", devuelve 409 reintentable motivo=retry_lectura_cpuid y no deja
// que la app rote servidores; el SQL ya lo clasifica retryable (no terminal).
// v22.5 (2026-10-27, Ari-Web, OK Peter "ok a los dos" 23:20Z, G4): equipo_id (sha256 del CPUID del telefono, lo manda la app 1.1.22+)
// se guarda en cada auth_intento; chequeo terminal por EQUIPO (frp.equipo_terminal) antes del de LOTE; el 409 equipo_no_soportado
// lleva `causa` (mdm|no_compatible) y YA NO lleva respuesta ni proveedor (privacidad: el cliente no ve al proveedor).
// v22.4 (2026-10-27, Ari-Web, OK Peter "ok a los dos"): respuesta TERMINAL del proveedor (frp.lote_terminal) corta el lote: 409 demasiados_intentos / motivo equipo_no_soportado, sin cobrar ni llamar.
// v22.3 (2026-10-27, Ari-Web, OK Peter "Ok"): pedido + respuesta COMPLETOS sin enmascarar (solo usuario/contrasena del proveedor -> [CUENTA]); columna frp.auth_intento.pedido.
// v22.2 (2026-10-27, Ari-Web, OK Peter "dale hazlo"): el freno del pre-check se anota CON lote_id; MultiProTool "agotado" deja pasar UNA muestra cada frp_mp_muestra_min (10) minutos.
// v22.1 (2026-10-27, Ari-Web, OK Peter): la respuesta se guarda COMPLETA (pedido de Peter, via Ari-Master); solo tope anti-abuso 20k.
// v22 (2026-10-27, Ari-Web, OK Peter "Ok aplicalo ya"): frp.auth_intento.ruta + respuesta por CADA llamada al proveedor
// (cobre o no, aceptada o no). Los frenos previos a la llamada (409/403 nuestros) quedan con respuesta null.
// Nada cambia en lo que recibe la app.
//
// v21.1 (2026-10-27, Ari-Web, OK Peter): detalle del 409 del pre-check = "Tu pago queda guardado." (Ari-Diseño) y
// auth_intento.costo/saldo_antes por intento para "creditos consumidos" en FRP-LOGS del panel (Ari-Master).
//
// v21 (2026-10-27, Ari-Web, OK Peter "Ok a los dos"): PRE-CHECK SIN COBRO del proveedor SELECCIONADO antes de
// la llamada que cobra (regla de Peter: "que si o si funcione con el proveedor seleccionado"; sin cambio de proveedor).
// _shared/frp_salud.ts: XFP cekcredit+getServers, BD cekcredit, MultiProTool por memoria del primer DAILY LIMIT (agotado
// N horas, no cobra). Cache en frp.proveedor_salud (TTL frp_salud_ttl_seg). Si no puede: NO se cobra ni se llama,
// Telegram (anti-spam en SQL) y 409 { error:"demasiados_intentos", minutos:5, detalle, motivo:"proveedor_sin_capacidad",
// por:<sin_saldo|sin_servidores|tope_diario> } (desde la v24 sin `por` ni `proveedor`: el cliente nunca ve saldo ni
// proveedor, Peter 10-nov). Interruptor: negocio.parametro frp_precheck ('off' => no se pre-chequea).
// Tras la llamada que cobra, aprende de la respuesta (DAILY LIMIT / not enough).
// Ademas: valida que el proveedor sea el seleccionado (403 proveedor_no_seleccionado; excepcion por lista de correos),
// corta el reintento si el proveedor ya acepto sin terminar (403 autorizado_sin_terminar, via frp.lote_aceptacion;
// Peter 27-oct confirmo mantener este candado: "si ya cobro, ahi se corta"), anota lote_id/aceptado/equipo_clave en
// frp.auth_intento, tope horario por lotes (frp.cobros_hora) y devolvia `salud:{saldo,costo,servidores_online}` en
// cekcredit y en cada llamada que cobra (la v24 ya no la devuelve: la app no la usa y el cliente no ve saldo).
//
// v20 (2026-10-26, Ari-Web, OK Peter, desplegada 23:56Z): el 409 de la guarda sale con error:"demasiados_intentos" (codigo que las apps
// 1.1.19 y 1.1.20 YA conocen) en vez de error:"equipo_reintentado"/"equipo_tope_diario". El motivo real viaja en `motivo`.
// La guarda por equipo se apaga con negocio.parametro frp_guarda_equipo='off' (26-oct: apagada por decision de Peter).
//
// v19 (2026-10-26): GUARDA POR EQUIPO (frp.equipo_autorizar_permitido). Orden: guarda -> liberacion_reservar -> registrar -> proveedor.
//
// Cada ruta declara: tipo del cuerpo (form|json), si lleva credenciales inyectadas, y si COBRA.
// Las credenciales NUNCA se aceptan del cliente: se fuerzan las del servidor.
// Nada posterior a llamar al proveedor puede devolver 5xx (el cliente reintentaria por el camino
// directo y cobraria DOS VECES). El freno de mano cuenta solo las llamadas que cobran.
//
// ALERTA DE SALDO: si la respuesta del proveedor huele a "sin credito", se avisa por Telegram
// (secretos TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID). Best-effort: JAMAS altera la respuesta.
//
// Secretos: FRP_MP_USER/PASS, FRP_BD_USER/PASS, FRP_XFP_USER/PASS, FRP_FTP_USER/PASS, FRP_RFT_USER/PASS
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { admin, CORS, exigirSesion, resp, ipDe } from "./_shared/seguridad.ts";
import { saludProveedor, aprenderDeRespuesta, guardarSalud, leerSalud, parsearSaldo } from "./_shared/frp_salud.ts";
import { PK_MS, pkBaseUrl, pkHeaders, saludPk, pkPayload, decidirPk } from "./_shared/pk_rama.ts";
const CAP_COBROS_HORA = 30;
const PROVEEDOR_MS = 90_000; // v27: antes que el limite de la edge (150 s) y que los 100 s por defecto de HttpClient en la app
const UA_FORM = "Mozilla/5.0 (compatible; AriadFRP)";
// --- Alerta de falta de saldo por Telegram (best-effort) ---
const TELEGRAM_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const TELEGRAM_CHAT = Deno.env.get("TELEGRAM_CHAT_ID") ?? "";
const AVISO_SALDO_MS = 20 * 60 * 1000;
const ultimoAviso = new Map();
function pareceFaltaDeSaldo(texto) {
  const t = texto.toLowerCase();
  const frases = [
    "insufficient", "insuficiente", "no credit", "not enough", "not sufficient", "sin saldo", "sin credito",
    "sin crédito", "out of credit", "low balance", "saldo bajo", "saldo insuficiente", "credito insuficiente",
    "crédito insuficiente"
  ];
  return frases.some((f)=>t.includes(f));
}
async function avisarFaltaDeSaldo(proveedor, cuenta, tecnico, detalle) {
  if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT) return;
  const ahora = Date.now();
  if (ahora - (ultimoAviso.get(proveedor) ?? 0) < AVISO_SALDO_MS) return; // anti-spam
  ultimoAviso.set(proveedor, ahora);
  const cru = detalle.slice(0, 180).replace(/\s+/g, " ").trim();
  const texto = `⚠️ SIN SALDO - proveedor ${proveedor}\n` + `Cuenta: ${cuenta}\n` + `Tecnico: ${tecnico}\n` + `Hora: ${new Date().toISOString().slice(11, 16)} UTC\n` + `Revisar o cambiar de proveedor.` + (cru ? `\n\nDetalle: ${cru}` : "");
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT, text: texto, disable_web_page_preview: true })
    });
  } catch (e) {
    console.error("avisarFaltaDeSaldo", String(e?.message ?? e));
  }
}
function envSeguro(nombre) {
  return Deno.env.get(nombre) ?? "";
}
// base = URL completa (multiprotool) o prefijo del host.
const PROVEEDORES = {
  multiprotool: { base: "https://multiprotool.com/api/v3/process", user: envSeguro("FRP_MP_USER"), pass: envSeguro("FRP_MP_PASS"), ua: "BulkFRP/2.0" },
  bd_auth: { base: "https://api.xiaomibdteam.net", user: envSeguro("FRP_BD_USER"), pass: envSeguro("FRP_BD_PASS"), ua: UA_FORM },
  xfp: { base: "https://api.xiaomiflasherpro.com", user: envSeguro("FRP_XFP_USER"), pass: envSeguro("FRP_XFP_PASS"), ua: UA_FORM },
  frptoolpro: { base: "https://frptoolpro.com", user: envSeguro("FRP_FTP_USER"), pass: envSeguro("FRP_FTP_PASS"), ua: "frptoolpro/3.0" },
  rft: { base: "https://rapidflashtool.com", user: envSeguro("FRP_RFT_USER"), pass: envSeguro("FRP_RFT_PASS"), ua: UA_FORM }
};
const RELAY = {
  bd_auth: {
    "/cekcredit.php": { tipo: "form", creds: true, cobra: false },
    "/requestAuth.php": { tipo: "form", creds: true, cobra: true },
    "/checkStatus.php": { tipo: "form", creds: true, cobra: false }
  },
  xfp: {
    "/cekcredit.php": { tipo: "form", creds: true, cobra: false },
    "/requestAuth.php": { tipo: "form", creds: true, cobra: true },
    "/checkStatus.php": { tipo: "form", creds: true, cobra: false },
    "/postJob.php": { tipo: "form", creds: true, cobra: false }
  },
  frptoolpro: {
    // apifrp.php NO lleva credenciales: su body ya es un sobre cifrado por el exe del proveedor.
    "/login/api/login.php": { tipo: "json", creds: true, cobra: false },
    "/login/api/price.php": { tipo: "json", creds: true, cobra: false },
    "/login/api/apifrp.php": { tipo: "json", creds: false, cobra: true }
  },
  rft: {
    // RFT usa la MISMA ruta (index.php) con distinto `action` en la query.
    "/Api/V1/login.php": { tipo: "form", creds: true, cobra: false },
    "/Api/V1/index.php?action=service": { tipo: "json", creds: true, cobra: true },
    "/Api/V1/index.php?action=status": { tipo: "json", creds: true, cobra: false },
    "/Api/V1/index.php?action=cancel": { tipo: "json", creds: true, cobra: false }
  }
};
// Clave del TELÉFONO para la guarda (26-oct): el configblob que manda la app lleva adentro el `token` del equipo
// (getmitoken): rft/multiprotool/frptoolpro = base64(JSON{...token...}), xfp = base64(token). Se deriva sha256(token).
// OJO (27-oct): ese token lleva un nonce por intento, asi que equipo_clave CAMBIA en cada intento; la clave ESTABLE del
// telefono es equipo_id (sha256 del CPUID, v22.5). (v22.3: el pedido completo si queda en auth_intento.pedido, decision de Peter.)
// deno-lint-ignore no-explicit-any
async function claveEquipo(proveedor, b) {
  try {
    let token;
    if (proveedor === "pk") {
      // v30 PK: la clave estable del telefono = sha256 del MiToken (unico por equipo); no hay configblob.
      token = String((b.params ?? {}).mitoken ?? "").trim();
    } else {
      const blob = proveedor === "multiprotool" ? String(b.configblob ?? "") : String((b.params ?? {}).configblob ?? "");
      if (!blob) return null;
      const txt = atob(blob);
      token = txt;
      try { const j = JSON.parse(txt); token = String(j.token ?? ""); } catch { /* xfp: el blob ES el token */ }
      token = token.trim();
    }
    if (!token || token.length < 16) return null;
    const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    return Array.from(new Uint8Array(h)).map((x) => x.toString(16).padStart(2, "0")).join("");
  } catch { return null; }
}
// v22.8: el token viaja dentro del configblob (multiprotool: b.configblob; relay: b.params.configblob).
// No se registra ni se devuelve el token crudo: solo se decide si es el error de lectura del equipo.
function tokenDelPedido(proveedor, b) {
  try {
    const blob = proveedor === "multiprotool" ? String(b.configblob ?? "") : String((b.params ?? {}).configblob ?? "");
    if (!blob) return "";
    const txt = atob(blob);
    try { return String(JSON.parse(txt).token ?? ""); } catch { return txt; }
  } catch { return ""; }
}
function tokenHardwareIlegible(token) {
  const original = String(token ?? "").trim();
  if (!original) return false;
  const t = original.toLowerCase().replace(/^\(error\)\s*/i, "").trim();
  if (t === "failed_to_get_hardware") return true;
  // Por si llegó codificado dos veces (algunas apps viejas): se decodifica SIN bajar a minúsculas (base64 distingue).
  if (/^[a-z0-9+/]{16,}={0,2}$/i.test(original)) {
    try { return atob(original).trim().toLowerCase() === "failed_to_get_hardware"; } catch { return false; }
  }
  return false;
}
// v21: ¿el proveedor ACEPTÓ (y cobró) en esta respuesta? true/false/null (no se sabe). Sirve para liberar el cupo
// solo cuando nadie aceptó (sop_frp, Ari-Master): si aceptó y fallo despues, reintentar seria doble cobro.
// v25 (12-nov): XFP contesta «Service not available -> » cuando no atiende. NO cobra: Ari-Master cruzo saldo_antes de
// 24 llamadas en 13 lotes (8 dias) y el saldo era el mismo antes de cada una. Se anota cobro=false y aceptado=false.
// Solo XFP: en BD Auth no esta medido.
function xfpNoDisponible(texto: unknown) {
  return /service not available/i.test(String(texto ?? ""));
}
function detectarAceptacion(proveedor, ruta, texto) {
  const t = String(texto ?? "");
  const l = t.toLowerCase();
  if (proveedor === "multiprotool") {
    if (/"status"\s*:\s*"success"/i.test(t) && /[0-9a-f]{64,}/i.test(t)) return true;
    if (l.includes("\"status\":\"failed\"") || l.includes("daily limit") || l.includes("failed")) return false;
    return null;
  }
  if (proveedor === "bd_auth" || proveedor === "xfp") {
    if (!String(ruta ?? "").includes("requestAuth")) return null;
    if (proveedor === "xfp" && xfpNoDisponible(t)) return false; // v25: no acepto ni cobro (ver xfpNoDisponible)
    if (l.includes("sukses")) return true;
    if (proveedor === "xfp" && t.length > 200 && !l.includes("error") && !l.includes("failed")) return true; // clave firmada directa
    if (l.includes("not enough") || l.includes("failed") || l.includes("limit") || l.includes("error")) return false;
    return null;
  }
  return null;
}
// v26: rechazo por capacidad del proveedor (no del celular): reintentar el mismo pedido mas tarde o con otro proveedor sirve.
function sinCapacidad(texto: unknown) {
  const t = String(texto ?? "");
  return /daily limit/i.test(t) || xfpNoDisponible(t) || pareceFaltaDeSaldo(t);
}
// v28: enfriamiento tras un fallo por capacidad (sin cobro) del mismo pedido con el mismo proveedor.
const ENFRIAMIENTO_SEG = 300;
function sinCapacidad409(segundos = ENFRIAMIENTO_SEG) {
  return { ok: false, error: "demasiados_intentos", minutos: Math.ceil(segundos / 60), segundos, detalle: "Tu pago queda guardado.",
    motivo: "proveedor_sin_capacidad" };
}
// Segundos que faltan (0 = puede llamar). Si la lectura falla no se frena: el enfriamiento nunca puede cortar el servicio.
async function enfriamientoRestante(db, lote, proveedor) {
  try {
    const desde = new Date(Date.now() - ENFRIAMIENTO_SEG * 1000).toISOString();
    const { data, error } = await db.schema("frp").from("auth_intento").select("resultado,aceptado,respuesta,fecha_registro")
      .eq("lote_id", lote).eq("proveedor", proveedor).gte("fecha_registro", desde)
      .in("resultado", ["proveedor_sin_capacidad", "http_521", "http_522", "http_523", "ok"])
      .order("fecha_registro", { ascending: false }).limit(10);
    if (error) throw error;
    const f = (data ?? []).find((x) => x.resultado !== "ok" || (x.aceptado === false && sinCapacidad(x.respuesta)));
    if (!f) return 0;
    return Math.max(1, ENFRIAMIENTO_SEG - Math.floor((Date.now() - Date.parse(f.fecha_registro)) / 1000));
  } catch (e) {
    console.error("enfriamiento", String(e?.message ?? e));
    return 0;
  }
}
// v29: REINTENTO CON MULTIPROTOOL tras un cuelgue de XFP (Peter: «Sí, que lo termine», #2147 vía Ari-Diseño, 16-nov).
// Es lo que hoy Soporte hace a mano. XFP a veces cobra aunque diga gagal: Peter lo aceptó (ese costo ya se paga hoy).
const REINTENTO_ESPERA_SEG = 600;   // XFP sigue en waiting a los 10 min de aceptar
const REINTENTO_EN_CURSO_SEG = 120; // un reintento recien lanzado (PROVEEDOR_MS = 90 s) frena al segundo toque
// ¿Este pedido tiene el reintento? null = no (va a Soporte); { segundos } = cuanto falta (0 = ya). Si algo falla: null.
// Condiciones: el pedido es de este taller y sigue reservado sin llave; la ultima aceptacion es un requestAuth de XFP;
// XFP no entrego la llave de ESE trabajo (checkStatus con el mismo configblob = misma equipo_clave, que la v29 anota);
// y no hubo ya una llamada a MultiProTool que cobro o no se sabe. Con gagal, ya; si sigue en waiting, a los 10 min.
// equipoId (sha256 del CPUID): el intento de XFP tiene que tenerlo (si no, no hay reintento) y el reintento tiene que ser
// del MISMO celular (un pago, un celular). undefined = no se compara (solo para avisar cuanto falta; la llamada que
// cobra siempre compara).
async function reintentoMpt(db, lote, tallerUid, equipoId?: string | null) {
  try {
    if (!lote || !tallerUid) return null;
    const { data: l } = await db.schema("sop_frp").from("lote").select("id")
      .eq("id", lote).eq("taller_uid", tallerUid).eq("estado", "activo").maybeSingle();
    if (!l) return null;
    const { data: c } = await db.schema("sop_frp").from("caso").select("id").eq("lote_id", lote).eq("estado", "activo")
      .eq("situacion", "en_proceso").eq("conexion_estado", "autorizado").eq("pago_situacion", "confirmado")
      .is("key_entregada_en", null).limit(1).maybeSingle();
    if (!c) return null;
    const { data: acs, error } = await db.schema("frp").from("auth_intento").select("proveedor,ruta,equipo_clave,equipo_id,fecha_registro")
      .eq("lote_id", lote).eq("aceptado", true).order("fecha_registro", { ascending: false }).limit(1);
    if (error) throw error;
    const a = acs?.[0];
    if (!a || a.proveedor !== "xfp" || !String(a.ruta ?? "").includes("requestAuth") || !a.equipo_clave || !a.equipo_id) return null;
    if (equipoId !== undefined && a.equipo_id !== equipoId) return null;
    const desdeAcept = a.fecha_registro;
    const { data: mpt, error: merr } = await db.schema("frp").from("auth_intento").select("resultado,cobro,fecha_registro")
      .eq("lote_id", lote).eq("proveedor", "multiprotool").gte("fecha_registro", desdeAcept).limit(50);
    if (merr) throw merr;
    if ((mpt ?? []).some((x) => x.cobro === true)) return null;
    const marca = (mpt ?? []).filter((x) => x.resultado === "reintento_mpt")
      .map((x) => Math.floor((Date.now() - Date.parse(x.fecha_registro)) / 1000)).filter((s) => s < REINTENTO_EN_CURSO_SEG);
    const { data: cs, error: cerr } = await db.schema("frp").from("auth_intento").select("respuesta")
      .eq("proveedor", "xfp").eq("ruta", "checkStatus").eq("equipo_clave", a.equipo_clave).gte("fecha_registro", desdeAcept).limit(500);
    if (cerr) throw cerr;
    // Sin consultas anotadas de ese trabajo no se puede saber si XFP entrego la llave: no hay reintento. Tampoco con 500
    // o mas: la lectura se corta en 500 y la llave podria estar en las que no se leyeron.
    if (!cs?.length || cs.length >= 500 || cs.some((x) => /^\s*[0-9a-f]{40,}/i.test(String(x.respuesta ?? "")))) return null;
    const enCurso = marca.length ? Math.max(1, REINTENTO_EN_CURSO_SEG - Math.min(...marca)) : 0;
    const espera = cs.some((x) => /^\s*gagal/i.test(String(x.respuesta ?? ""))) ? 0
      : Math.max(0, REINTENTO_ESPERA_SEG - Math.floor((Date.now() - Date.parse(desdeAcept)) / 1000));
    // Tambien el enfriamiento de MultiProTool en este pedido (p. ej. tras un DAILY LIMIT): el contador muestra el real.
    const enf = await enfriamientoRestante(db, lote, "multiprotool");
    return { segundos: Math.max(enCurso, espera, enf) };
  } catch (e) {
    console.error("reintento_mpt", String(e?.message ?? e));
    return null;
  }
}
// Marca el reintento ANTES de llamar: si dos toques llegan juntos, solo sigue la primera marca. false = no llamar.
async function tomarReintento(db, usuario, lote) {
  try {
    const { data: m, error } = await db.schema("frp").from("auth_intento")
      .insert({ usuario_ref: usuario, proveedor: "multiprotool", resultado: "reintento_mpt", cobro: false, lote_id: lote })
      .select("codigo").single();
    if (error || !m) throw error ?? new Error("sin_marca");
    const desde = new Date(Date.now() - REINTENTO_EN_CURSO_SEG * 1000).toISOString();
    const { data: ms, error: merr } = await db.schema("frp").from("auth_intento").select("codigo")
      .eq("lote_id", lote).eq("resultado", "reintento_mpt").gte("fecha_registro", desde)
      .order("fecha_registro", { ascending: true }).order("codigo", { ascending: true }).limit(1);
    if (merr) throw merr;
    return ms?.[0]?.codigo === m.codigo;
  } catch (e) {
    console.error("tomar_reintento", String(e?.message ?? e));
    return false;
  }
}
const reintentoCampos = (re) => re ? { reintento_en_segundos: re.segundos, reintento_proveedor: "multiprotool" } : {};
// v29: PERMISO DE SOPORTE («Permitir otro intento» = frp.reintento_autorizado sin usar). Levanta el candado, pero si el unico
// caso del pedido ya quedo «autorizado» (sin llave), liberacion_reservar da sin_cupo y la app no puede retomar
// (AT-261116-110, 16-nov). ¿Este pedido tiene ese permiso? true / null. Condiciones: el pedido es de este taller, no queda
// caso libre y hay uno «autorizado» sin llave con pago confirmado; el permiso es posterior al intento que dejo el candado
// (aceptado o sin respuesta), ese intento tiene equipo_id y el nuevo es del MISMO celular (undefined = no se compara, solo
// para avisar). Si algo falla: null.
async function permisoSoporte(db, lote, tallerUid, equipoId?: string | null) {
  try {
    if (!lote || !tallerUid) return null;
    const { data: l } = await db.schema("sop_frp").from("lote").select("id")
      .eq("id", lote).eq("taller_uid", tallerUid).eq("estado", "activo").maybeSingle();
    if (!l) return null;
    const { data: casos, error: cerr } = await db.schema("sop_frp").from("caso")
      .select("estado,situacion,conexion_estado,pago_situacion,key_entregada_en").eq("lote_id", lote);
    if (cerr) throw cerr;
    const activos = (casos ?? []).filter((c) => c.estado === "activo");
    if (activos.some((c) => !["exitoso", "fallido", "cancelado"].includes(c.situacion)
      && !["autorizado", "servido"].includes(c.conexion_estado ?? ""))) return null; // hay caso libre: la reserva normal sirve
    if (!activos.some((c) => c.situacion === "en_proceso" && c.conexion_estado === "autorizado"
      && c.pago_situacion === "confirmado" && c.key_entregada_en == null)) return null;
    const { data: ra, error: rerr } = await db.schema("frp").from("reintento_autorizado").select("fecha")
      .eq("lote_id", lote).is("usado_en", null).maybeSingle();
    if (rerr) throw rerr;
    if (!ra) return null;
    const { data: ints, error: ierr } = await db.schema("frp").from("auth_intento").select("aceptado,resultado,equipo_id,fecha_registro")
      .eq("lote_id", lote).eq("cobro", true).order("fecha_registro", { ascending: false }).limit(50);
    if (ierr) throw ierr;
    const a = (ints ?? []).find((x) => x.aceptado === true || x.resultado === "sin_respuesta");
    if (!a || !a.equipo_id || !(Date.parse(ra.fecha) > Date.parse(a.fecha_registro))) return null;
    if (equipoId !== undefined && a.equipo_id !== equipoId) return null;
    return true;
  } catch (e) {
    console.error("permiso_soporte", String(e?.message ?? e));
    return null;
  }
}
// Usa el permiso de Soporte ANTES de llamar (una sola vez aunque lleguen dos toques juntos). false = no llamar.
async function tomarPermiso(db, lote) {
  try {
    const { data, error } = await db.schema("frp").from("reintento_autorizado").update({ usado_en: new Date().toISOString() })
      .eq("lote_id", lote).is("usado_en", null).select("lote_id");
    if (error) throw error;
    return (data ?? []).length === 1;
  } catch (e) {
    console.error("tomar_permiso", String(e?.message ?? e));
    return false;
  }
}
// v22.3 (Peter 27-oct, textual: "necesito ver todo el log completo ... sin importar si hay token o claves, por al final
// solo lo vemos nosotros en la empresa"): el pedido y la respuesta del proveedor se guardan COMPLETOS, sin enmascarar
// tokens, claves firmadas ni hex. Lo UNICO que se tapa es la cuenta del proveedor (usuario y contrasena, tambien en su
// forma URL-encoded): no sirve para diagnosticar y, si se filtra, nos vacian la cuenta. Tope anti-abuso 20.000.
function ocultarCuenta(texto, valores = []) {
  let t = String(texto ?? "");
  const tapar = new Set();
  for (const v of valores) {
    const x = String(v ?? "");
    if (x.length < 3) continue;
    tapar.add(x); tapar.add(encodeURIComponent(x)); tapar.add(JSON.stringify(x).slice(1, -1));
  }
  for (const x of [...tapar].sort((a, b) => b.length - a.length)) t = t.split(x).join("[CUENTA]");
  return t.slice(0, 20_000);
}
// v22: `ruta` = endpoint llamado (requestAuth/checkStatus/postJob/cekcredit/multiprotool/...).
function nombreRuta(proveedor, ruta) {
  if (proveedor === "multiprotool") return "multiprotool";
  const r = String(ruta ?? "").replace(/^\/+/, "").replace(/\.php/, "");
  return r.slice(0, 80) || null;
}
async function anotar(db, usuario, proveedor, resultado, cobro, lote = null, aceptado = null, clave = null, costo = null, saldoAntes = null, ruta = null, respuesta = null, pedido = null, equipoId = null) {
  try {
    // v21: lote_id para que el tope horario cuente LOTES distintos y no cada iteracion de servidor del motor;
    // aceptado = señal de aceptación/cobro real del proveedor (ver detectarAceptacion); equipo_clave = telefono.
    // v21.1: costo (creditos por liberacion segun frp.proveedor) y saldo_antes (del pre-check) para "creditos consumidos" en el panel.
    // v22: ruta + respuesta de la llamada al proveedor (null en los frenos previos). v22.3: + pedido completo, sin enmascarar.
    await db.schema("frp").from("auth_intento").insert({ usuario_ref: usuario, proveedor, resultado, cobro, lote_id: lote || null, aceptado, equipo_clave: clave || null,
      costo: costo ?? null, saldo_antes: saldoAntes ?? null, ruta: ruta || null, respuesta: respuesta || null, pedido: pedido || null,
      equipo_id: equipoId || null });  // v22.5 (G4): sha256 del CPUID del telefono, lo manda la app; clave ESTABLE del equipo
  } catch (e) {
    // Best-effort: la auditoria NUNCA puede cambiar la respuesta que ya le dimos al cliente.
    console.error("anotar", String(e?.message ?? e));
  }
}
serve(async (req)=>{
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const s = await exigirSesion(req);
    const db = admin();
    const b = await req.json().catch(()=>({}));
    const proveedor = String(b.proveedor ?? "").trim().toLowerCase();
    const esPk = proveedor === "pk";                 // v30: PK Unlocker como proveedor FRP (rama propia).
    const p = PROVEEDORES[proveedor];
    if (!esPk && !p) return resp(400, { ok: false, error: "proveedor_no_soportado" });
    // v30: PK se enciende/apaga por sop_config.ajuste.pk_enabled (lectura DIRECTA, igual que frp_provider; NO via
    // ajuste_frp(), que tiene guardia de capacidad de panel y devuelve null para el service_role). Apagado => no se
    // ofrece: 409 sin cobro ni llamada. El aislamiento por correo lo da el chequeo proveedor_no_seleccionado de abajo.
    let costoPk = 0;
    if (esPk) {
      let pkOn = false;
      try {
        const { data: fl } = await db.schema("sop_config").from("ajuste").select("valor").eq("clave", "pk_enabled").maybeSingle();
        pkOn = String(fl?.valor ?? "").trim().toLowerCase() === "true";
      } catch (e) { console.error("pk_enabled", String(e?.message ?? e)); }
      try {
        const { data: pr } = await db.schema("frp").from("proveedor").select("costo_usdt").eq("clave", "pk").maybeSingle();
        costoPk = Number(pr?.costo_usdt ?? 0) || 0;
      } catch (e) { console.error("pk_costo", String(e?.message ?? e)); }
      if (!pkOn) {
        await anotar(db, s.usuario, "pk", "pk_apagado", false, String(b.lote_id ?? "").trim() || null);
        return resp(409, { ...sinCapacidad409(), por: "apagado" });
      }
    }
    // Credenciales: primero Vault (editable desde el panel), si no hay -> env (fallback). PK NO las usa (van en su edge).
    let credUser = esPk ? "" : p.user, credPass = esPk ? "" : p.pass, credDeVault = false;
    if (!esPk) {
      try {
        const { data: mot } = await db.schema("sop_config").rpc("frp_cred_motor", { p_proveedor: proveedor });
        if (mot && mot.clave) { credUser = String(mot.usuario ?? ""); credPass = String(mot.clave); credDeVault = true; }
      } catch (_e) { /* si Vault/RPC falla, se usa env */ }
      if (!credUser || !credPass) {
        return resp(500, { ok: false, error: "faltan_secretos", detalle: "sin credencial en Vault ni en Edge Functions -> Secrets" });
      }
    }
    let cobra = false;
    let url = esPk ? "" : p.base;
    let cuerpo;
    const headers: Record<string, string> = esPk ? {} : { "accept": "*/*", "user-agent": p.ua };
    if (esPk) {
      // PK: no se arma url/cuerpo aca (la edge frp-proveedor-pk arma el pedido CKS->QRA->RST). Solo validamos el equipo.
      cobra = true;
      const pr = (b.params ?? {}) as Record<string, unknown>;
      const modelo = String(pr.modelo ?? "").trim();
      const mitoken = String(pr.mitoken ?? "").trim();
      if (!modelo || !mitoken) return resp(400, { ok: false, error: "configblob_invalido" });
    } else if (proveedor === "multiprotool") {
      const configblob = String(b.configblob ?? "");
      if (configblob.length < 40 || configblob.length > 2000) {
        return resp(400, { ok: false, error: "configblob_invalido" });
      }
      cobra = true;
      headers["content-type"] = "application/json";
      cuerpo = JSON.stringify({ username: credUser, password: credPass, soc: "frp", configblob });
    } else {
      const ruta = String(b.ruta ?? "");
      const spec = RELAY[proveedor]?.[ruta];
      if (!spec) return resp(400, { ok: false, error: "ruta_no_permitida" });
      cobra = spec.cobra;
      const enviados = b.params ?? {};
      const limpios = {};
      for (const [k, v] of Object.entries(enviados)){
        // JAMAS se aceptan credenciales del cliente.
        if (k === "username" || k === "password") continue;
        if (typeof v === "string" || typeof v === "number") limpios[k] = String(v);
      }
      if (spec.tipo === "json") {
        const obj = { ...limpios };
        if (spec.creds) { obj.username = credUser; obj.password = credPass; }
        headers["content-type"] = "application/json";
        cuerpo = JSON.stringify(obj);
      } else {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(limpios))params.set(k, v);
        if (spec.creds) { params.set("username", credUser); params.set("password", credPass); }
        headers["content-type"] = "application/x-www-form-urlencoded";
        cuerpo = params.toString();
      }
      url = p.base + ruta;
    }
    // v22.8 (OK Peter 6-nov): token ilegible del equipo -> reintentable, SIN proveedor ni reserva.
    if (cobra) {
      const tokenPedido = tokenDelPedido(proveedor, b);
      if (tokenHardwareIlegible(tokenPedido)) {
        const lotePre = String(b.lote_id ?? "").trim() || null;
        const clavePre = await claveEquipo(proveedor, b);
        const equipoPre = /^[0-9a-f]{64}$/i.test(String(b.equipo_id ?? "")) ? String(b.equipo_id).toLowerCase() : null;
        await anotar(db, s.usuario, proveedor, "retry_lectura_hardware", false, lotePre, null, clavePre,
          null, null, nombreRuta(proveedor, b.ruta), null, null, equipoPre);
        return resp(409, { ok: false, error: "demasiados_intentos", motivo: "retry_lectura_hardware",
          detalle: "No se pudo leer el equipo. Reconectá el celular y reintentá." });
      }
    }
    // Freno de mano: cuenta SOLO las llamadas que cobran, antes de tocar al proveedor.
    let loteId = "";
    let claveEq = null;
    // v22.5 (G4): equipo_id = sha256 del CPUID del telefono (64 hex), lo manda la app 1.1.22+. Opcional.
    const equipoId = /^[0-9a-f]{64}$/i.test(String(b.equipo_id ?? "")) ? String(b.equipo_id).toLowerCase() : null;
    let saludPre = null; // v21: salud leida en el pre-check, se devuelve a la app en cada llamada que cobra
    let viaReintento = false; // v29: esta llamada es el reintento con MultiProTool de un pedido colgado en XFP
    let viaPermiso = false;   // v29: esta llamada usa el permiso de Soporte de un pedido con el unico caso ya «autorizado»
    if (cobra) {
      // v29: ¿es el reintento con MultiProTool? Solo se mira cuando la app pide MultiProTool (ver reintentoMpt).
      // Si el pedido lo tiene pero todavia no (segundos > 0), la llamada sigue hasta el candado: el 403 dice cuanto falta.
      const reMpt = proveedor === "multiprotool" ? await reintentoMpt(db, String(b.lote_id ?? "").trim(), s.auth.id, equipoId) : null;
      const esReintento = reMpt?.segundos === 0;
      // PROVEEDOR SELECCIONADO (v21): el proveedor que manda la app tiene que ser el que eligio Peter
      // (sop_config.ajuste.frp_provider). Solo en rutas que COBRAN. Si no se puede leer el ajuste, no se bloquea.
      // Excepcion SOLO del lado servidor: negocio.parametro frp_proveedor_libre_cuentas (correos separados por coma).
      // v29: tambien el reintento con MultiProTool de un pedido colgado en XFP.
      try {
        const { data: aj } = await db.schema("sop_config").from("ajuste").select("valor").eq("clave", "frp_provider").maybeSingle();
        const seleccionado = String(aj?.valor ?? "").trim().toLowerCase();
        if (seleccionado && proveedor !== seleccionado && !reMpt) {
          let libre = false;
          try {
            const { data: pr } = await db.schema("negocio").from("parametro").select("valor")
              .eq("clave", "frp_proveedor_libre_cuentas").eq("estado", "activo").limit(1).maybeSingle();
            const lista = String(pr?.valor ?? "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
            libre = lista.includes(String(s.correo ?? "").toLowerCase());
          } catch { /* sin lista => sin excepcion */ }
          if (!libre) {
            await anotar(db, s.usuario, proveedor, "proveedor_no_seleccionado", false);
            return resp(403, { ok: false, error: "liberacion_no_permitida", motivo: "proveedor_no_seleccionado" });
          }
          console.log("proveedor_libre", s.correo, proveedor);
        }
      } catch (e) { console.error("proveedor_seleccionado", String(e?.message ?? e)); }
      // ENFRIAMIENTO (v28): antes del pre-check, para no llamar ni al proveedor ni a su salud mientras dura.
      const loteEnf = String(b.lote_id ?? "").trim();
      if (loteEnf) {
        const seg = await enfriamientoRestante(db, loteEnf, proveedor);
        if (seg > 0) {
          await anotar(db, s.usuario, proveedor, "enfriamiento", false, loteEnf);
          return resp(409, { ...sinCapacidad409(seg), enfriamiento: true }); // v29
        }
      }
      // PRE-CHECK SIN COBRO (v21): ¿el proveedor seleccionado puede liberar AHORA (saldo, servidores, tope diario)?
      // Si no: no se cobra ni se llama, Telegram (anti-spam en SQL) y la app muestra "Intenta de nuevo en 5 minutos (Tu pago queda guardado.)"
      if (esPk) {
        // v30: pre-check PK = GET /health de la edge (corre CKS sin gastar). ok:false => 409 sin cobro.
        // Si el health se cae (red), NO se frena: el CKS del propio autorizar corta sin cobrar si no hay nodos.
        try {
          const h = await saludPk();
          saludPre = { ok: h.ok, costo: costoPk, saldo: null };
          if (h.ok === false) {
            await anotar(db, s.usuario, "pk", "proveedor_sin_capacidad", false, String(b.lote_id ?? "").trim() || null, null, null, costoPk, null, "pk:health", null, null, equipoId);
            return resp(409, sinCapacidad409());
          }
        } catch (e) { console.error("precheck_pk", String(e?.message ?? e)); }
      } else {
      try {
        const sal = await saludProveedor(db, proveedor, credUser, credPass);
        saludPre = sal;
        if (sal.precheck && sal.ok === false) {
          // v22.2: con lote_id, para que el Registro FRP del panel muestre el freno en el pedido (antes salía "0 intentos").
          await anotar(db, s.usuario, proveedor, "proveedor_sin_capacidad", false, String(b.lote_id ?? "").trim() || null, null, null, sal.costo ?? null, sal.saldo ?? null);
          return resp(409, sinCapacidad409()); // v24 (Peter 10-nov): sin `por` (saldo) ni `proveedor`; quedan en auth_intento
        }
      } catch (e) { console.error("precheck", String(e?.message ?? e)); }
      }
      // CANDADO DE PAGO (20-oct): no se cobra al proveedor si el servidor no confirma pago + dueño + cupo de ESE lote.
      // v27: lote_id obligatorio (antes, sin lote_id se saltaba el candado entero).
      loteId = String(b.lote_id ?? "").trim();
      if (!loteId) {
        await anotar(db, s.usuario, proveedor, "falta_pedido", false);
        return resp(403, { ok: false, error: "liberacion_no_permitida", motivo: "falta_pedido" });
      }
      const idem = String(b.idempotencia ?? "").trim() || null;
      if (loteId) {
        // GUARDA POR EQUIPO (26-oct; apagable con frp_guarda_equipo). Dos claves: el lote y el teléfono.
        claveEq = await claveEquipo(proveedor, b);
        // RESPUESTA TERMINAL (v22.4, OK Peter 27-oct): si el proveedor ya contesto para este LOTE algo terminal
        // (MDM / "couldn't be unlocked" / not supported; regex en negocio.parametro frp_respuestas_terminales), no se
        // vuelve a autorizar: 409 sin cobrar ni llamar, hasta que Soporte apriete "Permitir otro intento".
        // Caso AT-261027-088: 11 autorizaciones inutiles con clave de telefono distinta cada vez; el proveedor no cobro.
        // v22.5 (G4): primero por EQUIPO (frp.equipo_terminal(equipo_id), cualquier lote anterior del mismo telefono), despues por LOTE.
        let tm = null;
        let deOtroPedido = false;
        try {
          if (equipoId) {
            const { data: te } = await db.schema("frp").rpc("equipo_terminal", { p_equipo_id: equipoId });
            if (te && te.terminal === true) { tm = te; deOtroPedido = true; }
          }
          if (!tm) {
            // v24 (pedido guardado, propuesta 20261110-frp-pedido-guardado de Ari-Master): con equipo_id, la de 2 argumentos
            // frena solo ESE celular y, si el pedido quedo guardado, deja pasar a otro. Si la base todavia no la tiene o falla,
            // la de 1 argumento frena todo el pedido como hasta hoy.
            let tl = null;
            if (equipoId) {
              const r2 = await db.schema("frp").rpc("lote_terminal", { p_lote_id: loteId, p_equipo_id: equipoId });
              tl = r2.error ? (await db.schema("frp").rpc("lote_terminal", { p_lote_id: loteId })).data : r2.data;
            } else {
              tl = (await db.schema("frp").rpc("lote_terminal", { p_lote_id: loteId })).data;
            }
            if (tl && tl.terminal === true) tm = tl;
          }
          if (tm) {
            // v24: si el freno viene de OTRO pedido (equipo_terminal), esta fila va SIN respuesta: con ella, lote_terminal(este
            // pedido) lo daria por terminal y frenaria tambien a un celular sano (revision 10-nov). La respuesta ya esta en el otro.
            await anotar(db, s.usuario, proveedor, "equipo_no_soportado", false, loteId, null, claveEq, null, null, null,
              deOtroPedido ? null : String(tm.respuesta ?? ""), null, equipoId);
            // v22.5 (Ari-Diseno 27-oct): causa = 'mdm' (bloqueo de empresa) | 'no_compatible' (solo "not supported"),
            // con el texto que corresponde; la app 1.1.22 distingue los dos.
            const rt = String(tm.respuesta ?? "").toLowerCase();
            // v24: lote_terminal(lote, equipo_id) ya trae `causa` (rama por celular); si no, se deduce de la respuesta como antes
            const causa = tm.causa === "mdm" || tm.causa === "no_compatible" ? tm.causa
              : /mdm|couldn'?t be unlocked|could not be unlocked/.test(rt) ? "mdm" : "no_compatible";
            // v22.5: SIN respuesta ni proveedor en el cuerpo (regla de privacidad Ari-Diseno 27-oct: el cliente no ve quien es el
            // proveedor ni su texto crudo). Ambos quedan en frp.auth_intento para el panel.
            return resp(409, { ok: false, error: "demasiados_intentos", motivo: "equipo_no_soportado", causa,
              detalle: causa === "mdm" ? "Este equipo no se puede liberar: tiene un bloqueo de empresa (MDM)."
                                       : "Este equipo no se puede liberar: este modelo no es compatible." });
          }
        } catch (e) { console.error("equipo/lote_terminal", String(e?.message ?? e)); }
        try {
          const { data: g, error: gerr } = await db.schema("frp").rpc("equipo_autorizar_permitido", {
            p_lote_id: loteId, p_usuario: s.usuario, p_proveedor: proveedor, p_equipo_clave: claveEq });
          if (!gerr && g && g.ok === false) {
            const motivo = String(g.motivo ?? "equipo_reintentado");
            await anotar(db, s.usuario, proveedor, motivo, false, loteId, null, claveEq, null, null, null, null, null, equipoId);
            const esperaMin = Number(g.espera_min ?? 0), haceMin = Number(g.hace_min ?? 0);
            const minutos = motivo === "equipo_reintentado" && esperaMin > 0 ? Math.max(1, esperaMin - haceMin) : null;
            const detalle = motivo === "equipo_tope_diario"
              ? "Este equipo llego al maximo de intentos por hoy"
              : (minutos ? "Reintenta en unos minutos." : "Este equipo ya tuvo un intento; Soporte tiene que permitir otro");
            return resp(409, { ok: false, error: "demasiados_intentos", ...(minutos ? { minutos } : {}), detalle, motivo,
              hace_min: g.hace_min ?? null, espera_min: g.espera_min ?? null, intentos_hoy: g.intentos_hoy ?? null, tope: g.tope ?? null,
              por: g.por ?? null, lote_anterior: g.lote_anterior ?? null });
          }
          if (gerr) console.error("equipo_autorizar_permitido", JSON.stringify(gerr)); // si la guarda falla, NO se bloquea el servicio
        } catch (e) { console.error("equipo_autorizar_permitido", String(e?.message ?? e)); }

        // ACEPTACIÓN PENDIENTE (v21): si el proveedor YA acepto (y cobro) para este lote/telefono y el caso no quedo
        // servido despues, re-autorizar seria pagarle dos veces al proveedor: no se llama; va a Soporte.
        // (27-oct, Peter: "si ya cobro, ahi se corta: no se cobra de nuevo; solo reintentos que no cobran". Se mantiene.)
        // v29: salvo el reintento con MultiProTool de un pedido colgado en XFP (reintentoMpt). El 403 dice si el pedido
        // lo tiene y cuanto falta: reintento_en_segundos (0 = ya) + reintento_proveedor; sin esos campos, va a Soporte.
        try {
          const { data: ac } = await db.schema("frp").rpc("lote_aceptacion", { p_lote_id: loteId, p_equipo_clave: claveEq });
          if (ac && ac.pendiente === true) {
            if (esReintento) {
              viaReintento = true;
              console.log("reintento_mpt", loteId);
            } else {
              const re = proveedor === "multiprotool" ? reMpt : await reintentoMpt(db, loteId, s.auth.id, equipoId ?? undefined);
              await anotar(db, s.usuario, proveedor, "autorizado_sin_terminar", false, loteId, null, claveEq, null, null, null, null, null, equipoId);
              return resp(403, { ok: false, error: "liberacion_no_permitida", motivo: "autorizado_sin_terminar",
                ultima_aceptada: ac.ultima_aceptada ?? null, ...reintentoCampos(re) });
            }
          }
        } catch (e) { console.error("lote_aceptacion", String(e?.message ?? e)); }

        // v29: el reintento sigue con la reserva del intento de XFP (el caso quedo «autorizado»; reintentoMpt ya
        // comprobo dueño, pago confirmado y que sigue sin llave). Una reserva nueva daria sin_cupo.
        const { error: perr } = viaReintento ? { error: null } : await db.schema("sop_frp").rpc("liberacion_reservar", {
          p_taller_uid: s.auth.id, p_lote_id: loteId, p_idempotencia: idem });
        // v29: sin_cupo con permiso de Soporte (el unico caso quedo «autorizado» sin llave): sigue con esa reserva.
        if (perr && String(perr.message ?? "").includes("sin_cupo")) {
          viaPermiso = (await permisoSoporte(db, loteId, s.auth.id, equipoId)) === true;
          if (viaPermiso) console.log("permiso_soporte", loteId);
        }
        if (perr && !viaPermiso) {
          const em = String(perr.message ?? "");
          if (em.includes("pago_no_confirmado")) return resp(403, { ok: false, error: "pago_no_confirmado" });
          if (em.includes("lote_ajeno")) return resp(403, { ok: false, error: "lote_ajeno" });
          if (em.includes("sin_cupo")) return resp(409, { ok: false, error: "sin_cupo" });
          // v24: pausa del FRP en la base (propuesta 20261110-frp-pausa, «ok pausa frp»); antes caia en el 403 generico.
          // Como demasiados_intentos: las apps (1.1.45 incluida) lo tratan como freno ANTES de cobrar y dejan reintentar.
          if (em.includes("servicio_pausado")) {
            return resp(409, { ok: false, error: "demasiados_intentos", motivo: "servicio_pausado", minutos: 5, detalle: "Tu pago queda guardado." });
          }
          return resp(403, { ok: false, error: "liberacion_no_permitida" });
        }
      }
      // Tope horario por LOTES distintos (v21). Si el RPC falla, se usa el conteo viejo.
      let count = 0;
      try {
        const { data: n, error: nerr } = await db.schema("frp").rpc("cobros_hora", { p_usuario: s.usuario });
        if (nerr || typeof n !== "number") throw new Error(String(nerr?.message ?? "cobros_hora"));
        count = n;
      } catch (_e) {
        const desde = new Date(Date.now() - 3600_000).toISOString();
        const r0 = await db.schema("frp").from("auth_intento").select("codigo", { count: "exact", head: true })
          .eq("usuario_ref", s.usuario).eq("cobro", true).gte("fecha_registro", desde);
        count = r0.count ?? 0;
      }
      if (count >= CAP_COBROS_HORA) {
        await anotar(db, s.usuario, proveedor, "bloqueo_ritmo", true, loteId, null, claveEq, null, null, null, null, null, equipoId);
        return resp(429, { ok: false, error: "demasiados_intentos", minutos: 60 });
      }
      // v29: el permiso de Soporte se usa una sola vez: se marca ANTES de llamar (equipo_intento_registrar tambien lo marca,
      // pero sin decir si otro toque ya lo habia tomado).
      if (viaPermiso && !(await tomarPermiso(db, loteId))) {
        return resp(409, { ok: false, error: "demasiados_intentos", motivo: "reintento_en_curso", minutos: 2,
          segundos: REINTENTO_EN_CURSO_SEG, detalle: "Tu pago queda guardado." });
      }
      // Registro del intento por equipo (cupo ya reservado): el proveedor se va a llamar.
      if (loteId) {
        try { await db.schema("frp").rpc("equipo_intento_registrar", { p_lote_id: loteId, p_usuario: s.usuario, p_proveedor: proveedor, p_equipo_clave: claveEq }); }
        catch (e) { console.error("equipo_intento_registrar", String(e?.message ?? e)); }
      }
      // v29: un solo reintento aunque lleguen dos toques juntos (la marca va antes de llamar; no cobra).
      if (viaReintento && !(await tomarReintento(db, s.usuario, loteId))) {
        return resp(409, { ok: false, error: "demasiados_intentos", motivo: "reintento_en_curso", minutos: 2,
          segundos: REINTENTO_EN_CURSO_SEG, detalle: "Tu pago queda guardado." });
      }
    }
    // v30: RAMA PK - delega la llamada al proveedor en la edge frp-proveedor-pk (CKS->QRA->RST). Corre DESPUES de todo
    // el candado de plata (reserva/tope/registro ya hechos). Cobra SOLO si la edge devuelve token (200 ok). money-safe:
    // cualquier respuesta que no sea 409/400/401 se trata como "pudo cobrar" (a Soporte, sin reintento).
    if (esPk) {
      const ip = ipDe(req);
      const pedidoPk = JSON.stringify(pkPayload(b, loteId, ip));
      let pkStatus = 0;
      let pkText = "";
      try {
        const rp = await fetch(pkBaseUrl(), { method: "POST", headers: pkHeaders(), body: pedidoPk, signal: AbortSignal.timeout(PK_MS) });
        pkStatus = rp.status;
        pkText = await rp.text();
      } catch (e) {
        // corte/timeout: PUDO cobrar -> Soporte, sin reintento (nunca 5xx a la app).
        console.error("pk_sin_respuesta", String(e?.message ?? e));
        await anotar(db, s.usuario, "pk", "sin_respuesta", true, loteId, null, claveEq, costoPk, saludPre?.saldo ?? null, "pk:rst", null, pedidoPk, equipoId);
        return resp(403, { ok: false, error: "liberacion_no_permitida", motivo: "autorizado_sin_terminar", ultima_aceptada: null });
      }
      let pj: Record<string, unknown> = {};
      try { pj = JSON.parse(pkText); } catch { /* respuesta no-JSON de la edge: cae en "pudo cobrar" (money-safe) */ }
      const d = decidirPk(pkStatus, pj);
      await anotar(db, s.usuario, "pk", d.resultado, d.cobro, loteId, d.aceptado, claveEq, costoPk, saludPre?.saldo ?? null, "pk:rst", ocultarCuenta(pkText, []), pedidoPk, equipoId);
      if (d.tipo === "ok") {
        return resp(200, { ok: true, provider_status: 200, body: { modo: "pk", token: d.token, expira_en_segundos: d.expira_en_segundos, referencia: d.referencia } });
      }
      if (d.tipo === "sin_capacidad") {
        return resp(409, sinCapacidad409(d.segundos ?? ENFRIAMIENTO_SEG));
      }
      return resp(403, { ok: false, error: "liberacion_no_permitida", motivo: "autorizado_sin_terminar", ultima_aceptada: null, codigo: d.codigo ?? null });
    }
    // === A partir de aca el proveedor PUEDE cobrar: prohibido devolver 5xx. ===
    // v27: corte o tiempo agotado en una ruta que cobra -> no se sabe si acepto: se anota y va a Soporte, nunca 5xx.
    let r: Response;
    let texto: string;
    try {
      r = await fetch(url, { method: "POST", headers, body: cuerpo, signal: AbortSignal.timeout(PROVEEDOR_MS) });
      texto = await r.text();
    } catch (e) {
      if (!cobra) throw e;
      console.error("proveedor_sin_respuesta", String(e?.message ?? e));
      await anotar(db, s.usuario, proveedor, "sin_respuesta", true, loteId, null, claveEq,
        saludPre?.costo ?? null, saludPre?.saldo ?? null, nombreRuta(proveedor, b.ruta), null,
        ocultarCuenta(cuerpo, [credUser, credPass]), equipoId);
      return resp(403, { ok: false, error: "liberacion_no_permitida", motivo: "autorizado_sin_terminar", ultima_aceptada: null });
    }
    // v27 (14-nov, AT-261114-030: XFP devolvio la pagina 520 de Cloudflare y la app la tomo como llave): 5xx en una ruta que cobra.
    // 521/522/523 = Cloudflare no llego al proveedor: no hubo pedido ni cobro -> el mismo 409 del pre-check (reintenta).
    // El resto (500, 502, 503, 504, 520, 524...) llego y la respuesta se rompio: no se sabe si acepto -> como el corte.
    if (cobra && r.status >= 500) {
      const noLlego = [521, 522, 523].includes(r.status);
      await anotar(db, s.usuario, proveedor, noLlego ? `http_${r.status}` : "sin_respuesta", !noLlego, loteId, noLlego ? false : null,
        claveEq, saludPre?.costo ?? null, saludPre?.saldo ?? null, nombreRuta(proveedor, b.ruta),
        ocultarCuenta(texto, [credUser, credPass]), ocultarCuenta(cuerpo, [credUser, credPass]), equipoId);
      if (noLlego) return resp(409, sinCapacidad409());
      return resp(403, { ok: false, error: "liberacion_no_permitida", motivo: "autorizado_sin_terminar", ultima_aceptada: null });
    }
    // v22.8 (OK Peter 6-nov): el proveedor no pudo parsear el CPUID/token. Es reintentable, NO terminal:
    // se corta acá para que la app vieja no siga rotando servidores.
    if (cobra && /failed\s+to\s+parse\s+cpuid/i.test(texto)) {
      await anotar(db, s.usuario, proveedor, "retry_lectura_cpuid", true, loteId, null, claveEq,
        saludPre?.costo ?? null, saludPre?.saldo ?? null, nombreRuta(proveedor, b.ruta),
        ocultarCuenta(texto, [credUser, credPass]), ocultarCuenta(cuerpo, [credUser, credPass]), equipoId);
      return resp(409, { ok: false, error: "demasiados_intentos", motivo: "retry_lectura_cpuid",
        detalle: "No se pudo leer el CPUID del equipo. Reconectá el celular y reintentá." });
    }
    // Alerta de saldo (best-effort). Nunca cambia lo que sigue.
    if (pareceFaltaDeSaldo(texto)) {
      await avisarFaltaDeSaldo(proveedor, credUser, s.correo, texto);
    }
    // v22.3: ruta + pedido + respuesta COMPLETOS por cada llamada al proveedor (solo la cuenta del proveedor tapada).
    // v25 (12-nov): si el proveedor RECHAZO el pedido de llave (aceptado=false: «Service not available» de XFP,
    // «not enough», «failed», «limit», DAILY LIMIT...) no hubo llave ni cobro: cobro=false. Si no se sabe (null), sigue
    // cobro=true. Asi esas llamadas no cuentan como «desconocidas» en frp.lote_gasto_proveedor (devolver_solo) ni en el tope.
    const aceptado = cobra && r.ok ? detectarAceptacion(proveedor, String(b.ruta ?? ""), texto) : null;
    // v29: el checkStatus de XFP anota la clave del celular (mismo configblob que su requestAuth): asi se sabe si ESE
    // trabajo entrego la llave (reintentoMpt). Sin lote_id, como siempre: no cambia candado, terminal, gasto ni panel.
    if (!cobra && proveedor === "xfp" && String(b.ruta ?? "").includes("checkStatus")) claveEq = await claveEquipo(proveedor, b);
    await anotar(db, s.usuario, proveedor, r.ok ? "ok" : `http_${r.status}`, cobra && aceptado !== false, loteId,
      aceptado, claveEq,
      saludPre?.costo ?? null, saludPre?.saldo ?? null,
      nombreRuta(proveedor, b.ruta), ocultarCuenta(texto, [credUser, credPass]), ocultarCuenta(cuerpo, [credUser, credPass]), equipoId);
    // v21: aprender de la respuesta (DAILY LIMIT / not enough) y, en el relay de cekcredit, guardar el saldo.
    // v24 (Peter 10-nov): la salud (saldo, costo, servidores) ya NO se devuelve al cliente; queda en frp.proveedor_salud.
    try {
      if (cobra) {
        await aprenderDeRespuesta(db, proveedor, texto);
      } else if (String(b.ruta ?? "").includes("cekcredit")) {
        const saldo = parsearSaldo(texto);
        if (saldo != null) {
          const sl = await leerSalud(db, proveedor);
          const costo = Number(sl?.costo ?? (proveedor === "xfp" ? 2 : 4));
          await guardarSalud(db, proveedor, saldo >= costo, saldo >= costo ? null : "sin_saldo", saldo, null, null);
        }
      }
    } catch (e) { console.error("salud", String(e?.message ?? e)); }
    // Primer uso de una clave de Vault no probada (ej. MultiProTool): marcar OK o fallo de auth.
    if (credDeVault) {
      const sinSaldo = pareceFaltaDeSaldo(texto);
      const usoOk = r.ok && !sinSaldo;
      const authFallo = !r.ok && !sinSaldo;
      try {
        await db.schema("sop_config").rpc("frp_cred_marcar_uso", { p_proveedor: proveedor, p_ok: usoOk, p_auth_fallo: authFallo });
      } catch (_e) { /* best-effort: nunca altera la respuesta */ }
    }
    // v26: rechazo por capacidad (ya anotado arriba con cobro=false, aceptado=false) -> mismo 409 que el pre-check.
    if (aceptado === false && sinCapacidad(texto)) return resp(409, sinCapacidad409());
    return resp(200, { ok: true, provider_status: r.status, body: texto });
  } catch (e) {
    const m = e.message;
    console.error("frp_autorizar", m);
    if (m === "rechazo_autorizacion" || m === "sin_sesion" || m === "sesion_invalida") {
      return resp(403, { ok: false, error: "rechazo_autorizacion" });
    }
    return resp(500, { ok: false, error: "fallo_interno" });
  }
});
