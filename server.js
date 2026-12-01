import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { promises as fs } from "node:fs";
import { existsSync } from "node:fs";
import path from "node:path";
import { computeOrderHash, renderOrderComprobantePdf, renderOrderVerifyHtml } from "./server/comprobante/pdf.js";
import { archivoPrerender, cargarPrerender, cspConHuellas } from "./server/web/prerender.js";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import readline from "node:readline";
import nodemailer from "nodemailer";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import {
  appVersion,
  customerDeviceCookieName,
  customerDeviceMaxAgeSeconds,
  customerEmailVerificationExpiresMs,
  customerSessionCookieName,
  customerSessionMaxAgeSeconds,
  customerSessionVersion,
  deviceApprovalExpiresMs,
  deviceCookieName,
  deviceMaxAgeSeconds,
  maxFinalLogImageBytes,
  maxFinalLogImages,
  maxPaymentProofBytes,
  maxPaymentProofImages,
  maxPortalOrderRequestsPerWindow,
  maxPortalProofRequestsPerWindow,
  maxPortalRegisterRequestsPerWindow,
  maxPortalVerificationEmailRequestsPerWindow,
  maxOperatorLoginFailuresPerWindow,
  maxResetRequestsPerWindow,
  adminConfigSseHeartbeatMs,
  portalOrdersSseHeartbeatMs,
  portalRateLimitWindowMs,
  presenceWindowMs,
  presenceWriteIntervalMs,
  productionCustomerPortalBaseUrl,
  resetRequestWindowMs,
  resetTokenExpiresMs,
  sessionMaxAgeSeconds,
  sessionVersion,
  trustedDeviceVersion,
  turnstileSecret,
  turnstileSiteKey,
  customerModuleUrl,
  maxJsonBodyBytes,
  technicianSwapMs,
} from "./server/config/constants.js";
import {
  clientLinkSourceTypes,
  clientLinkSuggestionStatuses,
  countries,
  countryByFlagIso,
  customerStatuses,
  dailyAdjustmentTypes,
  dailyCloseStatuses,
  exchangeRateCountries,
  frpEligibilityCatalog,
  frpJobChecklistKeys,
  frpJobStatuses,
  frpMonthlyTiers,
  frpOrderChecklistKeys,
  frpOrderStatuses,
  frpPermissionKeys,
  frpProviderCostModes,
  frpProviderStatuses,
  frpQuantityTiers,
  frpServiceCode,
  frpWorkChannel,
  masterClientStatuses,
  paymentMethods,
  portalPhoneCountryHints,
  portalPublicServices,
  pricingModes,
  publicOrderStatuses,
  roleLabels,
  roles,
  services,
  ticketStatuses,
  workChannels,
} from "./server/config/catalog.js";
import { limaDateStamp, limaMonthStamp, nowIso } from "./server/core/dates.js";
import { moneyNumber, percentNumber } from "./server/core/money.js";
import { audit, createAuditEvent, pushAuditEvent } from "./server/core/audit.js";
import { cookieHeader, getCookie } from "./server/core/cookies.js";
import { parseJson, sendHtml, sendJson, sendNoContent, sendSseEvent } from "./server/core/http.js";
import {
  cleanName,
  cleanText,
  countryFromFlag,
  flagIsoFromRegionalIndicators,
  normalizeEmail,
  normalizeForMatch,
  normalizeWorkChannel,
  stripCountryFlags,
  validateOperatorPin,
  validatePassword,
} from "./server/core/validation.js";
import {
  classifyCostChange,
  computeProviderBaseline,
  defaultFrpPricingConfig,
  frpCurrentPricing,
  frpPriceBreakdown,
  frpDynamicMonthlyTiers,
  frpDynamicQuantityTiers,
  frpPricingSnapshot,
  frpProviderCostUsdt,
  normalizeFrpPricingConfig,
} from "./server/frp/pricing.js";
import { frpEligibilityResult, summarizeFrpEligibility } from "./server/frp/eligibility.js";
import { createFrpSerializers } from "./server/frp/serializers.js";
import { createFrpRoutes } from "./server/frp/frp-routes.js";
import { createPortalSerializers } from "./server/portal/serializers.js";
import { createPortalRoutes } from "./server/portal/portal-routes.js";
import { buildClientAppFrpPriceReport } from "./server/public/frp-prices.js";
import { createStorage } from "./server/db/storage.js";
import {
  customerSessionLookup,
  operatorLoginAttempt,
  operatorSessionDelete,
  operatorSessionLookup,
} from "./server/db/postgres-auth.js";
import { confirmPortalCustomerPostgres } from "./server/db/postgres-customer-admin.js";
import { insertAuditEvent } from "./server/db/postgres-audit.js";
import {
  cancelFrpJobPostgres,
  finalizeFrpJobDirectPostgres,
  finalizeFrpJobPostgres,
  markFrpJobReadyPostgres,
  reviewFrpJobPostgres,
  reviewFrpPaymentPostgres,
  takeFrpJobPostgres,
  takeNextFrpJobPostgres,
} from "./server/db/postgres-frp-core.js";
import {
  applySwitch as applyTechnicianSwitch,
  eligibleTechnicians,
  isActiveFrpTechnician,
  normalizeTechnicianRedirectorId,
  operatorTechnicianStatus,
  publicActiveTechnician,
  resolveActiveTechnician,
} from "./server/operator/technician.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Carga .env local (no versionado, solo desarrollo). Si el archivo existe,
// SUS valores ganan sobre el entorno de la maquina (p. ej. variables globales
// de Windows que apunten a otro proyecto). En produccion (Render) el .env no
// se despliega y mandan las envVars del servicio.
// Los tests inyectan ARIAD_SKIP_ENV_FILE=1 (via scripts/disable-env-file.mjs)
// para mantener su aislamiento con mocks y llaves explicitas.
// Nota: server/config/constants.js ya leyo process.env en el import de arriba;
// este loader cubre las variables leidas de aqui en adelante.
try {
  const envFile = path.join(__dirname, ".env");
  if (process.env.ARIAD_SKIP_ENV_FILE !== "1") {
    const envRaw = await fs.readFile(envFile, "utf8");
    for (const line of envRaw.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, name, rawValue] = match;
      let value = rawValue;
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      process.env[name] = value;
    }
  }
} catch {
  // Sin .env: se usan las variables del entorno.
}

const publicDir = path.join(__dirname, "public");
// SPA React-TS (vite build -> dist). Si el build existe, el servidor sirve la
// SPA para las rutas publicas nuevas y deja las rutas legacy (portal/cliente,
// admin, verificacion, manual) con sus HTML actuales hasta migrarlas.
const webDistDir = path.join(__dirname, "dist");
const webDistAvailable = existsSync(path.join(webDistDir, "index.html"));
// Pantallas que el build deja ya dibujadas (hoy, Ingresar) para que se vean antes
// de que cargue React. Sin build o sin ellas, queda vacio y todo sigue como antes.
const webPrerender = cargarPrerender(webDistDir);
const dataDir = process.env.ARIAD_DATA_DIR || path.join(__dirname, "data");
const cloudSyncAuditFile = path.join(dataDir, "cloud-sync-audit.jsonl");
const cloudSyncLedgerFile = path.join(dataDir, "cloud-sync-batches.json");
const port = Number(process.env.PORT || 4173);
const setupToken = process.env.ARIAD_SETUP_TOKEN || "";
const enableSetupPasswordReset = ["true", "1", "yes"].includes(String(process.env.ARIAD_ENABLE_SETUP_RESET || "").toLowerCase());
const ownerRecoveryEmail = normalizeEmail(process.env.ARIAD_OWNER_RECOVERY_EMAIL || "");
const publicBaseUrl = String(process.env.ARIAD_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, "");
const mailFrom = process.env.ARIAD_MAIL_FROM || '"AriadGSM Soporte" <soporte@ariadgsm.com>';
const customerPortalBaseUrl = resolveCustomerPortalBaseUrl();
const releaseCommit = releaseCommitFromEnv(process.env);
// CORTE de la base vieja de Erasmo (13-oct, OK Peter): la web lee SIEMPRE del
// proyecto A (sdarsjdwnuimjruthjwz). Si Render todavia tiene env viejas de B
// (duvpkpfivcnftxelgqtt), se ignoran. La publishable key de A es publica por diseno.
const supabaseProjectUrl = String(
  process.env.SUPABASE_URL && !String(process.env.SUPABASE_URL).includes("duvpkpfivcnftxelgqtt")
    ? process.env.SUPABASE_URL
    : "https://sdarsjdwnuimjruthjwz.supabase.co"
).replace(/\/+$/, "");
const supabaseRestUrl = `${supabaseProjectUrl}/rest/v1`;
const latestClientVersionRpcUrl = `${supabaseRestUrl}/rpc/get_latest_client_version`;
// CORTE PARCIAL (14-oct, OK Peter): todo lee de A MENOS los precios del ALQUILER
// de herramientas, que todavia viven en B (duvpkpfivcnftxelgqtt) y se migran
// pronto a una sola web. La publishable/anon key de B es publica por diseno.
const supabaseProjectUrlB = String(
  process.env.ARIAD_SUPABASE_B_URL || "https://duvpkpfivcnftxelgqtt.supabase.co"
).replace(/\/+$/, "");
const supabaseRestUrlB = `${supabaseProjectUrlB}/rest/v1`;
const supabaseAnonKeyB = String(
  process.env.ARIAD_SUPABASE_B_ANON_KEY ||
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR1dnBrcGZpdmNuZnR4ZWxncXR0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgyMDY1NzAsImV4cCI6MjA5Mzc4MjU3MH0.ecIzn_Zd1xf7hfSwYYKKN9XMWY4TbcA9jamuhBO3L60"
).trim();
const latestClientVersionCacheTtlMs = 5 * 60 * 1000;
const clientAppPriceCacheTtlMs = 5 * 1000;
let latestClientVersionCache = { info: null, expiresAt: 0 };
let clientAppPriceReportCache = { report: null, expiresAt: 0 };
let warnedMissingSupabaseAnonKey = false;
let warnedMissingSupabaseAnonKeyForPrices = false;
const portalOrderStreams = new Map();
// QUE: streams SSE del panel operador FRP. Map<userId, Set<stream>>.
// Multiples streams por user son validos (laptop + movil del mismo operador).
// Spec operador-frp-express.md §5.2 + AC #9, #13, #36. Patron clonado del
// SSE del cliente (portalOrderStreams) para mantener consistencia.
const frpOpsStreams = new Map();
// Sub-commit 15a.2: streams SSE del canal admin-config (broadcast). A diferencia
// de portalOrderStreams (per-client) y frpOpsStreams (per-user), este Set es
// GLOBAL — los datos que viajan (cambio de tasa, toggle de método de pago)
// son públicos por igual a todos los clientes online. Sin filtrado per-client.
// Spec: docs/specs/cliente/panel-1-metodo-de-pago.md §5 (cajones en vivo).
const adminConfigStreams = new Set();
const cloudSyncSignatureHeader = "x-ariadgsm-signature";
const cloudSyncTimestampHeader = "x-ariadgsm-timestamp";
const cloudSyncRateLimitWindowMs = 60_000;
const cloudSyncRateLimitPerMinute = Math.max(
  1,
  Number(process.env.ARIADGSM_CLOUD_SYNC_RATE_LIMIT_PER_MINUTE || 60)
);
const cloudSyncRateBuckets = new Map();
const cloudSyncAuditRateLimitPerMinute = Math.max(
  1,
  Number(process.env.ARIADGSM_CLOUD_AUDIT_RATE_LIMIT_PER_MINUTE || 10)
);
const cloudSyncAuditRateBuckets = new Map();
const cloudSyncAuditTimestampSkewMs = 5 * 60 * 1000;
const publicCampaignEventRateLimitPerMinute = Math.max(
  3,
  Number(process.env.ARIADGSM_PUBLIC_CAMPAIGN_RATE_LIMIT_PER_MINUTE || 30)
);
const publicCampaignEventRateWindowMs = 60_000;
const publicCampaignEventRateBuckets = new Map();
const publicCampaignParamKeys = [
  "src",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "fbclid",
];
const publicCampaignEventTypes = new Set([
  "landing_view",
  "download_click",
  "whatsapp_click",
  "manual_click",
]);

const cloudflareTurnstileOrigin = "https://challenges.cloudflare.com";
const turnstileEnabled = Boolean(turnstileSiteKey && turnstileSecret);
const isProduction = process.env.NODE_ENV === "production";
// No se permiten estilos ni scripts en linea, salvo los dos bloques exactos de
// las pantallas ya dibujadas, autorizados por su huella (server/web/prerender.js).
const baseCsp = cspConHuellas([
  "default-src 'self'",
  `script-src 'self'${turnstileEnabled ? ` ${cloudflareTurnstileOrigin}` : ""}`,
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  // La SPA habla directo con Supabase (auth + Edge Functions de
  // AriadDesbloqueador en sdarsjdwnuimjruthjwz) y el backend con el proyecto
  // de AriadGSM Cliente (duvpkpfivcnftxelgqtt): el ALQUILER de herramientas
  // todavía depende de B por la web (se migra pronto a una sola web).
  "connect-src 'self' https://sdarsjdwnuimjruthjwz.supabase.co https://duvpkpfivcnftxelgqtt.supabase.co",
  `frame-src ${turnstileEnabled ? cloudflareTurnstileOrigin : "'none'"}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; "), webPrerender);
const allowedApiHosts = new Set([
  "ariadgsm.com",
  "www.ariadgsm.com",
  "ops.ariadgsm.com",
  "ariadgsm-ops.onrender.com",
]);

function isAllowedApiOrigin(req) {
  const allowed = new Set(allowedApiHosts);
  if (!isProduction) {
    allowed.add("localhost");
    allowed.add("127.0.0.1");
  }
  const candidate = req.headers.origin || req.headers.referer;
  if (!candidate) return false;
  try {
    return allowed.has(new URL(candidate).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function safeTokenEquals(left, right) {
  const leftBuffer = Buffer.from(String(left || ""), "utf8");
  const rightBuffer = Buffer.from(String(right || ""), "utf8");
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function getExpectedCloudAgentToken() {
  return String(
    process.env.OPERATIVA_AGENT_KEY ||
    process.env.OPERATIVA_AGENT_TOKEN ||
    process.env.ARIADGSM_CLOUD_TOKEN ||
    ""
  ).trim();
}

function getPresentedCloudAgentToken(req) {
  const authorization = String(req.headers.authorization || "").trim();
  if (/^bearer\s+/i.test(authorization)) {
    return authorization.replace(/^bearer\s+/i, "").trim();
  }
  return String(
    req.headers["x-operativa-agent-token"] ||
    req.headers["x-ariadgsm-agent-token"] ||
    ""
  ).trim();
}

function cloudSyncBodyHash(rawBody) {
  return crypto.createHash("sha256").update(rawBody).digest("hex");
}

function cloudSyncSignatureForBody(rawBody, secret) {
  const digest = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${digest}`;
}

function verifyCloudSyncSignature(rawBody, signatureHeader, secret) {
  const signature = String(signatureHeader || "").trim();
  if (!secret || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  return safeTokenEquals(signature.toLowerCase(), cloudSyncSignatureForBody(rawBody, secret));
}

function consumeCloudSyncRate(agentToken) {
  const now = Date.now();
  const key = hashToken(agentToken || "anonymous");
  const current = cloudSyncRateBuckets.get(key);
  if (!current || now >= current.resetAt) {
    const resetAt = now + cloudSyncRateLimitWindowMs;
    cloudSyncRateBuckets.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: cloudSyncRateLimitPerMinute - 1, resetAt };
  }
  if (current.count >= cloudSyncRateLimitPerMinute) {
    return { allowed: false, remaining: 0, resetAt: current.resetAt };
  }
  current.count += 1;
  return { allowed: true, remaining: cloudSyncRateLimitPerMinute - current.count, resetAt: current.resetAt };
}

function consumeCloudSyncAuditRate(agentToken) {
  const now = Date.now();
  const key = hashToken(`audit:${agentToken || "anonymous"}`);
  const current = cloudSyncAuditRateBuckets.get(key);
  if (!current || now >= current.resetAt) {
    const resetAt = now + cloudSyncRateLimitWindowMs;
    cloudSyncAuditRateBuckets.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: cloudSyncAuditRateLimitPerMinute - 1, resetAt };
  }
  if (current.count >= cloudSyncAuditRateLimitPerMinute) {
    return { allowed: false, remaining: 0, resetAt: current.resetAt };
  }
  current.count += 1;
  return { allowed: true, remaining: cloudSyncAuditRateLimitPerMinute - current.count, resetAt: current.resetAt };
}

function consumePublicCampaignEventRate(req) {
  const now = Date.now();
  const key = hashToken(clientIp(req));
  const current = publicCampaignEventRateBuckets.get(key);
  if (!current || now >= current.resetAt) {
    const resetAt = now + publicCampaignEventRateWindowMs;
    publicCampaignEventRateBuckets.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: publicCampaignEventRateLimitPerMinute - 1, resetAt };
  }
  if (current.count >= publicCampaignEventRateLimitPerMinute) {
    return { allowed: false, remaining: 0, resetAt: current.resetAt };
  }
  current.count += 1;
  return { allowed: true, remaining: publicCampaignEventRateLimitPerMinute - current.count, resetAt: current.resetAt };
}

function publicCampaignParams(source = {}) {
  const params = {};
  for (const key of publicCampaignParamKeys) {
    const raw = source?.[key];
    const value = cleanText(typeof raw === "string" ? raw : "", 180);
    if (value) params[key] = value;
  }
  return params;
}

function normalizePublicCampaignEvent(input, req) {
  const eventType = cleanText(input?.eventType, 40).toLowerCase();
  const normalizedType = publicCampaignEventTypes.has(eventType) ? eventType : "";
  return {
    eventType: normalizedType,
    sessionId: cleanText(input?.sessionId, 80),
    component: cleanText(input?.component, 80),
    destination: cleanText(input?.destination, 300),
    url: cleanText(input?.url, 300),
    referrer: cleanText(input?.referrer, 300),
    campaign: publicCampaignParams(input?.campaign),
    ipHash: hashToken(clientIp(req)),
    userAgent: cleanText(req.headers["user-agent"] || "unknown", 180),
    createdAt: nowIso(),
  };
}

async function handlePublicCampaignEvent(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Metodo no permitido." });
  }
  const rate = consumePublicCampaignEventRate(req);
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(Math.ceil((rate.resetAt - Date.now()) / 1000)));
    return sendJson(res, 429, { error: "rate_limited" });
  }
  const input = await parseJson(req);
  const detail = normalizePublicCampaignEvent(input, req);
  if (!detail.eventType) {
    return sendJson(res, 400, { error: "Evento de campana invalido." });
  }
  if (!Object.keys(detail.campaign).length) {
    return sendJson(res, 202, { ok: true, ignored: true });
  }
  await persistAuditEventOnly(
    createAuditEvent(null, "PUBLIC_CAMPAIGN_EVENT", detail.sessionId || detail.eventType, detail),
    { label: "public_campaign_event" }
  );
  return sendJson(res, 202, { ok: true });
}

function canonicalCloudAuditQuery(searchParams) {
  const entries = [];
  for (const [key, value] of searchParams.entries()) {
    entries.push([key, value]);
  }
  entries.sort(([leftKey, leftValue], [rightKey, rightValue]) => {
    if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1;
    if (leftValue === rightValue) return 0;
    return leftValue < rightValue ? -1 : 1;
  });
  return entries
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

function cloudAuditSigningInput(method, pathname, canonicalQuery, timestamp) {
  return [String(method || "GET").toUpperCase(), pathname, canonicalQuery, timestamp].join("\n");
}

function verifyCloudAuditSignature(req, requestUrl, secret) {
  const timestamp = String(req.headers[cloudSyncTimestampHeader] || "").trim();
  if (!timestamp) return { ok: false, error: "timestamp_missing" };
  const timestampMs = Date.parse(timestamp);
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > cloudSyncAuditTimestampSkewMs) {
    return { ok: false, error: "timestamp_invalid" };
  }
  const signatureHeader = String(req.headers[cloudSyncSignatureHeader] || "").trim();
  if (!signatureHeader) return { ok: false, error: "signature_missing" };
  const canonicalQuery = canonicalCloudAuditQuery(requestUrl.searchParams);
  const input = cloudAuditSigningInput(req.method, requestUrl.pathname, canonicalQuery, timestamp);
  if (!verifyCloudSyncSignature(Buffer.from(input, "utf8"), signatureHeader, secret)) {
    return { ok: false, error: "signature_invalid" };
  }
  return { ok: true };
}

function parseCloudAuditQuery(requestUrl) {
  const rawLimit = Number(requestUrl.searchParams.get("limit") || 100);
  const limit = Math.min(1000, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 100));
  const verdict = String(requestUrl.searchParams.get("verdict") || "").trim().toLowerCase();
  const since = String(requestUrl.searchParams.get("since") || "").trim();
  if (verdict && !["new", "duplicate", "rejected"].includes(verdict)) {
    const err = new Error("verdict invalido");
    err.status = 400;
    throw err;
  }
  let sinceMs = 0;
  if (since) {
    sinceMs = Date.parse(since);
    if (!Number.isFinite(sinceMs)) {
      const err = new Error("since invalido");
      err.status = 400;
      throw err;
    }
  }
  return { limit, verdict, since, sinceMs };
}

function publicCloudAuditEntry(entry) {
  const verdict = ["new", "duplicate", "rejected"].includes(entry?.verdict) ? entry.verdict : "rejected";
  return {
    lote_id: String(entry?.lote_id || ""),
    agent_id: String(entry?.agent_id || ""),
    timestamp: String(entry?.timestamp || ""),
    hash_body: String(entry?.hash || entry?.bodyHash || ""),
    verdict,
    error_code: verdict === "rejected" ? String(entry?.reason || "") : "",
  };
}

async function readCloudSyncAuditEntries({ limit, verdict, sinceMs }) {
  const entries = [];
  try {
    await fs.access(cloudSyncAuditFile);
  } catch (error) {
    if (error?.code === "ENOENT") return entries;
    throw error;
  }

  const stream = createReadStream(cloudSyncAuditFile, { encoding: "utf8" });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const publicEntry = publicCloudAuditEntry(parsed);
    if (!publicEntry.lote_id || !publicEntry.timestamp || !publicEntry.hash_body) continue;
    if (verdict && publicEntry.verdict !== verdict) continue;
    if (sinceMs) {
      const entryMs = Date.parse(publicEntry.timestamp);
      if (!Number.isFinite(entryMs) || entryMs < sinceMs) continue;
    }
    entries.push(publicEntry);
    if (entries.length > limit) entries.shift();
  }
  return entries;
}

async function handleCloudSyncAuditApi(req, res) {
  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "Metodo no permitido." });
  }

  const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  let query;
  try {
    query = parseCloudAuditQuery(requestUrl);
  } catch (error) {
    return sendJson(res, error.status || 400, { error: error.message || "Consulta invalida." });
  }

  const expectedToken = getExpectedCloudAgentToken();
  if (!expectedToken) {
    return sendJson(res, 503, { error: "cloud_sync_not_configured" });
  }
  const auth = verifyCloudAuditSignature(req, requestUrl, expectedToken);
  if (!auth.ok) {
    return sendJson(res, 401, { error: auth.error });
  }

  const rate = consumeCloudSyncAuditRate(expectedToken);
  res.setHeader("X-RateLimit-Limit", String(cloudSyncAuditRateLimitPerMinute));
  res.setHeader("X-RateLimit-Remaining", String(rate.remaining));
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000))));
    return sendJson(res, 429, { error: "rate_limited" });
  }

  const entries = await readCloudSyncAuditEntries(query);
  return sendJson(res, 200, entries);
}

async function readRawRequestBody(req, maxBytes = maxJsonBodyBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error("La solicitud es demasiado grande.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readCloudSyncLedger() {
  try {
    const raw = await fs.readFile(cloudSyncLedgerFile, "utf8");
    const parsed = JSON.parse(raw);
    return {
      batches: Array.isArray(parsed.batches) ? parsed.batches : [],
    };
  } catch (error) {
    if (error?.code === "ENOENT") return { batches: [] };
    throw error;
  }
}

async function writeCloudSyncLedger(ledger) {
  await fs.mkdir(dataDir, { recursive: true });
  const body = JSON.stringify({ batches: ledger.batches.slice(0, 500) }, null, 2);
  await fs.writeFile(cloudSyncLedgerFile, `${body}\n`, "utf8");
}

async function appendCloudSyncAuditEntry(entry) {
  await fs.mkdir(dataDir, { recursive: true });
  const record = {
    lote_id: String(entry.lote_id || entry.batchId || "").trim() || "unknown",
    agent_id: String(entry.agent_id || entry.agentId || "").trim() || "unknown",
    timestamp: entry.timestamp || new Date().toISOString(),
    hash: String(entry.hash || entry.bodyHash || "").trim(),
    verdict: ["new", "duplicate", "rejected"].includes(entry.verdict) ? entry.verdict : "rejected",
    reason: String(entry.reason || ""),
  };
  await fs.appendFile(cloudSyncAuditFile, `${JSON.stringify(record)}\n`, "utf8");
  return record;
}

function cloudSyncAuditIdentity(req, rawHash) {
  const presentedToken = getPresentedCloudAgentToken(req);
  return {
    lote_id: String(req.headers["idempotency-key"] || "").trim() || rawHash.slice(0, 16),
    agent_id: presentedToken ? `agent:${hashToken(presentedToken).slice(0, 12)}` : "unknown",
    hash: rawHash,
  };
}

async function rejectCloudSync(req, res, rawHash, status, errorCode, reason = errorCode) {
  await appendCloudSyncAuditEntry({
    ...cloudSyncAuditIdentity(req, rawHash),
    verdict: "rejected",
    reason,
  });
  return sendJson(res, status, { error: errorCode });
}

async function handleCloudSyncApi(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Metodo no permitido." });
  }

  let rawBody;
  try {
    rawBody = await readRawRequestBody(req, 5 * 1024 * 1024);
  } catch (error) {
    return sendJson(res, error.status || 400, { error: error.message || "Payload invalido." });
  }
  const rawHash = cloudSyncBodyHash(rawBody);
  const signatureHeader = String(req.headers[cloudSyncSignatureHeader] || "").trim();
  if (!signatureHeader) {
    return rejectCloudSync(req, res, rawHash, 401, "signature_missing");
  }

  const expectedToken = getExpectedCloudAgentToken();
  if (!expectedToken) {
    return rejectCloudSync(req, res, rawHash, 503, "cloud_sync_not_configured", "missing_OPERATIVA_AGENT_KEY");
  }

  if (!verifyCloudSyncSignature(rawBody, signatureHeader, expectedToken)) {
    return rejectCloudSync(req, res, rawHash, 401, "signature_invalid");
  }

  const presentedToken = getPresentedCloudAgentToken(req);
  if (!presentedToken || !safeTokenEquals(presentedToken, expectedToken)) {
    return rejectCloudSync(req, res, rawHash, 401, "agent_token_invalid");
  }

  const rate = consumeCloudSyncRate(presentedToken);
  res.setHeader("X-RateLimit-Limit", String(cloudSyncRateLimitPerMinute));
  res.setHeader("X-RateLimit-Remaining", String(rate.remaining));
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000))));
    return rejectCloudSync(req, res, rawHash, 429, "rate_limited");
  }

  let payload;
  try {
    payload = rawBody.length ? JSON.parse(rawBody.toString("utf8")) : {};
  } catch {
    return rejectCloudSync(req, res, rawHash, 400, "invalid_json");
  }

  const idempotencyKey = String(
    payload.idempotencyKey ||
    req.headers["idempotency-key"] ||
    payload.id ||
    rawHash.slice(0, 16)
  ).trim();
  const agentId = String(
    payload.actor ||
    payload.agentId ||
    payload.source ||
    `agent:${hashToken(presentedToken).slice(0, 12)}`
  ).trim();
  const now = new Date().toISOString();
  const ledger = await readCloudSyncLedger();
  const existing = ledger.batches.find(
    (item) => item.idempotencyKey === idempotencyKey || item.id === idempotencyKey
  );
  const verdict = existing ? "duplicate" : "new";
  const batch = existing || {
    id: String(payload.id || idempotencyKey),
    idempotencyKey,
    payloadHash: rawHash,
    schemaVersion: payload.schemaVersion || "",
    actor: agentId,
    source: payload.source || "desktop_agent",
    receivedAt: now,
  };

  if (!existing) {
    ledger.batches.unshift(batch);
    await writeCloudSyncLedger(ledger);
  }

  const auditEntry = await appendCloudSyncAuditEntry({
    lote_id: batch.id || idempotencyKey,
    agent_id: agentId,
    hash: rawHash,
    verdict,
  });

  return sendJson(res, 200, {
    ok: true,
    duplicate: verdict === "duplicate",
    batch: {
      id: batch.id,
      idempotencyKey,
      payloadHash: rawHash,
      receivedAt: batch.receivedAt || now,
      verdict,
    },
    audit: auditEntry,
  });
}

function defaultServicePricingRule(service) {
  const baseRule = {
    serviceCode: service.code,
    pricingMode: "MANUAL",
    baseCostUsdt: 0,
    marginUsdt: 0,
    authCostUsdt: 0,
    criticalCostUsdt: 0,
    toolCostUsdt: 0,
    serverCostUsdt: 0,
    manualAdjustmentAllowed: true,
    updatedAt: "",
    updatedBy: "",
  };
  if (service.code === "XIA-FRP-GOOGLE") {
    return { ...baseRule, pricingMode: "USDT_BASE", marginUsdt: 1, manualAdjustmentAllowed: false };
  }
  if (service.code === "XIA-F4") {
    return { ...baseRule, pricingMode: "COMPONENTS", manualAdjustmentAllowed: true };
  }
  return baseRule;
}

function defaultPricingConfig() {
  return {
    exchangeRates: exchangeRateCountries.map((rate) => ({
      ...rate,
      ratePerUsdt: rate.currency === "USDT" ? 1 : 0,
      updatedAt: "",
      updatedBy: "",
    })),
    serviceRules: services.map(defaultServicePricingRule),
    frpPricing: defaultFrpPricingConfig(),
    // Sub-commit 15a.2: overrides admin de los métodos de pago. Sólo entradas
    // explícitamente modificadas (active=false o customMessage no vacío). Mergea
    // en runtime con los defaults de paymentMethods (catalog.js) vía el helper
    // paymentMethodsWithOverrides(db). Si admin no tocó nada, el array está vacío.
    paymentMethodOverrides: [],
  };
}

function normalizePaymentMethodOverrides(rawOverrides = []) {
  const list = Array.isArray(rawOverrides) ? rawOverrides : [];
  const validCodes = new Set(paymentMethods.map((m) => m.code));
  return list
    .filter((entry) => entry && typeof entry.code === "string" && validCodes.has(entry.code))
    .map((entry) => ({
      code: String(entry.code),
      active: entry.active === false ? false : true,
      customMessage: typeof entry.customMessage === "string" ? entry.customMessage.slice(0, 240) : "",
      updatedAt: String(entry.updatedAt || ""),
      updatedBy: String(entry.updatedBy || ""),
    }));
}

function normalizePricingConfig(config = {}) {
  const defaults = defaultPricingConfig();
  const existingRates = Array.isArray(config.exchangeRates) ? config.exchangeRates : [];
  const existingRules = Array.isArray(config.serviceRules) ? config.serviceRules : [];
  return {
    exchangeRates: defaults.exchangeRates.map((defaultRate) => {
      const existing = existingRates.find((rate) => rate.key === defaultRate.key || rate.country === defaultRate.country);
      return {
        ...defaultRate,
        ratePerUsdt: defaultRate.currency === "USDT" ? 1 : moneyNumber(existing?.ratePerUsdt ?? defaultRate.ratePerUsdt),
        updatedAt: String(existing?.updatedAt || ""),
        updatedBy: String(existing?.updatedBy || ""),
      };
    }),
    serviceRules: defaults.serviceRules.map((defaultRule) => {
      const existing = existingRules.find((rule) => rule.serviceCode === defaultRule.serviceCode);
      const pricingMode = pricingModes.has(existing?.pricingMode) ? existing.pricingMode : defaultRule.pricingMode;
      return {
        ...defaultRule,
        pricingMode,
        baseCostUsdt: moneyNumber(existing?.baseCostUsdt ?? defaultRule.baseCostUsdt),
        marginUsdt: moneyNumber(existing?.marginUsdt ?? defaultRule.marginUsdt),
        authCostUsdt: moneyNumber(existing?.authCostUsdt ?? defaultRule.authCostUsdt),
        criticalCostUsdt: moneyNumber(existing?.criticalCostUsdt ?? defaultRule.criticalCostUsdt),
        toolCostUsdt: moneyNumber(existing?.toolCostUsdt ?? defaultRule.toolCostUsdt),
        serverCostUsdt: moneyNumber(existing?.serverCostUsdt ?? defaultRule.serverCostUsdt),
        manualAdjustmentAllowed: typeof existing?.manualAdjustmentAllowed === "boolean"
          ? existing.manualAdjustmentAllowed
          : defaultRule.manualAdjustmentAllowed,
        updatedAt: String(existing?.updatedAt || ""),
        updatedBy: String(existing?.updatedBy || ""),
      };
    }),
    frpPricing: normalizeFrpPricingConfig(config.frpPricing || defaults.frpPricing),
    paymentMethodOverrides: normalizePaymentMethodOverrides(config.paymentMethodOverrides),
  };
}

// Sub-commit 15a.2: helper que mergea los `paymentMethods` (defaults catalog.js)
// con los overrides admin persistidos en `db.pricingConfig.paymentMethodOverrides`.
// Devuelve un array nuevo con cada método extendido con `active` (default true)
// y `customMessage` (default ""). Sin mutar las constantes.
function paymentMethodsWithOverrides(db) {
  const overrides = Array.isArray(db?.pricingConfig?.paymentMethodOverrides)
    ? db.pricingConfig.paymentMethodOverrides
    : [];
  return paymentMethods.map((method) => {
    const override = overrides.find((entry) => entry.code === method.code);
    return {
      ...method,
      active: override?.active === false ? false : true,
      customMessage: typeof override?.customMessage === "string" ? override.customMessage : "",
    };
  });
}

function defaultDb() {
  return {
    users: [],
    sessions: [],
    devices: [],
    deviceApprovals: [],
    customerClients: [],
    customerUsers: [],
    customerSessions: [],
    customerDevices: [],
    customerRequests: [],
    customerOrders: [],
    customerOrderItems: [],
    guestSessionTokens: [],
    customerBenefits: [],
    customerEmailVerificationTokens: [],
    customerCounters: {},
    masterClients: [],
    clientLinks: [],
    clientLinkSuggestions: [],
    paymentLedgerEntries: [],
    dailyCloses: [],
    dailyCloseLines: [],
    dailyAdjustments: [],
    portalRateLimits: [],
    clients: [],
    audit: [],
    tickets: [],
    ticketCounters: {},
    frpOrders: [],
    frpJobs: [],
    frpCounters: {},
    frpProviderCostHistory: [],
    frpPendingCostChanges: [],
    passwordResetTokens: [],
    passwordResetRequests: [],
    pricingConfig: defaultPricingConfig(),
    activeTechnician: null,
  };
}

