// pk.test.ts — Pruebas EN SECO del conector PK V2 (sin red real: fetch simulado + mock).
// Correr: npx -y deno@2.1.4 test --allow-import supabase/functions/frp-proveedor-pk/pk.test.ts
// Cubre: selfTest AES, los 7 casos del mock, y el camino real CKS→QRA→RST contra un relay2 SIMULADO (AES fiel).
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  AesRelay, MockProvider, PkProvider, ProviderError, selfTest, type PkConfig,
} from "./_shared/pk.ts";

const KEY = "rflqlmjnjnckjscnbsbllnllljjnkj66";
const IV = "rflqlmffffffffff";
const te = new TextEncoder();
const aes = new AesRelay(te.encode(KEY), te.encode(IV));

function cfg(over: Partial<PkConfig> = {}): PkConfig {
  return {
    url: "https://relay2.test/relay2.php", usuario: "u@test", password: "p",
    aesKey: KEY, aesIv: IV, serviceId: "3", timeoutMs: 5000, maxVueltas: 1,
    precioCredito: 1, moneda: "PEN", tokenTtlSegundos: 300, ...over,
  };
}

/** Relay2 simulado: decide la respuesta por el primer parámetro del form (login/CKS/QRA/RST). */
function stubRelay(plan: {
  login?: string;              // texto crudo de la respuesta de login (p.ej. "^2" o "Incorrect Username or Password")
  cksJson?: unknown;           // objeto a cifrar como respuesta del CKS
  qraJson?: unknown;           // objeto a cifrar como respuesta del QRA
  rst?: string;                // "sukses"<token-plano> | "failed<motivo>" | otro
}): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async (_input, init) => {
    const body = String(init?.body ?? "");
    const text = async (s: string) => new Response(s, { status: 200 });
    if (body.startsWith("CKS=")) return text(await aes.encrypt(JSON.stringify(plan.cksJson ?? { status: true, messages: ["node1"] })));
    if (body.startsWith("QRA=")) return text(await aes.encrypt(JSON.stringify(plan.qraJson ?? { status: true, messages: ["ok"] })));
    if (body.startsWith("RST=")) {
      const r = plan.rst ?? ("sukses" + (await aes.encrypt("FRPTOKEN-OK")));
      return text(r);
    }
    // login/saldo
    return text(plan.login ?? "^2");
  };
}

function withFetch<T>(stub: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const orig = globalThis.fetch;
  globalThis.fetch = stub as typeof fetch;
  return fn().finally(() => { globalThis.fetch = orig; });
}

const REQ = { ordenId: "o1", servicio: "xiaomi_frp", serial: "SER", modelo: "lake_global", mitoken: "MIT", pcinfo: { ip: "1.2.3.4", host: "PC", ciudad: "Lima", pais: "PE", os: "Win11" } };

// --- 0) AES de referencia del binario ---
Deno.test("selfTest AES conocido (serviceid=3)", async () => { await selfTest(); });

// --- Mock: 7 casos ---
Deno.test("mock OK: entrega token", async () => {
  const r = await new MockProvider({ creditos: 2 }).autorizar(REQ);
  assert(r.token.startsWith("MOCK-"));
  assertEquals(r.proveedor, "mock");
});
Deno.test("mock sin saldo -> PK_NO_CREDIT", async () => {
  await assertReject(() => new MockProvider({ creditos: 0 }).autorizar(REQ), "PK_NO_CREDIT");
});
Deno.test("mock token vacío -> PK_EMPTY_TOKEN", async () => {
  await assertReject(() => new MockProvider({ tokenVacio: true }).autorizar(REQ), "PK_EMPTY_TOKEN");
});
Deno.test("mock MDM/rechazo -> PK_GATEWAY_REJECTED (no reintentable)", async () => {
  const e = await assertReject(() => new MockProvider({ rstFailed: "MDM locked" }).autorizar(REQ), "PK_GATEWAY_REJECTED");
  assertEquals(e.retryable, false);
});
Deno.test("mock timeout -> PK_TIMEOUT (reintentable)", async () => {
  const e = await assertReject(() => new MockProvider({ timeout: true }).autorizar(REQ), "PK_TIMEOUT");
  assertEquals(e.retryable, true);
});
Deno.test("mock sin nodos -> PK_NO_NODES", async () => {
  await assertReject(() => new MockProvider({ sinNodos: true }).autorizar(REQ), "PK_NO_NODES");
});
Deno.test("mock doble pedido del mismo lote: el adaptador NO deduplica (lo hace frp_autorizar); 2 llamadas -> 2 tokens", async () => {
  const m = new MockProvider({ creditos: 5 });
  const a = await m.autorizar(REQ); const b = await m.autorizar(REQ);
  assert(a.token !== b.token);  // la idempotencia por lote es de frp_autorizar (liberacion_reservar), no del adaptador
});

