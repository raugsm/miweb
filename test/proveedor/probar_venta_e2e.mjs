// probar_venta_e2e.mjs — Ari-Web, 23-nov-2026. Prueba de punta a punta del backend de VENTA de herramientas (Licencias),
// SIN red real ni prod: ciclo.ts + api_gsm.ts (el mismo código de la edge) → proveedor SIMULADO (mock.mjs).
// Base PGlite: base de Ari-Master + M1 + compra.sql + alertas-extra + oculta-motivo + saldo-v5
//   + discriminador de venta + columnas de catálogo + stub de sop_credito.reembolsar_a_saldo + 20261123-venta-backend.sql
//   + lectores LV9/LV10 de Ari-Master (venta-ganancias-perdidas) para verificar el CONTRATO de plata end-to-end.
// Correr desde miweb/test/proveedor:  node probar_venta_e2e.mjs   (ver LEEME.md)
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { iniciarMock } from "./mock/mock.mjs";
import { vuelta } from "../../supabase/functions/proveedor_pedidos/_shared/ciclo.ts";
import { apiGsm } from "../../supabase/functions/proveedor_pedidos/_shared/api_gsm.ts";

const D = (process.env.PROPUESTAS_DIR ?? "C:/private/AriTool_Recursos/db-diagramas/propuestas").replace(/\/?$/, "/");
const vivo = JSON.parse(readFileSync(new URL("./datos/vivo-ultima.json", import.meta.url), "utf8"));
const PUERTO = 18097;
const mock = await iniciarMock({ puerto: PUERTO });
const URL_API = `http://127.0.0.1:${PUERTO}/public/api/index.php`;
const control = (c) => fetch(`http://127.0.0.1:${PUERTO}/__control`, { method: "POST", body: JSON.stringify(c) }).then(async (r) => { if (!r.ok) throw new Error(await r.text()); });
const estadoMock = () => fetch(`http://127.0.0.1:${PUERTO}/__estado`).then((r) => r.json());

const db = new PGlite();
let fallas = 0;
const ok = (c, m, x = "") => { console.log((c ? "OK   " : "FALLA") + " " + m + (x ? "  " + (typeof x === "string" ? x : JSON.stringify(x)) : "")); if (!c) fallas++; };
const uno = async (q, p = []) => (await db.query(q, p)).rows[0];

const TALLER = "11111111-1111-1111-1111-111111111111";

await db.exec(`create role anon; create role authenticated; create role service_role;
  create schema sop_acceso; create schema auth; create schema sop_comun;
  create function sop_acceso.tiene_capacidad(p text) returns boolean language sql stable as $$ select false $$;
  create table sop_acceso.usuario (id uuid primary key, nombre text);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create schema sop_alquiler;
  create table sop_alquiler.herramienta (clave text primary key, nombre text, horas int, visible boolean default true);
  create table sop_alquiler.alquiler (id uuid primary key default gen_random_uuid(), herramienta text, situacion text default 'en_espera',
    pago_situacion text default 'confirmado', cuenta_id uuid, devolucion_solicitada_en timestamptz, precio_final_usdt numeric,
    pagado_en timestamptz default now(), estado_registro text default 'activo', devuelto_en timestamptz, externo boolean,
    inicio timestamptz, fin_previsto timestamptz);
  create table sop_alquiler.cuenta (id uuid primary key default gen_random_uuid(), herramienta text, usuario text, clave_cif bytea,
    estado text, externa boolean, alquilada_hasta timestamptz, notas text, estado_registro text default 'activo');
  create table sop_alquiler.evento (id bigserial, cuenta_id uuid, alquiler_id uuid, tipo text, grupo text, detalle jsonb, quien uuid);
  create function sop_alquiler.cifrar(t text) returns bytea language sql as $$ select convert_to('cif:' || t, 'UTF8') $$;
  create function sop_alquiler.descifrar(b bytea) returns text language sql as $$ select substr(convert_from(b, 'UTF8'), 5) $$;`);