const storage = createStorage({ dataDir, defaultDb });
// PostgreSQL runtime must not persist incidental full-snapshot rewrites from read/session paths.
const runtimeSnapshotWritesEnabled = storage.driver !== "postgres";

function envFlag(value) {
  return ["1", "true", "yes"].includes(String(value || "").trim().toLowerCase());
}

function useGranularCustomerAuth() {
  return storage.driver === "postgres" && envFlag(process.env.POSTGRES_AUTH_GRANULAR_CUSTOMER);
}

function useGranularOperatorAuth() {
  return storage.driver === "postgres" && envFlag(process.env.POSTGRES_AUTH_GRANULAR_OPERATOR);
}

function releaseCommitFromEnv(env = process.env) {
  const raw = String(env.RENDER_GIT_COMMIT || env.RENDER_COMMIT || env.GIT_COMMIT || env.SOURCE_VERSION || "").trim();
  const match = raw.match(/[a-f0-9]{7,40}/i);
  return match ? match[0].slice(0, 12) : "";
}

function publicHealthPayload() {
  const payload = {
    ok: true,
    appVersion,
    sessionVersion,
    customerSessionVersion,
    trustedDeviceVersion,
    storageDriver: storage.driver,
    storageRuntimeImplemented: storage.runtimeImplemented === true,
  };
  if (releaseCommit) payload.releaseCommit = releaseCommit;
  return payload;
}

async function ensureDb() {
  await storage.ensureDb();
}

async function readDb() {
  const db = await storage.readDb();
  db.users ||= [];
  db.sessions ||= [];
  db.devices ||= [];
  db.deviceApprovals ||= [];
  db.customerClients ||= [];
  db.customerUsers ||= [];
  db.customerSessions ||= [];
  db.customerDevices ||= [];
  db.customerRequests ||= [];
  db.customerOrders ||= [];
  db.customerOrderItems ||= [];
  db.guestSessionTokens ||= [];
  db.customerBenefits ||= [];
  db.customerEmailVerificationTokens ||= [];
  db.customerCounters ||= {};
  db.masterClients ||= [];
  db.clientLinks ||= [];
  db.clientLinkSuggestions ||= [];
  db.paymentLedgerEntries ||= [];
  db.dailyCloses ||= [];
  db.dailyCloseLines ||= [];
  db.dailyAdjustments ||= [];
  db.portalRateLimits ||= [];
  db.clients ||= [];
  db.audit ||= [];
  db.tickets ||= [];
  db.ticketCounters ||= {};
  db.frpOrders ||= [];
  db.frpJobs ||= [];
  db.frpCounters ||= {};
  db.frpProviderCostHistory ||= [];
  db.frpPendingCostChanges ||= [];
  db.passwordResetTokens ||= [];
  db.passwordResetRequests ||= [];
  if (!Object.prototype.hasOwnProperty.call(db, "activeTechnician")) db.activeTechnician = null;
  const normalizedPricingConfig = normalizePricingConfig(db.pricingConfig);
  let changed = false;
  const now = Date.now();
  const resetTokenCount = db.passwordResetTokens.length;
  const resetRequestCount = db.passwordResetRequests.length;
  db.passwordResetTokens = db.passwordResetTokens.filter((token) => !token.usedAt && token.expiresAt > now);
  db.passwordResetRequests = db.passwordResetRequests.filter((request) => request.createdAtMs > now - resetRequestWindowMs);
  const deviceApprovalCount = db.deviceApprovals.length;
  const customerSessionCount = db.customerSessions.length;
  const portalRateLimitCount = db.portalRateLimits.length;
  const customerEmailVerificationTokenCount = db.customerEmailVerificationTokens.length;
  db.deviceApprovals = db.deviceApprovals.filter((approval) => !approval.approvedAt && approval.expiresAt > now);
  db.customerSessions = db.customerSessions.filter((session) => session.expiresAt > now && session.version === customerSessionVersion);
  db.customerEmailVerificationTokens = db.customerEmailVerificationTokens.filter((token) => !token.usedAt && token.expiresAt > now);
  db.portalRateLimits = db.portalRateLimits.filter((item) => item.createdAtMs > now - portalRateLimitWindowMs);
  if (
    db.passwordResetTokens.length !== resetTokenCount
    || db.passwordResetRequests.length !== resetRequestCount
    || db.deviceApprovals.length !== deviceApprovalCount
    || db.customerSessions.length !== customerSessionCount
    || db.customerEmailVerificationTokens.length !== customerEmailVerificationTokenCount
    || db.portalRateLimits.length !== portalRateLimitCount
  ) {
    changed = true;
  }
  if (JSON.stringify(db.pricingConfig || {}) !== JSON.stringify(normalizedPricingConfig)) {
    db.pricingConfig = normalizedPricingConfig;
    changed = true;
  }
  if (normalizeFrpRecords(db)) {
    changed = true;
  }
  if (normalizeMasterClientRecords(db)) {
    changed = true;
  }
  if (normalizeDailyAccountingRecords(db)) {
    changed = true;
  }
  const technicianResolution = resolveActiveTechnician(db, Date.now(), technicianSwapMs);
  if (technicianResolution.changed) {
    db.activeTechnician = technicianResolution.state;
    changed = true;
  }
  for (const user of db.users) {
    const normalizedPermissions = normalizeUserPermissions(user.permissions);
    if (JSON.stringify(user.permissions || {}) !== JSON.stringify(normalizedPermissions)) {
      user.permissions = normalizedPermissions;
      changed = true;
    }
  }
  for (const ticket of db.tickets) {
    if (ensureTicketChannels(ticket, db)) {
      changed = true;
    }
    const hasProofs = Array.isArray(ticket.paymentProofs) && ticket.paymentProofs.length > 0;
    const wasAutoAccepted = hasProofs && ticket.paymentStatus === "COMPROBANTE_RECIBIDO" && !ticket.paymentReviewedAt;
    if (wasAutoAccepted) {
      ticket.paymentStatus = "PAGO_EN_VALIDACION";
      if (ticket.operationalStatus === "EN_COLA") ticket.operationalStatus = "TICKET_CREADO";
      changed = true;
    }
  }
  if (changed && runtimeSnapshotWritesEnabled) await writeDb(db);
  return db;
}

async function writeDb(db) {
  return storage.writeDb(db);
}

async function persistAuditEventOnly(event, { db = null, alreadyInDb = false, label = "audit" } = {}) {
  try {
    if (!event) return;
    if (storage.driver === "postgres") {
      await insertAuditEvent(event);
      return;
    }
    const targetDb = db || await readDb();
    if (!alreadyInDb) pushAuditEvent(targetDb, event);
    await writeDb(targetDb);
  } catch (error) {
    console.warn(`[${label}] audit persist failed:`, error?.message || error);
  }
}

function normalizeUserPermissions(permissions = {}) {
  const source = permissions && typeof permissions === "object" ? permissions : {};
  return Object.fromEntries(Array.from(frpPermissionKeys).map((key) => [key, Boolean(source[key])]));
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    roleLabel: roleLabels[user.role] || "Pendiente",
    workChannel: user.workChannel || "",
    permissions: normalizeUserPermissions(user.permissions),
    operatorPinSet: Boolean(user.operatorPinHash),
    technicianRedirectorId: String(user.technicianRedirectorId || ""),
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function publicClient(client, db = { users: [] }) {
  const creator = db.users.find((candidate) => candidate.id === client.createdBy);
  return {
    id: client.id,
    masterClientId: client.masterClientId || "",
    name: client.name,
    whatsapp: client.whatsapp || "",
    country: client.country,
    workChannel: client.workChannel || creator?.workChannel || "",
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
  };
}

function normalizeCustomerStatus(value) {
  const status = cleanText(value, 30).toUpperCase();
  return customerStatuses.has(status) ? status : "REGISTRADO_NO_VERIFICADO";
}

function customerEmailIsVerified(client) {
  return ["EMAIL_VERIFICADO", "VERIFICADO", "VIP", "EMPRESA"].includes(normalizeCustomerStatus(client?.status));
}

function defaultCustomerBenefit(clientId, masterClientId = "") {
  return {
    id: crypto.randomUUID(),
    clientId,
    masterClientId,
    quantityDiscountEnabled: true,
    monthlyDiscountEnabled: true,
    goalDiscountEnabled: false,
    // PR-2a.5-fix: vipUnitMargin reemplaza al legacy vipUnitPrice.
    // FINAL §3: VIP tiene MARGEN fijo (0.5-1.0 USDT/unidad) sobre el costo del
    // proveedor, NO precio total. precio_final_VIP = internalCost + vipUnitMargin.
    // Si el costo del proveedor sube, el precio del VIP sube proporcionalmente —
    // protege el margen del operador.
    vipUnitMargin: 0,
    monthlyGoal: 0,
    deviceRequired: true,
    active: true,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
}

function customerBenefitFor(db, clientId, masterClientId = "") {
  const resolvedMasterClientId = masterClientId || masterClientIdForSource(db, "PORTAL_CLIENT", clientId);
  let benefit = resolvedMasterClientId
    ? db.customerBenefits.find((candidate) => candidate.masterClientId === resolvedMasterClientId && candidate.active !== false)
    : null;
  if (!benefit) benefit = db.customerBenefits.find((candidate) => candidate.clientId === clientId);
  if (!benefit) {
    benefit = defaultCustomerBenefit(clientId, resolvedMasterClientId);
    db.customerBenefits.push(benefit);
  }
  if (resolvedMasterClientId && !benefit.masterClientId) {
    benefit.masterClientId = resolvedMasterClientId;
    benefit.updatedAt = nowIso();
  }
  benefit.quantityDiscountEnabled = benefit.quantityDiscountEnabled !== false;
  benefit.monthlyDiscountEnabled = benefit.monthlyDiscountEnabled !== false;
  benefit.goalDiscountEnabled = Boolean(benefit.goalDiscountEnabled);
  // PR-2a.5-fix: migracion legacy vipUnitPrice -> vipUnitMargin. Antes vipUnitPrice
  // se interpretaba como precio total con clamp al piso volumen (cost + minMargin).
  // Para los valores tipicamente seteados (≤ 1.0 USDT), el clamp coincidía con
  // cost + 1.0 — funcionaba como margen efectivo por accidente. Para preservar
  // semantica, copiamos el valor numerico tal cual al nuevo campo (cualquier valor
  // > 1.0 setteado en el viejo modelo sera ahora interpretado como margen, lo que
  // requiere ajuste manual del operador via panel — tope nuevo 1.0).
  if (benefit.vipUnitMargin === undefined && benefit.vipUnitPrice !== undefined) {
    benefit.vipUnitMargin = moneyNumber(benefit.vipUnitPrice || 0);
    delete benefit.vipUnitPrice;
  }
  benefit.vipUnitMargin = moneyNumber(benefit.vipUnitMargin || 0);
  benefit.monthlyGoal = Number.parseInt(benefit.monthlyGoal, 10) || 0;
  benefit.deviceRequired = benefit.deviceRequired !== false;
  benefit.active = benefit.active !== false;
  return benefit;
}

function customerDeviceIsAuthorized(device, clientId) {
  return Boolean(device?.authorizedClientIds?.includes(clientId));
}

function authorizeCustomerDevice(device, clientId) {
  device.authorizedClientIds ||= [];
  if (!device.authorizedClientIds.includes(clientId)) {
    device.authorizedClientIds.push(clientId);
  }
  device.authorizedAt ||= nowIso();
}

function ensureCustomerDevice(db, req) {
  let token = getCookie(req, customerDeviceCookieName);
  if (!token) token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  let device = db.customerDevices.find((candidate) => candidate.tokenHash === tokenHash);
  if (!device) {
    device = {
      id: crypto.randomUUID(),
      tokenHash,
      authorizedClientIds: [],
      userAgent: cleanText(req.headers["user-agent"] || "unknown", 180),
      firstIpHash: hashToken(clientIp(req)),
      createdAt: nowIso(),
    };
    db.customerDevices.push(device);
  }
  device.authorizedClientIds ||= [];
  device.lastSeenAt = nowIso();
  device.lastSeenAtMs = Date.now();
  return { token, device };
}

function customerMonthlyUsage(db, clientId, value = new Date(), masterClientId = "") {
  const stamp = limaDateStamp(value).slice(0, 6);
  const resolvedMasterClientId = masterClientId || masterClientIdForSource(db, "PORTAL_CLIENT", clientId);
  const linkedClientIds = resolvedMasterClientId
    ? new Set(sourceIdsForMaster(db, "PORTAL_CLIENT", resolvedMasterClientId).concat(clientId))
    : new Set([clientId]);
  return db.customerOrderItems.filter((item) => {
    if (resolvedMasterClientId) {
      if (item.masterClientId !== resolvedMasterClientId && !linkedClientIds.has(item.clientId)) return false;
    } else if (item.clientId !== clientId) {
      return false;
    }
    const job = db.frpJobs.find((candidate) => candidate.id === item.frpJobId);
    const done = item.status === "FINALIZADO" || job?.status === "FINALIZADO";
    if (!done) return false;
    return limaDateStamp(job?.doneAt || item.doneAt || job?.updatedAt || item.updatedAt || item.createdAt).startsWith(stamp);
  }).length;
}

function customerCanUseBenefits(context, benefit) {
  const client = context?.client;
  const device = context?.device;
  if (!client || !benefit?.active) return false;
  if (client.status === "BLOQUEADO") return false;
  if (!customerEmailIsVerified(client)) return false;
  if (benefit.deviceRequired && !customerDeviceIsAuthorized(device, client.id)) return false;
  return true;
}

// QUE: total USDT de deuda pendiente del cliente (PR-2a.4).
// POR QUE: FINAL §3 — VIP postpago, cierre dia marca debt, dia siguiente bloquea
// crear nueva orden hasta limpiar. La deuda se limpia cuando frp-payment-review
// "approve" valida el pago de esta orden (frp-routes.js hook).
function customerPendingDebt(db, clientId) {
  if (!clientId) return 0;
  return (db.customerOrders || [])
    .filter((order) => order.clientId === clientId && Number(order.debtAmount || 0) > 0 && !order.debtClearedAt)
    .reduce((sum, order) => sum + Number(order.debtAmount || 0), 0);
}

function portalFrpPriceSuggestion(db, clientId, quantity, canUseBenefits, benefit, masterClientId = "", options = {}) {
  const safeQuantity = Math.max(1, Math.min(50, Number.parseInt(quantity, 10) || 1));
  const pricing = frpCurrentPricing(db);
  const monthlyUsage = customerMonthlyUsage(db, clientId, new Date(), masterClientId || benefit?.masterClientId || "");
  if (!pricing.available) {
    return {
      available: false,
      error: pricing.reason || "Precio FRP no disponible.",
      quantity: safeQuantity,
      unitPrice: 0,
      label: "No disponible",
      total: 0,
      monthlyUsage,
      discountLocked: true,
      nextMonthlyTier: null,
      pricingSnapshot: frpPricingSnapshot(pricing, { quantity: safeQuantity, unitPrice: 0, total: 0, label: "No disponible" }),
    };
  }
  const isGuest = Boolean(options.isGuest);
  const vipUnitMargin = !isGuest && Number(benefit?.vipUnitMargin || 0) > 0
    ? moneyNumber(benefit.vipUnitMargin)
    : 0;
  const effectivePricing = vipUnitMargin > 0
    ? {
        ...pricing,
        baseUnitPriceUsdt: moneyNumber(pricing.internalCostUsdt + vipUnitMargin),
        unitPrice: moneyNumber(pricing.internalCostUsdt + vipUnitMargin),
      }
    : pricing;
  const breakdown = frpPriceBreakdown(effectivePricing, { quantity: safeQuantity, isGuest });
  // Paso 2.C.4: FRP Express usa formula fija por orden; tiers archivados.
  const suggestion = {
    available: true,
    quantity: safeQuantity,
    isGuest,
    unitPrice: breakdown.baseUnitPriceUsdt,
    label: vipUnitMargin > 0 ? "VIP aprobado" : "Precio fijo",
    total: breakdown.totalUsdt,
    breakdown,
    vipUnitMarginUsdt: vipUnitMargin,
    effectiveMarginUsdt: breakdown.effectiveMarginUsdt,
    monthlyUsage,
    quantityTier: null,
    monthlyTier: null,
    nextMonthlyTier: null,
    discountLocked: false,
  };
  suggestion.pricingSnapshot = frpPricingSnapshot(pricing, suggestion);
  return suggestion;
}

function supabaseAnonKey() {
  const env = String(process.env.SUPABASE_ANON_KEY || "").trim();
  // Si la env es la anon vieja de B (su JWT contiene el ref de B), se ignora:
  // la web usa la publishable key de A (publica por diseno).
  if (env && !env.includes("duvpkpfivcnftxelgqtt")) return env;
  return "sb_publishable_XVMUL7TMS7SjAtKV42Hn6g_Bpksm3Ux";
}

async function fetchSupabasePublicRows(tableName, select, order = "", restUrl = supabaseRestUrl, key = supabaseAnonKey()) {
  const anonKey = key;
  if (!anonKey) {
    throw new Error("SUPABASE_ANON_KEY no esta configurada.");
  }
  const url = new URL(`${restUrl}/${tableName}`);
  url.searchParams.set("select", select);
  if (order) url.searchParams.set("order", order);
  const response = await fetch(url, {
    method: "GET",
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
      Accept: "application/json",
    },
  });
  if (!response.ok) {
    throw new Error(`Supabase ${tableName} failed with ${response.status}`);
  }
  const payload = await response.json();
  return Array.isArray(payload) ? payload : [];
}

// Precios publicos FRP + Cuentas MI vienen del GATEWAY (Ariad_SecurityPlugin) desde
// 2026-10-11: Peter decidio que los precios se manejan desde esa base. La edge
// `precio_publico` devuelve {settings, tasas} con el shape historico del builder.
const precioPublicoGatewayUrl = String(
  process.env.ARIAD_PRECIO_PUBLICO_URL ||
    "https://sdarsjdwnuimjruthjwz.supabase.co/functions/v1/precio_publico"
).replace(/\/+$/, "");

async function fetchPrecioPublicoGateway() {
  const response = await fetch(precioPublicoGatewayUrl, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`precio_publico gateway HTTP ${response.status}`);
  }
  const payload = await response.json();
  if (!Array.isArray(payload?.settings) || !Array.isArray(payload?.tasas)) {
    throw new Error("precio_publico gateway shape invalido");
  }
  return { settingsRows: payload.settings, exchangeRateRows: payload.tasas };
}

async function publicClientAppFrpPriceReport() {
  const now = Date.now();
  if (clientAppPriceReportCache.report && clientAppPriceReportCache.expiresAt > now) {
    return clientAppPriceReportCache.report;
  }
  const key = supabaseAnonKey();
  if (!key) {
    if (!warnedMissingSupabaseAnonKeyForPrices) {
      console.warn("SUPABASE_ANON_KEY no esta configurada; /api/public/frp-prices no puede leer metodos de pago de AriadGSM Cliente.");
      warnedMissingSupabaseAnonKeyForPrices = true;
    }
    throw new Error("SUPABASE_ANON_KEY no esta configurada.");
  }
  try {
    const [{ settingsRows, exchangeRateRows }, paymentMethodRows, toolRows] = await Promise.all([
      fetchPrecioPublicoGateway(),
      fetchSupabasePublicRows(
        "public_payment_methods",
        "id,country_code,method_name,display_order,fields,qr_storage_path",
        "country_code.asc,display_order.asc,method_name.asc"
      ),
      // El alquiler de herramientas es opcional: si la vista no existe o falla,
      // la landing sigue mostrando FRP y Cuentas MI. Mientras el alquiler no se
      // migre a una sola web, sus precios salen de B (OK Peter, 14-oct).
      fetchSupabasePublicRows(
        "public_tools_available",
        "id,name,brand,duration_hours,price_usdt,sort_order,cuentas_libres",
        "sort_order.asc,name.asc",
        supabaseRestUrlB,
        supabaseAnonKeyB
      ).catch((error) => {
        console.warn("No se pudo cargar el alquiler de herramientas publico.", error?.message || error);
        return [];
      }),
    ]);
    const report = buildClientAppFrpPriceReport({
      settingsRows,
      exchangeRateRows,
      paymentMethodRows,
      toolRows,
      updatedAt: nowIso(),
    });
    clientAppPriceReportCache = {
      report,
      expiresAt: now + clientAppPriceCacheTtlMs,
    };
    return report;
  } catch (error) {
    // Blip transitorio del Supabase de AriadGSM Cliente (p. ej. un 404
    // momentaneo): en vez de dejar la landing sin precios, se sigue sirviendo
    // el ultimo reporte bueno aunque este vencido, y se reintenta pronto.
    if (clientAppPriceReportCache.report) {
      console.warn(
        "Precios: fallo el refresco, se sirve el ultimo reporte bueno.",
        error?.message || error
      );
      clientAppPriceReportCache = {
        report: clientAppPriceReportCache.report,
        expiresAt: now + 60_000,
      };
      return clientAppPriceReportCache.report;
    }
    throw error;
  }
}

const {
  publicCustomerClient,
  publicCustomerUser,
  publicCustomerBenefit,
  deriveCustomerOrderStatus,
  publicCustomerOrderNextAction,
  publicCustomerOrder,
  publicCustomerOrdersForClient,
  publicCustomerState,
  publicPortalCatalog,
  resolvePortalPaymentForClient,
} = createPortalSerializers({
  allowedTicketPaymentMethods,
  cleanText,
  countries,
  customerBenefitFor,
  customerCanUseBenefits,
  customerDeviceIsAuthorized,
  customerEmailIsVerified,
  customerMonthlyUsage,
  customerPendingDebt,
  defaultPricingConfig,
  frpEligibilityCatalog,
  frpCurrentPricing,
  frpDynamicMonthlyTiers,
  frpDynamicQuantityTiers,
  frpMonthlyTiers,
  frpQuantityTiers,
  frpServiceCode,
  moneyNumber,
  nextFrpMonthlyTier,
  normalizeCountryInput,
  normalizeCustomerStatus,
  normalizePricingConfig,
  paymentMethods,
  paymentMethodsWithOverrides,
  portalFrpPriceSuggestion,
  portalPhoneCountryHints,
  portalPublicServices,
  publicOrderStatuses,
  turnstileSecret,
  turnstileSiteKey,
  customerModuleUrl,
});

function fallbackTicketChannel(ticket, db = { users: [] }) {
  const creator = db.users.find((candidate) => candidate.id === ticket.createdBy);
  return normalizeWorkChannel(ticket.currentChannel)
    || normalizeWorkChannel(ticket.workerChannel)
    || normalizeWorkChannel(ticket.originChannel)
    || normalizeWorkChannel(creator?.workChannel)
    || "";
}

function ensureTicketChannels(ticket, db = { users: [] }) {
  let changed = false;
  const fallback = fallbackTicketChannel(ticket, db);
  if (!normalizeWorkChannel(ticket.originChannel) && fallback) {
    ticket.originChannel = fallback;
    changed = true;
  }
  if (!normalizeWorkChannel(ticket.currentChannel)) {
    ticket.currentChannel = fallback || normalizeWorkChannel(ticket.originChannel);
    changed = true;
  }
  if (!normalizeWorkChannel(ticket.workerChannel) && ticket.currentChannel) {
    ticket.workerChannel = ticket.currentChannel;
    changed = true;
  }
  return changed;
}

function publicPricingConfig(config, db = { users: [] }) {
  const normalized = normalizePricingConfig(config);
  return {
    exchangeRates: normalized.exchangeRates.map((rate) => ({
      ...rate,
      updatedToday: Boolean(rate.updatedAt && limaDateStamp(rate.updatedAt) === limaDateStamp()),
      updatedByName: db.users.find((user) => user.id === rate.updatedBy)?.name || "",
    })),
    serviceRules: normalized.serviceRules.map((rule) => ({
      ...rule,
      serviceName: services.find((service) => service.code === rule.serviceCode)?.name || rule.serviceCode,
      updatedByName: db.users.find((user) => user.id === rule.updatedBy)?.name || "",
    })),
  };
}

function publicPricingConfigForUser(config, db, user) {
  if (user?.role === "ADMIN") return publicPricingConfig(config, db);
  return { exchangeRates: [], serviceRules: [] };
}

function publicFrpPricingState(db, user) {
  const pricing = frpCurrentPricing(db);
  const config = pricing.config;
  const canManageCosts = canManageFrpCosts(user);
  const canManagePolicy = canManageFrpPolicy(user);
  return {
    canManageCosts,
    canManagePolicy,
    summary: {
      available: pricing.available,
      reason: pricing.reason,
      providerId: pricing.provider?.id || "",
      providerName: pricing.provider?.name || "",
      costMode: pricing.provider?.costMode || "",
      internalCostUsdt: canManageCosts ? pricing.internalCostUsdt : undefined,
      minAllowedUnitPrice: canManageCosts ? pricing.minAllowedUnitPrice : undefined,
      unitPrice: pricing.unitPrice,
    },
    policy: canManagePolicy ? {
      ...config.policy,
      updatedByName: userNameById(db, config.policy.updatedBy),
    } : null,
    providers: canManageCosts ? config.providers.map((provider) => ({
      ...provider,
      internalCostUsdt: frpProviderCostUsdt(provider),
      updatedByName: userNameById(db, provider.updatedBy),
    })) : [],
    quantityTiers: frpDynamicQuantityTiers(pricing),
    monthlyTiers: frpDynamicMonthlyTiers(pricing),
  };
}

function defaultFrpOrderChecklist() {
  return {
    priceSent: false,
    paymentValidated: false,
    connectionDataSent: false,
    authorizationConfirmed: false,
  };
}

function defaultFrpJobChecklist() {
  return {
    clientConnected: false,
    requiredStateConfirmed: false,
    modelSupported: false,
  };
}

function normalizeChecklist(value, keys, defaults) {
  const source = value && typeof value === "object" ? value : {};
  return Object.fromEntries(keys.map((key) => [key, Boolean(Object.hasOwn(source, key) ? source[key] : defaults[key])]));
}

function normalizeFrpRecords(db) {
  let changed = false;
  for (const order of db.frpOrders) {
    const checklist = normalizeChecklist(order.checklist, frpOrderChecklistKeys, defaultFrpOrderChecklist());
    if (JSON.stringify(order.checklist || {}) !== JSON.stringify(checklist)) {
      order.checklist = checklist;
      changed = true;
    }
    if (!order.workChannel) {
      order.workChannel = frpWorkChannel;
      changed = true;
    }
    if (!order.serviceCode) {
      order.serviceCode = frpServiceCode;
      changed = true;
    }
    if (!order.serviceName) {
      order.serviceName = services.find((service) => service.code === frpServiceCode)?.name || "Xiaomi Cuenta Google";
      changed = true;
    }
    if (!order.orderStatus) {
      order.orderStatus = "COTIZADA";
      changed = true;
    }
    if (!Array.isArray(order.paymentProofs)) {
      order.paymentProofs = [];
      changed = true;
    }
  }
  for (const job of db.frpJobs) {
    const checklist = normalizeChecklist(job.checklist, frpJobChecklistKeys, defaultFrpJobChecklist());
    if (JSON.stringify(job.checklist || {}) !== JSON.stringify(checklist)) {
      job.checklist = checklist;
      changed = true;
    }
    if (!job.workChannel) {
      job.workChannel = frpWorkChannel;
      changed = true;
    }
    if (!job.status) {
      job.status = "ESPERANDO_PREPARACION";
      changed = true;
    }
  }
  for (const order of db.frpOrders) {
    const previousStatus = order.orderStatus;
    syncFrpOrderStatus(db, order);
    if (order.orderStatus !== previousStatus) changed = true;
  }
  return changed;
}

function canUseFrp(user) {
  return Boolean(user && user.active !== false && (user.role === "ADMIN" || normalizeWorkChannel(user.workChannel) === frpWorkChannel));
}

function canManageFrpCosts(user) {
  if (!user || user.active === false) return false;
  if (user.role === "ADMIN") return true;
  return normalizeWorkChannel(user.workChannel) === frpWorkChannel
    && Boolean(normalizeUserPermissions(user.permissions).frpCostManager);
}

function canManageFrpPolicy(user) {
  return Boolean(user && user.role === "ADMIN" && user.active !== false);
}

function canReviewFrpPayments(user) {
  return Boolean(user && user.active !== false && (
    ["ADMIN", "COORDINADOR"].includes(user.role)
    || normalizeWorkChannel(user.workChannel) === frpWorkChannel
  ));
}

function frpOrderIsReady(order) {
  return Boolean(order?.checklist?.paymentValidated && order?.checklist?.connectionDataSent && order?.checklist?.authorizationConfirmed);
}

function frpJobChecklistComplete(job) {
  return Boolean(job?.checklist?.clientConnected && job?.checklist?.requiredStateConfirmed && job?.checklist?.modelSupported);
}

function frpActiveJobForUser(db, user) {
  return db.frpJobs.find((job) => job.technicianId === user.id && job.status === "EN_PROCESO");
}

function frpMonthlyUsage(db, clientId, value = new Date()) {
  const period = limaMonthStamp(value);
  const masterClientId = masterClientIdForSource(db, "INTERNAL_CLIENT", clientId);
  const linkedClientIds = masterClientId
    ? new Set(sourceIdsForMaster(db, "INTERNAL_CLIENT", masterClientId).concat(clientId))
    : new Set([clientId]);
  return db.frpJobs.filter((job) => {
    const order = db.frpOrders.find((candidate) => candidate.id === job.orderId);
    const sameMaster = masterClientId && order?.masterClientId === masterClientId;
    return (sameMaster || linkedClientIds.has(order?.clientId)) && job.status === "FINALIZADO" && limaMonthStamp(job.doneAt || job.updatedAt || job.createdAt) === period;
  }).length;
}

function frpTierForQuantity(quantity, pricing = null) {
  const unitPrice = moneyNumber(pricing?.unitPrice || 0);
  return { minQty: 1, unitPrice, label: "Precio fijo" };
}

function frpTierForMonthlyUsage(usage, pricing = null) {
  return null;
}

function nextFrpMonthlyTier(usage, pricing = null) {
  return null;
}

function frpPriceSuggestion(db, clientId, quantity) {
  const safeQuantity = Math.max(1, Math.min(50, Number.parseInt(quantity, 10) || 1));
  const pricing = frpCurrentPricing(db);
  if (!pricing.available) {
    return {
      available: false,
      error: pricing.reason || "Precio FRP no disponible.",
      quantity: safeQuantity,
      monthlyUsage: frpMonthlyUsage(db, clientId),
      unitPrice: 0,
      label: "No disponible",
      total: 0,
      pricingSnapshot: frpPricingSnapshot(pricing, { quantity: safeQuantity, unitPrice: 0, total: 0, label: "No disponible" }),
    };
  }
  const monthlyUsage = frpMonthlyUsage(db, clientId);
  const breakdown = frpPriceBreakdown(pricing, { quantity: safeQuantity, isGuest: false });
  const suggestion = {
    available: true,
    quantity: safeQuantity,
    monthlyUsage,
    nextMonthlyTier: null,
    quantityTier: null,
    monthlyTier: null,
    isGuest: false,
    unitPrice: breakdown.baseUnitPriceUsdt,
    label: "Precio fijo",
    total: breakdown.totalUsdt,
    breakdown,
  };
  suggestion.pricingSnapshot = frpPricingSnapshot(pricing, suggestion);
  return suggestion;
}

function syncFrpOrderStatus(db, order) {
  if (!order || ["CERRADA", "CANCELADA"].includes(order.orderStatus)) return;
  const jobs = db.frpJobs.filter((job) => job.orderId === order.id);
  const closedJobs = jobs.filter((job) => ["FINALIZADO", "CANCELADO"].includes(job.status)).length;
  if (jobs.length && closedJobs === jobs.length) {
    order.orderStatus = "CERRADA";
    order.closedAt ||= nowIso();
    return;
  }
  if (!order.checklist?.paymentValidated) {
    order.orderStatus = order.checklist?.priceSent ? "ESPERANDO_PAGO" : "COTIZADA";
    return;
  }
  if (!order.checklist.connectionDataSent || !order.checklist.authorizationConfirmed) {
    order.orderStatus = "PAGO_VALIDADO";
    return;
  }
  const readyOrActive = jobs.filter((job) => ["LISTO_PARA_TECNICO", "EN_PROCESO", "FINALIZADO", "REQUIERE_REVISION"].includes(job.status)).length;
  if (readyOrActive === 0) {
    order.orderStatus = "EN_PREPARACION";
    return;
  }
  order.orderStatus = readyOrActive === jobs.length ? "LISTA_PARA_TECNICO" : "PARCIAL_LISTA";
}

const {
  publicFrpOrder,
  publicFrpJob,
  publicFrpState,
} = createFrpSerializers({
  canUseFrp,
  frpJobStatuses,
  frpOrderStatuses,
  frpWorkChannel,
  limaDateStamp,
  publicFrpPricingState,
});

function normalizeDailyCloseDate(value = "") {
  const text = cleanText(value, 20);
  if (/^\d{8}$/.test(text)) return text;
  const dashed = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dashed) return `${dashed[1]}${dashed[2]}${dashed[3]}`;
  return limaDateStamp();
}

function dailyCloseInputDate(dateStamp) {
  const stamp = normalizeDailyCloseDate(dateStamp);
  return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
}

function dailyCloseDisplayDate(dateStamp) {
  const input = dailyCloseInputDate(dateStamp);
  const date = new Date(`${input}T12:00:00-05:00`);
  if (Number.isNaN(date.getTime())) return input;
  return new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", dateStyle: "medium" }).format(date);
}

function paymentCurrencyAmount(value, payment) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) return 0;
  if (payment?.amountMode === "thousands" && amount > 0 && amount < 1000) {
    return Math.round(amount * 1000);
  }
  return moneyNumber(amount);
}

function exchangeRateForCurrency(db, currency) {
  const normalized = normalizePricingConfig(db.pricingConfig);
  const rate = normalized.exchangeRates.find((candidate) => candidate.currency === currency);
  if (currency === "USDT") return { ratePerUsdt: 1, exchangeRateDate: rate?.updatedAt || "" };
  return {
    ratePerUsdt: moneyNumber(rate?.ratePerUsdt || 0),
    exchangeRateDate: rate?.updatedAt || "",
  };
}

function ledgerAmountUsdt(db, amount, currency) {
  const rate = exchangeRateForCurrency(db, currency);
  return ledgerAmountUsdtFromRate(amount, currency, rate.ratePerUsdt);
}

