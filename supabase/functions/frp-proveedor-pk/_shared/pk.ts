/**
 * frp-proveedor-pk/_shared/pk.ts — Proveedor FRP (PK V2 relay2.php) + Mock.
 * Portado de D:\reverse_engineering\projects\PKUnlocker_provider\03_ADAPTADOR.ts (V2, 23-nov-2026),
 * con un método `saludDetalle()` añadido por Ari-Web para /health/pk ({ok,reason,detail}).
 * EN SECO. No se despliega sin OK de Peter. Credenciales SOLO de secrets; nunca loguear user/pass/token.
 *
 * Reglas:
 *  - Nunca loguear usuario, contraseña ni token.
 *  - Nunca devolver el token al cliente más de una vez.
 *  - Un token = una orden. No reintentar un RST exitoso.
 */

declare const Deno:
  | { env: { get(k: string): string | undefined }; exit(code?: number): never }
  | undefined;
declare const process: {
  env: Record<string, string | undefined>;
  exit(code?: number): never;
};

// ---------------------------------------------------------------------------
// Tipos públicos
// ---------------------------------------------------------------------------

export interface PcInfo {
  ip: string;
  host: string;
  ciudad: string;
  pais: string;
  os: string;
}

export interface Cotizacion {
  servicio: string;
  moneda: string;
  costo: number;
  disponible: boolean;
  detalle?: string;
}

export interface AutorizacionRequest {
  ordenId: string;
  servicio: string;        // "xiaomi_frp"
  serial: string;
  modelo: string;
  mitoken: string;
  pcinfo: PcInfo;
}

export interface AutorizacionResult {
  token: string;
  expiraEnSegundos: number;
  proveedor: string;
  referencia?: string;
}

/** Salud detallada para /health/pk: {ok,reason,detail}. reason ∈ ok|provider_auth|provider_no_nodes|provider_network|provider_error */
export interface SaludDetalle {
  ok: boolean;
  reason: string;
  detail: string;
  saldo?: number;
}

export interface ProveedorFrp {
  codigo: string;
  salud(): Promise<boolean>;
  saludDetalle(): Promise<SaludDetalle>;
  saldo(): Promise<number>;
  cotizar(servicio: string): Promise<Cotizacion>;
  autorizar(req: AutorizacionRequest): Promise<AutorizacionResult>;
  cancelar?(ordenExterna: string): Promise<void>;
}

export class ProviderError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = false,
    public readonly detalle?: unknown,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

// ---------------------------------------------------------------------------
// Utilidades de cifrado (AES-256-CBC + PKCS7 + Base64)
// WebCrypto aplica/quita PKCS#7 solo en AES-CBC (igual que PaddingMode.PKCS7 de .NET).
// ---------------------------------------------------------------------------

const te = new TextEncoder();
const td = new TextDecoder();

function b64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function b64utf8(text: string): string {
  return b64(te.encode(text));
}

export class AesRelay {
  private keyPromise?: Promise<CryptoKey>;

  constructor(private readonly keyBytes: Uint8Array, private readonly iv: Uint8Array) {}

  private key(): Promise<CryptoKey> {
    if (!this.keyPromise) {
      this.keyPromise = crypto.subtle.importKey(
        "raw",
        this.keyBytes as unknown as BufferSource,
        { name: "AES-CBC" },
        false,
        ["encrypt", "decrypt"],
      );
    }
    return this.keyPromise;
  }

  async encrypt(text: string): Promise<string> {
    const ct = await crypto.subtle.encrypt(
      { name: "AES-CBC", iv: this.iv as unknown as BufferSource },
      await this.key(),
      te.encode(text) as unknown as BufferSource,
    );
    return b64(new Uint8Array(ct));
  }

  async decrypt(b64Text: string): Promise<string> {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-CBC", iv: this.iv as unknown as BufferSource },
      await this.key(),
      unb64(b64Text.trim().replace(/ /g, "+")) as unknown as BufferSource,
    );
    return td.decode(new Uint8Array(pt));
  }
}

// ---------------------------------------------------------------------------
// Implementación PK (V2, relay2.php)
// ---------------------------------------------------------------------------