await db.exec(readFileSync(D + "20261118-proveedor-alquiler-base.sql", "utf8"));
await db.exec(readFileSync(D + "20261118-proveedor-m1-core.sql", "utf8"));
await db.exec(readFileSync(D + "20261118-proveedor-compra.sql", "utf8"));
await db.exec(readFileSync(D + "20261118-proveedor-alertas-extra.sql", "utf8"));
await db.exec(readFileSync(D + "20261118-proveedor-oculta-motivo.sql", "utf8"));
await db.exec(readFileSync(D + "20261118-proveedor-saldo-v5.sql", "utf8"));

// ---- piezas de venta: discriminador (Ari-Master) + columnas de catálogo + stub de reembolso + mi backend + lectores LV9/LV10 ----
await db.exec(readFileSync(D + "20261123-venta-pedido-discriminador.sql", "utf8"));
await db.exec(`alter table sop_proveedor.opcion add column if not exists venta_a_la_venta boolean not null default true;
  alter table sop_proveedor.opcion add column if not exists venta_ganancia_usd numeric;`);
await db.exec(`create schema sop_credito;
  create table sop_credito._reembolsos (servicio text, taller uuid, centavos int, referencia text, motivo text, en timestamptz default now());
  create table sop_credito._consumos (servicio text, taller uuid, centavos int, referencia text, en timestamptz default now());
  create table sop_credito._saldo (taller uuid primary key, centavos int);
  create function sop_credito.taller_de(p uuid) returns uuid language sql stable as $$ select p $$;   -- en el test el ref del taller = su uid
  create function sop_credito.reembolsar_a_saldo(p_servicio text, p_taller_uid uuid, p_centavos int, p_referencia text, p_codigo text, p_motivo text)
   returns jsonb language plpgsql as $$
   begin
     if exists (select 1 from sop_credito._reembolsos where servicio = p_servicio and referencia = p_referencia) then
       return jsonb_build_object('ok', true, 'repetido', true);
     end if;
     insert into sop_credito._reembolsos (servicio, taller, centavos, referencia, motivo) values (p_servicio, p_taller_uid, p_centavos, p_referencia, p_motivo);
     return jsonb_build_object('ok', true, 'repetido', false, 'centavos', p_centavos);
   end $$;
   create function sop_credito.consumir(p_taller uuid, p_centavos int, p_servicio text, p_referencia text, p_motivo text default null, p_actor uuid default null, p_pais text default null)
    returns jsonb language plpgsql as $$
    declare v int;
    begin
      if exists (select 1 from sop_credito._consumos where servicio = p_servicio and referencia = p_referencia) then
        return jsonb_build_object('ok', true, 'repetido', true);
      end if;
      select coalesce(centavos, 0) into v from sop_credito._saldo where taller = p_taller;
      if coalesce(v, 0) < p_centavos then return jsonb_build_object('ok', false, 'motivo', 'saldo_insuficiente', 'saldo_centavos', coalesce(v, 0)); end if;
      update sop_credito._saldo set centavos = centavos - p_centavos where taller = p_taller;
      insert into sop_credito._consumos (servicio, taller, centavos, referencia) values (p_servicio, p_taller, p_centavos, p_referencia);
      return jsonb_build_object('ok', true, 'repetido', false, 'movimiento', gen_random_uuid(), 'saldo_centavos', (select centavos from sop_credito._saldo where taller = p_taller));
    end $$;`);
await db.exec(`create schema if not exists sop_config; create table if not exists sop_config.ajuste (clave text primary key, valor text);
  insert into sop_config.ajuste (clave, valor) values ('venta_ganancia_general', '1') on conflict (clave) do nothing;
  create schema pago;
  create table pago.cobro_servicio (cobro_id uuid, servicio text, referencia_externa text);
  create table pago.cobro_estado (cobro_id uuid, estado text, en timestamptz default now());
  create schema sop_auditoria; create function sop_auditoria.registro(a text, b text, c text, d text, e jsonb) returns void language plpgsql as $$ begin end $$;`);