function ledgerAmountUsdtFromRate(amount, currency, ratePerUsdt) {
  if (currency === "USDT") return moneyNumber(amount);
  if (!ratePerUsdt) return 0;
  return moneyNumber(Number(amount || 0) / ratePerUsdt);
}

function userNameById(db, id) {
  if (!id) return "Sistema";
  return db.users.find((user) => user.id === id)?.name
    || db.customerUsers.find((user) => user.id === id)?.name
    || "Sistema";
}

function ledgerComparable(entry) {
  const { id, createdAt, updatedAt, ...rest } = entry || {};
  return rest;
}

function upsertPaymentLedgerEntry(db, nextEntry) {
  db.paymentLedgerEntries ||= [];
  const existing = db.paymentLedgerEntries.find((entry) => entry.sourceType === nextEntry.sourceType && entry.sourceId === nextEntry.sourceId && entry.entryType === nextEntry.entryType);
  if (!existing) {
    db.paymentLedgerEntries.unshift({
      id: crypto.randomUUID(),
      createdAt: nowIso(),
      updatedAt: nowIso(),
      ...nextEntry,
    });
    return true;
  }
  const nextComparable = ledgerComparable({ ...existing, ...nextEntry });
  if (JSON.stringify(ledgerComparable(existing)) === JSON.stringify(nextComparable)) return false;
  Object.assign(existing, nextEntry, { updatedAt: nowIso() });
  return true;
}

function voidPaymentLedgerEntry(db, sourceType, sourceId) {
  const existing = (db.paymentLedgerEntries || []).find((entry) => entry.sourceType === sourceType && entry.sourceId === sourceId && entry.entryType === "PAYMENT");
  if (!existing || existing.status === "VOIDED") return false;
  existing.status = "VOIDED";
  existing.voidedAt = nowIso();
  existing.updatedAt = existing.voidedAt;
  return true;
}

function syncTicketLedgerEntry(db, ticket) {
  const payment = paymentMethods.find((candidate) => candidate.code === ticket.paymentMethod);
  if (!payment || ticket.paymentStatus !== "COMPROBANTE_RECIBIDO") {
    return voidPaymentLedgerEntry(db, "TICKET", ticket.id);
  }
  const amount = paymentCurrencyAmount(ticket.price, payment);
  const existing = (db.paymentLedgerEntries || []).find((entry) => entry.sourceType === "TICKET" && entry.sourceId === ticket.id && entry.entryType === "PAYMENT");
  const currentExchange = exchangeRateForCurrency(db, payment.currency);
  const exchange = existing?.exchangeRateToUsdt
    ? { ratePerUsdt: existing.exchangeRateToUsdt, exchangeRateDate: existing.exchangeRateDate || "" }
    : currentExchange;
  return upsertPaymentLedgerEntry(db, {
    entryType: "PAYMENT",
    sourceType: "TICKET",
    sourceId: ticket.id,
    sourceCode: ticket.code,
    clientId: ticket.clientId || "",
    masterClientId: ticket.masterClientId || "",
    clientName: ticket.clientName || "",
    country: ticket.country || "",
    serviceCode: ticket.serviceCode || "",
    serviceName: ticket.serviceName || "",
    workChannel: fallbackTicketChannel(ticket, db),
    quantity: 1,
    amount,
    currency: payment.currency,
    paymentMethod: payment.code,
    paymentLabel: payment.label,
    exchangeRateToUsdt: exchange.ratePerUsdt,
    exchangeRateDate: exchange.exchangeRateDate,
    amountUsdtEstimate: ledgerAmountUsdtFromRate(amount, payment.currency, exchange.ratePerUsdt),
    status: "VALIDATED",
    validatedBy: ticket.paymentReviewedBy || ticket.lastHandledBy || ticket.createdBy || "",
    validatedAt: ticket.paymentReviewedAt || ticket.updatedAt || ticket.createdAt || nowIso(),
    proofCount: Array.isArray(ticket.paymentProofs) ? ticket.paymentProofs.length : 0,
  });
}

function syncFrpLedgerEntry(db, order) {
  const payment = paymentMethods.find((candidate) => candidate.code === order.paymentMethod);
  const isValidated = order.paymentStatus === "COMPROBANTE_RECIBIDO" || Boolean(order.checklist?.paymentValidated);
  if (!payment || !isValidated) {
    return voidPaymentLedgerEntry(db, "FRP_ORDER", order.id);
  }
  const amount = paymentCurrencyAmount(order.totalPrice, payment);
  const existing = (db.paymentLedgerEntries || []).find((entry) => entry.sourceType === "FRP_ORDER" && entry.sourceId === order.id && entry.entryType === "PAYMENT");
  const currentExchange = exchangeRateForCurrency(db, payment.currency);
  const exchange = existing?.exchangeRateToUsdt
    ? { ratePerUsdt: existing.exchangeRateToUsdt, exchangeRateDate: existing.exchangeRateDate || "" }
    : currentExchange;
  return upsertPaymentLedgerEntry(db, {
    entryType: "PAYMENT",
    sourceType: "FRP_ORDER",
    sourceId: order.id,
    sourceCode: order.code,
    clientId: order.clientId || "",
    masterClientId: order.masterClientId || "",
    clientName: order.clientName || "",
    country: order.country || "",
    serviceCode: order.serviceCode || frpServiceCode,
    serviceName: order.serviceName || "Xiaomi Cuenta Google",
    workChannel: order.workChannel || frpWorkChannel,
    quantity: Number(order.quantity || db.frpJobs.filter((job) => job.orderId === order.id).length || 1),
    amount,
    currency: payment.currency,
    paymentMethod: payment.code,
    paymentLabel: payment.label,
    exchangeRateToUsdt: exchange.ratePerUsdt,
    exchangeRateDate: exchange.exchangeRateDate,
    amountUsdtEstimate: ledgerAmountUsdtFromRate(amount, payment.currency, exchange.ratePerUsdt),
    pricingSnapshot: order.pricingSnapshot || null,
    status: "VALIDATED",
    validatedBy: order.paymentReviewedBy || order.createdBy || "",
    validatedAt: order.paymentReviewedAt || order.updatedAt || order.createdAt || nowIso(),
    proofCount: Array.isArray(order.paymentProofs) ? order.paymentProofs.length : 0,
  });
}

function normalizeDailyAccountingRecords(db) {
  db.paymentLedgerEntries ||= [];
  db.dailyCloses ||= [];
  db.dailyCloseLines ||= [];
  db.dailyAdjustments ||= [];
  let changed = false;
  for (const ticket of db.tickets || []) {
    if (syncTicketLedgerEntry(db, ticket)) changed = true;
  }
  for (const order of db.frpOrders || []) {
    if (syncFrpLedgerEntry(db, order)) changed = true;
  }
  for (const adjustment of db.dailyAdjustments) {
    const type = cleanText(adjustment.type, 20).toUpperCase();
    const normalizedType = dailyAdjustmentTypes.has(type) ? type : "AJUSTE";
    const normalizedDate = normalizeDailyCloseDate(adjustment.dateStamp || adjustment.date);
    if (adjustment.type !== normalizedType || adjustment.dateStamp !== normalizedDate) {
      adjustment.type = normalizedType;
      adjustment.dateStamp = normalizedDate;
      changed = true;
    }
    adjustment.status ||= "APPROVED";
    adjustment.currency = cleanText(adjustment.currency, 10).toUpperCase();
    adjustment.amount = moneyNumber(adjustment.amount || 0);
  }
  for (const close of db.dailyCloses) {
    const status = cleanText(close.status, 20).toUpperCase();
    const normalizedStatus = dailyCloseStatuses.has(status) ? status : "ABIERTO";
    const normalizedDate = normalizeDailyCloseDate(close.dateStamp || close.date);
    if (close.status !== normalizedStatus || close.dateStamp !== normalizedDate) {
      close.status = normalizedStatus;
      close.dateStamp = normalizedDate;
      changed = true;
    }
  }
  return changed;
}

function dailyGroupKey(parts) {
  return parts.map((part) => cleanText(part || "-", 120)).join("||");
}

function ensureDailyGroup(map, parts, seed = {}) {
  const key = dailyGroupKey(parts);
  if (!map.has(key)) {
    map.set(key, {
      key,
      grossAmount: 0,
      refundAmount: 0,
      adjustmentAmount: 0,
      netAmount: 0,
      paymentCount: 0,
      equipmentCount: 0,
      ...seed,
    });
  }
  return map.get(key);
}

function applyLedgerToGroup(group, entry) {
  group.grossAmount = moneyNumber(group.grossAmount + Number(entry.amount || 0));
  group.netAmount = moneyNumber(group.netAmount + Number(entry.amount || 0));
  group.paymentCount += 1;
  group.equipmentCount += Number(entry.quantity || 0);
}

function applyAdjustmentToGroup(group, adjustment) {
  const amount = moneyNumber(adjustment.amount || 0);
  if (adjustment.type === "REEMBOLSO") {
    group.refundAmount = moneyNumber(group.refundAmount + amount);
    group.netAmount = moneyNumber(group.netAmount - amount);
  } else {
    group.adjustmentAmount = moneyNumber(group.adjustmentAmount + amount);
    group.netAmount = moneyNumber(group.netAmount + amount);
  }
}

function dailyProofSummary(db, dateStamp) {
  const allProofs = dailyProofRecords(db, dateStamp);
  return {
    pending: allProofs.filter((proof) => proof.status === "PENDIENTE").length,
    rejectedToday: allProofs.filter((proof) => proof.status === "RECHAZADO" && proof.dateStamp === dateStamp).length,
    validatedToday: allProofs.filter((proof) => proof.status === "VALIDADO" && proof.dateStamp === dateStamp).length,
  };
}

function buildDailyCloseReport(db, rawDate = "") {
  normalizeDailyAccountingRecords(db);
  const dateStamp = normalizeDailyCloseDate(rawDate);
  const close = db.dailyCloses.find((candidate) => candidate.dateStamp === dateStamp) || {
    dateStamp,
    status: "ABIERTO",
  };
  const ledgerEntries = (db.paymentLedgerEntries || []).filter((entry) => entry.status === "VALIDATED" && limaDateStamp(entry.validatedAt) === dateStamp);
  const adjustments = (db.dailyAdjustments || []).filter((adjustment) => adjustment.status !== "VOIDED" && adjustment.dateStamp === dateStamp);
  const proofs = dailyProofRecords(db, dateStamp);
  const byCurrency = new Map();
  const byPaymentMethod = new Map();
  const byChannel = new Map();
  const byService = new Map();
  const byValidator = new Map();

  for (const entry of ledgerEntries) {
    applyLedgerToGroup(ensureDailyGroup(byCurrency, [entry.currency], { currency: entry.currency }), entry);
    applyLedgerToGroup(ensureDailyGroup(byPaymentMethod, [entry.paymentMethod], { paymentMethod: entry.paymentMethod, paymentLabel: entry.paymentLabel, currency: entry.currency }), entry);
    applyLedgerToGroup(ensureDailyGroup(byChannel, [entry.workChannel, entry.currency], { workChannel: entry.workChannel, currency: entry.currency }), entry);
    applyLedgerToGroup(ensureDailyGroup(byService, [entry.serviceCode, entry.currency], { serviceCode: entry.serviceCode, serviceName: entry.serviceName, currency: entry.currency }), entry);
    applyLedgerToGroup(ensureDailyGroup(byValidator, [entry.validatedBy, entry.currency], { userId: entry.validatedBy, userName: userNameById(db, entry.validatedBy), currency: entry.currency }), entry);
  }

  for (const adjustment of adjustments) {
    const currency = cleanText(adjustment.currency, 10).toUpperCase();
    applyAdjustmentToGroup(ensureDailyGroup(byCurrency, [currency], { currency }), adjustment);
    applyAdjustmentToGroup(ensureDailyGroup(byPaymentMethod, [adjustment.paymentMethod || "-", currency], {
      paymentMethod: adjustment.paymentMethod || "-",
      paymentLabel: paymentMethods.find((method) => method.code === adjustment.paymentMethod)?.label || "Ajuste manual",
      currency,
    }), adjustment);
    applyAdjustmentToGroup(ensureDailyGroup(byChannel, [adjustment.workChannel || "-", currency], { workChannel: adjustment.workChannel || "-", currency }), adjustment);
    applyAdjustmentToGroup(ensureDailyGroup(byService, [adjustment.serviceCode || "-", currency], {
      serviceCode: adjustment.serviceCode || "-",
      serviceName: services.find((service) => service.code === adjustment.serviceCode)?.name || "Ajuste manual",
      currency,
    }), adjustment);
  }

  const createdTickets = (db.tickets || []).filter((ticket) => limaDateStamp(ticket.createdAt) === dateStamp);
  const createdFrpOrders = (db.frpOrders || []).filter((order) => limaDateStamp(order.createdAt) === dateStamp);
  const finalizedTickets = (db.tickets || []).filter((ticket) => ticket.operationalStatus === "FINALIZADO" && limaDateStamp(ticket.updatedAt) === dateStamp);
  const finalizedFrpJobs = (db.frpJobs || []).filter((job) => job.status === "FINALIZADO" && limaDateStamp(job.doneAt || job.updatedAt) === dateStamp);
  const technicians = new Map();
  for (const ticket of finalizedTickets) {
    const id = ticket.lastHandledBy || ticket.createdBy || "";
    const group = ensureDailyGroup(technicians, [id], { userId: id, userName: userNameById(db, id), finalizedCount: 0, equipmentCount: 0 });
    group.finalizedCount += 1;
    group.equipmentCount += 1;
  }
  for (const job of finalizedFrpJobs) {
    const id = job.technicianId || "";
    const group = ensureDailyGroup(technicians, [id], { userId: id, userName: userNameById(db, id), finalizedCount: 0, equipmentCount: 0 });
    group.finalizedCount += 1;
    group.equipmentCount += 1;
  }

  const totals = {
    createdTickets: createdTickets.length,
    createdFrpOrders: createdFrpOrders.length,
    createdOrders: createdTickets.length + createdFrpOrders.length,
    validatedPayments: ledgerEntries.length,
    finalizedTickets: finalizedTickets.length,
    finalizedFrpJobs: finalizedFrpJobs.length,
    finalizedServices: finalizedTickets.length + finalizedFrpJobs.length,
    equipmentCreated: createdTickets.length + createdFrpOrders.reduce((sum, order) => sum + Number(order.quantity || 0), 0),
    equipmentFinalized: finalizedTickets.length + finalizedFrpJobs.length,
    pendingProofs: dailyProofSummary(db, dateStamp).pending,
    rejectedProofs: dailyProofSummary(db, dateStamp).rejectedToday,
    validatedProofs: dailyProofSummary(db, dateStamp).validatedToday,
  };

  return {
    dateStamp,
    dateInput: dailyCloseInputDate(dateStamp),
    dateLabel: dailyCloseDisplayDate(dateStamp),
    timezone: "America/Lima",
    status: close.status || "ABIERTO",
    close: {
      id: close.id || "",
      status: close.status || "ABIERTO",
      closedAt: close.closedAt || "",
      closedBy: close.closedBy || "",
      closedByName: userNameById(db, close.closedBy),
      reopenedAt: close.reopenedAt || "",
      reopenedBy: close.reopenedBy || "",
      reopenedByName: userNameById(db, close.reopenedBy),
      reopenReason: close.reopenReason || "",
      notes: close.notes || "",
    },
    totals,
    byCurrency: Array.from(byCurrency.values()).sort((a, b) => String(a.currency).localeCompare(String(b.currency))),
    byPaymentMethod: Array.from(byPaymentMethod.values()).sort((a, b) => String(a.paymentLabel).localeCompare(String(b.paymentLabel))),
    byChannel: Array.from(byChannel.values()).sort((a, b) => String(a.workChannel).localeCompare(String(b.workChannel))),
    byService: Array.from(byService.values()).sort((a, b) => String(a.serviceName).localeCompare(String(b.serviceName))),
    byValidator: Array.from(byValidator.values()).sort((a, b) => String(a.userName).localeCompare(String(b.userName))),
    technicians: Array.from(technicians.values()).sort((a, b) => String(a.userName).localeCompare(String(b.userName))),
    ledgerEntries: ledgerEntries.map((entry) => ({ ...entry, validatedByName: userNameById(db, entry.validatedBy) })),
    proofs,
    adjustments: adjustments.map((adjustment) => ({
      ...adjustment,
      createdByName: userNameById(db, adjustment.createdBy),
      approvedByName: userNameById(db, adjustment.approvedBy),
    })),
    proofSummary: dailyProofSummary(db, dateStamp),
    audit: (db.audit || []).filter((event) => limaDateStamp(event.createdAt) === dateStamp).slice(0, 80).map((event) => ({
      ...event,
      actorName: userNameById(db, event.actorId),
    })),
  };
}

function dailyCloseLinesFromReport(report) {
  const rows = [];
  const addRows = (type, sourceRows) => {
    sourceRows.forEach((row) => rows.push({
      id: crypto.randomUUID(),
      dailyCloseId: "",
      dateStamp: report.dateStamp,
      type,
      currency: row.currency || "",
      paymentMethod: row.paymentMethod || "",
      workChannel: row.workChannel || "",
      serviceCode: row.serviceCode || "",
      grossAmount: moneyNumber(row.grossAmount),
      refundAmount: moneyNumber(row.refundAmount),
      adjustmentAmount: moneyNumber(row.adjustmentAmount),
      netAmount: moneyNumber(row.netAmount),
      paymentCount: Number(row.paymentCount || 0),
      equipmentCount: Number(row.equipmentCount || 0),
      createdAt: nowIso(),
    }));
  };
  addRows("MONEDA", report.byCurrency);
  addRows("METODO_PAGO", report.byPaymentMethod);
  addRows("CANAL", report.byChannel);
  addRows("SERVICIO", report.byService);
  return rows;
}

function closeDailyReport(db, dateStamp, user, notes = "") {
  const report = buildDailyCloseReport(db, dateStamp);
  let close = db.dailyCloses.find((candidate) => candidate.dateStamp === report.dateStamp);
  if (close?.status === "CERRADO") {
    const error = new Error("El cierre de este dia ya esta cerrado.");
    error.status = 409;
    throw error;
  }
  if (!close) {
    close = { id: crypto.randomUUID(), dateStamp: report.dateStamp, openedAt: nowIso(), createdAt: nowIso() };
    db.dailyCloses.unshift(close);
  }
  close.status = "CERRADO";
  close.closedAt = nowIso();
  close.closedBy = user.id;
  close.notes = cleanText(notes, 500);
  close.totals = report.totals;
  close.updatedAt = close.closedAt;
  db.dailyCloseLines = (db.dailyCloseLines || []).filter((line) => line.dateStamp !== report.dateStamp);
  const lines = dailyCloseLinesFromReport(report).map((line) => ({ ...line, dailyCloseId: close.id }));
  db.dailyCloseLines.push(...lines);
  // QUE: PR-2a.4 — al cerrar dia, marcar como deuda las ordenes VIP del dia que
  // NO tienen pago validado. FINAL §3 — VIP es postpago, paga al cierre operativo.
  // El bloqueo del dia siguiente (createOrder verifica) se basa en estos campos.
  const debtMarkedOrderIds = [];
  for (const customerOrder of db.customerOrders || []) {
    if (limaDateStamp(customerOrder.createdAt) !== report.dateStamp) continue;
    if (customerOrder.debtAmount && !customerOrder.debtClearedAt) continue; // ya marcado
    if (customerOrder.debtClearedAt) continue; // pagado ya
    const client = db.customerClients.find((candidate) => candidate.id === customerOrder.clientId);
    if (!client || normalizeCustomerStatus(client.status) !== "VIP") continue;
    const frpOrder = db.frpOrders.find((candidate) => candidate.id === customerOrder.frpOrderId);
    const isPaid = frpOrder?.checklist?.paymentValidated || frpOrder?.paymentStatus === "PAGO_VALIDADO";
    if (isPaid) continue;
    customerOrder.debtAmount = moneyNumber(customerOrder.totalPrice || 0);
    customerOrder.debtFromCloseId = close.id;
    customerOrder.debtMarkedAt = close.closedAt;
    customerOrder.debtClearedAt = "";
    customerOrder.updatedAt = close.closedAt;
    debtMarkedOrderIds.push(customerOrder.id);
  }
  audit(db, user.id, "DAILY_CLOSE_CLOSED", close.id, {
    dateStamp: report.dateStamp,
    lineCount: lines.length,
    totals: report.totals,
    vipDebtsMarked: debtMarkedOrderIds.length,
  });
  return buildDailyCloseReport(db, report.dateStamp);
}

function reopenDailyReport(db, dateStamp, user, reason = "") {
  const close = db.dailyCloses.find((candidate) => candidate.dateStamp === normalizeDailyCloseDate(dateStamp));
  const cleanReason = cleanText(reason, 300);
  if (!close || close.status !== "CERRADO") {
    const error = new Error("Solo se puede reabrir un cierre cerrado.");
    error.status = 400;
    throw error;
  }
  if (!cleanReason) {
    const error = new Error("Indica el motivo para reabrir.");
    error.status = 400;
    throw error;
  }
  close.status = "REABIERTO";
  close.reopenedAt = nowIso();
  close.reopenedBy = user.id;
  close.reopenReason = cleanReason;
  close.updatedAt = close.reopenedAt;
  audit(db, user.id, "DAILY_CLOSE_REOPENED", close.id, { dateStamp: close.dateStamp, reason: cleanReason });
  return buildDailyCloseReport(db, close.dateStamp);
}