export interface PkConfig {
  url: string;
  usuario: string;
  password: string;
  aesKey: string;
  aesIv: string;
  serviceId: string;
  timeoutMs: number;
  maxVueltas: number;
  precioCredito: number;
  moneda: string;
  tokenTtlSegundos: number;
}

interface ResumenPk {
  status: boolean;
  messages: string[] | string;
}

export class PkProvider implements ProveedorFrp {
  readonly codigo = "pk";
  private readonly aes: AesRelay;

  constructor(private readonly cfg: PkConfig) {
    this.aes = new AesRelay(te.encode(cfg.aesKey), te.encode(cfg.aesIv));
  }

  static fromEnv(creds?: { usuario?: string; password?: string }): PkProvider {
    const env = (k: string, d = ""): string =>
      (typeof Deno !== "undefined" ? Deno.env.get(k) : process.env[k]) ?? d;

    return new PkProvider({
      url: env("PK_RELAY_URL", "https://pkunlocker.site/lalieur/relay2.php"),
      usuario: creds?.usuario || env("PK_USER"),     // store del panel (frp_cred_motor('pk')) primero; fallback a env
      password: creds?.password || env("PK_PASS"),
      aesKey: env("PK_AES_KEY", ""),   // SIN default: la clave sale solo de secrets
      aesIv: env("PK_AES_IV", ""),
      serviceId: env("PK_SERVICE_ID", "3"),
      timeoutMs: Number(env("PK_TIMEOUT_MS", "20000")),
      maxVueltas: Number(env("PK_MAX_VUELTAS", "2")),
      precioCredito: Number(env("PK_PRECIO_CREDITO", "1")),
      moneda: env("PK_MONEDA", "PEN"),
      tokenTtlSegundos: Number(env("PK_TOKEN_TTL", "300")),
    });
  }

