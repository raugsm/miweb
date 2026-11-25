// probar_creditos_e2e.mjs — Ari-Web, 24-nov-2026. Prueba de punta a punta del backend de CRÉDITOS,
// SIN red real ni prod: ciclo.ts + api_gsm.ts (código de la edge) → proveedor SIMULADO (mock.mjs).
// Base PGlite: misma cadena que probar_venta_e2e + columna opcion.categoria + mis 3 piezas de Créditos:
//   20261124-creditos-catalogo-cliente.sql, 20261124-creditos-pago.sql, 20261124-venta-catalogo-solo-licencias.sql.
// Verifica: catálogo ×1.10, compra con qnt (total = unit×cantidad, tope 999), pago saldo (servicio='creditos'),
//   pago externo por el hook ('creditos'), entrega con <QNT>=cantidad al proveedor, y que Venta ya NO cuela créditos.
// Correr desde miweb/test/proveedor:  node probar_creditos_e2e.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { iniciarMock } from "./mock/mock.mjs";
import { vuelta } from "../../supabase/functions/proveedor_pedidos/_shared/ciclo.ts";
import { apiGsm } from "../../supabase/functions/proveedor_pedidos/_shared/api_gsm.ts";

const D = (process.env.PROPUESTAS_DIR ?? "C:/private/AriTool_Recursos/db-diagramas/propuestas").replace(/\/?$/, "/");
const vivo = JSON.parse(readFileSync(new URL("./datos/vivo-ultima.json", import.meta.url), "utf8"));
const PUERTO = 18099;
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

await db.exec(readFileSync(D + "20261123-venta-pedido-discriminador.sql", "utf8"));
await db.exec(`alter table sop_proveedor.opcion add column if not exists venta_a_la_venta boolean not null default true;
  alter table sop_proveedor.opcion add column if not exists venta_ganancia_usd numeric;
  alter table sop_proveedor.opcion add column if not exists categoria text;`);              // categoria = columna de Ari-Master