function createDailyAdjustment(db, dateStamp, user, input = {}) {
  const type = cleanText(input.type, 20).toUpperCase();
  const normalizedType = dailyAdjustmentTypes.has(type) ? type : "";
  const amount = moneyNumber(input.amount || 0);
  const currency = cleanText(input.currency, 10).toUpperCase();
  const reason = cleanText(input.reason, 300);
  const paymentMethod = cleanText(input.paymentMethod, 80);
  const workChannel = normalizeWorkChannel(input.workChannel) || "";
  const serviceCode = cleanText(input.serviceCode, 80);
  if (!normalizedType) {
    const error = new Error("Tipo de ajuste invalido.");
    error.status = 400;
    throw error;
  }
  if (!amount || amount <= 0 || !currency) {
    const error = new Error("Monto y moneda son obligatorios.");
    error.status = 400;
    throw error;
  }
  if (!reason) {
    const error = new Error("El motivo del ajuste o reembolso es obligatorio.");
    error.status = 400;
    throw error;
  }
  const exchange = exchangeRateForCurrency(db, currency);
  const adjustment = {
    id: crypto.randomUUID(),
    dateStamp: normalizeDailyCloseDate(dateStamp),
    type: normalizedType,
    amount,
    currency,
    amountUsdtEstimate: ledgerAmountUsdtFromRate(amount, currency, exchange.ratePerUsdt),
    exchangeRateToUsdt: exchange.ratePerUsdt,
    exchangeRateDate: exchange.exchangeRateDate,
    paymentMethod,
    paymentLabel: paymentMethods.find((method) => method.code === paymentMethod)?.label || "",
    workChannel,
    serviceCode,
    serviceName: services.find((service) => service.code === serviceCode)?.name || "",
    reason,
    status: "APPROVED",
    createdBy: user.id,
    approvedBy: user.id,
    createdAt: nowIso(),
    approvedAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.dailyAdjustments.unshift(adjustment);
  audit(db, user.id, normalizedType === "REEMBOLSO" ? "DAILY_CLOSE_REFUND_ADDED" : "DAILY_CLOSE_ADJUSTMENT_ADDED", adjustment.id, {
    dateStamp: adjustment.dateStamp,
    amount,
    currency,
    paymentMethod,
    workChannel,
    serviceCode,
    reason,
  });
  return adjustment;
}

function dailyProofRecords(db, dateStamp = "") {
  const proofs = [];
  const pushProof = (proof, source) => {
    const status = proof.reviewStatus || "PENDIENTE";
    const dateSource = proof.reviewedAt || proof.updatedAt || proof.uploadedAt || proof.createdAt;
    proofs.push({
      sourceType: source.sourceType,
      sourceCode: source.sourceCode,
      clientName: source.clientName || "",
      serviceName: source.serviceName || "",
      workChannel: source.workChannel || "",
      status,
      uploadedAt: proof.uploadedAt || proof.createdAt || "",
      uploadedByName: userNameById(db, proof.uploadedBy),
      reviewedAt: proof.reviewedAt || "",
      reviewedByName: userNameById(db, proof.reviewedBy),
      dateStamp: limaDateStamp(dateSource),
      hash: proof.hash || "",
    });
  };
  for (const ticket of db.tickets || []) {
    for (const proof of ticket.paymentProofs || []) {
      pushProof(proof, {
        sourceType: "TICKET",
        sourceCode: ticket.code,
        clientName: ticket.clientName,
        serviceName: ticket.serviceName,
        workChannel: fallbackTicketChannel(ticket, db),
      });
    }
  }
  for (const order of db.frpOrders || []) {
    for (const proof of order.paymentProofs || []) {
      pushProof(proof, {
        sourceType: "FRP_ORDER",
        sourceCode: order.code,
        clientName: order.clientName,
        serviceName: order.serviceName,
        workChannel: order.workChannel || frpWorkChannel,
      });
    }
  }
  if (!dateStamp) return proofs;
  return proofs.filter((proof) => proof.status === "PENDIENTE" || proof.dateStamp === dateStamp);
}

function xmlEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function excelCell(value) {
  const type = typeof value === "number" && Number.isFinite(value) ? "Number" : "String";
  const text = type === "Number" ? String(value) : xmlEscape(value);
  return `<Cell><Data ss:Type="${type}">${text}</Data></Cell>`;
}

function excelRow(values) {
  return `<Row>${values.map(excelCell).join("")}</Row>`;
}

function excelWorksheet(name, rows) {
  const safeName = xmlEscape(cleanText(name, 31) || "Hoja");
  return `<Worksheet ss:Name="${safeName}"><Table>${rows.map(excelRow).join("")}</Table></Worksheet>`;
}

function dailyCloseWorkbookXml(report) {
  const commonMoneyHeaders = ["Clave", "Etiqueta", "Moneda", "Bruto", "Reembolsos", "Ajustes", "Neto", "Pagos", "Equipos"];
  const groupRows = (rows, labelKey, keyKey = "key") => [
    commonMoneyHeaders,
    ...rows.map((row) => [
      row[keyKey] || row.key || "",
      row[labelKey] || row.paymentLabel || row.serviceName || row.workChannel || row.currency || "",
      row.currency || "",
      row.grossAmount || 0,
      row.refundAmount || 0,
      row.adjustmentAmount || 0,
      row.netAmount || 0,
      row.paymentCount || 0,
      row.equipmentCount || 0,
    ]),
  ];
  const sheets = [
    excelWorksheet("Resumen", [
      ["Fecha", report.dateLabel],
      ["Zona horaria", report.timezone],
      ["Estado", report.status],
      ["Cerrado por", report.close.closedByName || ""],
      ["Cerrado en", report.close.closedAt || ""],
      ["Reabierto por", report.close.reopenedByName || ""],
      ["Motivo reapertura", report.close.reopenReason || ""],
      ["Ordenes creadas", report.totals.createdOrders],
      ["Pagos validados", report.totals.validatedPayments],
      ["Servicios finalizados", report.totals.finalizedServices],
      ["Equipos creados", report.totals.equipmentCreated],
      ["Equipos finalizados", report.totals.equipmentFinalized],
      ["Comprobantes pendientes", report.totals.pendingProofs],
      ["Comprobantes rechazados", report.totals.rejectedProofs],
      ["Comprobantes validados", report.totals.validatedProofs],
    ]),
    excelWorksheet("Monedas", groupRows(report.byCurrency, "currency", "currency")),
    excelWorksheet("Metodos", groupRows(report.byPaymentMethod, "paymentLabel", "paymentMethod")),
    excelWorksheet("WhatsApp", groupRows(report.byChannel, "workChannel", "workChannel")),
    excelWorksheet("Servicios", groupRows(report.byService, "serviceName", "serviceCode")),
    excelWorksheet("Validadores", [
      commonMoneyHeaders,
      ...report.byValidator.map((row) => [
        row.userId || "",
        row.userName || "",
        row.currency || "",
        row.grossAmount || 0,
        row.refundAmount || 0,
        row.adjustmentAmount || 0,
        row.netAmount || 0,
        row.paymentCount || 0,
        row.equipmentCount || 0,
      ]),
    ]),
    excelWorksheet("Tecnicos", [
      ["Usuario", "Finalizados", "Equipos"],
      ...report.technicians.map((row) => [row.userName || row.userId || "Sistema", row.finalizedCount || 0, row.equipmentCount || 0]),
    ]),
    excelWorksheet("Pagos", [
      ["Codigo", "Origen", "Cliente", "Servicio", "WhatsApp", "Monto", "Moneda", "Metodo", "Valido por", "Validado en", "Tasa USDT", "USDT estimado", "Comprobantes"],
      ...report.ledgerEntries.map((entry) => [
        entry.sourceCode,
        entry.sourceType,
        entry.clientName,
        entry.serviceName,
        entry.workChannel,
        entry.amount,
        entry.currency,
        entry.paymentLabel,
        entry.validatedByName,
        entry.validatedAt,
        entry.exchangeRateToUsdt || 0,
        entry.amountUsdtEstimate || 0,
        entry.proofCount || 0,
      ]),
    ]),
    excelWorksheet("Comprobantes", [
      ["Codigo", "Origen", "Cliente", "Servicio", "WhatsApp", "Estado", "Subido en", "Subido por", "Revisado en", "Revisado por"],
      ...report.proofs.map((proof) => [
        proof.sourceCode,
        proof.sourceType,
        proof.clientName,
        proof.serviceName,
        proof.workChannel,
        proof.status,
        proof.uploadedAt,
        proof.uploadedByName,
        proof.reviewedAt,
        proof.reviewedByName,
      ]),
    ]),
    excelWorksheet("Ajustes", [
      ["Tipo", "Monto", "Moneda", "Metodo", "WhatsApp", "Servicio", "Motivo", "Creado por", "Creado en", "Tasa USDT", "USDT estimado"],
      ...report.adjustments.map((adjustment) => [
        adjustment.type,
        adjustment.amount,
        adjustment.currency,
        adjustment.paymentLabel || adjustment.paymentMethod,
        adjustment.workChannel,
        adjustment.serviceName || adjustment.serviceCode,
        adjustment.reason,
        adjustment.createdByName,
        adjustment.createdAt,
        adjustment.exchangeRateToUsdt || 0,
        adjustment.amountUsdtEstimate || 0,
      ]),
    ]),
    excelWorksheet("Auditoria", [
      ["Evento", "Actor", "Objetivo", "Fecha", "Detalle"],
      ...report.audit.map((event) => [
        event.action,
        event.actorName,
        event.targetId || "",
        event.createdAt,
        JSON.stringify(event.detail || {}),
      ]),
    ]),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
${sheets.join("")}
</Workbook>`;
}

function normalizeMasterClientStatus(value) {
  const status = cleanText(value, 40).toUpperCase();
  return masterClientStatuses.has(status) ? status : "ACTIVO";
}

function sourceRecordForLink(db, sourceType, sourceId) {
  if (sourceType === "INTERNAL_CLIENT") return db.clients.find((client) => client.id === sourceId) || null;
  if (sourceType === "PORTAL_CLIENT") return db.customerClients.find((client) => client.id === sourceId) || null;
  return null;
}

function sourceClientName(source) {
  return cleanText(source?.name || source?.clientName || "Cliente", 90);
}

function sourceClientWhatsapp(source) {
  return normalizePhone(source?.whatsapp || source?.clientWhatsapp || "");
}

function sourceClientCountry(source) {
  return cleanText(source?.country || "", 40);
}

function sourceClientEmail(sourceType, source, db) {
  if (sourceType !== "PORTAL_CLIENT") return "";
  const user = db.customerUsers.find((candidate) => candidate.clientId === source?.id && candidate.active !== false);
  return normalizeEmail(source?.primaryEmail || user?.email || "");
}

function countryCompatible(a, b) {
  const left = normalizeForMatch(a);
  const right = normalizeForMatch(b);
  return Boolean(left && right && left === right);
}

function activeClientLinks(db) {
  return (db.clientLinks || []).filter((link) => link.active !== false && !link.unlinkedAt);
}

function activeClientLinkForSource(db, sourceType, sourceId) {
  return activeClientLinks(db).find((link) => link.sourceType === sourceType && link.sourceId === sourceId) || null;
}

function masterClientForSource(db, sourceType, sourceId) {
  const link = activeClientLinkForSource(db, sourceType, sourceId);
  return link ? db.masterClients.find((master) => master.id === link.masterClientId && normalizeMasterClientStatus(master.status) !== "MERGED") || null : null;
}

function masterClientIdForSource(db, sourceType, sourceId) {
  return masterClientForSource(db, sourceType, sourceId)?.id || "";
}

function sourceIdsForMaster(db, sourceType, masterClientId) {
  return activeClientLinks(db)
    .filter((link) => link.masterClientId === masterClientId && link.sourceType === sourceType)
    .map((link) => link.sourceId);
}

function linkedPortalClientsForMaster(db, masterClientId) {
  const ids = new Set(sourceIdsForMaster(db, "PORTAL_CLIENT", masterClientId));
  return db.customerClients.filter((client) => ids.has(client.id));
}

function masterHasUnverifiedPortal(db, masterClientId) {
  return linkedPortalClientsForMaster(db, masterClientId).some((client) => !customerEmailIsVerified(client));
}

function mastersByWhatsapp(db, whatsapp) {
  const targetPhone = phoneKey(whatsapp);
  if (!targetPhone) return [];
  return db.masterClients.filter((master) => {
    if (["MERGED", "BLOQUEADO"].includes(normalizeMasterClientStatus(master.status))) return false;
    return phoneKey(master.primaryWhatsapp) === targetPhone;
  });
}

function mastersByNameCountry(db, name, country) {
  const nameKey = normalizeForMatch(name);
  const countryKey = normalizeForMatch(country);
  if (!nameKey || !countryKey) return [];
  return db.masterClients.filter((master) => {
    if (["MERGED", "BLOQUEADO"].includes(normalizeMasterClientStatus(master.status))) return false;
    return normalizeForMatch(master.displayName) === nameKey && normalizeForMatch(master.country) === countryKey;
  });
}

function publicMasterClient(master) {
  return {
    id: master.id,
    displayName: master.displayName,
    primaryWhatsapp: master.primaryWhatsapp || "",
    country: master.country || "",
    primaryEmail: master.primaryEmail || "",
    status: normalizeMasterClientStatus(master.status),
    createdAt: master.createdAt,
    updatedAt: master.updatedAt,
  };
}

function publicClientLink(link, db) {
  const source = sourceRecordForLink(db, link.sourceType, link.sourceId);
  const master = db.masterClients.find((candidate) => candidate.id === link.masterClientId);
  return {
    id: link.id,
    masterClientId: link.masterClientId,
    masterName: master?.displayName || "",
    sourceType: link.sourceType,
    sourceId: link.sourceId,
    sourceName: sourceClientName(source),
    sourceWhatsapp: sourceClientWhatsapp(source),
    sourceCountry: sourceClientCountry(source),
    confidence: link.confidence || "",
    active: link.active !== false && !link.unlinkedAt,
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
  };
}

function publicClientLinkSuggestion(suggestion, db) {
  const source = sourceRecordForLink(db, suggestion.sourceType, suggestion.sourceId);
  const master = db.masterClients.find((candidate) => candidate.id === suggestion.candidateMasterClientId);
  return {
    id: suggestion.id,
    status: suggestion.status,
    sourceType: suggestion.sourceType,
    sourceId: suggestion.sourceId,
    sourceName: sourceClientName(source),
    sourceWhatsapp: sourceClientWhatsapp(source),
    sourceCountry: sourceClientCountry(source),
    candidateMasterClientId: suggestion.candidateMasterClientId || "",
    candidateName: master?.displayName || "",
    candidateWhatsapp: master?.primaryWhatsapp || "",
    candidateCountry: master?.country || "",
    reason: suggestion.reason || "",
    confidence: suggestion.confidence || "",
    createdAt: suggestion.createdAt,
    updatedAt: suggestion.updatedAt,
  };
}

function publicClientMasterState(db) {
  return {
    masters: db.masterClients.slice(0, 300).map(publicMasterClient),
    links: activeClientLinks(db).slice(0, 300).map((link) => publicClientLink(link, db)),
    suggestions: db.clientLinkSuggestions
      .filter((suggestion) => ["PENDING", "BLOCKED"].includes(suggestion.status))
      .slice(0, 100)
      .map((suggestion) => publicClientLinkSuggestion(suggestion, db)),
  };
}

function createMasterClient(db, sourceType, source, actorId, detail = {}) {
  const status = sourceType === "PORTAL_CLIENT" && !customerEmailIsVerified(source) ? "PENDIENTE_VERIFICACION" : "ACTIVO";
  const master = {
    id: crypto.randomUUID(),
    displayName: sourceClientName(source),
    primaryWhatsapp: sourceClientWhatsapp(source),
    country: sourceClientCountry(source),
    primaryEmail: sourceClientEmail(sourceType, source, db),
    status,
    source: sourceType,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.masterClients.unshift(master);
  audit(db, actorId, "CLIENT_MASTER_CREATED", master.id, {
    sourceType,
    sourceId: source?.id || "",
    status,
    ...detail,
  });
  return master;
}

function updateMasterFromSource(db, master, sourceType, source) {
  let changed = false;
  const whatsapp = sourceClientWhatsapp(source);
  const country = sourceClientCountry(source);
  const email = sourceClientEmail(sourceType, source, db);
  if (!master.displayName && sourceClientName(source)) {
    master.displayName = sourceClientName(source);
    changed = true;
  }
  if (!phoneKey(master.primaryWhatsapp) && whatsapp) {
    master.primaryWhatsapp = whatsapp;
    changed = true;
  }
  if (!master.country && country) {
    master.country = country;
    changed = true;
  }
  if (!master.primaryEmail && email) {
    master.primaryEmail = email;
    changed = true;
  }
  if (sourceType === "PORTAL_CLIENT" && customerEmailIsVerified(source) && normalizeMasterClientStatus(master.status) === "PENDIENTE_VERIFICACION") {
    master.status = "ACTIVO";
    changed = true;
  }
  if (changed) master.updatedAt = nowIso();
  return changed;
}

function moveCustomerBenefitsToMaster(db, clientId, masterClientId) {
  let changed = false;
  const existingMasterBenefit = db.customerBenefits.find((benefit) => benefit.masterClientId === masterClientId && benefit.active !== false);
  const clientBenefits = db.customerBenefits.filter((benefit) => benefit.clientId === clientId);
  if (!existingMasterBenefit && !clientBenefits.length) {
    db.customerBenefits.push(defaultCustomerBenefit(clientId, masterClientId));
    return true;
  }
  for (const benefit of clientBenefits) {
    if (!benefit.masterClientId) {
      benefit.masterClientId = masterClientId;
      benefit.updatedAt = nowIso();
      changed = true;
    }
  }
  return changed;
}

function markSuggestionsForSource(db, sourceType, sourceId, status, actorId, reason = "") {
  let changed = false;
  for (const suggestion of db.clientLinkSuggestions) {
    if (suggestion.sourceType !== sourceType || suggestion.sourceId !== sourceId) continue;
    if (!["PENDING", "BLOCKED"].includes(suggestion.status)) continue;
    suggestion.status = status;
    suggestion.reviewedBy = actorId || "";
    suggestion.reviewedAt = nowIso();
    suggestion.updatedAt = suggestion.reviewedAt;
    if (reason) suggestion.reviewReason = reason;
    changed = true;
  }
  return changed;
}

function maybeMergeOrphanMaster(db, oldMasterId, newMasterId, actorId, reason = "reassigned") {
  if (!oldMasterId || oldMasterId === newMasterId) return false;
  const hasActiveLinks = activeClientLinks(db).some((link) => link.masterClientId === oldMasterId);
  if (hasActiveLinks) return false;
  const master = db.masterClients.find((candidate) => candidate.id === oldMasterId);
  if (!master || normalizeMasterClientStatus(master.status) === "MERGED") return false;
  master.status = "MERGED";
  master.mergedIntoMasterClientId = newMasterId;
  master.mergedAt = nowIso();
  master.updatedAt = master.mergedAt;
  for (const benefit of db.customerBenefits) {
    if (benefit.masterClientId === oldMasterId) {
      benefit.masterClientId = newMasterId;
      benefit.updatedAt = nowIso();
    }
  }
  audit(db, actorId, "CLIENT_MASTER_MERGED", oldMasterId, { into: newMasterId, reason });
  return true;
}

function linkSourceToMaster(db, sourceType, source, masterClientId, actorId, detail = {}) {
  if (!clientLinkSourceTypes.has(sourceType) || !source?.id || !masterClientId) return false;
  const master = db.masterClients.find((candidate) => candidate.id === masterClientId);
  if (!master || ["MERGED", "BLOQUEADO"].includes(normalizeMasterClientStatus(master.status))) return false;
  let changed = false;
  const current = activeClientLinkForSource(db, sourceType, source.id);
  if (current?.masterClientId === masterClientId) {
    let sameMasterChanged = false;
    if (source.masterClientId !== masterClientId) {
      source.masterClientId = masterClientId;
      source.updatedAt = nowIso();
      sameMasterChanged = true;
    }
    sameMasterChanged = updateMasterFromSource(db, master, sourceType, source) || sameMasterChanged;
    if (sourceType === "PORTAL_CLIENT") {
      sameMasterChanged = moveCustomerBenefitsToMaster(db, source.id, masterClientId) || sameMasterChanged;
    }
    return sameMasterChanged;
  }
  if (current) {
    current.active = false;
    current.unlinkedAt = nowIso();
    current.unlinkedBy = actorId || "";
    current.updatedAt = current.unlinkedAt;
    audit(db, actorId, "CLIENT_MASTER_UNLINKED", current.id, {
      sourceType,
      sourceId: source.id,
      from: current.masterClientId,
      reason: detail.reason || "reassigned",
    });
    changed = true;
    maybeMergeOrphanMaster(db, current.masterClientId, masterClientId, actorId, detail.reason || "reassigned");
  }
  const link = {
    id: crypto.randomUUID(),
    masterClientId,
    sourceType,
    sourceId: source.id,
    confidence: detail.confidence || "EXACT_WHATSAPP",
    signals: detail.signals || {},
    active: true,
    createdBy: actorId || "system",
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.clientLinks.unshift(link);
  source.masterClientId = masterClientId;
  source.updatedAt = nowIso();
  updateMasterFromSource(db, master, sourceType, source);
  if (sourceType === "PORTAL_CLIENT") moveCustomerBenefitsToMaster(db, source.id, masterClientId);
  markSuggestionsForSource(db, sourceType, source.id, "LINKED", actorId, detail.reason || "linked");
  audit(db, actorId, "CLIENT_MASTER_LINKED", masterClientId, {
    linkId: link.id,
    sourceType,
    sourceId: source.id,
    confidence: link.confidence,
    reason: detail.reason || "",
  });
  return true;
}

function ensureIsolatedMasterForSource(db, sourceType, source, actorId, reason = "isolated") {
  const currentMaster = masterClientForSource(db, sourceType, source.id);
  if (currentMaster) {
    updateMasterFromSource(db, currentMaster, sourceType, source);
    return currentMaster;
  }
  const master = createMasterClient(db, sourceType, source, actorId, { reason });
  linkSourceToMaster(db, sourceType, source, master.id, actorId, { confidence: "SOURCE_RECORD", reason });
  return master;
}

function ensureClientLinkSuggestion(db, sourceType, source, candidateMasterClientId, status, reason, confidence, actorId, signals = {}) {
  if (!source?.id || !clientLinkSourceTypes.has(sourceType)) return false;
  const normalizedStatus = clientLinkSuggestionStatuses.has(status) ? status : "PENDING";
  const existing = db.clientLinkSuggestions.find((suggestion) => {
    return suggestion.sourceType === sourceType
      && suggestion.sourceId === source.id
      && suggestion.candidateMasterClientId === (candidateMasterClientId || "")
      && suggestion.reason === reason
      && ["PENDING", "BLOCKED"].includes(suggestion.status);
  });
  if (existing) return false;
  const suggestion = {
    id: crypto.randomUUID(),
    sourceType,
    sourceId: source.id,
    candidateMasterClientId: candidateMasterClientId || "",
    status: normalizedStatus,
    reason,
    confidence,
    signals,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.clientLinkSuggestions.unshift(suggestion);
  audit(db, actorId, normalizedStatus === "BLOCKED" ? "CLIENT_MASTER_LINK_BLOCKED" : "CLIENT_MASTER_LINK_SUGGESTED", suggestion.id, {
    sourceType,
    sourceId: source.id,
    candidateMasterClientId: candidateMasterClientId || "",
    reason,
    confidence,
  });
  return true;
}

function compatibleExactMastersForSource(db, source, excludeMasterId = "") {
  const whatsapp = sourceClientWhatsapp(source);
  const country = sourceClientCountry(source);
  return mastersByWhatsapp(db, whatsapp).filter((master) => {
    if (excludeMasterId && master.id === excludeMasterId) return false;
    return countryCompatible(master.country, country);
  });
}

function reconcileInternalClientLink(db, client, actorId = null) {
  if (!client?.id) return false;
  let changed = false;
  const currentMaster = masterClientForSource(db, "INTERNAL_CLIENT", client.id);
  if (currentMaster) changed = updateMasterFromSource(db, currentMaster, "INTERNAL_CLIENT", client) || changed;
  const whatsapp = sourceClientWhatsapp(client);
  const country = sourceClientCountry(client);
  if (whatsapp) {
    const compatible = compatibleExactMastersForSource(db, client, currentMaster?.id || "");
    const blocked = mastersByWhatsapp(db, whatsapp).filter((master) => !countryCompatible(master.country, country));
    if (blocked.length) {
      ensureIsolatedMasterForSource(db, "INTERNAL_CLIENT", client, actorId, "whatsapp_country_conflict");
      if (!currentMaster) changed = true;
      for (const master of blocked) {
        changed = ensureClientLinkSuggestion(db, "INTERNAL_CLIENT", client, master.id, "BLOCKED", "PAIS_CONFLICTIVO", "EXACT_WHATSAPP", actorId, {
          whatsapp,
          sourceCountry: country,
          masterCountry: master.country,
        }) || changed;
      }
      return changed;
    }
    const safeCompatible = compatible.filter((master) => !masterHasUnverifiedPortal(db, master.id));
    if (safeCompatible.length === 1) {
      return linkSourceToMaster(db, "INTERNAL_CLIENT", client, safeCompatible[0].id, actorId, {
        confidence: "EXACT_WHATSAPP",
        reason: "internal_exact_whatsapp",
        signals: { whatsapp, country },
      }) || changed;
    }
    if (compatible.length) {
      ensureIsolatedMasterForSource(db, "INTERNAL_CLIENT", client, actorId, "exact_whatsapp_review");
      if (!currentMaster) changed = true;
      for (const master of compatible) {
        changed = ensureClientLinkSuggestion(db, "INTERNAL_CLIENT", client, master.id, "PENDING", masterHasUnverifiedPortal(db, master.id) ? "PORTAL_EMAIL_NO_VERIFICADO" : "MULTIPLES_COINCIDENCIAS", "EXACT_WHATSAPP", actorId, { whatsapp, country }) || changed;
      }
      return changed;
    }
  }
  const own = ensureIsolatedMasterForSource(db, "INTERNAL_CLIENT", client, actorId, "internal_client_created");
  if (!currentMaster) changed = true;
  const weakMatches = mastersByNameCountry(db, client.name, client.country).filter((master) => master.id !== own.id);
  for (const master of weakMatches) {
    changed = ensureClientLinkSuggestion(db, "INTERNAL_CLIENT", client, master.id, "PENDING", "NOMBRE_PAIS", "WEAK_NAME_COUNTRY", actorId, {
      sourceName: client.name,
      sourceCountry: client.country,
    }) || changed;
  }
  return changed;
}

function reconcilePortalClientLink(db, client, actorId = null) {
  if (!client?.id) return false;
  let changed = false;
  const currentMaster = masterClientForSource(db, "PORTAL_CLIENT", client.id);
  if (currentMaster) changed = updateMasterFromSource(db, currentMaster, "PORTAL_CLIENT", client) || changed;
  const ownMaster = currentMaster || ensureIsolatedMasterForSource(db, "PORTAL_CLIENT", client, actorId, "portal_client_created");
  if (!currentMaster) changed = true;
  const whatsapp = sourceClientWhatsapp(client);
  const country = sourceClientCountry(client);
  if (!whatsapp || normalizeCustomerStatus(client.status) === "BLOQUEADO") return changed;
  const compatible = compatibleExactMastersForSource(db, client, ownMaster.id);
  const blocked = mastersByWhatsapp(db, whatsapp).filter((master) => master.id !== ownMaster.id && !countryCompatible(master.country, country));
  if (blocked.length) {
    for (const master of blocked) {
      changed = ensureClientLinkSuggestion(db, "PORTAL_CLIENT", client, master.id, "BLOCKED", "PAIS_CONFLICTIVO", "EXACT_WHATSAPP", actorId, {
        whatsapp,
        sourceCountry: country,
        masterCountry: master.country,
      }) || changed;
    }
    return changed;
  }
  if (!customerEmailIsVerified(client)) {
    for (const master of compatible) {
      changed = ensureClientLinkSuggestion(db, "PORTAL_CLIENT", client, master.id, "PENDING", "EMAIL_NO_VERIFICADO", "EXACT_WHATSAPP", actorId, { whatsapp, country }) || changed;
    }
    return changed;
  }
  if (compatible.length === 1) {
    return linkSourceToMaster(db, "PORTAL_CLIENT", client, compatible[0].id, actorId, {
      confidence: "EXACT_WHATSAPP_VERIFIED_EMAIL",
      reason: "portal_verified_exact_whatsapp",
      signals: { whatsapp, country, emailVerified: true },
    }) || changed;
  }
  if (compatible.length > 1) {
    for (const master of compatible) {
      changed = ensureClientLinkSuggestion(db, "PORTAL_CLIENT", client, master.id, "PENDING", "MULTIPLES_COINCIDENCIAS", "EXACT_WHATSAPP", actorId, { whatsapp, country }) || changed;
    }
    return changed;
  }
  const weakMatches = mastersByNameCountry(db, client.name, client.country).filter((master) => master.id !== ownMaster.id);
  for (const master of weakMatches) {
    changed = ensureClientLinkSuggestion(db, "PORTAL_CLIENT", client, master.id, "PENDING", "NOMBRE_PAIS", "WEAK_NAME_COUNTRY", actorId, {
      sourceName: client.name,
      sourceCountry: client.country,
    }) || changed;
  }
  return changed;
}

function normalizeMasterClientRecords(db) {
  db.masterClients ||= [];
  db.clientLinks ||= [];
  db.clientLinkSuggestions ||= [];
  let changed = false;
  for (const master of db.masterClients) {
    const status = normalizeMasterClientStatus(master.status);
    if (master.status !== status) {
      master.status = status;
      changed = true;
    }
    master.displayName = cleanText(master.displayName || master.name || "Cliente", 90);
    master.primaryWhatsapp = normalizePhone(master.primaryWhatsapp || "");
    master.country = cleanText(master.country || "", 40);
    master.primaryEmail = normalizeEmail(master.primaryEmail || "");
    master.createdAt ||= nowIso();
    master.updatedAt ||= master.createdAt;
  }
  for (const link of db.clientLinks) {
    if (!clientLinkSourceTypes.has(link.sourceType)) {
      link.active = false;
      changed = true;
    }
    link.active = link.active !== false && !link.unlinkedAt;
    link.createdAt ||= nowIso();
    link.updatedAt ||= link.createdAt;
  }
  for (const suggestion of db.clientLinkSuggestions) {
    if (!clientLinkSuggestionStatuses.has(suggestion.status)) {
      suggestion.status = "PENDING";
      changed = true;
    }
    suggestion.createdAt ||= nowIso();
    suggestion.updatedAt ||= suggestion.createdAt;
  }
  for (const client of db.clients) {
    changed = reconcileInternalClientLink(db, client, null) || changed;
  }
  for (const client of db.customerClients) {
    changed = reconcilePortalClientLink(db, client, null) || changed;
  }
  return changed;
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey.toString("hex"));
    });
  });
  return `${salt}:${hash}`;
}

async function verifyPassword(password, stored) {
  const [salt, savedHash] = String(stored || "").split(":");
  if (!salt || !savedHash) return false;
  const hash = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey.toString("hex"));
    });
  });
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(savedHash, "hex"));
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

function ensureDevice(db, req) {
  let token = getCookie(req, deviceCookieName);
  if (!token) token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  let device = db.devices.find((candidate) => candidate.tokenHash === tokenHash);
  if (!device) {
    device = {
      id: crypto.randomUUID(),
      tokenHash,
      adminUserIds: [],
      userAgent: cleanText(req.headers["user-agent"] || "unknown", 180),
      firstIpHash: hashToken(clientIp(req)),
      createdAt: nowIso(),
    };
    db.devices.push(device);
  }
  device.adminUserIds ||= [];
  device.lastSeenAt = nowIso();
  device.lastSeenAtMs = Date.now();
  return { token, device };
}

function deviceIsTrustedForAdmin(device, userId) {
  return Boolean(device?.trustVersion === trustedDeviceVersion && device?.adminUserIds?.includes(userId));
}

function trustDeviceForAdmin(device, userId) {
  device.adminUserIds ||= [];
  device.trustVersion = trustedDeviceVersion;
  device.trustedAt = nowIso();
  if (!device.adminUserIds.includes(userId)) {
    device.adminUserIds.push(userId);
  }
}

function revokeAdminDevicesExcept(db, userId, keepDeviceId = "") {
  let revoked = 0;
  for (const device of db.devices || []) {
    device.adminUserIds ||= [];
    if (!device.adminUserIds.includes(userId)) continue;
    if (keepDeviceId && device.id === keepDeviceId) continue;
    device.adminUserIds = device.adminUserIds.filter((id) => id !== userId);
    revoked += 1;
  }
  return revoked;
}

function hasTrustedAdminDevice(db, userId) {
  return (db.devices || []).some((device) => deviceIsTrustedForAdmin(device, userId));
}

function upsertAdminDeviceApproval(db, user, device, req) {
  const now = Date.now();
  db.deviceApprovals = (db.deviceApprovals || []).filter((approval) => {
    return !approval.approvedAt && approval.expiresAt > now && !(approval.adminUserId === user.id && approval.deviceId === device.id);
  });
  const approval = {
    id: crypto.randomUUID(),
    adminUserId: user.id,
    deviceId: device.id,
    userAgent: cleanText(req.headers["user-agent"] || device.userAgent || "unknown", 180),
    ipHash: hashToken(clientIp(req)),
    createdAt: nowIso(),
    createdAtMs: now,
    expiresAt: now + deviceApprovalExpiresMs,
    approvedAt: "",
  };
  db.deviceApprovals.push(approval);
  return approval;
}

function publicDeviceSecurity(db, user) {
  if (user.role !== "ADMIN") return { pendingApprovals: [] };
  const now = Date.now();
  return {
    pendingApprovals: (db.deviceApprovals || [])
      .filter((approval) => approval.adminUserId === user.id && !approval.approvedAt && approval.expiresAt > now)
      .map((approval) => ({
        id: approval.id,
        deviceId: approval.deviceId,
        userAgent: approval.userAgent,
        createdAt: approval.createdAt,
      })),
  };
}

function smtpConfig() {
  const host = process.env.ARIAD_SMTP_HOST || process.env.SMTP_HOST || "";
  const user = process.env.ARIAD_SMTP_USER || process.env.SMTP_USER || "";
  const pass = process.env.ARIAD_SMTP_PASS || process.env.SMTP_PASS || "";
  const explicitSecure = String(process.env.ARIAD_SMTP_SECURE || process.env.SMTP_SECURE || "").toLowerCase();
  const secure = explicitSecure ? ["true", "1", "yes"].includes(explicitSecure) : false;
  const portValue = process.env.ARIAD_SMTP_PORT || process.env.SMTP_PORT || (secure ? "465" : "587");
  return {
    host,
    port: Number(portValue),
    secure,
    auth: host && user && pass ? { user, pass } : null,
  };
}

function mailIsConfigured() {
  const config = smtpConfig();
  return Boolean(config.host && Number.isFinite(config.port) && config.auth?.user && config.auth?.pass);
}

function htmlEscape(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clientIp(req) {
  // Cloudflare está delante de Render: cf-connecting-ip es la IP real y no se
  // puede falsificar desde el navegador. Si no hay CF, usamos la última IP de
  // X-Forwarded-For (la que agrega el proxy de Render), no la primera, para que
  // un X-Forwarded-For enviado por el cliente no saltee el rate limit.
  if (req.headers["cf-ray"]) {
    const cf = cleanText(String(req.headers["cf-connecting-ip"] || ""), 80);
    if (cf) return cf;
  }
  const xff = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const candidate = xff.length ? xff[xff.length - 1] : req.socket?.remoteAddress || "unknown";
  return cleanText(candidate, 80);
}

async function sendPasswordResetEmail(user, token) {
  const config = smtpConfig();
  if (!mailIsConfigured()) {
    const error = new Error("Correo de recuperacion no configurado en Render.");
    error.status = 503;
    throw error;
  }
  const resetUrl = `${publicBaseUrl}/?resetToken=${encodeURIComponent(token)}`;
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.auth,
  });
  const safeName = htmlEscape(user.name || "AriadGSM");
  await transporter.sendMail({
    from: mailFrom,
    to: user.email,
    subject: "Restablecer contrasena - AriadGSM Ops",
    text: [
      `Hola ${user.name || ""},`,
      "",
      "Recibimos una solicitud para restablecer tu contrasena en AriadGSM Ops.",
      `Abre este enlace antes de 15 minutos: ${resetUrl}`,
      "",
      "Si no solicitaste este cambio, ignora este correo.",
    ].join("\n"),
    html: `
      <div style="font-family:Arial,sans-serif;color:#101827;line-height:1.5">
        <h2 style="margin:0 0 12px">AriadGSM Ops</h2>
        <p>Hola ${safeName},</p>
        <p>Recibimos una solicitud para restablecer tu contrasena.</p>
        <p><a href="${htmlEscape(resetUrl)}" style="display:inline-block;padding:12px 16px;background:#2177f2;color:#fff;text-decoration:none;border-radius:8px;font-weight:700">Cambiar contrasena</a></p>
        <p>Este enlace vence en 15 minutos y solo se puede usar una vez.</p>
        <p style="color:#667085;font-size:13px">Si no solicitaste este cambio, ignora este correo.</p>
      </div>
    `,
  });
}

function createCustomerEmailVerificationToken(db, customerUser, reason = "register") {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  db.customerEmailVerificationTokens = (db.customerEmailVerificationTokens || []).filter((candidate) => {
    return candidate.userId !== customerUser.id || candidate.usedAt || candidate.expiresAt <= now;
  });
  db.customerEmailVerificationTokens.push({
    id: crypto.randomUUID(),
    userId: customerUser.id,
    clientId: customerUser.clientId,
    email: customerUser.email,
    tokenHash: hashToken(token),
    reason,
    createdAt: nowIso(),
    createdAtMs: now,
    expiresAt: now + customerEmailVerificationExpiresMs,
    usedAt: "",
  });
  return token;
}

async function sendCustomerVerificationEmail(customerUser, client, token) {
  const config = smtpConfig();
  if (!mailIsConfigured()) {
    const error = new Error("Correo de verificacion no configurado en Render.");
    error.status = 503;
    throw error;
  }
  const verifyUrl = `${customerPortalBaseUrl}/cliente?verifyEmail=${encodeURIComponent(token)}`;
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.auth,
  });
  const safeName = htmlEscape(client.name || customerUser.name || "AriadGSM");
  await transporter.sendMail({
    from: mailFrom,
    to: customerUser.email,
    subject: "Verifica tu correo - AriadGSM",
    text: [
      `Hola ${client.name || customerUser.name || ""},`,
      "",
      "Confirma este correo para activar tu portal cliente AriadGSM.",
      `Abre este enlace antes de 24 horas: ${verifyUrl}`,
      "",
      "Si no creaste esta cuenta, ignora este correo.",
    ].join("\n"),
    html: `
      <div style="font-family:Arial,sans-serif;color:#101827;line-height:1.5">
        <h2 style="margin:0 0 12px">AriadGSM Portal Cliente</h2>
        <p>Hola ${safeName},</p>
        <p>Confirma este correo para activar tu portal cliente y crear solicitudes.</p>
        <p><a href="${htmlEscape(verifyUrl)}" style="display:inline-block;padding:12px 16px;background:#2177f2;color:#fff;text-decoration:none;border-radius:8px;font-weight:700">Verificar correo</a></p>
        <p>Este enlace vence en 24 horas y solo se puede usar una vez.</p>
        <p style="color:#667085;font-size:13px">Si no creaste esta cuenta, ignora este correo.</p>
      </div>
    `,
  });
}

function addPortalOrderStream(clientId, stream) {
  if (!portalOrderStreams.has(clientId)) portalOrderStreams.set(clientId, new Set());
  portalOrderStreams.get(clientId).add(stream);
}

function removePortalOrderStream(clientId, stream) {
  const streams = portalOrderStreams.get(clientId);
  if (!streams) return;
  streams.delete(stream);
  if (!streams.size) portalOrderStreams.delete(clientId);
}

function publishPortalOrders(db, clientId, reason = "orders_updated") {
  if (!clientId) return;
  const streams = portalOrderStreams.get(clientId);
  if (!streams?.size) return;
  const payload = {
    reason,
    updatedAt: nowIso(),
    orders: publicCustomerOrdersForClient(db, clientId),
  };
  for (const stream of [...streams]) {
    if (stream.closed || stream.res.destroyed || stream.res.writableEnded) {
      removePortalOrderStream(clientId, stream);
      continue;
    }
    try {
      sendSseEvent(stream.res, "orders", payload, `${Date.now()}`);
    } catch {
      stream.closed = true;
      removePortalOrderStream(clientId, stream);
    }
  }
}

function publishPortalOrdersForFrpOrder(db, frpOrder, reason = "frp_order_updated") {
  const portalOrder = db.customerOrders.find((order) => order.id === frpOrder?.portalOrderId);
  if (portalOrder) publishPortalOrders(db, portalOrder.clientId, reason);
}

// ============================================================
// SSE operador FRP — patron clonado del SSE cliente arriba.
// Map<userId, Set<stream>>; multiples streams por user (laptop + movil).
// Cada publish recomputa publicFrpState(db, streamUser) por stream porque
// el filtro depende de role/canal del operador conectado (un ADMIN ve todos
// los canales; Jack/Angelo solo ven WhatsApp 3).
// Spec operador-frp-express.md §5.2 + AC #9, #13, #36.
// ============================================================
function addFrpOpsStream(userId, stream) {
  if (!frpOpsStreams.has(userId)) frpOpsStreams.set(userId, new Set());
  frpOpsStreams.get(userId).add(stream);
}

function removeFrpOpsStream(userId, stream) {
  const streams = frpOpsStreams.get(userId);
  if (!streams) return;
  streams.delete(stream);
  if (!streams.size) frpOpsStreams.delete(userId);
}

function closeFrpOpsStream(stream) {
  stream.closed = true;
  try { stream.res.end(); } catch { /* ignore */ }
}

function closeFrpOpsStreamsForUser(userId, db, reason = "frp_access_revoked", message = "Tu acceso FRP cambio. Actualizando sesion.") {
  const streams = frpOpsStreams.get(userId);
  if (!streams) return;
  const safeDb = db || { users: [], frpOrders: [], frpJobs: [] };
  const payload = {
    reason,
    updatedAt: nowIso(),
    frp: publicFrpState(safeDb, null),
    notice: {
      type: "error",
      message,
    },
  };
  for (const stream of [...streams]) {
    if (!stream.closed && !stream.res.destroyed && !stream.res.writableEnded) {
      try {
        sendSseEvent(stream.res, "frp", payload, `${Date.now()}`);
      } catch {
        // If the final event cannot be sent, still close the stale stream.
      }
    }
    closeFrpOpsStream(stream);
    removeFrpOpsStream(userId, stream);
  }
}

// QUE: emite un evento SSE "frp" a todos los streams operador conectados.
// El payload incluye reason (string corto) y frp (publicFrpState calculado
// por user). Si opts.notice = { type: 'info'|'error', message } se
// adjunta para que el frontend pueda pintar #frp-message.
// POR QUE: la ambigüedad #1 del reporte de auditoria (sesion de planificacion
// commit 7) decidio NO crear toast flotante. El frontend del 7c reusa
// #frp-message como banner inline. El campo notice es opcional — sin notice
// el frontend solo refresca state silenciosamente.
function publishFrpOps(db, reason = "frp_updated", opts = {}) {
  if (!frpOpsStreams.size) return;
  const updatedAt = nowIso();
  const notice = opts.notice && typeof opts.notice === "object" ? {
    type: String(opts.notice.type || "info"),
    message: String(opts.notice.message || ""),
  } : null;
  for (const [userId, streams] of [...frpOpsStreams.entries()]) {
    const streamUser = (db.users || []).find((candidate) => candidate.id === userId);
    if (!streamUser || !canUseFrp(streamUser)) {
      closeFrpOpsStreamsForUser(userId, db);
      continue;
    }
    const payload = {
      reason,
      updatedAt,
      frp: publicFrpState(db, streamUser),
    };
    if (notice) payload.notice = notice;
    for (const stream of [...streams]) {
      if (stream.closed || stream.res.destroyed || stream.res.writableEnded) {
        removeFrpOpsStream(userId, stream);
        continue;
      }
      try {
        sendSseEvent(stream.res, "frp", payload, `${Date.now()}`);
      } catch {
        stream.closed = true;
        removeFrpOpsStream(userId, stream);
      }
    }
  }
}

// Sub-commit 15a.2: helpers del canal SSE admin-config (broadcast).
// El stream lo abre cualquier visitante del portal vía GET /api/portal/admin-config/events.
// publishAdminConfig emite a TODOS los streams sin filtrar por session.
function addAdminConfigStream(stream) {
  adminConfigStreams.add(stream);
}

function removeAdminConfigStream(stream) {
  adminConfigStreams.delete(stream);
}

function publishAdminConfig(eventType, data) {
  if (!adminConfigStreams.size) return;
  const id = `${Date.now()}`;
  for (const stream of [...adminConfigStreams]) {
    if (stream.closed || stream.res.destroyed || stream.res.writableEnded) {
      removeAdminConfigStream(stream);
      continue;
    }
    try {
      sendSseEvent(stream.res, eventType, data, id);
    } catch (error) {
      console.warn("[publishAdminConfig] write failed:", error?.message || error);
      removeAdminConfigStream(stream);
    }
  }
}

function publishPortalCatalogChanged(reason = "catalog_updated", scope = "frp_pricing") {
  publishAdminConfig("portal_catalog_changed", {
    scope,
    reason,
    updatedAt: nowIso(),
    requiresSessionRefresh: true,
  });
}

// QUE: re-publica el listado de ordenes a TODOS los clientes con stream activo.
// PR-2a.3 lo usa cuando el operador cambia pricing config — cada cliente conectado
// recibe sus ordenes con currentUnitPrice recalculado para detectar price-up
// post-lock.
// POR QUE: el snapshot de pricing es global, pero cada cliente tiene sus propios
// benefits (VIP, monthly, volumen) y ordenes con su propio priceLocked. Recomputar
// y enviar por cliente es mas simple que un evento "pricing" abstracto.
function publishPortalOrdersForAll(db, reason = "pricing_config_updated") {
  // PR-2a-final.1: cuando cambia pricing, escaneamos locks expirados con
  // costo favorable o igual y los renovamos auto (15 min adicionales) sin
  // notificar al cliente. Solo escribe DB si efectivamente algo cambio para
  // no inflar I/O en eventos sin renewals.
  const renewed = renewExpiredFavorableLocks(db);
  if (renewed) {
    writeDb(db).catch((err) => console.warn("[publishPortalOrdersForAll] writeDb failed:", err?.message || err));
  }
  publishPortalCatalogChanged(reason, "frp_pricing");
  for (const clientId of [...portalOrderStreams.keys()]) {
    publishPortalOrders(db, clientId, reason);
  }
}

// PR-2a-final.1: helper que escanea customerOrders, renueva locks expirados con
// costo actual <= locked (caso favorable o igual). Devuelve true si algo cambio.
// No notifica al cliente (silencioso por design — el cliente solo ve la nueva
// expiracion al renderizar). Si el costo subio, NO renueva — la deteccion del
// frontend disparara las 3 opciones.
function renewExpiredFavorableLocks(db) {
  if (!db?.customerOrders?.length) return false;
  const now = Date.now();
  let changed = false;
  for (const order of db.customerOrders) {
    const lockedAmount = Number(order.priceLocked || 0);
    const expiresAt = Date.parse(order.priceLockExpiresAt || "");
    if (lockedAmount <= 0 || !Number.isFinite(expiresAt)) continue;
    if (expiresAt > now) continue; // todavia vigente
    if (order.publicStatus === "CANCELADO" || order.publicStatus === "FINALIZADO") continue;
    if (order.priceDecisionAction) continue; // cliente ya decidio, no renovamos
    // Computar precio actual para este cliente y orden con benefits actuales.
    let currentUnit = lockedAmount;
    try {
      const benefit = customerBenefitFor(db, order.clientId, order.masterClientId || "");
      const suggestion = portalFrpPriceSuggestion(db, order.clientId, order.quantity, true, benefit, order.masterClientId || "");
      if (suggestion?.available) currentUnit = Number(suggestion.unitPrice) || lockedAmount;
    } catch {
      // Si pricing falla, no renovamos — evitamos persistir estado raro.
      continue;
    }
    if (currentUnit > lockedAmount) continue; // subio: queda expirado, frontend muestra 3 opciones
    // Favorable o igual: renovar 15 min mas.
    order.priceLockExpiresAt = new Date(now + 15 * 60 * 1000).toISOString();
    order.updatedAt = nowIso();
    changed = true;
  }
  return changed;
}

async function getCurrentUser(req) {
  const token = getCookie(req, "ariad_session");
  if (!token) return null;
  if (useGranularOperatorAuth()) {
    const deviceToken = getCookie(req, deviceCookieName);
    return operatorSessionLookup(hashToken(token), deviceToken ? hashToken(deviceToken) : "", {
      sessionVersion,
      trustedDeviceVersion,
      presenceWriteIntervalMs,
    });
  }
  const db = await readDb();
  const now = Date.now();
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((session) => session.expiresAt > now && session.version === sessionVersion);
  const session = db.sessions.find((candidate) => candidate.tokenHash === hashToken(token));
  let shouldWrite = db.sessions.length !== before;
  if (!session) {
    if (shouldWrite && runtimeSnapshotWritesEnabled) await writeDb(db);
    return null;
  }
  const user = db.users.find((candidate) => candidate.id === session.userId);
  if (!user || !user.active) {
    if (shouldWrite && runtimeSnapshotWritesEnabled) await writeDb(db);
    return null;
  }
  if (user.role === "ADMIN") {
    const deviceToken = getCookie(req, deviceCookieName);
    const device = deviceToken ? db.devices.find((candidate) => candidate.tokenHash === hashToken(deviceToken)) : null;
    const trustedAdminDevice = device && session.deviceId === device.id && deviceIsTrustedForAdmin(device, user.id);
    if (!trustedAdminDevice) {
      db.sessions = db.sessions.filter((candidate) => candidate.id !== session.id);
      audit(db, user.id, "ADMIN_SESSION_DEVICE_REJECTED", user.id, {
        sessionDeviceId: session.deviceId || "",
        currentDeviceId: device?.id || "",
      });
      if (runtimeSnapshotWritesEnabled) await writeDb(db);
      return null;
    }
  }
  if (now - Number(session.lastSeenAtMs || 0) > presenceWriteIntervalMs) {
    session.lastSeenAtMs = now;
    session.lastSeenAt = new Date(now).toISOString();
    shouldWrite = true;
  }
  if (shouldWrite && runtimeSnapshotWritesEnabled) await writeDb(db);
  return user;
}

async function getCurrentCustomerContext(req) {
  const token = getCookie(req, customerSessionCookieName);
  if (useGranularCustomerAuth()) {
    let deviceToken = getCookie(req, customerDeviceCookieName);
    if (!deviceToken) deviceToken = crypto.randomBytes(32).toString("base64url");
    const lookup = token
      ? await customerSessionLookup(hashToken(token), hashToken(deviceToken), {
        sessionVersion: customerSessionVersion,
        presenceWriteIntervalMs,
      })
      : { user: null, client: null, session: null, device: null };
    // Auth identity is granular, but legacy portal mutation routes still need a
    // full snapshot until Fase C migrates orders/pagos/FRP. Do not use this path
    // for GET /api/portal/session; that endpoint has a fully granular branch.
    const db = await readDb();
    const user = lookup?.user
      ? db.customerUsers.find((candidate) => candidate.id === lookup.user.id) || lookup.user
      : null;
    const client = lookup?.client
      ? db.customerClients.find((candidate) => candidate.id === lookup.client.id) || lookup.client
      : null;
    const device = lookup?.device || (deviceToken ? db.customerDevices.find((candidate) => candidate.tokenHash === hashToken(deviceToken)) : null);
    return { db, user, client, device, session: lookup?.session || null, deviceToken };
  }
  const db = await readDb();
  const { token: deviceToken, device } = ensureCustomerDevice(db, req);
  let shouldWrite = true;
  if (!token) {
    if (shouldWrite && runtimeSnapshotWritesEnabled) await writeDb(db);
    return { db, user: null, client: null, device, deviceToken };
  }
  const now = Date.now();
  const before = db.customerSessions.length;
  db.customerSessions = db.customerSessions.filter((session) => session.expiresAt > now && session.version === customerSessionVersion);
  const session = db.customerSessions.find((candidate) => candidate.tokenHash === hashToken(token));
  shouldWrite = shouldWrite || before !== db.customerSessions.length;
  if (!session) {
    if (shouldWrite && runtimeSnapshotWritesEnabled) await writeDb(db);
    return { db, user: null, client: null, device, deviceToken };
  }
  const user = db.customerUsers.find((candidate) => candidate.id === session.userId && candidate.active !== false);
  const client = user ? db.customerClients.find((candidate) => candidate.id === user.clientId && candidate.status !== "BLOQUEADO") : null;
  if (!user || !client) {
    db.customerSessions = db.customerSessions.filter((candidate) => candidate.id !== session.id);
    if (runtimeSnapshotWritesEnabled) await writeDb(db);
    return { db, user: null, client: null, device, deviceToken };
  }
  if (now - Number(session.lastSeenAtMs || 0) > presenceWriteIntervalMs) {
    session.lastSeenAtMs = now;
    session.lastSeenAt = new Date(now).toISOString();
  }
  if (shouldWrite && runtimeSnapshotWritesEnabled) await writeDb(db);
  return { db, user, client, device, session, deviceToken };
}

function requireCustomer(context, res) {
  if (!context?.user || !context?.client) {
    sendJson(res, 401, { error: "Cuenta de cliente requerida." });
    return false;
  }
  return true;
}

function publicPresence(db) {
  const now = Date.now();
  const latestByUser = new Map();
  for (const session of db.sessions || []) {
    if (session.version !== sessionVersion || session.expiresAt <= now) continue;
    const lastSeenAtMs = Number(session.lastSeenAtMs || 0);
    if (now - lastSeenAtMs > presenceWindowMs) continue;
    const previous = latestByUser.get(session.userId);
    if (!previous || lastSeenAtMs > previous.lastSeenAtMs) {
      latestByUser.set(session.userId, { lastSeenAtMs, lastSeenAt: session.lastSeenAt });
    }
  }
  const onlineUsers = db.users
    .filter((user) => user.active && latestByUser.has(user.id))
    .map((user) => ({
      id: user.id,
      name: user.name,
      role: user.role,
      roleLabel: roleLabels[user.role] || user.role,
      workChannel: user.workChannel,
      lastSeenAt: latestByUser.get(user.id).lastSeenAt,
    }));
  return {
    onlineUsersCount: onlineUsers.length,
    onlineUsers,
    windowSeconds: Math.round(presenceWindowMs / 1000),
  };
}

function operatorTechnicianStatusWithPresence(db, now = Date.now()) {
  const status = operatorTechnicianStatus(db, db.activeTechnician, now);
  const onlineIds = new Set(publicPresence(db).onlineUsers.map((onlineUser) => onlineUser.id));
  const withOnline = (candidate) => candidate
    ? { ...candidate, online: onlineIds.has(candidate.userId) }
    : null;
  return {
    ...status,
    active: withOnline(status.active),
    eligible: (status.eligible || []).map(withOnline).filter(Boolean),
  };
}

function requireUser(user, res) {
  if (!user) {
    sendJson(res, 401, { error: "Sesion requerida." });
    return false;
  }
  return true;
}

function requireAdmin(user, res) {
  if (!requireUser(user, res)) return false;
  if (user.role !== "ADMIN") {
    sendJson(res, 403, { error: "Solo administrador puede realizar esta accion." });
    return false;
  }
  return true;
}

function requirePaymentReviewer(user, res) {
  if (!requireUser(user, res)) return false;
  if (!["ADMIN", "COORDINADOR"].includes(user.role)) {
    sendJson(res, 403, { error: "Solo administrador o coordinador puede validar pagos." });
    return false;
  }
  return true;
}

function requirePricingManager(user, res) {
  if (!requireUser(user, res)) return false;
  if (user.role !== "ADMIN") {
    sendJson(res, 403, { error: "Solo administrador puede modificar precios y tasas." });
    return false;
  }
  return true;
}

async function denySensitiveRoute(res, db, user, action, targetId, detail = {}, message = "Solo administrador puede realizar esta accion.") {
  if (user?.id) {
    const event = audit(db, user.id, action, targetId, {
      role: user.role,
      ...detail,
    });
    await persistAuditEventOnly(event, { db, alreadyInDb: true, label: "permission_denied_admin" });
  }
  return sendJson(res, 403, { error: message });
}

async function requireAdminWithAudit(user, res, db, action, targetId, detail = {}, message = "Solo administrador puede realizar esta accion.") {
  if (!requireUser(user, res)) return false;
  if (user.role === "ADMIN") return true;
  await denySensitiveRoute(res, db, user, action, targetId, detail, message);
  return false;
}

async function requireFrpAccess(user, res, db, action = "FRP_ACCESS_DENIED", targetId = "frp") {
  if (!requireUser(user, res)) return false;
  if (canUseFrp(user)) return true;
  const event = audit(db, user.id, action, targetId, { role: user.role, workChannel: user.workChannel || "" });
  await persistAuditEventOnly(event, { db, alreadyInDb: true, label: "permission_denied_frp_access" });
  sendJson(res, 403, { error: "FRP Express pertenece a WhatsApp 3." });
  return false;
}

async function requireActiveFrpTechnician(user, res, db, action = "FRP_ACTIVE_TECHNICIAN_REQUIRED", targetId = "frp") {
  if (!requireUser(user, res)) return false;
  if (isActiveFrpTechnician(db, user)) return true;
  const active = db.activeTechnician && !db.activeTechnician.swapInProgress ? db.activeTechnician : null;
  const event = audit(db, user.id, action, targetId, {
    role: user.role,
    workChannel: user.workChannel || "",
    activeTechnicianUserId: active?.userId || "",
  });
  await persistAuditEventOnly(event, { db, alreadyInDb: true, label: "permission_denied_active_technician" });
  sendJson(res, 403, { error: "Solo el tecnico activo puede tomar trabajos FRP." });
  return false;
}

async function requireFrpCostManagerWithAudit(user, res, db, action = "FRP_PRICING_UPDATE_DENIED", targetId = "frp-pricing", detail = {}) {
  if (!requireUser(user, res)) return false;
  if (canManageFrpCosts(user)) return true;
  const event = audit(db, user.id, action, targetId, { role: user.role, workChannel: user.workChannel || "", ...detail });
  await persistAuditEventOnly(event, { db, alreadyInDb: true, label: "permission_denied_frp_cost" });
  sendJson(res, 403, { error: "Solo administrador o WhatsApp 3 autorizado puede modificar costos FRP." });
  return false;
}

async function requireFrpPaymentReviewer(user, res, db, targetId) {
  if (!requireUser(user, res)) return false;
  if (canReviewFrpPayments(user)) return true;
  const event = audit(db, user.id, "FRP_PAYMENT_REVIEW_DENIED", targetId, { role: user.role, workChannel: user.workChannel || "" });
  await persistAuditEventOnly(event, { db, alreadyInDb: true, label: "permission_denied_frp_payment_review" });
  sendJson(res, 403, { error: "Solo administrador, coordinador o tecnico WhatsApp 3 puede validar pagos FRP." });
  return false;
}

function portalRateLimitState(db, req, bucket, key, windowMs = portalRateLimitWindowMs) {
  const now = Date.now();
  const ipHash = hashToken(clientIp(req));
  const keyHash = key ? hashToken(key) : "";
  db.portalRateLimits = (db.portalRateLimits || []).filter((item) => item.createdAtMs > now - windowMs);
  const attempts = db.portalRateLimits.filter((item) => {
    if (item.bucket !== bucket) return false;
    return item.ipHash === ipHash || (keyHash && item.keyHash === keyHash);
  }).length;
  return { now, ipHash, keyHash, attempts };
}

function recordPortalRateLimitAttempt(db, bucket, state) {
  db.portalRateLimits.push({
    id: crypto.randomUUID(),
    bucket,
    ipHash: state.ipHash,
    keyHash: state.keyHash,
    createdAt: nowIso(),
    createdAtMs: state.now || Date.now(),
  });
}

function enforcePortalRateLimit(db, req, bucket, key, maxAttempts, windowMs = portalRateLimitWindowMs) {
  const state = portalRateLimitState(db, req, bucket, key, windowMs);
  recordPortalRateLimitAttempt(db, bucket, state);
  return state.attempts < maxAttempts;
}

async function validateTurnstileIfConfigured(req, input, action) {
  if (!turnstileSecret || !turnstileSiteKey) return { ok: true, skipped: true };
  const token = String(input.turnstileToken || input["cf-turnstile-response"] || "");
  if (!token) return { ok: false, error: "Validacion anti-spam requerida." };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        secret: turnstileSecret,
        response: token,
        remoteip: clientIp(req),
      }),
      signal: controller.signal,
    });
    const payload = await response.json();
    const ok = Boolean(payload.success);
    return { ok, error: ok ? "" : "Validacion anti-spam invalida.", action };
  } catch {
    return { ok: false, error: "No se pudo validar anti-spam. Intenta otra vez." };
  } finally {
    clearTimeout(timeout);
  }
}

function createPortalInternalClient(db, customerClient) {
  const internalClient = {
    id: crypto.randomUUID(),
    name: cleanText(customerClient.name),
    whatsapp: normalizePhone(customerClient.whatsapp),
    country: cleanText(customerClient.country, 40),
    masterClientId: customerClient.masterClientId || "",
    workChannel: frpWorkChannel,
    createdBy: "portal",
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.clients.unshift(internalClient);
  audit(db, null, "PORTAL_INTERNAL_CLIENT_CREATED", internalClient.id, {
    customerClientId: customerClient.id,
    name: internalClient.name,
    country: internalClient.country,
    workChannel: internalClient.workChannel,
  });
  if (customerClient.masterClientId) {
    linkSourceToMaster(db, "INTERNAL_CLIENT", internalClient, customerClient.masterClientId, null, {
      confidence: "PORTAL_ORDER_BRIDGE",
      reason: "portal_created_internal_client",
    });
  } else {
    reconcileInternalClientLink(db, internalClient, null);
  }
  return internalClient;
}

function createFrpOrderFromPortal(db, customerClient, customerOrder, customerItems) {
  const payment = paymentMethods.find((candidate) => candidate.code === customerOrder.paymentMethod);
  const compatibilityReviewRequired = Boolean(customerOrder.compatibilityReviewRequired);
  const internalClient = findClientByIdentity(db, customerClient.name, customerClient.country, customerClient.whatsapp, frpWorkChannel)
    || createPortalInternalClient(db, customerClient);
  if (customerClient.masterClientId) {
    linkSourceToMaster(db, "INTERNAL_CLIENT", internalClient, customerClient.masterClientId, null, {
      confidence: "PORTAL_ORDER_BRIDGE",
      reason: "portal_frp_order",
    });
  }
  const order = {
    id: crypto.randomUUID(),
    code: nextFrpOrderCode(db),
    clientId: internalClient.id,
    masterClientId: internalClient.masterClientId || customerClient.masterClientId || "",
    clientName: internalClient.name,
    clientWhatsapp: internalClient.whatsapp,
    country: internalClient.country,
    serviceCode: frpServiceCode,
    serviceName: services.find((service) => service.code === frpServiceCode)?.name || "Xiaomi Cuenta Google",
    workChannel: frpWorkChannel,
    quantity: customerOrder.quantity,
    baseUnitPrice: customerOrder.baseUnitPrice,
    suggestedUnitPrice: customerOrder.suggestedUnitPrice,
    unitPrice: customerOrder.unitPrice,
    discountLabel: customerOrder.discountLabel,
    monthlyUsageAtCreation: customerOrder.monthlyUsageAtCreation,
    nextMonthlyTier: customerOrder.nextMonthlyTier || null,
    totalPrice: customerOrder.totalPrice,
    priceFormatted: customerOrder.priceFormatted,
    paymentMethod: payment.code,
    paymentLabel: payment.label,
    paymentDetails: payment.details,
    paymentProofs: [],
    paymentStatus: compatibilityReviewRequired ? "REVISION_COMPATIBILIDAD" : "ESPERANDO_COMPROBANTE",
    orderStatus: "COTIZADA",
    checklist: { ...defaultFrpOrderChecklist(), priceSent: !compatibilityReviewRequired },
    customerConnectionReadyAt: customerOrder.customerConnectionReadyAt || "",
    urgentRequested: Boolean(customerOrder.urgentRequested),
    urgentStatus: customerOrder.urgentStatus || "",
    postpayRequested: Boolean(customerOrder.postpayRequested),
    postpayStatus: customerOrder.postpayStatus || "",
    createdBy: "portal",
    portalOrderId: customerOrder.id,
    pricingSnapshot: customerOrder.pricingSnapshot || null,
    compatibilityReviewRequired,
    source: "PORTAL_CLIENTE",
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  const jobs = customerItems.map((item) => ({
    id: crypto.randomUUID(),
    code: `${order.code}-${item.sequence}`,
    orderId: order.id,
    sequence: item.sequence,
    totalJobs: customerItems.length,
    workChannel: frpWorkChannel,
    serviceCode: frpServiceCode,
    serviceName: order.serviceName,
    clientName: order.clientName,
    country: order.country,
    model: item.model || "",
    imei: item.imei || "",
    originalText: item.originalText || "",
    eligibilityStatus: item.eligibilityStatus || "APTO_EXPRESS",
    eligibilityDetectedMatch: item.eligibilityDetectedMatch || "",
    eligibilityMatchedAlias: item.eligibilityMatchedAlias || "",
    eligibilityInternalReason: item.eligibilityInternalReason || "",
    eligibilityPublicMessage: item.eligibilityPublicMessage || "",
    status: item.status || "ESPERANDO_PREPARACION",
    checklist: { ...defaultFrpJobChecklist(), modelSupported: item.eligibilityStatus === "APTO_EXPRESS" },
    technicianId: "",
    portalOrderItemId: item.id,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    finalLog: "",
    finalImages: [],
    ardCode: "",
    reviewReason: item.eligibilityStatus === "REQUIERE_REVISION" ? item.eligibilityInternalReason || "Revision de compatibilidad requerida." : "",
  }));
  db.frpOrders.unshift(order);
  db.frpJobs.unshift(...jobs);
  for (const item of customerItems) {
    const job = jobs.find((candidate) => candidate.sequence === item.sequence);
    item.frpOrderId = order.id;
    item.frpJobId = job?.id || "";
  }
  customerOrder.frpOrderId = order.id;
  customerOrder.internalClientId = internalClient.id;
  syncFrpOrderStatus(db, order);
  audit(db, null, "PORTAL_FRP_ORDER_CREATED", order.id, {
    customerOrderId: customerOrder.id,
    customerClientId: customerClient.id,
    quantity: order.quantity,
    unitPrice: order.unitPrice,
    totalPrice: order.totalPrice,
    compatibilityReviewRequired,
  });
  return order;
}

function nameContainsCountry(value) {
  const normalized = ` ${normalizeForMatch(value)} `;
  return countries
    .filter(([, country]) => country !== "USDT")
    .some(([needle, country]) => {
      const normalizedNeedle = normalizeForMatch(needle || country);
      return normalizedNeedle && normalized.includes(` ${normalizedNeedle} `);
    });
}

function validatePortalCustomerName(value) {
  const name = cleanName(value);
  if (!name) return { ok: false, error: "Escribe tu nombre y apellido." };
  if (name.length < 5 || name.length > 90) return { ok: false, error: "Nombre y apellido deben tener entre 5 y 90 caracteres." };
  if (/@|https?:\/\/|www\./i.test(name)) return { ok: false, error: "No escribas correo o enlaces en el nombre." };
  if (/\d/.test(name) || /\+?\d[\d\s().-]{5,}\d/.test(name)) return { ok: false, error: "No escribas telefono ni numeros en el nombre." };
  if (!/^[\p{L}\p{M}][\p{L}\p{M}'’ -]*[\p{L}\p{M}]$/u.test(name)) {
    return { ok: false, error: "Usa solo letras, espacios, acentos, guiones o apostrofes en el nombre." };
  }
  const connectorWords = new Set(["de", "del", "la", "las", "los", "y", "da", "do", "dos"]);
  const significantWords = name
    .split(/\s+/)
    .map((word) => normalizeForMatch(word.replace(/['’-]/g, "")))
    .filter((word) => word.length >= 2 && !connectorWords.has(word));
  if (significantWords.length < 2) return { ok: false, error: "Escribe al menos nombre y apellido." };
  if (nameContainsCountry(name)) return { ok: false, error: "No agregues el pais dentro del nombre." };
  return { ok: true, name };
}

function normalizePortalWhatsapp(value, selectedCountry = "") {
  const raw = normalizePhone(value);
  if (!raw) return { ok: false, error: "Escribe tu WhatsApp con codigo internacional." };
  if (!raw.startsWith("+")) return { ok: false, error: "WhatsApp debe iniciar con + y codigo de pais. Ejemplo: +573001234567." };
  if (!/^\+[1-9]\d{6,14}$/.test(raw)) return { ok: false, error: "WhatsApp debe estar en formato internacional valido." };
  const parsed = parsePhoneNumberFromString(raw);
  if (!parsed || !parsed.isPossible()) return { ok: false, error: "WhatsApp no parece tener un formato valido." };
  const detectedCountry = countryByFlagIso[parsed.country] || "";
  const fallbackCountry = normalizeCountryInput(selectedCountry);
  const country = detectedCountry || fallbackCountry;
  if (!country || country === "USDT") return { ok: false, error: "No se pudo confirmar el pais desde el WhatsApp." };
  return {
    ok: true,
    whatsapp: parsed.number,
    country,
    detectedCountry,
    countryIso: parsed.country || "",
  };
}

function nextTicketCode(db) {
  const stamp = limaDateStamp();
  const next = (db.ticketCounters[stamp] || 0) + 1;
  db.ticketCounters[stamp] = next;
  return `V-${stamp}-${String(next).padStart(3, "0")}`;
}

function nextFrpOrderCode(db) {
  const stamp = limaDateStamp();
  db.frpCounters.orders ||= {};
  const next = (db.frpCounters.orders[stamp] || 0) + 1;
  db.frpCounters.orders[stamp] = next;
  return `ORD-${stamp}-${String(next).padStart(3, "0")}`;
}

function nextCustomerOrderCode(db) {
  const stamp = limaDateStamp();
  db.customerCounters ||= {};
  db.customerCounters.orders ||= {};
  const next = (db.customerCounters.orders[stamp] || 0) + 1;
  db.customerCounters.orders[stamp] = next;
  return `CL-${stamp}-${String(next).padStart(3, "0")}`;
}

function nextFrpArdCode(db) {
  const stamp = limaDateStamp();
  db.frpCounters.ard ||= {};
  const next = (db.frpCounters.ard[stamp] || 0) + 1;
  db.frpCounters.ard[stamp] = next;
  const first = String.fromCharCode(65 + Math.floor((next - 1) / 26) % 26);
  const second = String.fromCharCode(65 + ((next - 1) % 26));
  return `ARD${String(next).padStart(3, "0")}-${first}${second}`;
}

function runtimeLooksProduction() {
  return Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.NODE_ENV === "production");
}

function resolveCustomerPortalBaseUrl() {
  const configured = process.env.ARIAD_CUSTOMER_PUBLIC_URL || process.env.ARIAD_PORTAL_PUBLIC_URL || "";
  const fallback = runtimeLooksProduction() ? productionCustomerPortalBaseUrl : publicBaseUrl;
  const candidate = String(configured || fallback).replace(/\/+$/, "");
  try {
    const url = new URL(candidate);
    const host = url.hostname.toLowerCase();
    if (runtimeLooksProduction() && (host === "ops.ariadgsm.com" || host.endsWith(".onrender.com"))) {
      return productionCustomerPortalBaseUrl;
    }
    return `${url.protocol}//${url.host}${url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return fallback;
  }
}

function normalizePhone(value) {
  return cleanText(value, 40).replace(/[^\d+]/g, "");
}

// Sub-commit 15b.2: parametrizado con `opts` para soportar el caso del comprobante
// del cliente (acepta PDF + cap 5 MB) sin afectar logs finales (image-only + 2 MB).
// Defaults preservan el comportamiento previo image-only para callers existentes.
const IMAGE_ONLY_DATAURL_RE = /^data:image\/(png|jpe?g|webp);base64,[a-z0-9+/=]+$/i;
const IMAGE_OR_PDF_DATAURL_RE = /^data:(image\/(png|jpe?g|webp)|application\/pdf);base64,[a-z0-9+/=]+$/i;
function sanitizeImageAttachments(value, maxImages, errorLabel, opts = {}) {
  if (!Array.isArray(value)) return [];
  if (value.length > maxImages) {
    const error = new Error(`Maximo ${maxImages} imagenes por ${errorLabel}.`);
    error.status = 400;
    throw error;
  }
  const validTypes = opts.validTypes || ["image/png", "image/jpeg", "image/webp"];
  const dataUrlPattern = opts.dataUrlPattern || IMAGE_ONLY_DATAURL_RE;
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : maxFinalLogImageBytes;
  const errorMessage = opts.invalidMessage || "Imagen de log invalida o demasiado pesada.";
  return value.map((image) => {
    const name = cleanText(image?.name || "log-final.png", 90);
    const type = cleanText(image?.type || "", 30);
    const dataUrl = String(image?.dataUrl || "");
    const size = Number(image?.size || 0);
    const validType = validTypes.includes(type);
    const validDataUrl = dataUrlPattern.test(dataUrl);
    if (!validType || !validDataUrl || !Number.isFinite(size) || size <= 0 || size > maxBytes) {
      const error = new Error(errorMessage);
      error.status = 400;
      throw error;
    }
    const hash = crypto.createHash("sha256").update(dataUrl).digest("hex");
    return { id: crypto.randomUUID(), name, type, size, dataUrl, hash, createdAt: nowIso() };
  });
}

function sanitizeFinalLogImages(value) {
  return sanitizeImageAttachments(value, maxFinalLogImages, "log final");
}

function sanitizePaymentProofImages(value) {
  return sanitizeImageAttachments(value, maxPaymentProofImages, "comprobante", {
    validTypes: ["image/png", "image/jpeg", "image/webp", "application/pdf"],
    dataUrlPattern: IMAGE_OR_PDF_DATAURL_RE,
    maxBytes: maxPaymentProofBytes,
    invalidMessage: "Comprobante invalido o demasiado pesado (max 5 MB, JPG/PNG/PDF).",
  });
}

function phoneKey(value) {
  return normalizePhone(value).replace(/\D/g, "");
}

function splitPhoneFromName(value) {
  const text = cleanText(value, 160);
  const matches = text.match(/\+?\d[\d\s().-]{5,}\d/g) || [];
  const match = matches.at(-1);
  if (!match) return { name: text, whatsapp: "" };
  const phone = normalizePhone(match);
  const digitCount = phone.replace(/\D/g, "").length;
  if (digitCount < 7) return { name: text, whatsapp: "" };
  return {
    name: cleanText(text.replace(match, " ")),
    whatsapp: phone,
  };
}

function formatPaymentAmount(value, payment) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) return "";
  if (payment?.amountMode === "thousands") {
    const normalizedAmount = amount > 0 && amount < 1000 ? Math.round(amount * 1000) : Math.round(amount);
    return `${new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 }).format(normalizedAmount)} ${payment.currency}`;
  }
  if (payment?.currency === "PEN") return `S/ ${amount.toFixed(2)}`;
  if (payment?.currency === "USDT") return `${amount.toFixed(2)} USDT`;
  if (payment?.currency === "MXN") return `$${amount.toFixed(2)} MXN`;
  return `$${amount.toFixed(2)} ${payment?.currency || "USD"}`;
}