  private async post(form: string): Promise<string> {
    let res: Response;
    try {
      res = await fetch(this.cfg.url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
      });
    } catch (e) {
      throw new ProviderError("PK_TIMEOUT", "no se pudo contactar al proveedor", true, e);
    }
    if (!res.ok) {
      throw new ProviderError(`PK_HTTP_${res.status}`, `HTTP ${res.status}`, res.status >= 500);
    }
    return await res.text();
  }

  private q(s: string): string {
    return encodeURIComponent(s);
  }

  /** Valida credenciales y devuelve el saldo en créditos. */
  async saldo(): Promise<number> {
    const body = `username=${this.q(this.cfg.usuario)}&password=${this.q(this.cfg.password)}`;
    const text = await this.post(body);
    if (!text.startsWith("^")) {
      throw new ProviderError("PK_AUTH_FAILED", text.trim().slice(0, 200));
    }
    const n = Number(text.slice(1).trim());
    if (!Number.isFinite(n)) throw new ProviderError("PK_BAD_BALANCE", text.slice(0, 80));
    return n;
  }

  async salud(): Promise<boolean> {
    try { await this.saldo(); return true; } catch { return false; }
  }

  /** /health/pk: login + CKS. Devuelve {ok,reason,detail} sin gastar crédito. */
  async saludDetalle(): Promise<SaludDetalle> {
    let saldo: number;
    try {
      saldo = await this.saldo();
    } catch (e) {
      const code = e instanceof ProviderError ? e.code : "";
      const reason = code === "PK_TIMEOUT" || code.startsWith("PK_HTTP_") ? "provider_network" : "provider_auth";
      return { ok: false, reason, detail: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
    }
    try {
      const nodos = await this.nodos();
      return { ok: true, reason: "ok", detail: `${nodos.length} nodo(s) activos`, saldo };
    } catch (e) {
      if (e instanceof ProviderError && e.code === "PK_NO_NODES") {
        return { ok: false, reason: "provider_no_nodes", detail: String(e.message).slice(0, 200), saldo };
      }
      const code = e instanceof ProviderError ? e.code : "";
      const reason = code === "PK_TIMEOUT" || code.startsWith("PK_HTTP_") ? "provider_network" : "provider_error";
      return { ok: false, reason, detail: (e instanceof Error ? e.message : String(e)).slice(0, 200), saldo };
    }
  }

  async cotizar(servicio: string): Promise<Cotizacion> {
    if (servicio !== "xiaomi_frp") {
      return { servicio, moneda: this.cfg.moneda, costo: 0, disponible: false,
        detalle: "PK solo expone serviceid=3 (Xiaomi FRP)" };
    }
    const saldo = await this.saldo();
    return { servicio, moneda: this.cfg.moneda, costo: this.cfg.precioCredito,
      disponible: saldo > 0, detalle: `Saldo proveedor: ${saldo} créditos` };
  }

  /** Lista de nodos del clúster (CKS). */
  private async nodos(): Promise<string[]> {
    const cks = this.q(await this.aes.encrypt(`serviceid=${this.cfg.serviceId}`));
    const text = await this.post(`CKS=${cks}`);
    let resumen: ResumenPk;
    try {
      resumen = JSON.parse(await this.aes.decrypt(text));
    } catch (e) {
      throw new ProviderError("PK_BAD_RESPONSE", "CKS no descifrable", false, e);
    }
    if (!resumen.status) {
      throw new ProviderError("PK_NO_NODES", String(resumen.messages), true);
    }
    const lista = Array.isArray(resumen.messages) ? resumen.messages : [String(resumen.messages)];
    if (lista.length === 0) throw new ProviderError("PK_NO_NODES", "lista vacía", true);
    return lista;
  }

  async autorizar(req: AutorizacionRequest): Promise<AutorizacionResult> {
    if (req.servicio !== "xiaomi_frp") throw new ProviderError("PK_SERVICIO_NO_SOPORTADO", req.servicio);
    if (!req.mitoken) throw new ProviderError("DEVICE_BLOB_INVALID", "MiToken vacío");
    if (!req.modelo) throw new ProviderError("DEVICE_BLOB_INVALID", "modelo vacío");

    const blob = b64utf8(JSON.stringify({
      productName: "XIAOMI GLOBAL",
      deviceName: req.modelo,
      token: req.mitoken,
    }));
    const pc = this.pcinfo(req.pcinfo);
    const nodos = await this.nodos();

    let ultimoError: ProviderError | undefined;

    for (let vuelta = 0; vuelta < this.cfg.maxVueltas; vuelta++) {
      for (const nodo of nodos) {
        try {
          const qraBody =
            `username=${this.cfg.usuario}&password=${this.cfg.password}` +
            `&serviceid=${this.cfg.serviceId}&blob=${this.q(blob)}` +
            `&serverid=${nodo}&pcinfo=${this.q(pc)}`;
          const qraText = await this.post(`QRA=${this.q(await this.aes.encrypt(qraBody))}`);
          const qra: ResumenPk = JSON.parse(await this.aes.decrypt(qraText));
          if (!qra.status) {
            ultimoError = new ProviderError("PK_NODE_REJECTED", String(qra.messages), true);
            continue;
          }

          const rstBody =
            `username=${this.cfg.usuario}&password=${this.cfg.password}` +
            `&serverid=${nodo}&serviceid=${this.cfg.serviceId}` +
            `&configblob=${this.q(blob)}`;
          const rstText = await this.post(`RST=${this.q(await this.aes.encrypt(rstBody))}`);

          if (rstText.startsWith("sukses")) {
            const token = await this.aes.decrypt(rstText.slice("sukses".length));
            if (!token) throw new ProviderError("PK_EMPTY_TOKEN", "token vacío");
            return { token, expiraEnSegundos: this.cfg.tokenTtlSegundos, proveedor: this.codigo, referencia: nodo };
          }
          if (rstText.startsWith("failed")) {
            throw new ProviderError("PK_GATEWAY_REJECTED", rstText.slice("failed".length), false);
          }
          throw new ProviderError("PK_UNKNOWN_RESPONSE", rstText.slice(0, 120));
        } catch (e) {
          if (e instanceof ProviderError) {
            if (!e.retryable) throw e;
            ultimoError = e;
            continue;
          }
          ultimoError = new ProviderError("PK_UNEXPECTED", String(e), true, e);
        }
      }
    }

    throw ultimoError ?? new ProviderError("PK_NO_NODE", "sin nodos disponibles", true);
  }

  private pcinfo(p: PcInfo): string {
    return `IP:${p.ip}|PC Name:${p.host}|Location:${p.ciudad} ~ ${p.pais}|OS:${p.os}`;
  }
}