await db.exec(readFileSync(D + "20261123-venta-backend.sql", "utf8"));
await db.exec(readFileSync(D + "20261123-venta-pago.sql", "utf8"));
await db.exec(readFileSync(D + "20261123-venta-ganancias-perdidas.sql", "utf8"));
await db.exec(readFileSync(D + "20261123-venta-catalogo-cliente.sql", "utf8"));
await db.exec(`insert into sop_credito._saldo (taller, centavos) values ('${TALLER}', 10000);`);   // $100 de saldo para el taller de prueba
// para los lectores LV9/LV10 (gate de capacidad) y el nombre del taller en LV10
await db.exec(`create or replace function sop_acceso.tiene_capacidad(p text) returns boolean language sql stable as $$ select true $$;
  insert into sop_acceso.usuario (id, nombre) values ('${TALLER}', 'Taller de prueba');`);

await db.exec(`select set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
await db.query("select sop_proveedor.catalogo_sincronizar('pkgsmhub', $1::jsonb, true, null)", [JSON.stringify(vivo.opciones)]);
// 648 = servicio que conoce el mock (costo 0.59). Lo dejamos a la venta (default true) y con costo.
await db.exec(`update sop_proveedor.opcion set venta_a_la_venta = true, tipo = 'SERVER' where proveedor_clave = 'pkgsmhub' and numero_servicio = '648';
  update sop_proveedor.proveedor set respaldo_encendido = true, gasto_maximo_dia = 1000;`);

const TABLA = new Set(["pedidos_a_seguir", "pedidos_por_enviar", "alertas_por_enviar"]);
const rpc = async (fn, args = {}) => {
  const ks = Object.keys(args);
  const vals = ks.map((k) => { const v = args[k]; if (fn === "alertas_enviadas") return `{${v.join(",")}}`; return v !== null && typeof v === "object" ? JSON.stringify(v) : v; });
  const lista = ks.map((k, i) => `${k} => $${i + 1}`).join(", ");
  try {
    if (TABLA.has(fn)) return { data: (await db.query(`select * from sop_proveedor.${fn}(${lista})`, vals)).rows, error: null };
    return { data: (await db.query(`select sop_proveedor.${fn}(${lista}) as r`, vals)).rows[0].r, error: null };
  } catch (e) { return { data: null, error: { message: e.message } }; }
};
const api = apiGsm(URL_API, "u@x.com", "llave-de-prueba", 1500);
const avisos = { enviar: async () => true };
const ciclo = () => vuelta(rpc, api, avisos, "pkgsmhub");
const call = async (fn, args = {}) => (await rpc(fn, args)).data;   // desenvuelve {data,error} para las RPC de venta
const crear = (precio, datos = {}) => call("venta_pedido_crear", { p_taller: TALLER, p_numero: "648", p_datos: datos, p_precio_cobrado: precio });
const ped = (id) => uno("select estado, referencia, motivo, precio_cobrado, costo_esperado, saldo_antes, saldo_despues, entregado_en, venta_datos from sop_proveedor.pedido where id = $1", [id]);
const reembolsos = async (id) => (await uno("select count(*)::int n, coalesce(max(centavos),0) c from sop_credito._reembolsos where referencia = $1", [id]));
const saldoReg = (s) => rpc("saldo_registrar", { p_proveedor: "pkgsmhub", p_saldo: s, p_moneda: "usd", p_ok: true, p_cruda: null });
const limpiar = async () => { await db.exec("update sop_proveedor.pedido set referencia = referencia || '-' || left(id::text,8) where referencia is not null and referencia not like '%-%'; update sop_proveedor.conector set pausa_motivo = null, fallos_seguidos = 0, fallos_pedir = 0; update sop_proveedor.proveedor set respaldo_encendido = true"); await saldoReg(10); };

// ============================ VENTA ============================

// 1) Compra OK, variante CÓDIGO: pedir → número → en proceso → éxito → entregado directo, con CUSTOMFIELD.
await control({ reset: true, saldo: 10, guion_por_defecto: ["espera", { estado: "exito", codigo: "LICENCIA-ABCD-1234-XYZ" }] });
await saldoReg(10);
let r = await crear(2.0, { email: "cliente@taller.com" });
ok(r?.ok === true && r.pedido, "crear venta OK (precio 2.0, costo 0.59)", r);
let id = r.pedido;
await ciclo();                                   // enviar
let p = await ped(id);
ok(p.estado === "en_proceso" && p.referencia && p.saldo_antes !== null, "venta: enviada una vez, en proceso, con número", p);
const pet = (await estadoMock()).peticiones?.find((q) => q.action === "placeimeiorder");
ok(/<CUSTOMFIELD>/.test(pet?.parameters ?? ""), "venta: el pedido al proveedor lleva CUSTOMFIELD con los datos del cliente", pet?.parameters);
await ciclo();                                   // seguir: ve "espera"
await ciclo();                                   // seguir: ve "exito" → entrega directa
p = await ped(id);
ok(p.estado === "entregado" && p.entregado_en && p.venta_datos?._resultado_tipo === "codigo" && Number(p.saldo_despues) < Number(p.saldo_antes),
   "venta OK código: entregado DIRECTO (no 'listo'), evidencia de pago al proveedor", { estado: p.estado, tipo: p.venta_datos?._resultado_tipo, saldo: [p.saldo_antes, p.saldo_despues] });
let m = await estadoMock();
ok((m.llamadas?.placeimeiorder ?? 0) === 1, "venta OK: una sola orden al proveedor", { ordenes: m.llamadas?.placeimeiorder });
// vista enmascarada del taller
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
const mis = await call("venta_mis_pedidos", {});
await db.exec(`select set_config('test.uid', '', false)`);
const fila = mis?.pedidos?.[0];
ok(fila && fila.estado === "listo" && fila.resultado === "LICENCIA-ABCD-1234-XYZ" && !("costo" in fila) && !("saldo_antes" in fila),
   "venta: «Mis pedidos» enmascarado muestra resultado y oculta costo/saldo", fila);

// 2) Variante USUARIO+CLAVE y 3) ACREDITADO
await limpiar(); await control({ reset: true, saldo: 10, guion_por_defecto: ["exito"] });
await saldoReg(10);
r = await crear(2.0); id = r.pedido;
await control({ guion_siguiente: [{ estado: "exito", codigo: "User: juan | Pass: s3cr3to" }] });
await ciclo(); await ciclo();
p = await ped(id);
ok(p.estado === "entregado" && p.venta_datos?._resultado_tipo === "usuario_clave", "venta OK usuario+clave: tipo usuario_clave", p.venta_datos);

await limpiar(); await control({ reset: true, saldo: 10, guion_por_defecto: [{ estado: "exito", codigo: "Success" }] });
await saldoReg(10);
r = await crear(2.0); id = r.pedido;
await ciclo(); await ciclo();
p = await ped(id);
ok(p.estado === "entregado" && p.venta_datos?._resultado_tipo === "acreditado", "venta OK acreditado: tipo acreditado", p.venta_datos);

// 4) Rechazo limpio al enviar (sin cobro): rechazado + devolución NEUTRAL al taller, saldo del proveedor intacto.
await limpiar(); await control({ reset: true, saldo: 10, siguiente: { resultado: "rechazo", mensaje: "Service not found or inactive." } });
await saldoReg(10);
r = await crear(2.0); id = r.pedido;
await ciclo();
p = await ped(id); let rb = await reembolsos(id); m = await estadoMock();
ok(p.estado === "rechazado" && rb.n === 1 && rb.c === 200 && Math.abs(m.saldo - 10) < 0.001,
   "venta rechazo limpio: rechazado + devolución 200¢ al taller + saldo proveedor intacto (NEUTRO)", { estado: p.estado, rb, saldo: m.saldo });

// 5) Rechazo en el seguimiento (STATUS 3): rechazado + devolución neutral, sin pedir otra opción.
await limpiar(); await control({ reset: true, saldo: 10, guion_por_defecto: ["espera", "rechazo"] });
await saldoReg(10);
r = await crear(2.0); id = r.pedido;
await ciclo(); await ciclo(); await ciclo();
p = await ped(id); rb = await reembolsos(id);
ok(p.estado === "rechazado" && rb.n === 1, "venta rechazo en seguimiento (STATUS 3): rechazado + devolución, sin siguiente opción", { estado: p.estado, rb });

// 6) en_duda (corta a mitad, cobró): en duda, SIN devolver aún, SIN reintentar.
await limpiar(); await control({ reset: true, saldo: 10, siguiente: { resultado: "corta", cobra: true } });
await saldoReg(10);
r = await crear(2.0); id = r.pedido;
await ciclo(); await ciclo(); await ciclo();
p = await ped(id); rb = await reembolsos(id); m = await estadoMock();
ok(p.estado === "en_duda" && rb.n === 0 && (m.llamadas?.placeimeiorder ?? 0) === 1,
   "venta en_duda: una sola orden, en duda, SIN devolver (lo resuelve Soporte), sin reintento", { estado: p.estado, rb });

// 7) venta_devolver (Soporte): un entregado pasa a devuelto + devolución (PÉRDIDA = costo).
await limpiar(); await control({ reset: true, saldo: 10, guion_por_defecto: [{ estado: "exito", codigo: "LIC-7" }] });
await saldoReg(10);
r = await crear(2.0); id = r.pedido;
await ciclo(); await ciclo();
let dv = await call("venta_devolver", { p_pedido: id, p_motivo: "cliente_reclamo" });
p = await ped(id); rb = await reembolsos(id);
ok(dv?.ok === true && p.estado === "devuelto" && rb.n === 1, "venta_devolver: entregado → devuelto + devolución al taller", { dv, estado: p.estado, rb });
dv = await call("venta_devolver", { p_pedido: id, p_motivo: "otra vez" });
rb = await reembolsos(id);
ok(dv?.repetido === true && rb.n === 1, "venta_devolver idempotente: no devuelve dos veces", { dv, rb });

// 8) costo > precio → no se crea.
r = await crear(0.10);
ok(r?.ok === false && r.motivo === "daria_perdida", "venta: costo>precio no se crea (daría pérdida)", r);

// 9) fuera de venta / ocultación: con venta_a_la_venta=false no se crea; un por_enviar con la opción fuera queda omitido + alerta.
await db.exec("update sop_proveedor.opcion set venta_a_la_venta = false where proveedor_clave = 'pkgsmhub' and numero_servicio = '648'");
r = await crear(2.0);
ok(r?.ok === false && r.motivo === "fuera_de_venta", "venta: opción fuera de venta no se crea", r);
await db.exec("update sop_proveedor.opcion set venta_a_la_venta = true where proveedor_clave = 'pkgsmhub' and numero_servicio = '648'");
await limpiar(); await control({ reset: true, saldo: 10 }); await saldoReg(10);
r = await crear(2.0); id = r.pedido;
await db.exec("update sop_proveedor.opcion set venta_a_la_venta = false where proveedor_clave = 'pkgsmhub' and numero_servicio = '648'");
await ciclo();
p = await ped(id);
ok(p.estado === "omitido" && p.motivo === "fuera_de_venta"
   && (await uno("select count(*)::int n from sop_proveedor.alerta where tipo = 'sin_opcion' and causa = $1 and resuelta_en is null", [id])).n === 1,
   "venta: opción que salió de venta con pedido pago → omitido + alerta a Soporte", p);
await db.exec("update sop_proveedor.opcion set venta_a_la_venta = true where proveedor_clave = 'pkgsmhub' and numero_servicio = '648'");

// 10) Contrato LV9/LV10 (lectores de Ari-Master) end-to-end.
const g = await call("venta_ganancias", {});
const l = await call("venta_perdidas", {});
ok(g?.vendidos >= 3 && Math.abs(g.ganancia - (g.entro - g.costo)) < 0.001 && g.pendientes.en_duda >= 1,
   "LV9: cuenta los entregados con evidencia, ganancia = entró − costo, en_duda pendiente", { vendidos: g?.vendidos, ganancia: g?.ganancia, en_duda: g?.pendientes?.en_duda });
ok(l?.cuantas >= 1 && Math.abs(l.total - 0.59) < 0.001, "LV10: la devolución cuenta como PÉRDIDA = costo (0.59)", { total: l?.total, cuantas: l?.cuantas });

// ============ PAGO DE VENTA (empalme con la caja) ============
await limpiar(); await control({ reset: true, saldo: 10, guion_por_defecto: ["espera", { estado: "exito", codigo: "LIC-PAGO" }] }); await saldoReg(10);
await db.exec(`update sop_credito._saldo set centavos = 10000 where taller = '${TALLER}'`);
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
let c = await call("venta_comprar", { p_numero_servicio: "648", p_datos: { email: "c@t.com" } });
ok(c?.ok === true && c.pedido && Number(c.precio) > 0, "venta_comprar: crea pedido pendiente con precio (costo+ganancia)", c);
const pid = c.pedido;
ok((await ped(pid)).estado === "preparando", "venta_comprar: el pedido queda 'preparando' (pendiente de pago)", (await ped(pid)).estado);
await db.exec(`select set_config('test.uid', '', false)`);
const antesOrd = (await estadoMock()).llamadas?.placeimeiorder ?? 0;
await ciclo();
ok((await ped(pid)).estado === "preparando" && ((await estadoMock()).llamadas?.placeimeiorder ?? 0) === antesOrd,
   "pendiente de pago: el cron NO manda el pedido al proveedor", { estado: (await ped(pid)).estado });
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
let pg = await call("venta_pagar_saldo", { p_pedido: pid, p_pais: "pe" });
await db.exec(`select set_config('test.uid', '', false)`);
ok(pg?.ok === true && (await ped(pid)).estado === "por_enviar", "venta_pagar_saldo: paga con saldo y suelta a 'por_enviar'", { pg, estado: (await ped(pid)).estado });
await ciclo(); await ciclo(); await ciclo();
ok((await ped(pid)).estado === "entregado", "pagado con saldo: el cron compra y entrega", (await ped(pid)).estado);
ok((await uno("select centavos from sop_credito._saldo where taller = $1", [TALLER])).centavos < 10000, "pagado con saldo: se descontó del saldo del taller");

// saldo insuficiente → el pedido sigue pendiente, no se manda
await db.exec(`update sop_credito._saldo set centavos = 10 where taller = '${TALLER}'`);
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
c = await call("venta_comprar", { p_numero_servicio: "648", p_datos: {} });
pg = await call("venta_pagar_saldo", { p_pedido: c.pedido, p_pais: "pe" });
await db.exec(`select set_config('test.uid', '', false)`);
ok(pg?.ok === false && pg.motivo === "saldo_insuficiente" && (await ped(c.pedido)).estado === "preparando",
   "venta_pagar_saldo sin saldo: saldo_insuficiente y el pedido sigue pendiente", pg);
await db.exec(`update sop_credito._saldo set centavos = 10000 where taller = '${TALLER}'`);

// pago EXTERNO (Binance/Yape): trigger AFTER INSERT en pago.cobro_estado
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
c = await call("venta_comprar", { p_numero_servicio: "648", p_datos: {} });
await db.exec(`select set_config('test.uid', '', false)`);
const cob = "22222222-2222-2222-2222-222222222222";
await db.exec(`insert into pago.cobro_servicio (cobro_id, servicio, referencia_externa) values ('${cob}', 'venta', '${c.pedido}')`);
await db.exec(`insert into pago.cobro_estado (cobro_id, estado) values ('${cob}', 'confirmado')`);
ok((await ped(c.pedido)).estado === "por_enviar", "pago externo CONFIRMADO: el trigger suelta el pedido a 'por_enviar'", (await ped(c.pedido)).estado);

// cobro externo que CADUCA sin pagar → el trigger anula el pedido pendiente
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
c = await call("venta_comprar", { p_numero_servicio: "648", p_datos: {} });
await db.exec(`select set_config('test.uid', '', false)`);
const cob2 = "33333333-3333-3333-3333-333333333333";
await db.exec(`insert into pago.cobro_servicio (cobro_id, servicio, referencia_externa) values ('${cob2}', 'venta', '${c.pedido}')`);
await db.exec(`insert into pago.cobro_estado (cobro_id, estado) values ('${cob2}', 'caducado')`);
ok((await ped(c.pedido)).estado === "anulado", "pago externo CADUCADO sin pagar: el trigger anula el pedido pendiente", (await ped(c.pedido)).estado);

// catálogo del cliente (enmascarado): precio sí, costo/ganancia NO; solo lo disponible, oculta lo que no está a la venta
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
const cat = await call("venta_catalogo_cliente", { p_buscar: "648" });
await db.exec(`select set_config('test.uid', '', false)`);
const it = (cat?.items ?? []).find((x) => x.numero_servicio === "648");
ok(it && Number(it.precio) > 0 && !("costo" in it) && !("ganancia" in it) && !("venta_ganancia_usd" in it),
   "venta_catalogo_cliente: muestra precio, OCULTA costo/ganancia", it);
await db.exec("update sop_proveedor.opcion set venta_a_la_venta = false where proveedor_clave = 'pkgsmhub' and numero_servicio = '648'");
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
const cat2 = await call("venta_catalogo_cliente", { p_buscar: "648" });
await db.exec(`select set_config('test.uid', '', false)`);
ok(!(cat2?.items ?? []).some((x) => x.numero_servicio === "648"), "venta_catalogo_cliente: oculta lo que no está a la venta");
await db.exec("update sop_proveedor.opcion set venta_a_la_venta = true where proveedor_clave = 'pkgsmhub' and numero_servicio = '648'");

// captura FIEL del CODE: el proveedor devuelve CODE como OBJETO {string:"..."} (caso Octoplus #4867) → se entrega el contenido, no "[object Object]"
await limpiar(); await control({ reset: true, saldo: 10, guion_por_defecto: ["espera", { estado: "exito", codigo: { string: "OCTO-BLOB-Om875gg3o5" } }] }); await saldoReg(10);
await db.exec(`update sop_credito._saldo set centavos = 10000 where taller = '${TALLER}'`);
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
const cb = await call("venta_comprar", { p_numero_servicio: "648", p_datos: {} });
await call("venta_pagar_saldo", { p_pedido: cb.pedido, p_pais: "pe" });
await db.exec(`select set_config('test.uid', '', false)`);
await ciclo(); await ciclo(); await ciclo();
const pcb = await ped(cb.pedido);
await db.exec(`select set_config('test.uid', '${TALLER}', false)`);
const misb = await call("venta_mis_pedidos", {});
await db.exec(`select set_config('test.uid', '', false)`);
const filab = (misb?.pedidos ?? []).find((x) => x.pedido === cb.pedido);
ok(pcb.estado === "entregado" && filab?.resultado === "OCTO-BLOB-Om875gg3o5",
   "captura FIEL: CODE objeto {string:...} se entrega como contenido (no '[object Object]')", { estado: pcb.estado, resultado: filab?.resultado });

// 11) REGRESIÓN Alquiler: con las 3 funciones modificadas, el camino 'auto' del Alquiler sigue entregando igual.
await limpiar(); await control({ reset: true, saldo: 10, guion_por_defecto: ["espera", "exito"] }); await saldoReg(10);
await db.exec(`insert into sop_alquiler.herramienta (clave, nombre, horas) values ('unlocktool', 'Unlock Tool', 6) on conflict do nothing;
  insert into sop_proveedor.enlace (herramienta, proveedor_clave, numero_servicio, horas) values ('unlocktool','pkgsmhub','556',6) on conflict do nothing;
  insert into sop_proveedor.producto_config (herramienta, modo) values ('unlocktool','respaldo') on conflict do nothing;`);
const a = (await uno("insert into sop_alquiler.alquiler (herramienta, precio_final_usdt) values ('unlocktool', 1.39) returning id")).id;
for (let i = 0; i < 3; i++) await ciclo();
const pa = await uno("select estado, origen from sop_proveedor.pedido where alquiler_id = $1", [a]);
ok(pa?.estado === "entregado" && pa.origen === "auto", "REGRESIÓN: el Alquiler (origen auto) sigue entregando con las funciones modificadas", pa);

await mock.cerrar?.();
console.log(fallas === 0 ? "\nTODO OK (venta)" : `\n${fallas} FALLAS`);
process.exit(fallas ? 1 : 0);