function roundPortalFinalPaymentAmount(value, payment) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (payment?.amountMode === "thousands") {
    return Math.round(amount / 100) * 100;
  }
  return Math.round((amount + Number.EPSILON) * 10) / 10;
}

function formatPortalFinalPaymentAmount(value, payment) {
  const amount = roundPortalFinalPaymentAmount(value, payment);
  if (payment?.amountMode === "thousands") {
    return `${new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 }).format(Math.round(amount))} ${payment.currency}`;
  }
  return formatPaymentAmount(amount, { ...payment, amountMode: "" });
}

function formatPortalPaymentAmountFromUsdt(db, valueUsdt, payment) {
  const amountUsdt = moneyNumber(valueUsdt);
  if (!payment || payment.currency === "USDT") return formatPortalFinalPaymentAmount(amountUsdt, payment);
  const exchange = exchangeRateForCurrency(db, payment.currency);
  if (!exchange.ratePerUsdt) return `Monto pendiente ${payment.currency}`;
  const localAmount = moneyNumber(amountUsdt * exchange.ratePerUsdt);
  return formatPortalFinalPaymentAmount(localAmount, payment);
}

function parseClientText(value) {
  const originalWithFlags = cleanText(value, 160);
  const original = cleanText(stripCountryFlags(originalWithFlags), 160);
  const normalized = normalizeForMatch(original);
  for (const [needle, country] of countries) {
    if (normalized === needle) return null;
    if (normalized.endsWith(` ${needle}`)) {
      const rawName = cleanText(original.slice(0, original.length - needle.length));
      const parsedName = splitPhoneFromName(rawName);
      if (parsedName.name) return { name: parsedName.name, country, whatsapp: parsedName.whatsapp };
    }
  }
  const flagCountry = countryFromFlag(originalWithFlags);
  if (flagCountry) {
    const parsedName = splitPhoneFromName(original);
    if (parsedName.name) return { name: parsedName.name, country: flagCountry, whatsapp: parsedName.whatsapp };
  }
  return null;
}

function normalizeCountryInput(value) {
  const normalized = normalizeForMatch(value);
  const match = countries.find(([needle, country]) => normalized === needle || normalized === normalizeForMatch(country));
  return match?.[1] || cleanText(value, 40);
}

function allowedTicketPaymentMethods() {
  return paymentMethods.filter((payment) => payment.ticketOption);
}

function allowedServicesForUser(user, channelOverride = "") {
  const requestedChannel = normalizeWorkChannel(channelOverride);
  const channel = user?.role === "ADMIN" && requestedChannel
    ? requestedChannel
    : normalizeWorkChannel(user?.workChannel);
  return services.filter((service) => service.workChannel === channel);
}

function catalogServicesForUser(user) {
  return user?.role === "ADMIN" ? services : allowedServicesForUser(user);
}

function serviceAllowedForUser(service, user, channelOverride = "") {
  if (!service) return false;
  if (user?.role === "ADMIN") {
    const requestedChannel = normalizeWorkChannel(channelOverride);
    return requestedChannel ? service.workChannel === requestedChannel : true;
  }
  return allowedServicesForUser(user).some((candidate) => candidate.code === service.code);
}

function findClientByIdentity(db, name, country, whatsapp = "", workChannel = "") {
  const nameKey = normalizeForMatch(name);
  const countryKey = normalizeForMatch(country);
  const targetPhoneKey = phoneKey(whatsapp);
  const preferredChannel = normalizeWorkChannel(workChannel);
  const sameNameCountry = db.clients.filter((client) => normalizeForMatch(client.name) === nameKey && normalizeForMatch(client.country) === countryKey);
  const sameChannel = preferredChannel ? sameNameCountry.filter((client) => normalizeWorkChannel(client.workChannel) === preferredChannel) : [];
  if (!targetPhoneKey) return sameChannel[0] || sameNameCountry[0];
  return sameChannel.find((client) => phoneKey(client.whatsapp) === targetPhoneKey)
    || sameChannel.find((client) => !phoneKey(client.whatsapp))
    || sameNameCountry.find((client) => phoneKey(client.whatsapp) === targetPhoneKey)
    || sameNameCountry.find((client) => !phoneKey(client.whatsapp))
    || null;
}

