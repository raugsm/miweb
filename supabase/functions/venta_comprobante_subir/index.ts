// venta_comprobante_subir (autenticada): el TALLER sube la foto del comprobante de un pedido de venta/créditos
// que todavía no pagó (transferencia Bre-B/SPEI/Global66, o fallback de Yape/Binance «por si falla la detección»).
// Sube la imagen al bucket privado `comprobante` (venta/{pedido}/{uuid}.ext) con service role, calcula el hash y
// llama sop_proveedor.venta_comprobante_adjuntar CON EL JWT DEL TALLER (auth.uid dentro valida que el pedido sea suyo).
// El pedido queda pago_situacion='en_revision' hasta que Soporte apruebe (venta_pago_aprobar) → recién ahí se suelta.
//
// POST { pedido_id, imagen_base64, mime, nro_operacion?, metodo_slug? } + JWT
//   -> 200 { ok:true, pago_situacion:'en_revision' }
//   -> 4xx { ok:false, motivo:'pedido_invalido'|'mime_invalido'|'imagen_requerida'|'imagen_invalida'|'imagen_tamano'
//                              |'pago_ya_resuelto'|'pedido_no_pendiente'|'pedido_inexistente'|'ruta_invalida'|'sin_sesion' }

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { admin, CORS, llamante, resp } from "./seguridad.ts";

const BUCKET = "comprobante";
const MAX_BYTES = 6 * 1024 * 1024; // 6 MB

function extDe(mime: string): string | null {
  if (mime === "image/jpeg" || mime === "image/jpg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return null;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    await llamante(req); // valida el JWT del taller (si no, lanza sin_sesion/sesion_invalida)

    const b = await req.json().catch(() => ({})) as Record<string, unknown>;
    const pedidoId = String(b.pedido_id ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(pedidoId)) return resp(400, { ok: false, motivo: "pedido_invalido" });
    const mime = String(b.mime ?? "").trim().toLowerCase();
    const ext = extDe(mime);
    if (!ext) return resp(400, { ok: false, motivo: "mime_invalido" });
    const b64 = String(b.imagen_base64 ?? "").replace(/^data:[^;]+;base64,/, "").trim();
    if (!b64) return resp(400, { ok: false, motivo: "imagen_requerida" });
    let bytes: Uint8Array;
    try {
      const bin = atob(b64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } catch {
      return resp(400, { ok: false, motivo: "imagen_invalida" });
    }
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return resp(400, { ok: false, motivo: "imagen_tamano" });
    const metodo = (String(b.metodo_slug ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32)) || null;

    // cliente con el JWT del taller (para el pre-chequeo y el adjuntar; auth.uid = el taller)
    const cu = createClient(Deno.env.get("ARIAD_URL")!, Deno.env.get("ARIAD_ANON_KEY")!, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });

    // 1) PRE-CHEQUEO de dueño/estado ANTES de subir: no escribir en el bucket privado para pedidos ajenos/resueltos
    const pre = await cu.schema("sop_proveedor").rpc("venta_comprobante_puede", { p_pedido_id: pedidoId });
    if (pre.error || !(pre.data as { ok?: boolean } | null)?.ok) {
      const motivo = (pre.data as { motivo?: string } | null)?.motivo ?? "no_permitido";
      return resp(/pedido_inexistente/.test(motivo) ? 404 : 409, { ok: false, motivo });
    }

    const hash = await sha256Hex(bytes);
    const ruta = `venta/${pedidoId}/${crypto.randomUUID()}.${ext}`;

    // 2) subir la imagen con service role al bucket privado
    const db = admin();
    const up = await db.storage.from(BUCKET).upload(ruta, bytes, { contentType: mime, upsert: false });
    if (up.error) {
      console.error("upload", up.error.message);
      return resp(500, { ok: false, motivo: "subida_fallo" });
    }

    // 3) adjuntar con el JWT del taller (revalida creado_por + ruta + estado)
    const { data, error } = await cu.schema("sop_proveedor").rpc("venta_comprobante_adjuntar", {
      p_pedido_id: pedidoId,
      p_ruta: ruta,
      p_hash: hash,
      p_metodo: metodo,
    });
    if (error || !data) {
      // la función rechazó: borrar el archivo huérfano
      try { await db.storage.from(BUCKET).remove([ruta]); } catch (_e) { /* best-effort */ }
      const msg = (error as { message?: string } | null)?.message ?? "";
      const motivo = (/pago_ya_resuelto|pedido_no_pendiente|pedido_inexistente|ruta_invalida|ruta_requerida|sin_sesion/.exec(msg) ?? [])[0] ?? "adjuntar_fallo";
      console.error("adjuntar", msg);
      return resp(/pedido_inexistente/.test(msg) ? 404 : 409, { ok: false, motivo });
    }
    return resp(200, { ok: true, pago_situacion: (data as { pago_situacion?: string }).pago_situacion ?? "en_revision" });
  } catch (e) {
    const m = (e as Error).message;
    if (m === "sin_sesion" || m === "sesion_invalida") return resp(401, { ok: false, motivo: m });
    console.error("venta_comprobante_subir", m);
    return resp(500, { ok: false, motivo: "fallo_interno" });
  }
});