// --- Mock health ---
Deno.test("mock health ok", async () => {
  assertEquals((await new MockProvider().saludDetalle()).reason, "ok");
});
Deno.test("mock health sin nodos -> provider_no_nodes", async () => {
  assertEquals((await new MockProvider({ sinNodos: true }).saludDetalle()).reason, "provider_no_nodes");
});

// --- PK real contra relay2 SIMULADO (AES fiel) ---
Deno.test("PK health: clúster caído -> provider_no_nodes (caso de HOY)", async () => {
  const s = await withFetch(stubRelay({ cksJson: { status: false, messages: "3All servers are off or not ready" } }),
    () => new PkProvider(cfg()).saludDetalle());
  assertEquals(s.ok, false);
  assertEquals(s.reason, "provider_no_nodes");
  assertEquals(s.saldo, 2);
});
Deno.test("PK health: login malo -> provider_auth", async () => {
  const s = await withFetch(stubRelay({ login: "Incorrect Username or Password" }),
    () => new PkProvider(cfg()).saludDetalle());
  assertEquals(s.reason, "provider_auth");
});
Deno.test("PK autorizar OK: CKS->QRA->RST sukses -> token descifrado", async () => {
  const r = await withFetch(stubRelay({}), () => new PkProvider(cfg()).autorizar(REQ));
  assertEquals(r.token, "FRPTOKEN-OK");
  assertEquals(r.proveedor, "pk");
  assertEquals(r.referencia, "node1");
});
Deno.test("PK autorizar token vacío -> PK_EMPTY_TOKEN", async () => {
  await withFetch(stubRelay({ rst: "sukses" + (await aes.encrypt("")) }),
    () => assertReject(() => new PkProvider(cfg()).autorizar(REQ), "PK_EMPTY_TOKEN"));
});
Deno.test("PK autorizar failed (MDM) -> PK_GATEWAY_REJECTED", async () => {
  await withFetch(stubRelay({ rst: "failedDEVICE MDM LOCKED" }),
    () => assertReject(() => new PkProvider(cfg()).autorizar(REQ), "PK_GATEWAY_REJECTED"));
});
Deno.test("PK autorizar sin nodos (clúster caído) -> PK_NO_NODES", async () => {
  await withFetch(stubRelay({ cksJson: { status: false, messages: "3All servers are off or not ready" } }),
    () => assertReject(() => new PkProvider(cfg()).autorizar(REQ), "PK_NO_NODES"));
});

// --- Edge handler: health mock + autorizar apagado ---
Deno.test("handler: health (mock) ok:true", async () => {
  (globalThis as { __PK_TEST__?: boolean }).__PK_TEST__ = true;
  const { handler } = await import("./index.ts");
  const res = await handler(new Request("https://edge.test/health", { method: "GET" }));
  const j = await res.json();
  assertEquals(j.ok, true);
  assertEquals(j.pk_enabled, false);
});
Deno.test("handler: autorizar en modo pk apagado -> proveedor_apagado", async () => {
  (globalThis as { __PK_TEST__?: boolean }).__PK_TEST__ = true;
  (globalThis as { Deno: { env: { set(k: string, v: string): void } } }).Deno.env.set("PK_MODO", "pk");
  const { handler } = await import("./index.ts");
  const res = await handler(new Request("https://edge.test/", { method: "POST", body: JSON.stringify(REQ) }));
  assertEquals(res.status, 409);
  assertEquals((await res.json()).error, "proveedor_apagado");
  (globalThis as { Deno: { env: { delete(k: string): void } } }).Deno.env.delete("PK_MODO");
});

async function assertReject(fn: () => Promise<unknown>, code: string): Promise<ProviderError> {
  try { await fn(); } catch (e) {
    assert(e instanceof ProviderError, `no es ProviderError: ${e}`);
    assertEquals((e as ProviderError).code, code);
    return e as ProviderError;
  }
  throw new Error(`se esperaba ProviderError ${code} y no hubo excepción`);
}