function createClient(db, user, name, country, whatsapp = "", workChannelOverride = "") {
  const workChannel = normalizeWorkChannel(workChannelOverride) || normalizeWorkChannel(user.workChannel);
  const client = {
    id: crypto.randomUUID(),
    name: cleanText(name),
    whatsapp: normalizePhone(whatsapp),
    country: cleanText(country, 40),
    workChannel,
    createdBy: user.id,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.clients.unshift(client);
  audit(db, user.id, "CLIENT_CREATED", client.id, { name: client.name, country: client.country, workChannel: client.workChannel, automatic: true });
  reconcileInternalClientLink(db, client, user.id);
  return client;
}

function completeClientFromContext(db, user, client, whatsapp = "", workChannelOverride = "") {
  let changed = false;
  const phone = normalizePhone(whatsapp);
  if (phone && !phoneKey(client.whatsapp)) {
    client.whatsapp = phone;
    changed = true;
  }
  const workChannel = normalizeWorkChannel(workChannelOverride) || normalizeWorkChannel(user.workChannel);
  if (!client.workChannel && workChannel) {
    client.workChannel = workChannel;
    changed = true;
  }
  if (changed) {
    client.updatedAt = nowIso();
    audit(db, user.id, "CLIENT_CONTEXT_COMPLETED", client.id, {
      whatsapp: client.whatsapp || "",
      workChannel: client.workChannel || "",
    });
    reconcileInternalClientLink(db, client, user.id);
  }
}

function publicTicket(ticket, db) {
  const creator = db.users.find((candidate) => candidate.id === ticket.createdBy);
  const lastHandler = db.users.find((candidate) => candidate.id === ticket.lastHandledBy);
  const payment = paymentMethods.find((candidate) => candidate.code === ticket.paymentMethod);
  const originChannel = normalizeWorkChannel(ticket.originChannel)
    || normalizeWorkChannel(ticket.workerChannel)
    || normalizeWorkChannel(creator?.workChannel)
    || "";
  const currentChannel = normalizeWorkChannel(ticket.currentChannel)
    || normalizeWorkChannel(ticket.workerChannel)
    || originChannel;
  return {
    ...ticket,
    createdByName: creator?.name || "Sistema",
    lastHandledByName: lastHandler?.name || "",
    originChannel,
    currentChannel,
    workerChannel: currentChannel || creator?.workChannel || "",
    priceFormatted: ticket.priceFormatted || formatPaymentAmount(ticket.price, payment),
    paymentDetails: Array.isArray(ticket.paymentDetails) ? ticket.paymentDetails : payment?.details || [],
    paymentProofs: Array.isArray(ticket.paymentProofs) ? ticket.paymentProofs : [],
    finalImages: Array.isArray(ticket.finalImages) ? ticket.finalImages : [],
  };
}

const handlePortalApi = createPortalRoutes({
  addAdminConfigStream,
  addPortalOrderStream,
  adminConfigSseHeartbeatMs,
  audit,
  authorizeCustomerDevice,
  cleanText,
  clientIp,
  cookieHeader,
  createCustomerEmailVerificationToken,
  createFrpOrderFromPortal,
  crypto,
  customerBenefitFor,
  customerCanUseBenefits,
  customerDeviceCookieName,
  customerDeviceMaxAgeSeconds,
  customerDeviceIsAuthorized,
  customerEmailIsVerified,
  customerPendingDebt,
  customerSessionCookieName,
  customerSessionMaxAgeSeconds,
  customerSessionVersion,
  defaultCustomerBenefit,
  enforcePortalRateLimit,
  ensureCustomerDevice,
  formatPortalPaymentAmountFromUsdt,
  frpEligibilityResult,
  frpWorkChannel,
  getCookie,
  getCurrentCustomerContext,
  hashPassword,
  hashToken,
  maxPortalOrderRequestsPerWindow,
  maxPortalProofRequestsPerWindow,
  maxPortalRegisterRequestsPerWindow,
  maxPortalVerificationEmailRequestsPerWindow,
  nextCustomerOrderCode,
  normalizeCustomerStatus,
  normalizeEmail,
  normalizePortalWhatsapp,
  nowIso,
  parseJson,
  phoneKey,
  portalFrpPriceSuggestion,
  portalOrdersSseHeartbeatMs,
  portalPublicServices,
  publicCustomerOrder,
  publicCustomerOrdersForClient,
  publicCustomerState,
  publicPortalCatalog,
  publishPortalOrders,
  publishFrpOps,
  publicActiveTechnician,
  customerModuleUrl,
  createAuditEvent,
  persistAuditEventOnly,
  readDb,
  renderOrderComprobantePdf,
  reconcilePortalClientLink,
  removeAdminConfigStream,
  removePortalOrderStream,
  requireCustomer,
  resolvePortalPaymentForClient,
  sanitizePaymentProofImages,
  sendCustomerVerificationEmail,
  sendJson,
  sendSseEvent,
  summarizeFrpEligibility,
  syncFrpOrderStatus,
  validatePassword,
  validatePortalCustomerName,
  validateTurnstileIfConfigured,
  verifyPassword,
  writeDb,
  useGranularCustomerAuth,
  usePortalGuestEnabled: () => envFlag(process.env.PORTAL_GUEST_ENABLED),
  usePortalGuestClaimEnabled: () => process.env.PORTAL_GUEST_CLAIM_ENABLED === undefined || envFlag(process.env.PORTAL_GUEST_CLAIM_ENABLED),
});

const handleFrpApi = createFrpRoutes({
  allowedTicketPaymentMethods,
  audit,
  cleanText,
  completeClientFromContext,
  createClient,
  crypto,
  defaultFrpJobChecklist,
  defaultFrpOrderChecklist,
  findClientByIdentity,
  formatPaymentAmount,
  frpActiveJobForUser,
  frpJobChecklistComplete,
  frpJobChecklistKeys,
  frpOrderChecklistKeys,
  frpOrderIsReady,
  frpPriceSuggestion,
  frpProviderCostModes,
  frpProviderCostUsdt,
  frpProviderStatuses,
  frpServiceCode,
  frpWorkChannel,
  masterClientIdForSource,
  maxPaymentProofImages,
  moneyNumber,
  nextFrpArdCode,
  nextFrpOrderCode,
  normalizePricingConfig,
  nowIso,
  parseClientText,
  parseJson,
  paymentMethods,
  percentNumber,
  publicFrpJob,
  publicFrpOrder,
  publicFrpPricingState,
  publicFrpState,
  publishPortalOrdersForFrpOrder,
  publishPortalOrdersForAll,
  publishFrpOps,
  classifyCostChange,
  computeProviderBaseline,
  readDb,
  requireActiveFrpTechnician,
  requireAdminWithAudit,
  requireFrpAccess,
  requireFrpCostManagerWithAudit,
  requireFrpPaymentReviewer,
  requireUser,
  cancelFrpJobPostgres: storage.driver === "postgres" ? cancelFrpJobPostgres : null,
  finalizeFrpJobDirectPostgres: storage.driver === "postgres" ? finalizeFrpJobDirectPostgres : null,
  finalizeFrpJobPostgres: storage.driver === "postgres" ? finalizeFrpJobPostgres : null,
  markFrpJobReadyPostgres: storage.driver === "postgres" ? markFrpJobReadyPostgres : null,
  reviewFrpJobPostgres: storage.driver === "postgres" ? reviewFrpJobPostgres : null,
  reviewFrpPaymentPostgres: storage.driver === "postgres" ? reviewFrpPaymentPostgres : null,
  takeFrpJobPostgres: storage.driver === "postgres" ? takeFrpJobPostgres : null,
  takeNextFrpJobPostgres: storage.driver === "postgres" ? takeNextFrpJobPostgres : null,
  sanitizeFinalLogImages,
  sanitizePaymentProofImages,
  sendJson,
  services,
  syncFrpOrderStatus,
  writeDb,
});

const LEGACY_OFF = envFlag(process.env.ARIAD_LEGACY_OFF);
// Rutas /api que SIGUEN vivas con el sistema viejo retirado: las publicas de la web
// AriTool + el cloud-sync maquina-a-maquina (HMAC). Todo lo demas (operador/portal/FRP
// viejo, que usa el Postgres viejo) se corta con 410 cuando ARIAD_LEGACY_OFF=1.
function esApiPublica(pathname) {
  return pathname === "/api/health"
    || pathname === "/api/pais"
    || pathname.startsWith("/api/public/")
    || pathname.startsWith("/api/operativa-v2/cloud/");
}

async function handleApi(req, res, pathname) {
  // DESMANTELAMIENTO del sistema viejo de AriadGSM (Peter, 01-dic): con ARIAD_LEGACY_OFF=1
  // se retiran TODAS las rutas /api del operador/portal/FRP viejo. La web publica de AriTool
  // no las usa (lee Base A y sus edges), asi deja de depender del Postgres viejo y se cierra
  // el ataque de esas rutas. OFF por defecto (tests y dev siguen funcionando igual).
  if (LEGACY_OFF && pathname.startsWith("/api/") && !esApiPublica(pathname)) {
    // 404 neutro (no 410 "retirado"): la respuesta no debe revelar que estas
    // rutas existieron. Se ven como endpoints inexistentes.
    return sendJson(res, 404, { error: "not_found" });
  }
  if (pathname === "/api/operativa-v2/cloud/sync") {
    return handleCloudSyncApi(req, res);
  }
  if (pathname === "/api/operativa-v2/cloud/audit") {
    return handleCloudSyncAuditApi(req, res);
  }

  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !isAllowedApiOrigin(req)) {
    return sendJson(res, 403, { error: "Origen no autorizado." });
  }

  if (pathname === "/api/public/campaign-event") {
    return handlePublicCampaignEvent(req, res);
  }

  if (req.method === "GET" && pathname === "/api/public/frp-prices") {
    try {
      return sendJson(res, 200, { report: await publicClientAppFrpPriceReport() });
    } catch (error) {
      console.warn("No se pudieron cargar precios publicos desde AriadGSM Cliente.", error?.message || error);
      return sendJson(res, 503, { error: "Precios temporalmente no disponibles." });
    }
  }

  if (req.method === "GET" && pathname === "/api/public/latest-client-version") {
    try {
      const info = await latestClientVersionInfo();
      return sendJson(res, 200, {
        available: Boolean(info.version),
        version: info.version || "",
        publishedAt: info.publishedAt || "",
      });
    } catch (error) {
      console.warn("No se pudo cargar la version publica de AriadGSM Cliente.", error?.message || error);
      return sendJson(res, 503, { error: "Version temporalmente no disponible." });
    }
  }

  /**
   * Pais del visitante segun Cloudflare (`CF-IPCountry`). No se guarda ni se devuelve la IP.
   * Sin cabecera (desarrollo o sin Cloudflare) devuelve null y la web usa zona horaria/idioma.
   */
  if (req.method === "GET" && pathname === "/api/pais") {
    const cabecera = req.headers["cf-ipcountry"] || req.headers["x-vercel-ip-country"] || req.headers["x-country-code"] || "";
    const codigo = String(cabecera).trim().toUpperCase();
    const valido = /^[A-Z]{2}$/.test(codigo) && codigo !== "XX" && codigo !== "T1";
    return sendJson(res, 200, { pais: valido ? codigo : null });
  }

  const user = await getCurrentUser(req);

  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, publicHealthPayload());
  }

  if (pathname.startsWith("/api/portal/")) {
    await handlePortalApi(req, res, pathname);
    if (res.headersSent || res.writableEnded) return;
  }

  if (req.method === "GET" && pathname === "/api/daily-close") {
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "DAILY_CLOSE_VIEW_DENIED", "daily-close", { route: pathname }))) return;
    const date = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`).searchParams.get("date") || "";
    return sendJson(res, 200, { dailyClose: buildDailyCloseReport(db, date) });
  }

  const dailyCloseActionMatch = pathname.match(/^\/api\/daily-close\/([^/]+)\/(close|reopen|adjustments|export)$/);
  if (dailyCloseActionMatch) {
    const db = await readDb();
    const dateStamp = normalizeDailyCloseDate(decodeURIComponent(dailyCloseActionMatch[1]));
    const action = dailyCloseActionMatch[2];
    if (!(await requireAdminWithAudit(user, res, db, "DAILY_CLOSE_ADMIN_DENIED", `daily-close:${dateStamp}`, { route: pathname, action }))) return;
    try {
      if (req.method === "POST" && action === "close") {
        const input = await parseJson(req);
        const dailyClose = closeDailyReport(db, dateStamp, user, input.notes || "");
        await writeDb(db);
        return sendJson(res, 200, { dailyClose });
      }
      if (req.method === "POST" && action === "reopen") {
        const input = await parseJson(req);
        const dailyClose = reopenDailyReport(db, dateStamp, user, input.reason || "");
        await writeDb(db);
        return sendJson(res, 200, { dailyClose });
      }
      if (req.method === "POST" && action === "adjustments") {
        const input = await parseJson(req);
        const adjustment = createDailyAdjustment(db, dateStamp, user, input);
        const dailyClose = buildDailyCloseReport(db, dateStamp);
        await writeDb(db);
        return sendJson(res, 201, { adjustment, dailyClose });
      }
      if (req.method === "GET" && action === "export") {
        const report = buildDailyCloseReport(db, dateStamp);
        const event = audit(db, user.id, "DAILY_CLOSE_EXPORTED", `daily-close:${dateStamp}`, {
          dateStamp,
          status: report.status,
          validatedPayments: report.totals.validatedPayments,
        });
        await persistAuditEventOnly(event, { db, alreadyInDb: true, label: "daily_close_export" });
        const workbook = dailyCloseWorkbookXml(report);
        res.writeHead(200, {
          "Content-Type": "application/vnd.ms-excel; charset=utf-8",
          "Content-Disposition": `attachment; filename="AriadGSM_Cierre_Diario_${dailyCloseInputDate(dateStamp)}.xls"`,
          "Cache-Control": "no-store",
        });
        return res.end(workbook);
      }
      return sendJson(res, 405, { error: "Metodo no permitido." });
    } catch (error) {
      return sendJson(res, error.status || 500, { error: error.message || "No se pudo procesar cierre diario." });
    }
  }

  if (req.method === "GET" && pathname === "/api/session") {
    // With POSTGRES_AUTH_GRANULAR_OPERATOR=1, getCurrentUser() above validates
    // identity via SQL granular. The dashboard payload below intentionally stays
    // legacy until Fase C migrates orders/pagos/FRP panel reads.
    const db = await readDb();
    const setupRequired = db.users.length === 0 && Boolean(setupToken);
    if (!user) return sendJson(res, 200, { user: null, setupRequired });
    // PR-2a.5: lista de clientes registrados via portal con info VIP. Lookup
    // de benefit DIRECTO (sin customerBenefitFor que crearia rows en cada
    // session GET y mutaria el DB en operaciones de lectura).
    const portalCustomers = db.customerClients.slice(0, 200).map((client) => {
      const status = normalizeCustomerStatus(client.status);
      const benefit = (db.customerBenefits || []).find((b) => b.clientId === client.id && b.active !== false);
      // Migracion read-only: si benefit aun tiene vipUnitPrice legacy (no normalizado),
      // lo leemos como margen para coherencia visual (no escribimos al DB aqui).
      const vipUnitMargin = Number(benefit?.vipUnitMargin ?? benefit?.vipUnitPrice ?? 0);
      const pricingSnapshot = frpCurrentPricing(db);
      const internalCost = pricingSnapshot?.available ? Number(pricingSnapshot.internalCostUsdt || 0) : 0;
      const vipEffectiveUnitPrice = vipUnitMargin > 0 && internalCost > 0
        ? Number((internalCost + vipUnitMargin).toFixed(2))
        : 0;
      return {
        id: client.id,
        name: client.name,
        whatsapp: client.whatsapp || "",
        country: client.country || "",
        primaryEmail: client.primaryEmail || "",
        status,
        emailVerified: customerEmailIsVerified(client),
        emailVerifiedAt: client.emailVerifiedAt || "",
        isVip: status === "VIP",
        vipUnitMargin,
        vipEffectiveUnitPrice,
        masterClientId: client.masterClientId || "",
        createdAt: client.createdAt,
      };
    });
    return sendJson(res, 200, {
      user: publicUser(user),
      setupRequired,
      users: user.role === "ADMIN" ? db.users.map(publicUser) : [],
      clients: db.clients.slice(0, 300).map((client) => publicClient(client, db)),
      // Email del cliente (PII) y vipEffectiveUnitPrice (= costo interno + margen,
      // permite derivar el costo FRP interno) + vipUnitMargin solo para ADMIN.
      // Los operadores ven la lista sin esos campos sensibles.
      portalCustomers: user.role === "ADMIN" ? portalCustomers : portalCustomers.map((c) => ({
        id: c.id,
        name: c.name,
        whatsapp: c.whatsapp,
        country: c.country,
        status: c.status,
        emailVerified: c.emailVerified,
        isVip: c.isVip,
        masterClientId: c.masterClientId,
        createdAt: c.createdAt,
      })),
      audit: user.role === "ADMIN" ? db.audit.slice(0, 50) : [],
      tickets: db.tickets.slice(0, 120).map((ticket) => publicTicket(ticket, db)),
      presence: publicPresence(db),
      deviceSecurity: publicDeviceSecurity(db, user),
      pricingConfig: publicPricingConfigForUser(db.pricingConfig, db, user),
      dailyClose: user.role === "ADMIN" ? buildDailyCloseReport(db, limaDateStamp()) : null,
      clientMasterLinks: user.role === "ADMIN" ? publicClientMasterState(db) : { masters: [], links: [], suggestions: [] },
      roles: user.role === "ADMIN" ? Array.from(roles).map((role) => ({ value: role, label: roleLabels[role] })) : [],
      catalog: { services: catalogServicesForUser(user), paymentMethods, workChannels, ticketStatuses, countries: countries.map(([, country]) => country) },
      frp: publicFrpState(db, user),
    });
  }

  // Confirmacion manual de cliente portal: via admin auditada para casos donde
  // la verificacion por correo falla en el celular. En Postgres evita writeDb.
  const portalConfirmMatch = pathname.match(/^\/api\/admin\/customer-clients\/([^/]+)\/confirm$/);
  if (req.method === "POST" && portalConfirmMatch) {
    const db = await readDb();
    const clientId = decodeURIComponent(portalConfirmMatch[1]);
    if (!(await requireAdminWithAudit(user, res, db, "PORTAL_CLIENT_CONFIRM_DENIED", clientId, { route: pathname }, "Solo administrador puede confirmar clientes manualmente."))) return;
    const input = await parseJson(req);
    const reason = cleanText(input.reason || "Confirmacion manual desde panel admin", 200);
    const confirmedAt = nowIso();

    if (storage.driver === "postgres") {
      const result = await confirmPortalCustomerPostgres({
        clientId,
        actorId: user.id,
        confirmedAt,
        reason,
      });
      if (!result.ok) return sendJson(res, result.status || 500, { error: result.error || "No se pudo confirmar el cliente." });
      const nextDb = await readDb();
      publishPortalOrders(nextDb, clientId, "portal_client_confirmed");
      return sendJson(res, 200, result);
    }

    const client = db.customerClients.find((candidate) => candidate.id === clientId);
    if (!client) return sendJson(res, 404, { error: "Cliente del portal no encontrado." });
    const previousStatus = normalizeCustomerStatus(client.status);
    if (previousStatus === "BLOQUEADO") {
      return sendJson(res, 409, { error: "Cliente bloqueado. No se puede confirmar manualmente." });
    }
    const customerUsers = db.customerUsers.filter((candidate) => candidate.clientId === client.id && candidate.active !== false);
    const pendingTokens = (db.customerEmailVerificationTokens || []).filter((candidate) => candidate.clientId === client.id && !candidate.usedAt);
    client.emailVerifiedAt ||= confirmedAt;
    if (!["EMAIL_VERIFICADO", "VERIFICADO", "VIP", "EMPRESA"].includes(previousStatus)) {
      client.status = "EMAIL_VERIFICADO";
    }
    client.updatedAt = confirmedAt;
    for (const customerUser of customerUsers) {
      customerUser.emailVerifiedAt ||= confirmedAt;
      customerUser.updatedAt = confirmedAt;
    }
    for (const token of pendingTokens) {
      token.usedAt = confirmedAt;
    }
    reconcilePortalClientLink(db, client, user.id);
    audit(db, user.id, "PORTAL_CLIENT_MANUALLY_CONFIRMED", client.id, {
      previousStatus,
      newStatus: normalizeCustomerStatus(client.status),
      userCount: customerUsers.length,
      consumedVerificationTokens: pendingTokens.length,
      reason,
    });
    await writeDb(db);
    publishPortalOrders(db, client.id, "portal_client_confirmed");
    return sendJson(res, 200, {
      ok: true,
      client: {
        id: client.id,
        name: client.name,
        status: normalizeCustomerStatus(client.status),
        emailVerifiedAt: client.emailVerifiedAt || "",
      },
    });
  }

  // PR-2a.5: toggle VIP en cliente del portal (Bryam/Jack/Angelo segun FINAL §3).
  // Marca/desmarca client.status entre VIP y emailVerificado, ajusta benefit.vipUnitMargin
  // (PR-2a.5-fix: ahora es MARGEN no precio total — precio_final = costo + margen),
  // audita y publica SSE para que el cliente vea el cambio en vivo.
  const portalVipMatch = pathname.match(/^\/api\/admin\/customer-clients\/([^/]+)\/vip$/);
  if (req.method === "POST" && portalVipMatch) {
    const db = await readDb();
    // El estado VIP fija un margen de precio (0.5-1.0 USDT/unidad) que cambia lo
    // que paga el cliente: es accion de pricing, solo ADMIN (su hermana /confirm
    // ya es admin). Antes pedia solo requireUser -> cualquier operador (incluso
    // un tecnico) podia tocar el margen.
    if (!(await requireAdminWithAudit(user, res, db, "PORTAL_CLIENT_VIP_DENIED", portalVipMatch[1], { route: pathname }, "Solo administrador puede cambiar el estado VIP o su margen."))) return;
    const input = await parseJson(req);
    const clientId = portalVipMatch[1];
    const client = db.customerClients.find((candidate) => candidate.id === clientId);
    if (!client) return sendJson(res, 404, { error: "Cliente del portal no encontrado." });
    const action = cleanText(input.action, 30);
    const reason = cleanText(input.reason, 200);
    if (!reason) return sendJson(res, 400, { error: "Motivo obligatorio." });
    if (!["mark_vip", "unmark_vip"].includes(action)) return sendJson(res, 400, { error: "Action invalida (mark_vip | unmark_vip)." });
    const previousStatus = client.status;
    const benefit = customerBenefitFor(db, client.id, client.masterClientId || "");
    const previousVipMargin = Number(benefit.vipUnitMargin || 0);
    if (action === "mark_vip") {
      const vipUnitMargin = moneyNumber(input.vipUnitMargin ?? input.vipUnitPrice ?? 1.0);
      // FINAL §3: rango 0.5-1.0 USDT por unidad. Tope superior 1.0 protege que el
      // piso de volumen (1.1) quede SIEMPRE por encima del VIP. Tope inferior 0.5
      // protege margen minimo del operador.
      if (vipUnitMargin < 0.5 || vipUnitMargin > 1.0) {
        return sendJson(res, 400, { error: "vipUnitMargin fuera de rango. Debe estar entre 0.5 y 1.0 USDT (FINAL §3)." });
      }
      client.status = "VIP";
      benefit.vipUnitMargin = vipUnitMargin;
      delete benefit.vipUnitPrice; // limpia el legacy si quedaba
      benefit.active = true;
      benefit.updatedAt = nowIso();
      benefit.updatedBy = user.id;
    } else {
      client.status = client.emailVerifiedAt ? "EMAIL_VERIFICADO" : "REGISTRADO_NO_VERIFICADO";
      benefit.vipUnitMargin = 0;
      delete benefit.vipUnitPrice;
      benefit.updatedAt = nowIso();
      benefit.updatedBy = user.id;
    }
    client.updatedAt = nowIso();
    audit(db, user.id, action === "mark_vip" ? "PORTAL_CLIENT_VIP_MARKED" : "PORTAL_CLIENT_VIP_UNMARKED", client.id, {
      name: client.name,
      previousStatus,
      newStatus: client.status,
      previousVipMargin,
      newVipMargin: benefit.vipUnitMargin,
      reason,
    });
    await writeDb(db);
    publishPortalOrders(db, client.id, "vip_status_changed");
    return sendJson(res, 200, {
      ok: true,
      client: {
        id: client.id,
        name: client.name,
        status: normalizeCustomerStatus(client.status),
        isVip: normalizeCustomerStatus(client.status) === "VIP",
        vipUnitMargin: Number(benefit.vipUnitMargin || 0),
      },
    });
  }

  if (req.method === "GET" && pathname === "/api/presence") {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    return sendJson(res, 200, { presence: publicPresence(db) });
  }

  if (req.method === "POST" && pathname === "/api/register") {
    const input = await parseJson(req);
    const name = cleanName(input.name);
    const email = normalizeEmail(input.email);
    const password = String(input.password || "");
    const workChannel = normalizeWorkChannel(input.workChannel);
    if (!name || !email.includes("@") || !validatePassword(password)) {
      return sendJson(res, 400, { error: "Nombre, correo valido y contrasena de 8 caracteres son obligatorios." });
    }

    const db = await readDb();
    if (db.users.some((candidate) => candidate.email === email)) {
      return sendJson(res, 409, { error: "Ya existe un usuario con ese correo." });
    }

    const firstUser = db.users.length === 0;
    if (firstUser && setupToken && String(input.setupToken || "") !== setupToken) {
      return sendJson(res, 403, { error: "Codigo de instalacion invalido." });
    }
    const newUser = {
      id: crypto.randomUUID(),
      name,
      email,
      passwordHash: await hashPassword(password),
      role: firstUser ? "ADMIN" : "PENDIENTE",
      workChannel,
      active: firstUser,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };

    db.users.push(newUser);
    audit(db, user?.id, firstUser ? "BOOTSTRAP_ADMIN" : "USER_REGISTERED", newUser.id, {
      email,
      role: newUser.role,
    });
    await writeDb(db);
    return sendJson(res, 201, {
      user: publicUser(newUser),
      message: firstUser ? "Primer administrador creado." : "Registro recibido. Un administrador debe activar la cuenta.",
    });
  }

  if (req.method === "POST" && pathname === "/api/login") {
    const input = await parseJson(req);
    const email = normalizeEmail(input.email);
    const password = String(input.password || "");
    if (useGranularOperatorAuth()) {
      let deviceToken = getCookie(req, deviceCookieName);
      if (!deviceToken) deviceToken = crypto.randomBytes(32).toString("base64url");
      const token = crypto.randomBytes(32).toString("base64url");
      const deviceInfo = {
        tokenHash: hashToken(deviceToken),
        userAgent: cleanText(req.headers["user-agent"] || "unknown", 180),
        ipHash: hashToken(clientIp(req)),
        nowIso: nowIso(),
        nowMs: Date.now(),
      };
      const result = await operatorLoginAttempt(email, password, deviceInfo, {
        operatorPin: String(input.operatorPin || ""),
        setupToken,
        verifyPassword,
        sessionTokenHash: hashToken(token),
        sessionVersion,
        trustedDeviceVersion,
        sessionMaxAgeSeconds,
        deviceApprovalExpiresMs,
        rateLimitOptions: {
          bucket: "operator_login",
          maxAttempts: maxOperatorLoginFailuresPerWindow,
        },
      });
      if (result.status === "rate_limited") return sendJson(res, 429, { error: "Demasiados intentos. Intenta mas tarde." });
      if (result.status === "invalid_credentials") return sendJson(res, 401, { error: "Credenciales invalidas." });
      if (result.status === "inactive") return sendJson(res, 403, { error: "Cuenta pendiente de activacion por administrador." });
      if (result.status === "admin_setup_pin_required") {
        res.setHeader("Set-Cookie", cookieHeader(deviceCookieName, deviceToken, deviceMaxAgeSeconds, { sameSite: "Strict" }));
        return sendJson(res, 409, {
          error: result.pinLabel === "PIN operativo"
            ? "PIN operativo requerido para solicitar aprobacion de este dispositivo."
            : "Codigo de instalacion requerido para autorizar el primer dispositivo admin.",
          code: "ADMIN_DEVICE_PIN_REQUIRED",
          pinLabel: result.pinLabel || "PIN operativo",
        });
      }
      if (result.status === "admin_approval_required") {
        res.setHeader("Set-Cookie", cookieHeader(deviceCookieName, deviceToken, deviceMaxAgeSeconds, { sameSite: "Strict" }));
        return sendJson(res, 409, {
          error: "Solicitud enviada. Aprueba este dispositivo desde una PC admin ya autorizada.",
          code: "ADMIN_DEVICE_APPROVAL_REQUIRED",
        });
      }
      res.setHeader("Set-Cookie", [
        cookieHeader("ariad_session", token, sessionMaxAgeSeconds, { sameSite: "Strict" }),
        cookieHeader(deviceCookieName, deviceToken, deviceMaxAgeSeconds, { sameSite: "Strict" }),
      ]);
      return sendJson(res, 200, { user: publicUser(result.user) });
    }
    const db = await readDb();
    const loginRate = portalRateLimitState(db, req, "operator_login", email);
    const existing = db.users.find((candidate) => candidate.email === email);
    if (loginRate.attempts >= maxOperatorLoginFailuresPerWindow) {
      audit(db, null, "LOGIN_RATE_LIMITED", existing?.id || null, {
        emailHash: hashToken(email),
        ipHash: loginRate.ipHash,
      });
      await writeDb(db);
      return sendJson(res, 429, { error: "Demasiados intentos. Intenta mas tarde." });
    }
    if (!existing || !(await verifyPassword(password, existing.passwordHash))) {
      recordPortalRateLimitAttempt(db, "operator_login", loginRate);
      audit(db, null, "LOGIN_FAILED", existing?.id || null, {
        emailHash: hashToken(email),
        ipHash: loginRate.ipHash,
      });
      await writeDb(db);
      return sendJson(res, 401, { error: "Credenciales invalidas." });
    }
    if (!existing.active) {
      return sendJson(res, 403, { error: "Cuenta pendiente de activacion por administrador." });
    }

    const { token: deviceToken, device } = ensureDevice(db, req);
    if (existing.role === "ADMIN" && !deviceIsTrustedForAdmin(device, existing.id)) {
      const operatorPin = String(input.operatorPin || "");
      const hasOperatorPin = Boolean(existing.operatorPinHash);
      const setupTokenIsValid = Boolean(setupToken && operatorPin === setupToken);
      const pinIsValid = hasOperatorPin && await verifyPassword(operatorPin, existing.operatorPinHash);
      const trustedDeviceExists = hasTrustedAdminDevice(db, existing.id);
      if (!trustedDeviceExists) {
        if (!setupTokenIsValid) {
          recordPortalRateLimitAttempt(db, "operator_login", loginRate);
          audit(db, existing.id, "ADMIN_DEVICE_SETUP_REQUIRED", existing.id, { deviceId: device.id });
          await writeDb(db);
          res.setHeader("Set-Cookie", cookieHeader(deviceCookieName, deviceToken, deviceMaxAgeSeconds, { sameSite: "Strict" }));
          return sendJson(res, 409, {
            error: "Codigo de instalacion requerido para autorizar el primer dispositivo admin.",
            code: "ADMIN_DEVICE_PIN_REQUIRED",
            pinLabel: "Codigo de instalacion",
          });
        }
        trustDeviceForAdmin(device, existing.id);
        audit(db, existing.id, "ADMIN_DEVICE_AUTHORIZED", existing.id, { deviceId: device.id, firstTrustedDevice: true });
      } else {
        if (!pinIsValid) {
          recordPortalRateLimitAttempt(db, "operator_login", loginRate);
          audit(db, existing.id, "ADMIN_DEVICE_PIN_REQUIRED", existing.id, {
            deviceId: device.id,
          });
          await writeDb(db);
          res.setHeader("Set-Cookie", cookieHeader(deviceCookieName, deviceToken, deviceMaxAgeSeconds, { sameSite: "Strict" }));
          return sendJson(res, 409, {
            error: "PIN operativo requerido para solicitar aprobacion de este dispositivo.",
            code: "ADMIN_DEVICE_PIN_REQUIRED",
            pinLabel: "PIN operativo",
          });
        }
        upsertAdminDeviceApproval(db, existing, device, req);
        audit(db, existing.id, "ADMIN_DEVICE_APPROVAL_REQUESTED", existing.id, { deviceId: device.id });
        await writeDb(db);
        res.setHeader("Set-Cookie", cookieHeader(deviceCookieName, deviceToken, deviceMaxAgeSeconds, { sameSite: "Strict" }));
        return sendJson(res, 409, {
          error: "Solicitud enviada. Aprueba este dispositivo desde una PC admin ya autorizada.",
          code: "ADMIN_DEVICE_APPROVAL_REQUIRED",
        });
      }
    }

    const token = crypto.randomBytes(32).toString("base64url");
    const maxAge = sessionMaxAgeSeconds;
    const expiresAt = Date.now() + maxAge * 1000;
    db.sessions = db.sessions.filter((session) => session.expiresAt > Date.now() && session.version === sessionVersion);
    db.sessions.push({
      id: crypto.randomUUID(),
      userId: existing.id,
      tokenHash: hashToken(token),
      deviceId: device.id,
      version: sessionVersion,
      createdAt: nowIso(),
      lastSeenAt: nowIso(),
      lastSeenAtMs: Date.now(),
      expiresAt,
    });
    audit(db, existing.id, "LOGIN_SUCCESS", existing.id);
    await writeDb(db);

    res.setHeader("Set-Cookie", [
      cookieHeader("ariad_session", token, maxAge, { sameSite: "Strict" }),
      cookieHeader(deviceCookieName, deviceToken, deviceMaxAgeSeconds, { sameSite: "Strict" }),
    ]);
    return sendJson(res, 200, { user: publicUser(existing) });
  }

  if (req.method === "POST" && pathname === "/api/password-reset/request") {
    const genericMessage = "Si el correo existe y esta activo, enviaremos un enlace de recuperacion.";
    if (!mailIsConfigured()) {
      return sendJson(res, 503, { error: "Correo de recuperacion no configurado en Render." });
    }

    const input = await parseJson(req);
    const email = normalizeEmail(input.email);
    const db = await readDb();
    const now = Date.now();
    const requestEmailHash = hashToken(email);
    const requestIpHash = hashToken(clientIp(req));
    const recentRequests = db.passwordResetRequests.filter((request) => request.createdAtMs > now - resetRequestWindowMs);
    const requestCount = recentRequests.filter((request) => request.emailHash === requestEmailHash || request.ipHash === requestIpHash).length;
    db.passwordResetRequests = recentRequests.concat({
      id: crypto.randomUUID(),
      emailHash: requestEmailHash,
      ipHash: requestIpHash,
      createdAt: nowIso(),
      createdAtMs: now,
    });

    if (!email.includes("@") || requestCount >= maxResetRequestsPerWindow) {
      audit(db, null, requestCount >= maxResetRequestsPerWindow ? "PASSWORD_RESET_RATE_LIMITED" : "PASSWORD_RESET_REQUEST_IGNORED", null, { emailHash: requestEmailHash });
      await writeDb(db);
      return sendJson(res, 200, { message: genericMessage });
    }

    const target = db.users.find((candidate) => candidate.email === email && candidate.active);
    if (target) {
      const resetToken = crypto.randomBytes(32).toString("base64url");
      db.passwordResetTokens = db.passwordResetTokens.filter((tokenRecord) => tokenRecord.userId !== target.id);
      db.passwordResetTokens.push({
        id: crypto.randomUUID(),
        userId: target.id,
        tokenHash: hashToken(resetToken),
        createdAt: nowIso(),
        expiresAt: now + resetTokenExpiresMs,
        usedAt: "",
      });
      audit(db, null, "PASSWORD_RESET_EMAIL_REQUESTED", target.id, { email });
      await writeDb(db);
      try {
        await sendPasswordResetEmail(target, resetToken);
      } catch (error) {
        const failureDb = await readDb();
        audit(failureDb, null, "PASSWORD_RESET_EMAIL_FAILED", target.id, { email, error: cleanText(error.message, 160) });
        await writeDb(failureDb);
        return sendJson(res, error.status || 500, { error: "No se pudo enviar el correo de recuperacion. Revisa la configuracion SMTP." });
      }
    } else {
      audit(db, null, "PASSWORD_RESET_EMAIL_REQUESTED_UNKNOWN", null, { emailHash: requestEmailHash });
      await writeDb(db);
    }

    return sendJson(res, 200, { message: genericMessage });
  }

  if (req.method === "POST" && pathname === "/api/password-reset/confirm") {
    const input = await parseJson(req);
    const token = String(input.token || "");
    const password = String(input.password || "");
    const confirmPassword = String(input.confirmPassword || "");
    if (!token || !validatePassword(password) || password !== confirmPassword) {
      return sendJson(res, 400, { error: "Token valido y confirmacion de contrasena son obligatorios." });
    }
    const db = await readDb();
    const tokenHash = hashToken(token);
    const resetRecord = db.passwordResetTokens.find((record) => record.tokenHash === tokenHash && !record.usedAt && record.expiresAt > Date.now());
    if (!resetRecord) {
      return sendJson(res, 400, { error: "El enlace de recuperacion vencio o ya fue usado." });
    }
    const target = db.users.find((candidate) => candidate.id === resetRecord.userId && candidate.active);
    if (!target) {
      return sendJson(res, 400, { error: "No se puede recuperar una cuenta inactiva." });
    }
    target.passwordHash = await hashPassword(password);
    target.updatedAt = nowIso();
    resetRecord.usedAt = nowIso();
    db.sessions = db.sessions.filter((session) => session.userId !== target.id);
    audit(db, null, "PASSWORD_RESET_CONFIRMED", target.id, { email: target.email });
    await writeDb(db);
    return sendJson(res, 200, { message: "Contrasena actualizada. Ya puedes ingresar." });
  }

  if (req.method === "POST" && pathname === "/api/password-reset") {
    if (!enableSetupPasswordReset) {
      return sendJson(res, 404, { error: "Ruta no disponible." });
    }
    const input = await parseJson(req);
    const email = normalizeEmail(input.email);
    const password = String(input.password || "");
    if (!setupToken) {
      return sendJson(res, 403, { error: "Reset con codigo no configurado." });
    }
    if (String(input.setupToken || "") !== setupToken) {
      return sendJson(res, 403, { error: "Codigo de instalacion invalido." });
    }
    if (!email.includes("@") || !validatePassword(password)) {
      return sendJson(res, 400, { error: "Correo valido y nueva contrasena de 8 caracteres son obligatorios." });
    }
    const db = await readDb();
    let target = db.users.find((candidate) => candidate.email === email && candidate.role === "ADMIN" && candidate.active);
    const ownerRecoveryAllowed = ownerRecoveryEmail && email === ownerRecoveryEmail;
    if (!target) {
      if (!ownerRecoveryAllowed) {
        return sendJson(res, 404, { error: "Solo se puede recuperar un administrador activo o el correo propietario configurado en Render." });
      }
      target = db.users.find((candidate) => candidate.email === email);
      if (target) {
        target.role = "ADMIN";
        target.active = true;
        target.workChannel ||= "WhatsApp 1";
      } else {
        target = {
          id: crypto.randomUUID(),
          name: "Propietario AriadGSM",
          email,
          passwordHash: "",
          role: "ADMIN",
          workChannel: "WhatsApp 1",
          active: true,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        db.users.push(target);
      }
    }
    target.passwordHash = await hashPassword(password);
    target.updatedAt = nowIso();
    db.sessions = db.sessions.filter((session) => session.userId !== target.id);
    audit(db, null, ownerRecoveryAllowed ? "OWNER_ADMIN_RECOVERED_WITH_SETUP_TOKEN" : "ADMIN_PASSWORD_RESET_WITH_SETUP_TOKEN", target.id, { email });
    await writeDb(db);
    return sendJson(res, 200, { message: "Contrasena de administrador actualizada. Inicia sesion con la nueva contrasena." });
  }

  if (req.method === "POST" && pathname === "/api/me/password") {
    if (!requireUser(user, res)) return;
    const input = await parseJson(req);
    const currentPassword = String(input.currentPassword || "");
    const password = String(input.password || "");
    if (!validatePassword(password)) {
      return sendJson(res, 400, { error: "La nueva contrasena debe tener al menos 8 caracteres." });
    }
    const db = await readDb();
    const target = db.users.find((candidate) => candidate.id === user.id);
    if (!target || !(await verifyPassword(currentPassword, target.passwordHash))) {
      return sendJson(res, 401, { error: "Contrasena actual incorrecta." });
    }
    target.passwordHash = await hashPassword(password);
    target.updatedAt = nowIso();
    const currentTokenHash = hashToken(getCookie(req, "ariad_session"));
    db.sessions = db.sessions.filter((session) => session.userId !== target.id || session.tokenHash === currentTokenHash);
    audit(db, user.id, "PASSWORD_CHANGED", target.id);
    await writeDb(db);
    return sendJson(res, 200, { message: "Contrasena actualizada." });
  }

  if (req.method === "POST" && pathname === "/api/me/operator-pin") {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "OPERATOR_PIN_UPDATE_DENIED", user.id, { route: pathname }, "Solo administrador puede configurar PIN operativo."))) return;
    const input = await parseJson(req);
    const currentPassword = String(input.currentPassword || "");
    const operatorPin = String(input.operatorPin || "");
    if (!validateOperatorPin(operatorPin)) {
      return sendJson(res, 400, { error: "El PIN operativo debe tener de 4 a 8 numeros." });
    }
    const target = db.users.find((candidate) => candidate.id === user.id);
    if (!target || !(await verifyPassword(currentPassword, target.passwordHash))) {
      return sendJson(res, 401, { error: "Contrasena actual incorrecta." });
    }
    target.operatorPinHash = await hashPassword(operatorPin);
    target.updatedAt = nowIso();
    const currentTokenHash = hashToken(getCookie(req, "ariad_session"));
    db.sessions = db.sessions.filter((session) => session.userId !== target.id || session.tokenHash === currentTokenHash);
    let deviceToken = "";
    let revokedDevices = 0;
    if (target.role === "ADMIN") {
      const currentDevice = ensureDevice(db, req);
      deviceToken = currentDevice.token;
      revokedDevices = revokeAdminDevicesExcept(db, target.id, currentDevice.device.id);
      trustDeviceForAdmin(currentDevice.device, target.id);
    }
    audit(db, user.id, "OPERATOR_PIN_CHANGED", target.id, { revokedDevices });
    await writeDb(db);
    if (deviceToken) {
      res.setHeader("Set-Cookie", cookieHeader(deviceCookieName, deviceToken, deviceMaxAgeSeconds, { sameSite: "Strict" }));
    }
    return sendJson(res, 200, { message: "PIN operativo actualizado. Otros dispositivos admin fueron revocados." });
  }

  if (req.method === "POST" && pathname === "/api/me/revoke-devices") {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "TRUSTED_DEVICES_REVOKE_DENIED", user.id, { route: pathname }, "Solo administrador puede revocar dispositivos."))) return;
    const target = db.users.find((candidate) => candidate.id === user.id);
    if (!target) return sendJson(res, 404, { error: "Usuario no encontrado." });
    const currentTokenHash = hashToken(getCookie(req, "ariad_session"));
    db.sessions = db.sessions.filter((session) => session.userId !== target.id || session.tokenHash === currentTokenHash);
    const currentDevice = ensureDevice(db, req);
    const revokedDevices = target.role === "ADMIN"
      ? revokeAdminDevicesExcept(db, target.id, currentDevice.device.id)
      : 0;
    if (target.role === "ADMIN") trustDeviceForAdmin(currentDevice.device, target.id);
    audit(db, user.id, "TRUSTED_DEVICES_REVOKED", target.id, { revokedDevices });
    await writeDb(db);
    res.setHeader("Set-Cookie", cookieHeader(deviceCookieName, currentDevice.token, deviceMaxAgeSeconds, { sameSite: "Strict" }));
    return sendJson(res, 200, { message: "Otros dispositivos y sesiones fueron revocados." });
  }

  const approveDeviceMatch = pathname.match(/^\/api\/me\/device-approvals\/([^/]+)\/approve$/);
  if (req.method === "POST" && approveDeviceMatch) {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "ADMIN_DEVICE_APPROVE_DENIED", approveDeviceMatch[1], { route: pathname }, "Solo administrador puede aprobar dispositivos."))) return;
    const approval = db.deviceApprovals.find((candidate) => {
      return candidate.id === approveDeviceMatch[1] && candidate.adminUserId === user.id && !candidate.approvedAt && candidate.expiresAt > Date.now();
    });
    if (!approval) return sendJson(res, 404, { error: "Solicitud de dispositivo no encontrada o vencida." });
    const device = db.devices.find((candidate) => candidate.id === approval.deviceId);
    if (!device) return sendJson(res, 404, { error: "Dispositivo no encontrado." });
    trustDeviceForAdmin(device, user.id);
    approval.approvedAt = nowIso();
    db.deviceApprovals = db.deviceApprovals.filter((candidate) => candidate.id !== approval.id);
    audit(db, user.id, "ADMIN_DEVICE_APPROVED", user.id, { deviceId: device.id });
    await writeDb(db);
    return sendJson(res, 200, { message: "Dispositivo aprobado. Ya puede iniciar sesion con tu cuenta admin." });
  }

  if (req.method === "POST" && pathname === "/api/logout") {
    const token = getCookie(req, "ariad_session");
    if (useGranularOperatorAuth()) {
      if (token) {
        await operatorSessionDelete(hashToken(token));
        if (user?.id) closeFrpOpsStreamsForUser(user.id, null, "operator_logged_out", "Sesion cerrada.");
      }
      res.setHeader("Set-Cookie", `ariad_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${isProduction ? "; Secure" : ""}`);
      return sendNoContent(res);
    }
    if (token) {
      const db = await readDb();
      db.sessions = db.sessions.filter((session) => session.tokenHash !== hashToken(token));
      if (user?.id) closeFrpOpsStreamsForUser(user.id, db, "operator_logged_out", "Sesion cerrada.");
      await writeDb(db);
    }
    res.setHeader("Set-Cookie", `ariad_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${isProduction ? "; Secure" : ""}`);
    return sendNoContent(res);
  }

  if (req.method === "GET" && pathname === "/api/client-masters") {
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "CLIENT_MASTER_READ_DENIED", "client-masters", { route: pathname }))) return;
    return sendJson(res, 200, { clientMasterLinks: publicClientMasterState(db) });
  }

  const clientLinkSuggestionMatch = pathname.match(/^\/api\/client-link-suggestions\/([^/]+)$/);
  if (req.method === "PATCH" && clientLinkSuggestionMatch) {
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "CLIENT_MASTER_REVIEW_DENIED", clientLinkSuggestionMatch[1], { route: pathname }))) return;
    const input = await parseJson(req);
    const action = cleanText(input.action, 20).toLowerCase();
    const suggestion = db.clientLinkSuggestions.find((candidate) => candidate.id === clientLinkSuggestionMatch[1]);
    if (!suggestion) return sendJson(res, 404, { error: "Sugerencia no encontrada." });
    if (!["PENDING", "BLOCKED"].includes(suggestion.status)) {
      return sendJson(res, 409, { error: "Esta sugerencia ya fue revisada." });
    }
    const source = sourceRecordForLink(db, suggestion.sourceType, suggestion.sourceId);
    if (!source) return sendJson(res, 404, { error: "Cliente origen no encontrado." });
    if (action === "approve") {
      if (suggestion.status === "BLOCKED") {
        audit(db, user.id, "CLIENT_MASTER_BLOCKED_APPROVAL_DENIED", suggestion.id, { reason: suggestion.reason });
        await writeDb(db);
        return sendJson(res, 409, { error: "Esta coincidencia esta bloqueada por conflicto. No se puede aprobar sin corregir datos." });
      }
      const targetMaster = db.masterClients.find((master) => master.id === suggestion.candidateMasterClientId);
      if (!targetMaster || ["MERGED", "BLOQUEADO"].includes(normalizeMasterClientStatus(targetMaster.status))) {
        return sendJson(res, 404, { error: "Cliente maestro destino no disponible." });
      }
      const sourceCountry = sourceClientCountry(source);
      if (phoneKey(sourceClientWhatsapp(source)) && phoneKey(targetMaster.primaryWhatsapp) === phoneKey(sourceClientWhatsapp(source)) && !countryCompatible(sourceCountry, targetMaster.country)) {
        audit(db, user.id, "CLIENT_MASTER_APPROVAL_COUNTRY_CONFLICT", suggestion.id, {
          sourceCountry,
          targetCountry: targetMaster.country,
        });
        await writeDb(db);
        return sendJson(res, 409, { error: "Pais conflictivo. Corrige el cliente antes de vincular." });
      }
      linkSourceToMaster(db, suggestion.sourceType, source, targetMaster.id, user.id, {
        confidence: "ADMIN_REVIEW",
        reason: `suggestion_${suggestion.reason}`,
      });
      suggestion.status = "LINKED";
      suggestion.reviewedBy = user.id;
      suggestion.reviewedAt = nowIso();
      suggestion.updatedAt = suggestion.reviewedAt;
      audit(db, user.id, "CLIENT_MASTER_SUGGESTION_APPROVED", suggestion.id, {
        sourceType: suggestion.sourceType,
        sourceId: suggestion.sourceId,
        masterClientId: targetMaster.id,
      });
    } else if (action === "reject") {
      suggestion.status = "REJECTED";
      suggestion.reviewedBy = user.id;
      suggestion.reviewedAt = nowIso();
      suggestion.updatedAt = suggestion.reviewedAt;
      audit(db, user.id, "CLIENT_MASTER_SUGGESTION_REJECTED", suggestion.id, {
        sourceType: suggestion.sourceType,
        sourceId: suggestion.sourceId,
        masterClientId: suggestion.candidateMasterClientId || "",
        reason: cleanText(input.reason, 140),
      });
    } else if (action === "block") {
      suggestion.status = "BLOCKED";
      suggestion.reviewedBy = user.id;
      suggestion.reviewedAt = nowIso();
      suggestion.updatedAt = suggestion.reviewedAt;
      suggestion.reviewReason = cleanText(input.reason, 140) || "Bloqueado por administrador";
      audit(db, user.id, "CLIENT_MASTER_SUGGESTION_BLOCKED", suggestion.id, {
        sourceType: suggestion.sourceType,
        sourceId: suggestion.sourceId,
        masterClientId: suggestion.candidateMasterClientId || "",
        reason: suggestion.reviewReason,
      });
    } else {
      return sendJson(res, 400, { error: "Accion invalida." });
    }
    await writeDb(db);
    return sendJson(res, 200, { clientMasterLinks: publicClientMasterState(db) });
  }

  const clientLinkMatch = pathname.match(/^\/api\/client-links\/([^/]+)$/);
  if (req.method === "PATCH" && clientLinkMatch) {
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "CLIENT_MASTER_UNLINK_DENIED", clientLinkMatch[1], { route: pathname }))) return;
    const input = await parseJson(req);
    const action = cleanText(input.action, 20).toLowerCase();
    if (action !== "unlink") return sendJson(res, 400, { error: "Accion invalida." });
    const link = db.clientLinks.find((candidate) => candidate.id === clientLinkMatch[1] && candidate.active !== false && !candidate.unlinkedAt);
    if (!link) return sendJson(res, 404, { error: "Vinculo activo no encontrado." });
    const source = sourceRecordForLink(db, link.sourceType, link.sourceId);
    if (!source) return sendJson(res, 404, { error: "Cliente origen no encontrado." });
    const previousMasterId = link.masterClientId;
    link.active = false;
    link.unlinkedBy = user.id;
    link.unlinkedAt = nowIso();
    link.updatedAt = link.unlinkedAt;
    source.masterClientId = "";
    source.updatedAt = nowIso();
    const isolated = ensureIsolatedMasterForSource(db, link.sourceType, source, user.id, "admin_unlinked");
    audit(db, user.id, "CLIENT_MASTER_UNLINKED_BY_ADMIN", link.id, {
      sourceType: link.sourceType,
      sourceId: link.sourceId,
      from: previousMasterId,
      isolatedMasterClientId: isolated.id,
    });
    await writeDb(db);
    return sendJson(res, 200, { clientMasterLinks: publicClientMasterState(db) });
  }

  if (req.method === "GET" && pathname === "/api/users") {
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "USERS_READ_DENIED", "users", { route: pathname }))) return;
    return sendJson(res, 200, { users: db.users.map(publicUser) });
  }

  if (req.method === "GET" && pathname === "/api/tickets") {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    return sendJson(res, 200, { tickets: db.tickets.slice(0, 120).map((ticket) => publicTicket(ticket, db)) });
  }

  if (req.method === "GET" && pathname === "/api/clients") {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    return sendJson(res, 200, { clients: db.clients.slice(0, 300).map((client) => publicClient(client, db)) });
  }

  if (req.method === "GET" && pathname === "/api/pricing") {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "PRICING_READ_DENIED", "pricing", { route: pathname }, "Solo administrador puede ver precios y tasas."))) return;
    return sendJson(res, 200, { pricingConfig: publicPricingConfig(db.pricingConfig, db) });
  }

  const pricingRateMatch = pathname.match(/^\/api\/pricing\/exchange-rates\/([^/]+)$/);
  if (req.method === "PATCH" && pricingRateMatch) {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "PRICING_RATE_UPDATE_DENIED", pricingRateMatch[1], { route: pathname }, "Solo administrador puede modificar precios y tasas."))) return;
    const input = await parseJson(req);
    db.pricingConfig = normalizePricingConfig(db.pricingConfig);
    const rate = db.pricingConfig.exchangeRates.find((candidate) => candidate.key === pricingRateMatch[1]);
    if (!rate) return sendJson(res, 404, { error: "Tasa no encontrada." });
    const alreadyUpdatedToday = Boolean(rate.updatedAt && limaDateStamp(rate.updatedAt) === limaDateStamp());
    if (alreadyUpdatedToday && user.role !== "ADMIN") {
      return sendJson(res, 409, { error: "Esta tasa ya fue actualizada hoy. Solo administrador puede corregirla el mismo dia." });
    }
    const previous = rate.ratePerUsdt;
    rate.ratePerUsdt = rate.currency === "USDT" ? 1 : moneyNumber(input.ratePerUsdt);
    rate.updatedAt = nowIso();
    rate.updatedBy = user.id;
    audit(db, user.id, "PRICING_RATE_UPDATED", rate.key, {
      country: rate.country,
      currency: rate.currency,
      from: previous,
      to: rate.ratePerUsdt,
    });
    await writeDb(db);
    // Sub-commit 15a.2: SSE broadcast a clientes online para que actualicen
    // su monto en panel 1 sin recargar (decisión spec panel-1 §3 edge 9).
    publishAdminConfig("exchange_rate_changed", {
      currency: rate.currency,
      ratePerUsdt: rate.ratePerUsdt,
      updatedAt: rate.updatedAt,
    });
    return sendJson(res, 200, { pricingConfig: publicPricingConfig(db.pricingConfig, db) });
  }

  // Sub-commit 15a.2: PATCH admin para togglear active/customMessage de un método.
  // Persiste como override en `db.pricingConfig.paymentMethodOverrides`. Sin UI
  // admin (modalidad B-MÍNIMA) — admin edita data/users.json a mano o llama vía
  // curl. Cuando exista la spec del Centro de configuración → "Métodos de pago",
  // se agrega UI dedicada que consume este endpoint.
  const pricingPaymentMethodMatch = pathname.match(/^\/api\/pricing\/payment-methods\/([^/]+)$/);
  if (req.method === "PATCH" && pricingPaymentMethodMatch) {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    const code = pricingPaymentMethodMatch[1];
    if (!(await requireAdminWithAudit(user, res, db, "PAYMENT_METHOD_TOGGLED_DENIED", code, { route: pathname }, "Solo administrador puede modificar metodos de pago."))) return;
    const method = paymentMethods.find((candidate) => candidate.code === code);
    if (!method) return sendJson(res, 404, { error: "Metodo de pago no encontrado." });
    const input = await parseJson(req);
    db.pricingConfig = normalizePricingConfig(db.pricingConfig);
    db.pricingConfig.paymentMethodOverrides = Array.isArray(db.pricingConfig.paymentMethodOverrides)
      ? db.pricingConfig.paymentMethodOverrides
      : [];
    let entry = db.pricingConfig.paymentMethodOverrides.find((candidate) => candidate.code === code);
    const previousActive = entry ? (entry.active === false ? false : true) : true;
    const previousMessage = entry ? String(entry.customMessage || "") : "";
    if (!entry) {
      entry = { code, active: true, customMessage: "", updatedAt: "", updatedBy: "" };
      db.pricingConfig.paymentMethodOverrides.push(entry);
    }
    if (typeof input.active === "boolean") entry.active = input.active;
    if (typeof input.customMessage === "string") entry.customMessage = input.customMessage.slice(0, 240);
    entry.updatedAt = nowIso();
    entry.updatedBy = user.id;
    audit(db, user.id, "PAYMENT_METHOD_TOGGLED", code, {
      country: method.country,
      activeFrom: previousActive,
      activeTo: entry.active,
      messageFrom: previousMessage,
      messageTo: entry.customMessage,
    });
    await writeDb(db);
    publishAdminConfig("payment_method_toggled", {
      code: entry.code,
      active: entry.active,
      customMessage: entry.customMessage,
    });
    return sendJson(res, 200, { paymentMethods: paymentMethodsWithOverrides(db) });
  }

  const pricingRuleMatch = pathname.match(/^\/api\/pricing\/service-rules\/([^/]+)$/);
  if (req.method === "PATCH" && pricingRuleMatch) {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "PRICING_RULE_UPDATE_DENIED", pricingRuleMatch[1], { route: pathname }, "Solo administrador puede modificar precios y tasas."))) return;
    const input = await parseJson(req);
    db.pricingConfig = normalizePricingConfig(db.pricingConfig);
    const rule = db.pricingConfig.serviceRules.find((candidate) => candidate.serviceCode === pricingRuleMatch[1]);
    if (!rule) return sendJson(res, 404, { error: "Regla de servicio no encontrada." });
    const previous = { ...rule };
    if (pricingModes.has(input.pricingMode)) rule.pricingMode = input.pricingMode;
    rule.baseCostUsdt = moneyNumber(input.baseCostUsdt);
    rule.marginUsdt = moneyNumber(input.marginUsdt);
    rule.authCostUsdt = moneyNumber(input.authCostUsdt);
    rule.criticalCostUsdt = moneyNumber(input.criticalCostUsdt);
    rule.toolCostUsdt = moneyNumber(input.toolCostUsdt);
    rule.serverCostUsdt = moneyNumber(input.serverCostUsdt);
    rule.manualAdjustmentAllowed = input.manualAdjustmentAllowed === true || input.manualAdjustmentAllowed === "on";
    rule.updatedAt = nowIso();
    rule.updatedBy = user.id;
    audit(db, user.id, "PRICING_RULE_UPDATED", rule.serviceCode, {
      service: rule.serviceCode,
      from: previous,
      to: rule,
    });
    await writeDb(db);
    return sendJson(res, 200, { pricingConfig: publicPricingConfig(db.pricingConfig, db) });
  }

  if (pathname.startsWith("/api/frp/")) {
    await handleFrpApi(req, res, pathname, user);
    if (res.headersSent || res.writableEnded) return;
  }

  if (req.method === "POST" && pathname === "/api/clients") {
    if (!requireUser(user, res)) return;
    const input = await parseJson(req);
    const name = cleanText(input.name);
    const whatsapp = normalizePhone(input.whatsapp);
    const country = cleanText(input.country, 40);
    if (!name || !country) {
      return sendJson(res, 400, { error: "Nombre y pais del cliente son obligatorios." });
    }
    const db = await readDb();
    if (whatsapp && db.clients.some((client) => phoneKey(client.whatsapp) === phoneKey(whatsapp))) {
      return sendJson(res, 409, { error: "Ya existe un cliente con ese numero de telefono." });
    }
    const client = createClient(db, user, name, country, whatsapp);
    await writeDb(db);
    return sendJson(res, 201, { client: publicClient(client, db) });
  }

  if (req.method === "POST" && pathname === "/api/tickets") {
    if (!requireUser(user, res)) return;
    const input = await parseJson(req);
    const db = await readDb();
    const service = services.find((candidate) => candidate.code === input.serviceCode);
    const payment = paymentMethods.find((candidate) => candidate.code === input.paymentMethod);
    const ticketChannel = user.role === "ADMIN"
      ? (normalizeWorkChannel(input.workChannel) || normalizeWorkChannel(service?.workChannel) || normalizeWorkChannel(user.workChannel))
      : normalizeWorkChannel(user.workChannel);
    const model = cleanText(input.model, 80);
    const price = Number(input.price);

    if (!service || !payment || !ticketChannel || !Number.isFinite(price) || price < 0) {
      return sendJson(res, 400, { error: "Cliente, servicio, precio y metodo de pago son obligatorios." });
    }
    let client = db.clients.find((candidate) => candidate.id === input.clientId);
    if (!client) {
      const parsedClient = parseClientText(input.clientText);
      if (!parsedClient) {
        return sendJson(res, 400, { error: "Escribe cliente y pais. Ejemplo: Javier Lozano Colombia." });
      }
      client = findClientByIdentity(db, parsedClient.name, parsedClient.country, parsedClient.whatsapp, ticketChannel)
        || createClient(db, user, parsedClient.name, parsedClient.country, parsedClient.whatsapp, ticketChannel);
      completeClientFromContext(db, user, client, parsedClient.whatsapp, ticketChannel);
    }
    completeClientFromContext(db, user, client, "", ticketChannel);

    if (!client) {
      return sendJson(res, 400, { error: "Cliente, servicio, precio y metodo de pago son obligatorios." });
    }
    if (!serviceAllowedForUser(service, user, ticketChannel)) {
      audit(db, user.id, "TICKET_SERVICE_DENIED", null, {
        requestedService: service.code,
        requestedServiceName: service.name,
        serviceChannel: service.workChannel || "",
        userChannel: user.workChannel || "",
        requestedChannel: ticketChannel,
      });
      await writeDb(db);
      return sendJson(res, 403, { error: "Este servicio no pertenece a tu WhatsApp asignado." });
    }
    const allowedPayments = allowedTicketPaymentMethods();
    if (!allowedPayments.some((candidate) => candidate.code === payment.code)) {
      const labels = allowedPayments.map((candidate) => candidate.label).join(" o ");
      return sendJson(res, 400, { error: `Metodo de pago no disponible. Usa ${labels}.` });
    }
    if (service.requiresModel && !model) {
      return sendJson(res, 400, { error: "Este servicio requiere modelo del equipo." });
    }

    const ticket = {
      id: crypto.randomUUID(),
      code: nextTicketCode(db),
      clientId: client.id,
      masterClientId: client.masterClientId || masterClientIdForSource(db, "INTERNAL_CLIENT", client.id),
      clientName: client.name,
      clientWhatsapp: client.whatsapp,
      country: client.country,
      serviceCode: service.code,
      serviceName: service.name,
      model,
      price,
      priceFormatted: formatPaymentAmount(price, payment),
      paymentMethod: payment.code,
      paymentLabel: payment.label,
      paymentDetails: payment.details,
      paymentProofs: [],
      originChannel: ticketChannel,
      currentChannel: ticketChannel,
      workerChannel: ticketChannel,
      paymentStatus: "ESPERANDO_COMPROBANTE",
      operationalStatus: "TICKET_CREADO",
      createdBy: user.id,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      finalLog: "",
      finalImages: [],
    };
    db.tickets.unshift(ticket);
    audit(db, user.id, "TICKET_CREATED", ticket.id, {
      code: ticket.code,
      service: ticket.serviceCode,
      originChannel: ticket.originChannel,
      currentChannel: ticket.currentChannel,
    });
    await writeDb(db);
    return sendJson(res, 201, { ticket: publicTicket(ticket, db) });
  }

  const ticketPaymentProofMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/payment-proof$/);
  if (req.method === "PATCH" && ticketPaymentProofMatch) {
    if (!requireUser(user, res)) return;
    const input = await parseJson(req);
    const db = await readDb();
    const ticket = db.tickets.find((candidate) => candidate.id === ticketPaymentProofMatch[1]);
    if (!ticket) return sendJson(res, 404, { error: "Ticket no encontrado." });

    const proofs = sanitizePaymentProofImages(input.paymentProofs);
    if (!proofs.length) {
      return sendJson(res, 400, { error: "Arrastra o selecciona al menos una imagen de comprobante." });
    }

    const existingProofs = Array.isArray(ticket.paymentProofs) ? ticket.paymentProofs : [];
    if (existingProofs.length + proofs.length > maxPaymentProofImages) {
      return sendJson(res, 400, { error: `Maximo ${maxPaymentProofImages} comprobantes por ticket.` });
    }
    const proofHashes = proofs.map((proof) => proof.hash).filter(Boolean);
    if (new Set(proofHashes).size !== proofHashes.length) {
      return sendJson(res, 409, { error: "Subiste la misma imagen mas de una vez." });
    }
    const existingHashes = new Set(existingProofs.map((proof) => proof.hash).filter(Boolean));
    if (proofs.some((proof) => existingHashes.has(proof.hash))) {
      return sendJson(res, 409, { error: "Ese comprobante ya esta cargado en este ticket." });
    }
    for (const otherTicket of db.tickets) {
      if (otherTicket.id === ticket.id) continue;
      const reusedProof = (otherTicket.paymentProofs || []).find((proof) => proofHashes.includes(proof.hash));
      if (reusedProof) {
        return sendJson(res, 409, { error: `Ese comprobante ya fue usado en el ticket ${otherTicket.code}.` });
      }
    }

    const pendingProofs = proofs.map((proof) => ({
      ...proof,
      uploadedBy: user.id,
      uploadedAt: nowIso(),
      reviewStatus: "PENDIENTE",
    }));
    ticket.paymentProofs = existingProofs.concat(pendingProofs);
    if (ticket.paymentStatus !== "COMPROBANTE_RECIBIDO") {
      ticket.paymentStatus = "PAGO_EN_VALIDACION";
    }
    ticket.updatedAt = nowIso();
    ticket.lastHandledBy = user.id;
    ticket.lastHandledAt = ticket.updatedAt;
    audit(db, user.id, "PAYMENT_PROOF_UPLOADED", ticket.id, {
      code: ticket.code,
      proofCount: proofs.length,
      paymentStatus: ticket.paymentStatus,
      operationalStatus: ticket.operationalStatus,
      currentChannel: fallbackTicketChannel(ticket, db),
    });
    await writeDb(db);
    return sendJson(res, 200, { ticket: publicTicket(ticket, db) });
  }

  const ticketPaymentReviewMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/payment-review$/);
  if (req.method === "PATCH" && ticketPaymentReviewMatch) {
    if (!requirePaymentReviewer(user, res)) return;
    const input = await parseJson(req);
    const db = await readDb();
    const ticket = db.tickets.find((candidate) => candidate.id === ticketPaymentReviewMatch[1]);
    if (!ticket) return sendJson(res, 404, { error: "Ticket no encontrado." });
    const action = cleanText(input.action, 20);
    const proofs = Array.isArray(ticket.paymentProofs) ? ticket.paymentProofs : [];
    if (!proofs.length) {
      return sendJson(res, 400, { error: "No hay comprobante cargado para validar." });
    }

    const previousPaymentStatus = ticket.paymentStatus;
    const previousOperationalStatus = ticket.operationalStatus;
    if (action === "approve") {
      ticket.paymentStatus = "COMPROBANTE_RECIBIDO";
      ticket.paymentReviewedBy = user.id;
      ticket.paymentReviewedAt = nowIso();
      ticket.paymentRejectedReason = "";
      ticket.paymentProofs = proofs.map((proof) => ({
        ...proof,
        reviewStatus: proof.reviewStatus === "RECHAZADO" ? proof.reviewStatus : "VALIDADO",
        reviewedBy: user.id,
        reviewedAt: ticket.paymentReviewedAt,
      }));
      if (ticket.operationalStatus === "TICKET_CREADO") {
        ticket.operationalStatus = "EN_COLA";
      }
    } else if (action === "reject") {
      ticket.paymentStatus = "COMPROBANTE_RECHAZADO";
      ticket.paymentReviewedBy = user.id;
      ticket.paymentReviewedAt = nowIso();
      ticket.paymentRejectedReason = cleanText(input.reason, 160) || "Comprobante rechazado";
      ticket.paymentProofs = proofs.map((proof) => ({
        ...proof,
        reviewStatus: proof.reviewStatus === "VALIDADO" ? proof.reviewStatus : "RECHAZADO",
        reviewedBy: user.id,
        reviewedAt: ticket.paymentReviewedAt,
      }));
      if (ticket.operationalStatus !== "FINALIZADO") {
        ticket.operationalStatus = "TICKET_CREADO";
      }
    } else {
      return sendJson(res, 400, { error: "Accion de validacion invalida." });
    }

    ticket.updatedAt = nowIso();
    ticket.lastHandledBy = user.id;
    ticket.lastHandledAt = ticket.updatedAt;
    audit(db, user.id, action === "approve" ? "PAYMENT_PROOF_APPROVED" : "PAYMENT_PROOF_REJECTED", ticket.id, {
      code: ticket.code,
      fromPaymentStatus: previousPaymentStatus,
      toPaymentStatus: ticket.paymentStatus,
      fromOperationalStatus: previousOperationalStatus,
      toOperationalStatus: ticket.operationalStatus,
      currentChannel: fallbackTicketChannel(ticket, db),
    });
    await writeDb(db);
    return sendJson(res, 200, { ticket: publicTicket(ticket, db) });
  }

  const ticketStatusMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/status$/);
  if (req.method === "PATCH" && ticketStatusMatch) {
    if (!requireUser(user, res)) return;
    const input = await parseJson(req);
    const db = await readDb();
    const ticket = db.tickets.find((candidate) => candidate.id === ticketStatusMatch[1]);
    if (!ticket) return sendJson(res, 404, { error: "Ticket no encontrado." });
    const status = ticketStatuses.find((candidate) => candidate.code === input.operationalStatus);
    if (!status) return sendJson(res, 400, { error: "Estado invalido." });
    if (ticket.operationalStatus === "FINALIZADO" && status.code !== "FINALIZADO") {
      return sendJson(res, 400, { error: "El ticket ya fue finalizado. Para reabrirlo debe existir un motivo y permiso administrativo." });
    }
    if (status.code === "TICKET_CREADO" && ["PAGO_EN_VALIDACION", "COMPROBANTE_RECIBIDO"].includes(ticket.paymentStatus)) {
      return sendJson(res, 400, { error: "El paso Nuevo ya esta cerrado porque el comprobante fue cargado o validado." });
    }
    if (["EN_COLA", "EN_PROCESO", "FINALIZADO"].includes(status.code) && ticket.paymentStatus !== "COMPROBANTE_RECIBIDO") {
      return sendJson(res, 400, { error: "Primero valida el comprobante de pago." });
    }
    const previous = ticket.operationalStatus;
    const finalLog = cleanText(input.finalLog, 500);
    const finalImages = sanitizeFinalLogImages(input.finalImages);
    const existingImages = Array.isArray(ticket.finalImages) ? ticket.finalImages : [];
    if (status.code === "FINALIZADO" && !finalLog && !ticket.finalLog && !finalImages.length && !existingImages.length) {
      return sendJson(res, 400, { error: "Para finalizar se requiere log escrito o imagen." });
    }
    ticket.operationalStatus = status.code;
    if (status.code === "FINALIZADO") {
      ticket.finalLog = finalLog || ticket.finalLog;
      if (finalImages.length) ticket.finalImages = finalImages;
    }
    ticket.updatedAt = nowIso();
    ticket.lastHandledBy = user.id;
    ticket.lastHandledAt = ticket.updatedAt;
    audit(db, user.id, "TICKET_STATUS_UPDATED", ticket.id, {
      code: ticket.code,
      from: previous,
      to: status.code,
      currentChannel: fallbackTicketChannel(ticket, db),
    });
    await writeDb(db);
    return sendJson(res, 200, { ticket: publicTicket(ticket, db) });
  }

  const ticketChannelMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/channel$/);
  if (req.method === "PATCH" && ticketChannelMatch) {
    if (!requireUser(user, res)) return;
    const input = await parseJson(req);
    const db = await readDb();
    if (user.role !== "ADMIN") {
      audit(db, user.id, "TICKET_CHANNEL_UPDATE_DENIED", ticketChannelMatch[1], {
        requestedChannel: cleanText(input.currentChannel, 40),
        role: user.role,
      });
      await writeDb(db);
      return sendJson(res, 403, { error: "Solo administrador puede reasignar el canal responsable de un ticket." });
    }
    const ticket = db.tickets.find((candidate) => candidate.id === ticketChannelMatch[1]);
    if (!ticket) return sendJson(res, 404, { error: "Ticket no encontrado." });
    const nextChannel = normalizeWorkChannel(input.currentChannel);
    if (!nextChannel) return sendJson(res, 400, { error: "Canal responsable invalido." });

    ensureTicketChannels(ticket, db);
    const previousChannel = fallbackTicketChannel(ticket, db);
    if (previousChannel === nextChannel) {
      return sendJson(res, 200, { ticket: publicTicket(ticket, db) });
    }

    ticket.currentChannel = nextChannel;
    ticket.workerChannel = nextChannel;
    ticket.updatedAt = nowIso();
    ticket.lastHandledBy = user.id;
    ticket.lastHandledAt = ticket.updatedAt;
    audit(db, user.id, "TICKET_CHANNEL_UPDATED", ticket.id, {
      code: ticket.code,
      from: previousChannel,
      to: nextChannel,
      originChannel: normalizeWorkChannel(ticket.originChannel),
    });
    await writeDb(db);
    return sendJson(res, 200, { ticket: publicTicket(ticket, db) });
  }

  const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
  if (req.method === "PATCH" && userMatch) {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    if (!(await requireAdminWithAudit(user, res, db, "USER_UPDATE_DENIED", userMatch[1], { route: pathname }))) return;
    const input = await parseJson(req);
    const target = db.users.find((candidate) => candidate.id === userMatch[1]);
    if (!target) return sendJson(res, 404, { error: "Usuario no encontrado." });

    const previous = publicUser(target);
    const nextRole = Object.hasOwn(input, "role") ? input.role : target.role;
    const nextActive = Object.hasOwn(input, "active") ? Boolean(input.active) : target.active;
    if (!roles.has(nextRole)) return sendJson(res, 400, { error: "Rol invalido." });
    if (target.id === user.id && (nextRole !== "ADMIN" || !nextActive)) {
      return sendJson(res, 400, { error: "No puedes quitarte tu propio rol administrador ni desactivar tu cuenta." });
    }
    const activeAdminsAfter = db.users.filter((candidate) => {
      const role = candidate.id === target.id ? nextRole : candidate.role;
      const active = candidate.id === target.id ? nextActive : candidate.active;
      return active && role === "ADMIN";
    }).length;
    if (activeAdminsAfter === 0) {
      return sendJson(res, 400, { error: "Debe existir al menos un administrador activo." });
    }
    if (Object.hasOwn(input, "role")) {
      target.role = nextRole;
    }
    if (Object.hasOwn(input, "active")) {
      target.active = nextActive;
    }
    if (Object.hasOwn(input, "workChannel")) {
      target.workChannel = normalizeWorkChannel(input.workChannel);
    }
    if (Object.hasOwn(input, "permissions")) {
      const nextPermissions = normalizeUserPermissions(input.permissions);
      if (target.role !== "ADMIN" && normalizeWorkChannel(target.workChannel) !== frpWorkChannel && nextPermissions.frpCostManager) {
        return sendJson(res, 400, { error: "El permiso de costos FRP solo aplica a usuarios de WhatsApp 3." });
      }
      target.permissions = nextPermissions;
    }
    if (Object.hasOwn(input, "technicianRedirectorId")) {
      const rawTechnicianId = String(input.technicianRedirectorId || "").trim();
      const normalizedTechnicianId = normalizeTechnicianRedirectorId(rawTechnicianId);
      if (rawTechnicianId && !normalizedTechnicianId) {
        return sendJson(res, 400, { error: "Technician ID invalido. Debe tener 12 digitos, con o sin espacios." });
      }
      target.technicianRedirectorId = normalizedTechnicianId;
    }
    target.updatedAt = nowIso();
    const nextPublicUser = publicUser(target);
    const frpAccessRelevantChanged = previous.active !== nextPublicUser.active
      || previous.role !== nextPublicUser.role
      || previous.workChannel !== nextPublicUser.workChannel
      || JSON.stringify(previous.permissions || {}) !== JSON.stringify(nextPublicUser.permissions || {});
    audit(db, user.id, "USER_UPDATED", target.id, { before: previous, after: nextPublicUser });
    const technicianResolution = resolveActiveTechnician(db, Date.now(), technicianSwapMs);
    if (technicianResolution.changed) {
      db.activeTechnician = technicianResolution.state;
      audit(db, user.id, "ACTIVE_TECHNICIAN_SYNCED", target.id, {
        activeTechnicianUserId: technicianResolution.state?.userId || "",
        reason: "user_updated",
      });
    }
    await writeDb(db);
    if (frpAccessRelevantChanged) {
      publishFrpOps(db, "operator_permissions_updated", {
        notice: { type: "info", message: "Permisos de operador actualizados." },
      });
    }
    return sendJson(res, 200, { user: nextPublicUser });
  }

  // Spec operador-frp-express.md §5.2 + AC #9, #13, #36 — SSE del panel
  // operador FRP. Emite eventos "frp" cuando cualquier mutacion FRP (take,
  // finalize, cancel, ready, review, payment-review) ocurre. Patron clonado
  // del /api/portal/orders/events (cliente). Auth via cookie operador y
  // canUseFrp; si el user no tiene acceso, 403 deny by default.
  if (req.method === "GET" && pathname === "/api/operator/frp/events") {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    if (!(await requireFrpAccess(user, res, db, "FRP_OPS_STREAM_DENIED", "frp-ops-stream"))) return;
    const streamId = crypto.randomUUID();
    const event = audit(db, user.id, "FRP_OPS_STREAM_CONNECTED", user.id, {
      streamId,
      ipHash: hashToken(clientIp(req)),
    });
    await persistAuditEventOnly(event, { db, alreadyInDb: true, label: "frp_ops_stream_connected" });
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 5000\n\n");
    const stream = {
      id: streamId,
      userId: user.id,
      res,
      startedAtMs: Date.now(),
      closed: false,
    };
    addFrpOpsStream(user.id, stream);
    // Snapshot inicial para que el frontend no tenga que hacer otra request
    // tras conectar. Reason "connected" indica primera emision.
    sendSseEvent(res, "frp", {
      reason: "connected",
      updatedAt: nowIso(),
      frp: publicFrpState(db, user),
    }, `${Date.now()}`);
    const heartbeat = setInterval(() => {
      if (stream.closed || res.destroyed || res.writableEnded) return;
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, portalOrdersSseHeartbeatMs);
    const cleanup = () => {
      if (stream.closed) return;
      stream.closed = true;
      clearInterval(heartbeat);
      removeFrpOpsStream(user.id, stream);
      (async () => {
        try {
          const event = createAuditEvent(user.id, "FRP_OPS_STREAM_DISCONNECTED", user.id, {
            streamId,
            durationMs: Date.now() - stream.startedAtMs,
          });
          await persistAuditEventOnly(event, { label: "frp_ops_stream_disconnected" });
        } catch (error) {
          console.error(error);
        }
      })();
    };
    req.on("close", cleanup);
    res.on("error", cleanup);
    return;
  }

  if (req.method === "GET" && pathname === "/api/operator/technician/status") {
    if (!requireUser(user, res)) return;
    const db = await readDb();
    const status = operatorTechnicianStatusWithPresence(db, Date.now());
    return sendJson(res, 200, { technician: status });
  }

  if (req.method === "POST" && pathname === "/api/operator/technician/switch") {
    if (!requireUser(user, res)) return;
    const input = await parseJson(req);
    const db = await readDb();
    const now = Date.now();
    const result = applyTechnicianSwitch(db, {
      actor: { id: user.id, role: user.role },
      targetUserId: String(input.targetUserId || ""),
      durationMinutes: input.durationMinutes,
      now,
      swapMs: technicianSwapMs,
    });
    if (!result.ok) {
      audit(db, user.id, "TECHNICIAN_SWITCH_DENIED", String(input.targetUserId || ""), { reason: result.error });
      await writeDb(db);
      return sendJson(res, result.status, { error: result.error });
    }
    db.activeTechnician = result.state;
    audit(db, user.id, "TECHNICIAN_SWITCH_INITIATED", result.target.userId, {
      previousUserId: result.previousUserId,
      targetUserId: result.target.userId,
      targetName: result.target.name,
      targetRedirectorId: result.target.redirectorId,
      durationMinutes: Number.isFinite(Number(input.durationMinutes)) ? Number(input.durationMinutes) : null,
      swapEndsAt: new Date(result.state.swapEndsAt).toISOString(),
      autoRevertAt: result.state.autoRevertAt ? new Date(result.state.autoRevertAt).toISOString() : null,
    });
    await writeDb(db);
    // Spec operador-frp-express.md ambigüedad #7 (1er evento): emitido al
    // INICIAR el switch para que todos los operadores vean el badge cambiar
    // a "Cambiando técnico..." al instante.
    //
    // 2do evento del switch (cierre de swap window) NO se emite desde backend
    // para no instrumentar readDb. Frontend resuelve con polling acelerado a
    // 2s durante swap, vuelve a 30s después. Implementar en commit 7c.
    publishFrpOps(db, "technician_switched");
    const status = operatorTechnicianStatusWithPresence(db, now);
    return sendJson(res, 200, { technician: status });
  }

  return sendJson(res, 404, { error: "Ruta no encontrada." });
}

function ownerRecoveryPage() {
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex,nofollow" />
    <title>Recuperacion propietario - AriadGSM Ops</title>
    <link rel="stylesheet" href="/owner-recovery.css" />
  </head>
  <body>
    <main>
      <h1>Recuperacion propietario</h1>
      <p>Usa esta pagina solo mientras <strong>ARIAD_ENABLE_SETUP_RESET=true</strong> este activo en Render. Si tu correo no era administrador activo, tambien configura <strong>ARIAD_OWNER_RECOVERY_EMAIL</strong>.</p>
      <form id="form">
        <label>Correo administrador <input name="email" type="email" autocomplete="email" required /></label>
        <label>Nueva contrasena <input name="password" type="password" autocomplete="new-password" minlength="8" required /></label>
        <label>Codigo de instalacion <input name="setupToken" autocomplete="one-time-code" required /></label>
        <button type="submit">Restablecer administrador</button>
        <p id="message" class="message note" aria-live="polite"></p>
      </form>
    </main>
    <script src="/owner-recovery.js" type="module"></script>
  </body>
</html>`;
}

