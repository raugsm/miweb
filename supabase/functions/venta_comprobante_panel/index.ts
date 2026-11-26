// venta_comprobante_panel (Soporte): panel de revisión de comprobantes de venta/créditos.
// Reenvía el JWT de Soporte a sop_proveedor (el gate tiene_capacidad('sop_alquiler.operar') se evalúa con su usuario).
// La imagen del comprobante se sirve por URL firmada corta (bucket privado `comprobante`), sin tocar RLS.
//
// POST { accion, pedido_id?, motivo? } + JWT de Soporte
//   accion 'listar'   -> 200 { ok:true, pendientes:[ {pedido, codigo, creado_en, servicio, tipo, precio, moneda, metodo, cliente} ] }
//   accion 'url'      -> 200 { ok:true, url, expira_en } | 404 { ok:false, motivo:'sin_comprobante' }
//   accion 'aprobar'  -> 200 { ok:true, pago_situacion:'confirmado', estado }
//   accion 'rechazar' -> 200 { ok:true, pago_situacion:'rechazado' }
//   errores -> 4xx { ok:false, motivo:'sin_capacidad'|'pago_no_en_revision'|'pedido_inexistente'|'motivo_requerido'|'accion_invalida'|'pedido_invalido' }

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { admin, CORS, llamante, resp } from "./seguridad.ts";

const BUCKET = "comprobante";
const URL_TTL = 60; // seg

function mapError(error: { message?: string } | null) {
  const msg = error?.message ?? "";
  const motivo = (/sin_capacidad|pago_no_en_revision|pedido_inexistente|motivo_requerido|sin_sesion/.exec(msg) ?? [])[0] ?? "fallo";
  const status = /sin_capacidad/.test(msg) ? 403 : /pedido_inexistente/.test(msg) ? 404 : 409;
  console.error("panel_rpc", msg);
  return resp(status, { ok: false, motivo });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    await llamante(req); // valida el JWT de Soporte

    const b = await req.json().catch(() => ({})) as Record<string, unknown>;
    const accion = String(b.accion ?? "").trim();

    // cliente con el JWT de Soporte (el gate operar se evalúa con su usuario)
    const cu = createClient(Deno.env.get("ARIAD_URL")!, Deno.env.get("ARIAD_ANON_KEY")!, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });

    if (accion === "listar") {
      const { data, error } = await cu.schema("sop_proveedor").rpc("venta_pendientes_pago");
      if (error) return mapError(error);
      // no exponemos comprobante_ruta en el listado (la imagen se pide por 'url')
      const pendientes = ((data as Record<string, unknown>[] | null) ?? []).map((r) => ({
        pedido: r.pedido, codigo: r.codigo, creado_en: r.creado_en, servicio: r.servicio,
        tipo: r.tipo, precio: r.precio, moneda: r.moneda, metodo: r.metodo, cliente: r.cliente,
      }));
      return resp(200, { ok: true, pendientes });
    }

    const pedidoId = String(b.pedido_id ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(pedidoId)) return resp(400, { ok: false, motivo: "pedido_invalido" });

    if (accion === "url") {
      const { data, error } = await cu.schema("sop_proveedor").rpc("venta_comprobante_ruta", { p_pedido_id: pedidoId });
      if (error) return mapError(error);
      const ruta = (data as { ok?: boolean; ruta?: string } | null)?.ruta;
      if (!ruta) return resp(404, { ok: false, motivo: "sin_comprobante" });
      const firmado = await admin().storage.from(BUCKET).createSignedUrl(ruta, URL_TTL);
      if (firmado.error || !firmado.data) {
        console.error("signed_url", firmado.error?.message ?? "sin_data");
        return resp(500, { ok: false, motivo: "url_fallo" });
      }
      return resp(200, { ok: true, url: firmado.data.signedUrl, expira_en: URL_TTL });
    }

    if (accion === "aprobar") {
      const { data, error } = await cu.schema("sop_proveedor").rpc("venta_pago_aprobar", { p_pedido_id: pedidoId });
      if (error) return mapError(error);
      const d = data as { pago_situacion?: string; estado?: string };
      return resp(200, { ok: true, pago_situacion: d.pago_situacion ?? "confirmado", estado: d.estado ?? null });
    }

    if (accion === "rechazar") {
      const motivo = String(b.motivo ?? "").trim().slice(0, 200);
      const { data, error } = await cu.schema("sop_proveedor").rpc("venta_pago_rechazar", { p_pedido_id: pedidoId, p_motivo: motivo });
      if (error) return mapError(error);
      const d = data as { pago_situacion?: string };
      return resp(200, { ok: true, pago_situacion: d.pago_situacion ?? "rechazado" });
    }

    return resp(400, { ok: false, motivo: "accion_invalida" });
  } catch (e) {
    const m = (e as Error).message;
    if (m === "sin_sesion" || m === "sesion_invalida") return resp(401, { ok: false, motivo: m });
    console.error("venta_comprobante_panel", m);
    return resp(500, { ok: false, motivo: "fallo_interno" });
  }
});
