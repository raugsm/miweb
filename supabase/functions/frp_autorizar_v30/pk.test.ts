// pk.test.ts - Pruebas de la rama PK de frp_autorizar v30 (Ari-Web, 23-nov, EN SECO).
// Prueba las piezas puras/HTTP (pk_rama.ts); NO importa index.ts para no arrancar serve().
// Corre: npx -y deno@2.1.4 test --allow-env --allow-net pk.test.ts
import { assertEquals, assert } from "jsr:@std/assert@1";
import { decidirPk, pkPayload, pkBaseUrl, pkHeaders, saludPk } from "./_shared/pk_rama.ts";

// ============ decidirPk: el corazon money-safe ============

Deno.test("decidirPk: 200 con token -> cobra y acepta (unico caso que cobra)", () => {
  const d = decidirPk(200, { ok: true, token: "ABC123", expira_en_segundos: 300, referencia: "ref-1" });
  assertEquals(d.tipo, "ok");
  assertEquals(d.cobro, true);
  assertEquals(d.aceptado, true);
  assertEquals(d.resultado, "ok");
  if (d.tipo === "ok") {
    assertEquals(d.token, "ABC123");
    assertEquals(d.expira_en_segundos, 300);
    assertEquals(d.referencia, "ref-1");
  }
});

Deno.test("decidirPk: 409 proveedor_sin_capacidad (clúster caido / sin nodos) -> SIN cobro, reintentable", () => {
  const d = decidirPk(409, { ok: false, error: "demasiados_intentos", motivo: "proveedor_sin_capacidad", codigo: "PK_NO_NODES", segundos: 300 });
  assertEquals(d.tipo, "sin_capacidad");
  assertEquals(d.cobro, false);
  assertEquals(d.aceptado, false);
  assertEquals(d.resultado, "proveedor_sin_capacidad");
  if (d.tipo === "sin_capacidad") assertEquals(d.segundos, 300);
});

Deno.test("decidirPk: 409 rechazo_proveedor -> SIN cobro, resultado distinto (para el panel)", () => {
  const d = decidirPk(409, { ok: false, error: "rechazo_proveedor", codigo: "PK_GATEWAY_REJECTED", reintentable: false });
  assertEquals(d.tipo, "sin_capacidad");
  assertEquals(d.cobro, false);
  assertEquals(d.resultado, "rechazo_proveedor");
});

Deno.test("decidirPk: 403 (timeout/HTTP del proveedor) -> PUDO cobrar, a Soporte, SIN reintento", () => {
  const d = decidirPk(403, { ok: false, error: "liberacion_no_permitida", motivo: "autorizado_sin_terminar", codigo: "PK_TIMEOUT" });
  assertEquals(d.tipo, "autorizado_sin_terminar");
  assertEquals(d.cobro, true);
  assertEquals(d.aceptado, null);
  assertEquals(d.resultado, "sin_respuesta");
  if (d.tipo === "autorizado_sin_terminar") assertEquals(d.codigo, "PK_TIMEOUT");
});

Deno.test("decidirPk: 400 params invalidos del equipo -> SIN cobro", () => {
  const d = decidirPk(400, { ok: false, error: "params_invalidos", codigo: "DEVICE_BLOB_INVALID" });
  assertEquals(d.tipo, "sin_capacidad");
  assertEquals(d.cobro, false);
  assertEquals(d.resultado, "pk_400");
});

Deno.test("decidirPk: 401 (guardia x-pk-internal, mala config) -> SIN cobro (pre-llamada)", () => {
  const d = decidirPk(401, { ok: false, error: "no_autorizado" });
  assertEquals(d.tipo, "sin_capacidad");
  assertEquals(d.cobro, false);
  assertEquals(d.resultado, "pk_401");
});

Deno.test("decidirPk: 502 fallo_proveedor desconocido -> money-safe = PUDO cobrar (a Soporte)", () => {
  const d = decidirPk(502, { ok: false, error: "fallo_proveedor", codigo: "PK_RARO" });
  assertEquals(d.tipo, "autorizado_sin_terminar");
  assertEquals(d.cobro, true);
  assertEquals(d.aceptado, null);
});

Deno.test("decidirPk: 500 interno -> money-safe = PUDO cobrar (a Soporte)", () => {
  const d = decidirPk(500, { ok: false, error: "fallo_interno" });
  assertEquals(d.tipo, "autorizado_sin_terminar");
  assertEquals(d.cobro, true);
});

Deno.test("decidirPk: 200 SIN token (anomalia de la edge) -> NO se da por exitoso, money-safe a Soporte", () => {
  const d = decidirPk(200, { ok: true });
  assertEquals(d.tipo, "autorizado_sin_terminar");
  assertEquals(d.cobro, true);
  assertEquals(d.aceptado, null);
});