function requestHost(req) {
  return String(req.headers.host || "").split(":")[0].toLowerCase();
}

function requestShouldRedirectToCustomerPortal(req, pathname) {
  return requestHost(req) === "ops.ariadgsm.com"
    && (pathname === "/cliente" || pathname.startsWith("/cliente/") || pathname === "/portal");
}

function redirectToCustomerPortal(req, res) {
  let target;
  try {
    const currentUrl = new URL(req.url || "/cliente", `https://${req.headers.host || "ops.ariadgsm.com"}`);
    target = new URL(`${currentUrl.pathname}${currentUrl.search}`, customerPortalBaseUrl);
  } catch {
    target = new URL("/cliente", customerPortalBaseUrl);
  }
  res.writeHead(302, {
    Location: target.toString(),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  res.end();
}

function requestUsesCustomerPortal(req, pathname) {
  return pathname === "/cliente"
    || pathname.startsWith("/cliente/")
    || pathname.startsWith("/pedido/")
    || pathname === "/portal";
}

const defaultWhatsappSupportNumber = "51961751354";

function whatsappSupportNumber() {
  return String(process.env.WHATSAPP_SUPPORT_NUMBER || defaultWhatsappSupportNumber).replace(/\D/g, "");
}

function whatsappSupportUrl() {
  const number = whatsappSupportNumber();
  return number ? `https://wa.me/${number}` : "/manual#contacto";
}

function renderPublicHtmlTemplate(html) {
  const number = whatsappSupportNumber() || "Configurar WhatsApp soporte";
  return html
    .replaceAll("__WHATSAPP_SUPPORT_URL__", whatsappSupportUrl())
    .replaceAll("__WHATSAPP_SUPPORT_NUMBER__", number);
}

function requestUsesAdminShell(pathname) {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

/**
 * ops.ariadgsm.com es el panel de operadores completo, no solo /admin.
 * Ese subdominio nunca sirve la web publica de Ari-Tool.
 */
function requestUsesOpsHost(req) {
  return requestHost(req) === "ops.ariadgsm.com";
}

/**
 * Los dominios donde vive la web publica de Ari-Tool.
 *
 * Ahi solo existen /, /gsm, /cuenta y /panel. TODO lo demas que quedo del
 * portal Xiaomi (el portal de pedidos, la landing vieja, el manual, los .html
 * sueltos y el codigo del panel de operadores) deja de servirse: nunca se uso
 * y estaba abierto a cualquiera que supiera la direccion.
 *
 * Se decide por HOST, no borrando codigo, por tres razones:
 *   - ops.ariadgsm.com sigue sirviendo el panel de operadores igual que hoy;
 *   - las pruebas arrancan el servidor en 127.0.0.1 y siguen pasando;
 *   - si alguna vez hace falta revivir algo, es cambiar una lista.
 */
const publicSiteHosts = new Set(["ariadgsm.com", "www.ariadgsm.com"]);

function requestUsesPublicSite(req) {
  return publicSiteHosts.has(requestHost(req));
}

/**
 * Archivos que NO se sirven en el dominio publico.
 *
 * Vite copia public/ entero dentro de dist/, asi que estos terminan en el
 * build aunque la web nueva no los use: el codigo del panel de operadores
 * (app.js, styles.css, index.html) y todo el portal Xiaomi. Se abrian por
 * nombre de archivo aunque sus rutas estuvieran cortadas.
 *
 * Siguen sirviendose en ops.ariadgsm.com, que es donde hacen falta.
 */
const retiredPublicFiles = new Set([
  // Panel de operadores
  "/app.js",
  "/styles.css",
  "/index.html",
  // Portal de pedidos Xiaomi
  "/portal.html",
  "/portal.js",
  "/portal.css",
  // Landing y paginas viejas
  "/landing.html",
  "/landing-prices.js",
  "/landing-version.js",
  "/verify.css",
  // Recuperacion de emergencia del dueno
  "/owner-recovery.js",
  "/owner-recovery.css",
]);

const retiredPublicFolders = ["/portal-modules/", "/portal-styles/", "/vendor/"];

function requestUsesRetiredFile(pathname) {
  return retiredPublicFiles.has(pathname)
    || retiredPublicFolders.some((carpeta) => pathname.startsWith(carpeta));
}

/**
 * Rutas retiradas del dominio publico.
 *
 * Son las del portal de pedidos Xiaomi, que nunca se uso, y la landing vieja
 * que duplicaba la portada.
 *
 * NO entran aca las paginas de AriadGSM: /descargar (la app de cliente),
 * /manual y /servicios/*. La pagina /gsm enlaza a las tres, y retirarlas la
 * dejo con seis botones rotos. No salen en buscadores (robots.txt), pero
 * siguen funcionando para quien llega desde /gsm.
 */
function requestUsesRetiredRoute(pathname) {
  return pathname === "/cliente"
    || pathname.startsWith("/cliente/")
    || pathname === "/portal"
    || pathname.startsWith("/pedido/")
    || pathname === "/gsm-legacy"
    || pathname === "/gsm-legacy/"
    || pathname.startsWith("/v/")
    || pathname === "/owner-recovery"
    // Galerías internas de revisión: quedan en desarrollo, no en el dominio público.
    || pathname === "/preview"
    || pathname.startsWith("/preview-");
}

function normalizeLatestClientVersionInfo(record) {
  return {
    version: String(record?.version || "").trim(),
    downloadUrl: String(record?.download_url || record?.installer_url || record?.file_url || "").trim(),
    publishedAt: String(record?.published_at || record?.created_at || record?.updated_at || "").trim(),
  };
}

async function latestClientVersionInfo() {
  const now = Date.now();
  if (latestClientVersionCache.info && latestClientVersionCache.expiresAt > now) {
    return latestClientVersionCache.info;
  }
  const anonKey = supabaseAnonKey();
  if (!anonKey) {
    if (!warnedMissingSupabaseAnonKey) {
      console.warn("SUPABASE_ANON_KEY no esta configurada; /descargar no puede resolver la ultima version.");
      warnedMissingSupabaseAnonKey = true;
    }
    return { version: "", downloadUrl: "", publishedAt: "" };
  }
  const response = await fetch(latestClientVersionRpcUrl, {
    method: "POST",
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  if (!response.ok) {
    throw new Error(`Supabase latest client version RPC failed with ${response.status}`);
  }
  const payload = await response.json();
  const record = Array.isArray(payload) ? payload[0] : payload;
  const info = normalizeLatestClientVersionInfo(record);
  if (!/^https?:\/\//i.test(info.downloadUrl)) {
    throw new Error("Supabase latest client version RPC did not return a valid download_url");
  }
  latestClientVersionCache = {
    info,
    expiresAt: now + latestClientVersionCacheTtlMs,
  };
  return info;
}

async function redirectToLatestClientInstaller(res) {
  try {
    const info = await latestClientVersionInfo();
    const downloadUrl = info.downloadUrl;
    if (!downloadUrl) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      return res.end("El servicio de descarga estÃ¡ temporalmente no disponible.\nPor favor intentÃ¡ de nuevo en unos minutos.");
    }
    // Se pide la descarga explicita, igual que en los botones de Ari-Tool:
    // sin esto el navegador decide solo y puede abrir una pestana en vez de
    // guardar el archivo. El nombre es AriTool-<version>.exe (pedido de Peter,
    // 16-nov), se llame como se llame el archivo subido; la ruta no cambia.
    const nombre = info.version
      ? `AriTool-${info.version}.exe`
      : decodeURIComponent(downloadUrl.split("?")[0].split("/").pop() || "AriadGSM-Cliente.exe");
    const separador = downloadUrl.includes("?") ? "&" : "?";
    const urlDescarga = `${downloadUrl}${separador}download=${encodeURIComponent(nombre)}`;
    res.writeHead(302, {
      Location: urlDescarga,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    return res.end();
  } catch (error) {
    console.warn("No se pudo resolver la descarga de AriadGSM Cliente.", error?.message || error);
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    return res.end("El servicio de descarga estÃ¡ temporalmente no disponible.\nPor favor intentÃ¡ de nuevo en unos minutos.");
  }
}

async function sendPublicHtmlFile(res, fileName) {
  const html = await fs.readFile(path.join(publicDir, fileName), "utf8");
  return sendHtml(res, 200, renderPublicHtmlTemplate(html));
}

async function serveStatic(req, res, pathname) {
  // Direcciones viejas de la web nueva: 301 antes de servir la SPA (mejor para buscadores).
  const redireccionesWeb = { "/panel": "/mi-cuenta", "/legal": "/legal/terminos", "/gsm": "/" };
  if (requestUsesPublicSite(req) && Object.prototype.hasOwnProperty.call(redireccionesWeb, pathname)) {
    res.writeHead(301, { Location: redireccionesWeb[pathname], "Cache-Control": "no-store" });
    return res.end();
  }

  // Puerta del dominio publico. Lo que quedo del portal Xiaomi se manda a la
  // portada con una redireccion permanente en vez de un 404: Google ya tenia
  // indexadas /manual y /servicios/motorola-f4, y asi quien llega por una de
  // esas termina en la web nueva en lugar de en un error.
  if (requestUsesPublicSite(req) && requestUsesRetiredRoute(pathname)) {
    res.writeHead(301, { Location: "/", "Cache-Control": "no-store" });
    return res.end();
  }

  // El panel de operadores vive en ops.ariadgsm.com. En el dominio publico el
  // shell de /admin se seguia sirviendo (cae al fallback public/index.html)
  // aunque sus assets (app.js/styles.css) esten cortados por retiredPublicFiles:
  // el panel renderizaba crudo y dejaba a la vista TODA la estructura interna
  // (secciones, columnas, controles de caja) a cualquier visitante. Se redirige
  // al subdominio de operadores, que es donde el panel funciona. 302 (temporal)
  // porque el roadmap contempla un futuro cutover de dominio a /admin.
  if (requestUsesPublicSite(req) && requestUsesAdminShell(pathname)) {
    // 404 neutro: /admin ya no existe y NO redirigimos a ops (no revelamos el
    // subdominio ni que hubo un panel). Sin senales de que algo existio.
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    return res.end("Not Found");
  }

  // La guia y el soporte dejaron de ser paginas y pasaron a ser secciones de
  // la portada. Quien tenga la direccion vieja guardada aterriza en la seccion
  // en vez de en un error.
  const seccionesDeLaPortada = { "/guia": "/#guia", "/soporte": "/#soporte" };
  if (requestUsesPublicSite(req) && seccionesDeLaPortada[pathname]) {
    res.writeHead(301, {
      Location: seccionesDeLaPortada[pathname],
      "Cache-Control": "no-store",
    });
    return res.end();
  }

  if (pathname === "/owner-recovery") {
    if (!enableSetupPasswordReset) {
      res.writeHead(404, { "Cache-Control": "no-store" });
      return res.end("Not found");
    }
    return sendHtml(res, 200, ownerRecoveryPage());
  }

  // PR-2a-final.bundle2 item 4C — pagina publica de verificacion del
  // comprobante PDF. /v/:orderCode renderiza HTML con el monto, código,
  // estado derivado y SHA-256 actual de la orden. Quien escanee el QR del
  // PDF verifica que el hash coincida con el del documento.
  const verifyMatch = pathname.match(/^\/v\/([^/]+)$/);
  if (verifyMatch) {
    const code = decodeURIComponent(verifyMatch[1]);
    const db = await readDb();
    const orderRaw = db.customerOrders.find((candidate) => candidate.code === code);
    const items = orderRaw ? db.customerOrderItems.filter((item) => item.orderId === orderRaw.id).map((item) => {
      const job = db.frpJobs.find((candidate) => candidate.id === item.frpJobId);
      return {
        sequence: item.sequence,
        ardCode: job?.ardCode || item.ardCode || "",
        doneAt: job?.doneAt || "",
      };
    }) : [];
    // Estado derivado (igual que el cliente lo ve en Mis Órdenes) — el stored
    // publicStatus puede estar desactualizado.
    const orderForView = orderRaw ? { ...publicCustomerOrder(orderRaw, db), clientName: db.customerClients.find((c) => c.id === orderRaw.clientId)?.name || "" } : null;
    const hash = orderRaw ? computeOrderHash(orderRaw, items) : "";
    return sendHtml(res, orderRaw ? 200 : 404, renderOrderVerifyHtml({ order: orderForView, items, hash }));
  }

  if (requestShouldRedirectToCustomerPortal(req, pathname)) {
    return redirectToCustomerPortal(req, res);
  }

  if (pathname === "/descargar") {
    return redirectToLatestClientInstaller(res);
  }
  if (pathname === "/instrucciones") {
    res.writeHead(301, {
      Location: "/manual",
      "Cache-Control": "no-store",
    });
    return res.end();
  }
  if (pathname === "/" && !requestUsesOpsHost(req)) {
    // SPA unificada: la portada es Ari-Tool cuando el build existe; sin build
    // se mantiene la landing legacy de AriadGSM. En ops.ariadgsm.com no entra
    // nunca: ahi manda el panel de operadores.
    if (webDistAvailable) {
      return sendWebIndex(res, "/");
    }
    return sendPublicHtmlFile(res, "landing.html");
  }
  if (pathname === "/gsm-legacy" || pathname === "/gsm-legacy/") {
    // Landing AriadGSM historica (con campaign tracking). /gsm ya es la
    // pagina React; esto se mantiene para compatibilidad y tests.
    return sendPublicHtmlFile(res, "landing.html");
  }
  if (pathname === "/manual") {
    return sendPublicHtmlFile(res, "manual.html");
  }
  if (pathname === "/servicios/motorola-f4" || pathname === "/servicios/motorola-f4/") {
    return sendPublicHtmlFile(res, "motorola-f4.html");
  }

  const portalRequest = requestUsesCustomerPortal(req, pathname);
  const adminRequest = requestUsesAdminShell(pathname);
  if (portalRequest) res.setHeader("Referrer-Policy", "no-referrer");
  let safePath = pathname;
  if (portalRequest && (pathname === "/" || pathname === "/cliente" || pathname.startsWith("/cliente/") || pathname.startsWith("/pedido/") || pathname === "/portal")) {
    safePath = "/portal.html";
  } else if (adminRequest) {
    safePath = "/index.html";
  } else if (pathname === "/") {
    safePath = "/index.html";
  }
  const resolved = path.normalize(path.join(publicDir, safePath));
  if (!resolved.startsWith(publicDir)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  // Las rutas legacy (portal/cliente, admin) siguen leyendo public/ hasta su
  // migracion a React. El resto prefiere el build del SPA (assets hasheados,
  // fonts, imagenes copiadas de public/ por Vite).
  const useWebDist = webDistAvailable && !portalRequest && !adminRequest
    && !requestUsesOpsHost(req);

  // En el dominio publico, public/ no se toca. Ahi viven el codigo del panel
  // de operadores (app.js) y los .html del portal viejo, que se abrian por
  // nombre de archivo aunque sus rutas no existieran.
  const soloBuild = requestUsesPublicSite(req) && requestUsesRetiredFile(pathname);
  const distResolved = useWebDist ? path.normalize(path.join(webDistDir, safePath)) : null;

  // En el dominio publico estos archivos no existen, aunque Vite los haya
  // copiado al build: son el codigo del panel de operadores y el portal viejo.
  if (soloBuild) {
    res.writeHead(404, { "Cache-Control": "no-store" });
    return res.end("Not found");
  }

  try {
    let filePath = resolved;
    if (distResolved && distResolved.startsWith(webDistDir)) {
      try {
        await fs.readFile(distResolved);
        filePath = distResolved;
      } catch {
        // El archivo no esta en dist: usar public/ (o caer al fallback SPA).
      }
    }
    const file = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const type = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".mjs": "text/javascript; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".avif": "image/avif",
      // Sin el tipo correcto, Google ignora robots.txt y el sitemap.
      ".txt": "text/plain; charset=utf-8",
      ".xml": "application/xml; charset=utf-8",
      ".webmanifest": "application/manifest+json",
      ".ico": "image/x-icon",
      ".woff2": "font/woff2",
    }[ext] || "application/octet-stream";
    const cacheHeader = ext === ".html"
      ? "no-store"
      : [".js", ".mjs", ".css"].includes(ext)
        ? "no-cache, must-revalidate"
        : "public, max-age=3600, must-revalidate";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": cacheHeader });
    res.end(file);
  } catch {
    // Un archivo que no existe no se convierte en la SPA: el navegador recibiria HTML
    // donde espera JS/CSS/imagen (y un 200 en vez de 404). Las rutas sin extension siguen con la SPA.
    if (useWebDist) {
      const pareceArchivo = path.extname(pathname) !== ""
        || pathname.startsWith("/assets/")
        || pathname.split("/").some((parte) => parte.startsWith("."));
      if (!pareceArchivo) {
        return sendWebIndex(res, pathname);
      }
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      return res.end("Not found");
    }
    const fallbackFile = portalRequest ? "portal.html" : "index.html";
    const index = await fs.readFile(path.join(publicDir, fallbackFile));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(index);
  }
}

// Titulo y descripcion de cada pantalla de la web nueva.
//
// La web es una sola pagina que cambia de contenido sin recargar, asi que el
// HTML que sale del servidor es siempre el mismo. La pagina corrige el titulo
// con JavaScript al entrar, pero WhatsApp, Facebook y varios buscadores NO
// ejecutan JavaScript: un enlace a /guia se veria con el titulo de la portada.
// Por eso el titulo se reemplaza aca, antes de mandar el HTML.
const webPageMeta = {
  "/": null, // el del archivo ya es el de la portada
  "/cuenta": {
    title: "Ingresar | AriTool",
    description: "Entra a tu cuenta de AriTool: es la misma que usas en la app.",
    robots: "noindex, follow",
  },
  "/servicios": {
    title: "Servicios y alquiler de herramientas | AriTool",
    description: "Alquila herramientas por horas o pide un servicio remoto: Xiaomi Reset + FRP, Cuenta MI y AriTool. Precios en vivo y soporte por WhatsApp.",
  },
  "/app": {
    title: "App AriTool | AriTool",
    description: "Asi se ve AriTool por dentro. Una sola ventana: eliges, pagas y trabajas sin salir de la app.",
  },
  "/novedades": {
    title: "Novedades | AriTool",
    description: "Lo nuevo de AriTool, version por version. La app se actualiza sola.",
  },
  "/descargas": {
    title: "Descargar AriTool",
    description: "AriTool para Windows 10 u 11 de 64 bits. Es portable, no se instala y se actualiza sola.",
  },
  "/mi-cuenta": {
    title: "Mi cuenta | AriTool",
    description: "Tu saldo, tu licencia y tu historial en AriTool.",
    robots: "noindex, follow",
  },
  "/mi-cuenta/historial": {
    title: "Tu historial | AriTool",
    description: "Cada recarga y cada uso de tu cuenta AriTool, con su numero de pedido.",
    robots: "noindex, follow",
  },
  "/mi-cuenta/recargar": {
    title: "Recargar saldo | AriTool",
    description: "Recarga tu saldo de AriTool con Yape o Binance Pay.",
    robots: "noindex, follow",
  },
  "/mi-cuenta/licencia": {
    title: "Licencia anual | AriTool",
    description: "Compra o renueva la licencia anual de AriTool con Yape o Binance Pay.",
    robots: "noindex, follow",
  },
  "/legal/terminos": {
    title: "Terminos y Condiciones | AriTool",
    description: "Terminos y condiciones de uso de AriTool y de los servicios para tecnicos.",
  },
  "/legal/privacidad": {
    title: "Politica de Privacidad | AriTool",
    description: "Como AriTool trata los datos de tu cuenta y de tu taller.",
  },
};

function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Reemplaza titulo, descripcion y direccion canonica segun la pantalla. */
function applyWebPageMeta(html, pathname) {
  const ruta = pathname.length > 1 ? pathname.replace(/\/+$/, "") : "/";
  const canonical = `https://ariadgsm.com${ruta === "/" ? "/" : ruta}`;
  let salida = html.replace(
    /(<link rel="canonical" href=")[^"]*(")/,
    `$1${escapeHtmlAttr(canonical)}$2`
  ).replace(
    /(<meta property="og:url" content=")[^"]*(")/,
    `$1${escapeHtmlAttr(canonical)}$2`
  );

  // Solo las claves propias: una ruta como /__proto__ no debe traer el prototipo como "meta".
  const meta = Object.prototype.hasOwnProperty.call(webPageMeta, ruta) ? webPageMeta[ruta] : null;
  if (!meta) return salida;

  salida = salida
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtmlAttr(meta.title)}</title>`)
    .replace(
      /(<meta\s+name="description"\s+content=")[\s\S]*?(")/,
      `$1${escapeHtmlAttr(meta.description)}$2`
    )
    .replace(
      /(<meta property="og:title" content=")[^"]*(")/,
      `$1${escapeHtmlAttr(meta.title)}$2`
    )
    .replace(
      /(<meta\s+property="og:description"\s+content=")[\s\S]*?(")/,
      `$1${escapeHtmlAttr(meta.description)}$2`
    );
  if (meta.robots) {
    salida = salida.replace(
      /(<meta\s+name="robots"\s+content=")[^"]*(")/,
      `$1${escapeHtmlAttr(meta.robots)}$2`
    );
  }
  return salida;
}

async function sendWebIndex(res, pathname = "/") {
  // Si esta direccion tiene su pantalla ya dibujada, va ese HTML en vez del vacio.
  const dibujada = archivoPrerender(webPrerender, pathname);
  const index = await fs.readFile(path.join(webDistDir, dibujada ? path.join("prerender", dibujada) : "index.html"), "utf8");
  const html = applyWebPageMeta(index, pathname);
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(html);
}

// DESACOPLE del Postgres viejo (Peter, 01-dic). La web publica de AriTool NO usa
// este almacen (lee Base A); solo el sistema viejo de operadores, en
// desmantelamiento, lo usaba. El server ESCUCHA PRIMERO y recien despues inicia
// el almacen en SEGUNDO PLANO (ver el listen callback abajo): asi un Postgres
// viejo lento o inalcanzable NO bloquea el arranque. Antes `await ensureDb()`
// ANTES de listen COLGABA el boot (el Postgres no rechaza, se queda esperando la
// conexion) -> el proceso nunca escuchaba -> 502 en TODO, incluida la web publica.
createServer(async (req, res) => {
  try {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Content-Security-Policy", baseCsp);
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (isProduction) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
    }
    // DESMANTELAMIENTO de la base de datos antigua de AriadGSM (Peter, 01-dic:
    // "quita todo lo que tenga que ver con la base antigua"). El subdominio
    // ops.ariadgsm.com servia el panel de operadores completo (login, usuarios,
    // tickets, FRP, pricing, cierre de caja) sobre el Postgres viejo. Se retira el
    // host entero con 410 Gone. La web publica de AriTool (ariadgsm.com) NO se ve
    // afectada: vive en otro host y lee Base A (sdarsjdwnuimjruthjwz), no este
    // almacen. El borrado de los datos del Postgres viejo es un paso aparte.
    // /api/health DEBE pasar aun en ops.ariadgsm.com: Render corre el health check
    // del deploy por ese dominio (es el UNICO custom domain verificado del servicio);
    // si el gate lo corta con 410, el deploy nunca queda sano ("No open ports detected"
    // -> timeout -> 502, la caida que vimos). El resto de ops.ariadgsm.com sigue retirado.
    // 404 NEUTRO (no 410 ni mensaje): no damos ninguna senal de que aqui hubo un
    // panel/operadores. /api/health sigue pasando (Render health-checkea por ops).
    if (requestUsesOpsHost(req) && (req.url || "/").split("?")[0] !== "/api/health") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      return res.end("Not Found");
    }
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url.pathname);
    } else {
      await serveStatic(req, res, url.pathname);
    }
  } catch (error) {
    console.error(error);
    sendJson(res, error.status || 500, { error: error.message || "Error interno." });
  }
}).listen(port, () => {
  console.log(`AriadGSM Ops MVP listo en http://localhost:${port}`);
  // Almacen en SEGUNDO PLANO: no bloquea el arranque. Si el Postgres viejo no
  // esta o cuelga, la web publica sigue arriba igual (no usa este almacen).
  ensureDb().catch((error) => {
    console.error("ensureDb (segundo plano) fallo; la web publica sigue arriba (sistema viejo en desmantelamiento):", error?.message || error);
  });
});
