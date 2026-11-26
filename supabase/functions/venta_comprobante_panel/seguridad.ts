// Módulo compartido: puerta de seguridad para todas las Edge de Ariad.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
export function resp(codigo, cuerpo) {
  return new Response(JSON.stringify(cuerpo), {
    status: codigo,
    headers: {
      "Content-Type": "application/json",
      ...CORS
    }
  });
}
function env(nombre) {
  const v = Deno.env.get(nombre);
  if (!v) throw new Error(`falta secreto ${nombre}`);
  return v;
}
export function admin() {
  return createClient(env("ARIAD_URL"), env("ARIAD_SVC"));
}
export function anon() {
  return createClient(env("ARIAD_URL"), env("ARIAD_ANON_KEY"));
}
export async function llamante(req) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) throw new Error("sin_sesion");
  const c = createClient(env("ARIAD_URL"), env("ARIAD_ANON_KEY"), {
    global: {
      headers: {
        Authorization: `Bearer ${token}`
      }
    }
  });
  const { data, error } = await c.auth.getUser();
  if (error || !data.user) throw new Error("sesion_invalida");
  return data.user;
}
export async function rolDe(correo) {
  const db = admin();
  const { data: cuenta } = await db.schema("seguridad").from("cuenta").select("codigo").eq("correo", correo).maybeSingle();
  if (!cuenta) return null;
  const { data: ut } = await db.schema("negocio").from("usuario_taller").select("codigo").eq("cuenta_ref", cuenta.codigo).maybeSingle();
  if (!ut) return null;
  const { data: ur } = await db.schema("negocio").from("usuario_rol").select("rol_ref").eq("usuario_ref", ut.codigo).eq("estado", "activo").maybeSingle();
  if (!ur) return null;
  const { data: rol } = await db.schema("negocio").from("rol").select("nombre").eq("codigo", ur.rol_ref).maybeSingle();
  return rol?.nombre ?? null;
}
export async function exigirDueno(req) {
  const u = await llamante(req);
  const rol = await rolDe(u.email ?? "");
  if (rol !== "dueno") throw new Error("rechazo_autorizacion");
  return u;
}
export function esCorreo(v) {
  return typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
}
export async function exigirSesion(req) {
  const u = await llamante(req);
  const correo = (u.email ?? "").toLowerCase();
  const db = admin();
  const { data: cuenta } = await db.schema("seguridad").from("cuenta").select("codigo,estado").eq("correo", correo).maybeSingle();
  const c = cuenta;
  if (!c || c.estado !== "activa") throw new Error("rechazo_autorizacion");
  const { data: ut } = await db.schema("negocio").from("usuario_taller").select("codigo").eq("cuenta_ref", c.codigo).maybeSingle();
  if (!ut) throw new Error("rechazo_autorizacion");
  return {
    auth: u,
    correo,
    cuenta: c.codigo,
    usuario: ut.codigo
  };
}
export function ipDe(req) {
  const f = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
  return /^[0-9a-fA-F:.]{3,45}$/.test(f) ? f : null;
}