Deno.test("decidirPk: 200 ok:false (anomalia) -> NO exitoso", () => {
  const d = decidirPk(200, { ok: false, token: "X" });
  assertEquals(d.tipo, "autorizado_sin_terminar");
});

// ============ pkPayload: cuerpo para la edge PK ============

Deno.test("pkPayload: arma ordenId/serial/modelo/mitoken + pcinfo; servicio por defecto xiaomi_frp", () => {
  const b = { lote_id: "L-1", params: { serial: "SN9", modelo: "Redmi 12", mitoken: "mt-xyz", host: "PC-TALLER", ciudad: "Lima", pais: "PE", os: "Win11" } };
  const p = pkPayload(b, "L-1", "200.1.2.3");
  assertEquals(p.ordenId, "L-1");
  assertEquals(p.servicio, "xiaomi_frp");
  assertEquals(p.serial, "SN9");
  assertEquals(p.modelo, "Redmi 12");
  assertEquals(p.mitoken, "mt-xyz");
  assertEquals(p.pcinfo.ip, "200.1.2.3");
  assertEquals(p.pcinfo.host, "PC-TALLER");
  assertEquals(p.pcinfo.pais, "PE");
});

Deno.test("pkPayload: ip null -> cadena vacia; faltantes -> vacios", () => {
  const p = pkPayload({ params: { modelo: "X", mitoken: "t" } }, "L-2", null);
  assertEquals(p.ordenId, "L-2");
  assertEquals(p.pcinfo.ip, "");
  assertEquals(p.serial, "");
  assertEquals(p.pcinfo.host, "");
});

// ============ pkBaseUrl / pkHeaders ============

Deno.test("pkBaseUrl: usa PK_EDGE_URL si esta (sin barra final)", () => {
  Deno.env.set("PK_EDGE_URL", "https://x.example/func/pk/");
  assertEquals(pkBaseUrl(), "https://x.example/func/pk");
  Deno.env.delete("PK_EDGE_URL");
});

Deno.test("pkBaseUrl: por defecto deriva de ARIAD_URL", () => {
  Deno.env.delete("PK_EDGE_URL");
  Deno.env.set("ARIAD_URL", "https://proj.supabase.co");
  assertEquals(pkBaseUrl(), "https://proj.supabase.co/functions/v1/frp-proveedor-pk");
});

Deno.test("pkHeaders: incluye x-pk-internal y authorization cuando hay secretos", () => {
  Deno.env.set("ARIAD_SVC", "svc-key");
  Deno.env.set("ARIAD_ANON_KEY", "anon-key");
  Deno.env.set("PK_EDGE_SECRET", "sek");
  const h = pkHeaders();
  assertEquals(h["authorization"], "Bearer svc-key");
  assertEquals(h["apikey"], "anon-key");
  assertEquals(h["x-pk-internal"], "sek");
  assertEquals(h["content-type"], "application/json");
  Deno.env.delete("ARIAD_SVC");
  Deno.env.delete("ARIAD_ANON_KEY");
  Deno.env.delete("PK_EDGE_SECRET");
});

// ============ saludPk: pre-check con fetch simulado ============

Deno.test("saludPk: health ok:true -> ok true", async () => {
  const orig = globalThis.fetch;
  Deno.env.set("ARIAD_URL", "https://proj.supabase.co");
  Deno.env.delete("PK_EDGE_URL");
  globalThis.fetch = ((..._a: unknown[]) =>
    Promise.resolve(new Response(JSON.stringify({ ok: true, reason: null, provider: "pk" }), { status: 200 }))) as typeof fetch;
  try {
    const s = await saludPk();
    assertEquals(s.ok, true);
  } finally { globalThis.fetch = orig; }
});

Deno.test("saludPk: health ok:false provider_no_nodes -> ok false con reason", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = ((..._a: unknown[]) =>
    Promise.resolve(new Response(JSON.stringify({ ok: false, reason: "provider_no_nodes" }), { status: 200 }))) as typeof fetch;
  try {
    const s = await saludPk();
    assertEquals(s.ok, false);
    assertEquals(s.reason, "provider_no_nodes");
  } finally { globalThis.fetch = orig; }
});

Deno.test("saludPk: respuesta no-JSON -> ok false (no revienta)", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = ((..._a: unknown[]) =>
    Promise.resolve(new Response("502 Bad Gateway", { status: 502 }))) as typeof fetch;
  try {
    const s = await saludPk();
    assertEquals(s.ok, false);
  } finally { globalThis.fetch = orig; }
});