// ---------------------------------------------------------------------------
// Mock (para desarrollar con el clúster de PK caído). Flags para los casos de prueba.
// ---------------------------------------------------------------------------

export interface MockOpts {
  creditos?: number;
  sinNodos?: boolean;      // CKS "All servers off" -> provider_no_nodes
  tokenVacio?: boolean;    // RST sukses con token vacío -> PK_EMPTY_TOKEN
  rstFailed?: string;      // RST "failed<texto>" -> PK_GATEWAY_REJECTED (MDM/no soportado/rechazo)
  timeout?: boolean;       // simula corte de red
}

export class MockProvider implements ProveedorFrp {
  readonly codigo = "mock";
  private creditos: number;
  constructor(private readonly opts: MockOpts = {}) { this.creditos = opts.creditos ?? 100; }

  async salud(): Promise<boolean> { return !this.opts.timeout; }

  async saludDetalle(): Promise<SaludDetalle> {
    if (this.opts.timeout) return { ok: false, reason: "provider_network", detail: "mock timeout" };
    if (this.opts.sinNodos) return { ok: false, reason: "provider_no_nodes", detail: "All servers are off or not ready", saldo: this.creditos };
    return { ok: true, reason: "ok", detail: "mock 1 nodo", saldo: this.creditos };
  }

  async saldo(): Promise<number> {
    if (this.opts.timeout) throw new ProviderError("PK_TIMEOUT", "mock timeout", true);
    return this.creditos;
  }

  async cotizar(servicio: string): Promise<Cotizacion> {
    return { servicio, moneda: "PEN", costo: 1, disponible: this.creditos > 0, detalle: `Mock: ${this.creditos} créditos` };
  }

  async autorizar(req: AutorizacionRequest): Promise<AutorizacionResult> {
    if (!req.mitoken) throw new ProviderError("DEVICE_BLOB_INVALID", "MiToken vacío");
    if (this.opts.timeout) throw new ProviderError("PK_TIMEOUT", "mock timeout", true);
    if (this.opts.sinNodos) throw new ProviderError("PK_NO_NODES", "All servers are off or not ready", true);
    if (this.creditos <= 0) throw new ProviderError("PK_NO_CREDIT", "sin créditos");
    if (this.opts.rstFailed) throw new ProviderError("PK_GATEWAY_REJECTED", this.opts.rstFailed, false);
    if (this.opts.tokenVacio) throw new ProviderError("PK_EMPTY_TOKEN", "token vacío");
    this.creditos -= 1;
    return { token: "MOCK-" + crypto.randomUUID().toUpperCase(), expiraEnSegundos: 300, proveedor: this.codigo, referencia: "mock-node" };
  }
}

// ---------------------------------------------------------------------------
// Fábrica
// ---------------------------------------------------------------------------

export function getProvider(codigo?: string, creds?: { usuario?: string; password?: string }): ProveedorFrp {
  const c = codigo ??
    (typeof Deno !== "undefined" ? Deno.env.get("PK_MODO") : process.env["PK_MODO"]) ?? "mock";
  if (c === "pk") return PkProvider.fromEnv(creds);
  return new MockProvider();
}

// ---------------------------------------------------------------------------
// Autotest de criptografía (sin red): AES de referencia del binario PK.
// ---------------------------------------------------------------------------

export async function selfTest(): Promise<void> {
  const aes = new AesRelay(te.encode("rflqlmjnjnckjscnbsbllnllljjnkj66"), te.encode("rflqlmffffffffff"));
  const cifrado = await aes.encrypt("serviceid=3");
  const esperado = "a2YvAyg9767Y3qdby7GtnA==";
  if (cifrado !== esperado) throw new Error(`AES no coincide. obtenido=${cifrado} esperado=${esperado}`);
  const vuelta = await aes.decrypt(cifrado);
  if (vuelta !== "serviceid=3") throw new Error(`descifrado=${vuelta}`);
}