await db.exec(`create schema sop_credito;
  create table sop_credito._consumos (servicio text, taller uuid, centavos int, referencia text, en timestamptz default now());
  create table sop_credito._saldo (taller uuid primary key, centavos int);
  create function sop_credito.taller_de(p uuid) returns uuid language sql stable as $$ select p $$;
  create function sop_credito.reembolsar_a_saldo(p_servicio text, p_taller_uid uuid, p_centavos int, p_referencia text, p_codigo text, p_motivo text)
   returns jsonb language plpgsql as $$ begin return jsonb_build_object('ok', true); end $$;
  create function sop_credito.consumir(p_taller uuid, p_centavos int, p_servicio text, p_referencia text, p_motivo text default null, p_actor uuid default null, p_pais text default null)
   returns jsonb language plpgsql as $$
   declare v int;
   begin
     if exists (select 1 from sop_credito._consumos where servicio = p_servicio and referencia = p_referencia) then return jsonb_build_object('ok', true, 'repetido', true); end if;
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
await db.exec(readFileSync(D + "20261123-venta-catalogo-cliente.sql", "utf8"));
// contador DIARIO compartido (stub de sop_comun.folio_dia = el de Ari-Master) + código AT- en el pedido (Opción B)
await db.exec(`create table sop_comun.contador_dia (dia date primary key, ultimo int);
  create function sop_comun.folio_dia(out o_dia date, out o_num int) returns record language plpgsql as $$
  begin o_dia := current_date;
    insert into sop_comun.contador_dia(dia, ultimo) values (o_dia, 1)
      on conflict (dia) do update set ultimo = sop_comun.contador_dia.ultimo + 1 returning ultimo into o_num;
  end $$;`);
await db.exec(readFileSync(D + "20261124-pedido-codigo-at.sql", "utf8"));   // columna codigo + _codigo_at + venta_comprar/venta_mis_pedidos v2
// --- piezas de Créditos (en seco) ---
await db.exec(readFileSync(D + "20261124-creditos-catalogo-cliente.sql", "utf8"));
await db.exec(readFileSync(D + "20261124-creditos-pago.sql", "utf8"));
await db.exec(readFileSync(D + "20261124-venta-catalogo-solo-licencias.sql", "utf8"));   // venta ya NO cuela créditos

await db.exec(`insert into sop_credito._saldo (taller, centavos) values ('${TALLER}', 10000);`);   // $100

await db.exec(`select set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
await db.query("select sop_proveedor.catalogo_sincronizar('pkgsmhub', $1::jsonb, true, null)", [JSON.stringify(vivo.opciones)]);
// 648 (costo 0.59, lo conoce el mock) = CRÉDITO. Otra opción cualquiera = LICENCIA (para cruzar los dos catálogos).
await db.exec(`update sop_proveedor.opcion set venta_a_la_venta = true, tipo = 'SERVER', categoria = 'credito', min_qnt = 1, max_qnt = 10
    where proveedor_clave = 'pkgsmhub' and numero_servicio = '648';
  update sop_proveedor.opcion set categoria = 'licencia' where proveedor_clave = 'pkgsmhub' and tipo = 'SERVER'
    and numero_servicio = (select min(numero_servicio) from sop_proveedor.opcion where proveedor_clave = 'pkgsmhub' and tipo = 'SERVER' and numero_servicio <> '648' and costo > 0);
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
const call = async (fn, args = {}) => (await rpc(fn, args)).data;
const comoTaller = async (fn, args = {}) => { await db.exec(`select set_config('test.uid', '${TALLER}', false)`); const r = await call(fn, args); await db.exec(`select set_config('test.uid', '', false)`); return r; };
const ped = (id) => uno("select estado, referencia, precio_cobrado, costo_esperado, venta_datos from sop_proveedor.pedido where id = $1", [id]);
const saldoReg = (s) => rpc("saldo_registrar", { p_proveedor: "pkgsmhub", p_saldo: s, p_moneda: "usd", p_ok: true, p_cruda: null });
const saldoC = async () => Number((await uno(`select centavos from sop_credito._saldo where taller = '${TALLER}'`)).centavos);

// ============================ CRÉDITOS ============================

// 1) Catálogo de créditos: 648 con precio_unitario = round(0.59*1.10,2)=0.65, oculta costo/ganancia.
const catC = await comoTaller("creditos_catalogo_cliente", {});
const it648 = (catC?.items ?? []).find((x) => x.numero_servicio === "648");
ok(it648 && Number(it648.precio_unitario) === 0.65 && !("costo" in it648) && !("ganancia" in it648),
   "créditos catálogo: 648 a precio_unitario 0.65 (×1.10), sin costo/ganancia", it648);
ok(it648 && it648.min === 1 && it648.max === 10, "créditos catálogo: expone min/max (1..10) del proveedor", { min: it648?.min, max: it648?.max });

// 2) Venta (Licencias) ya NO cuela el crédito 648.
const catV = await comoTaller("venta_catalogo_cliente", {});
ok(!(catV?.items ?? []).some((x) => x.numero_servicio === "648"), "venta: el crédito 648 NO aparece en Licencias", { mostrando: catV?.mostrando });

// 3) Compra con cantidad: qnt=3 → unit 0.65, total 1.95, costo_esperado 1.77 (0.59×3).
await control({ reset: true, saldo: 10, guion_por_defecto: ["espera", { estado: "exito", codigo: "CRED-ADD-OK" }] });
await saldoReg(10);
const saldo0 = await saldoC();
let r = await comoTaller("creditos_comprar", { p_numero_servicio: "648", p_datos: { qnt: "3", email: "c@taller.com" } });
ok(r?.ok === true && Number(r.precio) === 1.95 && Number(r.unitario) === 0.65 && r.cantidad === 3, "créditos compra: qnt 3 → total 1.95 = 0.65×3", r);
ok(/^AT-\d{6}-\d+$/.test(r.codigo ?? ""), "créditos: AT- minteado en la compra (código humano)", r.codigo);
const id = r.pedido;
let p = await ped(id);
ok(p.estado === "preparando" && Number(p.costo_esperado) === 1.77 && p.venta_datos?.qnt === 3 && p.venta_datos?._es_credito === true,
   "créditos: pedido 'preparando', costo_esperado 1.77, qnt y _es_credito guardados", { estado: p.estado, costo_esp: p.costo_esperado, qnt: p.venta_datos?.qnt });

// 4) Pago con saldo (servicio='creditos') suelta el pedido y descuenta 195 centavos.
r = await comoTaller("creditos_pagar_saldo", { p_pedido: id });
ok(r?.ok === true, "créditos pago saldo: ok", r);
p = await ped(id);
const consumo = await uno(`select servicio, centavos from sop_credito._consumos where referencia = $1`, [id]);
ok(p.estado === "por_enviar" && consumo?.servicio === "creditos" && Number(consumo?.centavos) === 195 && (saldo0 - await saldoC()) === 195,
   "créditos: pagado con saldo, servicio='creditos', -195 centavos", { estado: p.estado, consumo });

// 5) Entrega: el cron compra y manda <QNT>3</QNT> al proveedor; queda entregado.
await ciclo();                                   // enviar (QNT=3)
const pet = (await estadoMock()).peticiones?.find((q) => q.action === "placeimeiorder");
ok(/<QNT>3<\/QNT>/.test(pet?.parameters ?? ""), "créditos: el pedido al proveedor lleva <QNT>3</QNT> (cantidad real)", pet?.parameters);
await ciclo(); await ciclo();                    // seguir → éxito → entrega
p = await ped(id);
ok(p.estado === "entregado", "créditos: entregado tras el ciclo", { estado: p.estado });
// Mis pedidos (enmascarado) muestra el AT- y oculta internos (_es_credito/_unit)
const mis = await comoTaller("venta_mis_pedidos", {});
const fila = (mis?.pedidos ?? []).find((x) => x.pedido === id);
ok(fila && /^AT-\d{6}-\d+$/.test(fila.codigo ?? "") && !("_es_credito" in (fila.datos ?? {})) && !("_unit" in (fila.datos ?? {})),
   "créditos: «Mis pedidos» muestra el código AT- y oculta claves internas", { codigo: fila?.codigo, datos: fila?.datos });

// 6) Pago EXTERNO por el hook (servicio='creditos'): otro pedido, confirmar cobro externo → se suelta.
// (El mock no modela el precio por QNT, así que el ciclo anterior disparó la guarda 'cobro_distinto' y apagó 648.
//  Es artefacto del harness: en prod costo_esperado=costo×cantidad cuadra. Reactivo 648 para probar solo el hook.)
await db.exec(`update sop_proveedor.opcion set activa = true where proveedor_clave='pkgsmhub' and numero_servicio='648'`);
await control({ reset: true, saldo: 10, guion_por_defecto: ["exito"] });
await saldoReg(10);
r = await comoTaller("creditos_comprar", { p_numero_servicio: "648", p_datos: { qnt: "1" } });
ok(r?.ok === true && r.pedido, "créditos compra 2 (externo): ok", r);
const id2 = r.pedido;
const cobro = (await uno("select gen_random_uuid() u")).u;
await db.exec(`insert into pago.cobro_servicio (cobro_id, servicio, referencia_externa) values ('${cobro}', 'creditos', '${id2}')`);
await db.exec(`insert into pago.cobro_estado (cobro_id, estado) values ('${cobro}', 'confirmado')`);   // dispara venta_acreditacion
p = await ped(id2);
ok(p.estado === "por_enviar", "créditos pago externo: el hook ('creditos') soltó el pedido a 'por_enviar'", { estado: p.estado });

// 7) Guardas: item que NO es crédito → no_es_credito; qnt default 1; tope 999.
await db.exec(`update sop_proveedor.opcion set categoria = 'licencia' where proveedor_clave='pkgsmhub' and numero_servicio='648'`);
r = await comoTaller("creditos_comprar", { p_numero_servicio: "648", p_datos: { qnt: "2" } });
ok(r?.ok === false && r.motivo === "no_es_credito", "créditos guarda: comprar un no-crédito rechaza (no_es_credito)", r);
await db.exec(`update sop_proveedor.opcion set categoria = 'credito', min_qnt = 1, max_qnt = 10 where proveedor_clave='pkgsmhub' and numero_servicio='648'`);
r = await comoTaller("creditos_comprar", { p_numero_servicio: "648", p_datos: { email: "x@y.com" } });   // sin qnt → mínimo (1)
ok(r?.ok === true && r.cantidad === 1 && Number(r.precio) === 0.65, "créditos guarda: sin qnt → cantidad mínima (1)", r);
r = await comoTaller("creditos_comprar", { p_numero_servicio: "648", p_datos: { qnt: "5000" } });          // sobre el máx del ítem (10)
ok(r?.ok === true && r.cantidad === 10, "créditos guarda: qnt 5000 → tope POR ÍTEM (max_qnt 10)", { cantidad: r?.cantidad });
await db.exec(`update sop_proveedor.opcion set max_qnt = null where proveedor_clave='pkgsmhub' and numero_servicio='648'`);
r = await comoTaller("creditos_comprar", { p_numero_servicio: "648", p_datos: { qnt: "5000" } });          // sin máx de proveedor → tope global 999
ok(r?.ok === true && r.cantidad === 999, "créditos guarda: sin max_qnt → tope global 999", { cantidad: r?.cantidad });
await db.exec(`update sop_proveedor.opcion set min_qnt = 3, max_qnt = 10 where proveedor_clave='pkgsmhub' and numero_servicio='648'`);
r = await comoTaller("creditos_comprar", { p_numero_servicio: "648", p_datos: { email: "x@y.com" } });   // sin qnt → mínimo del ítem (3)
ok(r?.ok === true && r.cantidad === 3, "créditos guarda: sin qnt con min_qnt=3 → cantidad 3", { cantidad: r?.cantidad });
await db.exec(`update sop_proveedor.opcion set min_qnt = 1, max_qnt = 10 where proveedor_clave='pkgsmhub' and numero_servicio='648'`);   // restaura para el test de venta_comprar

// 8) venta_comprar v2 (Licencias) también mintea el AT- (misma pieza _codigo_at).
const licNum = (await uno("select numero_servicio n from sop_proveedor.opcion where proveedor_clave='pkgsmhub' and tipo='SERVER' and categoria='licencia' and costo > 0 limit 1"))?.n;
const rv = await comoTaller("venta_comprar", { p_numero_servicio: licNum, p_datos: { email: "l@x.com" } });
ok(rv?.ok === true && /^AT-\d{6}-\d+$/.test(rv.codigo ?? ""), "venta_comprar v2 (Licencias) también mintea AT-", { num: licNum, codigo: rv?.codigo });

console.log(fallas === 0 ? "\n[OK] TODO VERDE (creditos)" : `\n[X] ${fallas} FALLA(S)`);
await mock.cerrar?.();
process.exit(fallas === 0 ? 0 : 1);
