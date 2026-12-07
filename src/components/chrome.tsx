/**
 * Chrome compartido de las páginas AriTool: paleta, contenedor, header (compu y celular),
 * franja de soporte, menú del celular (W3) y pie. Lo usan todas las pantallas salvo que necesiten
 * algo propio. Fuente Inter, dark-only, datos en vivo por props (usePrecios se llama en la página).
 */
import { ChevronDown, ChevronRight, LogIn, Menu, Search, UserRound, X } from "lucide-react"
import { lazy, Suspense, useEffect, useState } from "react"
import { Link, useLocation } from "react-router-dom"

import { Flag } from "@/components/Flag"
import { iniciales } from "@/services/historial"
import { usePais } from "@/utils/pais"
import { nombreMoneda, paisesDisponibles, simboloMoneda, type Precios } from "@/services/precios"
import { useRelease } from "@/services/release"
import { useSesion } from "@/services/sesion"

export const WA = "https://wa.me/51940558951"

// Direcciones de la web. Todo enlace interno sale de acá.
export const RUTAS = {
  inicio: "/",
  app: "/app",
  novedades: "/novedades",
  // "/descargar" es del servidor (entrega el programa); la página es "/descargas".
  descargar: "/descargas",
  cuenta: "/cuenta",
  miCuenta: "/mi-cuenta",
  historial: "/mi-cuenta/historial",
  alquiler: "/#alquiler",
  servicios: "/servicios",
  recargar: "/mi-cuenta/recargar",
  // Licencia (W15) ya tiene su página. /panel viejo ya no se usa: la cuenta sin perfil se avisa en Mi cuenta.
  licencia: "/mi-cuenta/licencia",
}

export const C = {
  page: "#060a12",
  card: "#0a101c",
  cardAlt: "#0c1322",
  iconBg: "#111a2b",
  border: "#141c2a",
  borderAlt: "#243049",
  borderSoft: "#1b2433",
  title: "#f3f4f6",
  text: "#e5e7eb",
  green: "#34d399",
  blue: "#3b82f6",
  link: "#93c5fd",
  muted: "#8b95a7",
  muted2: "#aab3c2",
  faint: "#5b6475",
  waBg: "#0b1a14",
  waBorder: "#1f5b3a",
  waGreen: "#25D366",
  waText: "#4ade80",
  pcBorder: "#1e3a5f",
}

// El buscador del celular (W6) se baja recién cuando alguien toca la lupa.
const BuscadorCelular = lazy(() => import("@/components/buscador").then((m) => ({ default: m.BuscadorCelular })))

// Borde azul de "Ingresar": 1.5 px en el Figma. Como borde, las pantallas comunes lo dibujan de
// 1 px; como anillo interior sale con su grosor (el relleno suma ese 1.5 que el borde ya no ocupa).
const ANILLO = `inset 0 0 0 1.5px ${C.blue}`

export function Cont({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1440px] px-5 md:px-10 xl:px-20 ${className}`}>{children}</div>
}

export function IconoWA({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} style={style} aria-hidden="true">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.71.306 1.263.489 1.694.625.712.227 1.36.195 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
    </svg>
  )
}

/** La moneda AriTool: el ícono del saldo (Peter, 20-nov). Se usa del mismo tamaño que el ícono que reemplaza (className,
 *  por ejemplo «size-[17px]»). WebP de 72 × 72 sacado de logos_app/aritool-moneda/moneda_frontal.png. */
export function MonedaAri({ className = "" }: { className?: string; style?: React.CSSProperties }) {
  return <img src="/brand/moneda-aritool.webp" alt="" draggable={false} className={`shrink-0 select-none ${className}`} />
}

export function LogoAriCaja({ lado, radio }: { lado: number; radio: number }) {
  return (
    <span className="relative block shrink-0 overflow-hidden" style={{ width: lado, height: lado, borderRadius: radio, background: C.iconBg, border: `1px solid ${C.borderAlt}` }}>
      <img src="/aritool-logo-192.webp" alt="" className="absolute left-1/2 top-1/2 max-w-none -translate-x-1/2 -translate-y-1/2 object-contain" style={{ width: lado, height: lado }} />
    </span>
  )
}

// Logos de herramientas: WebP de 144 × 144 (5 a 10 KB cada uno). Salen de los SVG de fuentes/tools y, desde el
// 20-nov, de C:\private\AriTool_Recursos\logos_app\herramientas (pesan hasta 2.7 MB y por eso no se publican ni se
// copian al repo); se regeneran con fuentes/tools/logos_webp.py, con cada SVG renombrado a la clave de la herramienta.
// mdm_tool_beta usa el mismo logo que mdm_fix_tool (Peter, 20-nov). Una herramienta nueva sin logo va con sus iniciales.
const ICONOS_OK = new Set([
  "android_multi_tool", "dft_pro", "tsm_tool_pro", "unlock_tool", "ts_tool", "tr_tools_pro",
  "androidwin_tool", "anonyshu", "apizu_mdm_pro", "arab_frp_tool", "cerberus_pro", "cf_tools", "cp_tools", "galaxy_multi_tool",
  "griffin_unlocker", "hydra_tool", "kg_killer_tool", "kg_pro_tool", "mdm_fix_tool", "mdm_tool_beta", "moto_king_pro", "nice_unlocker",
  "octoplus_full_digital", "oumse_gsm_pro", "phoenix_key", "samsungtool_us", "scorpion_tool", "smarttool_pro", "tfm_tool_pro",
  "tojo360_tool", "uat_pro_tool",
])

/** Iniciales cuando falta el logo, con la misma regla que la app (TextosAlquiler.Iniciales): si la primera palabra es
 *  una sigla, sus 2 primeras letras; si no, la inicial de las 2 primeras palabras. «MDM Tool Beta» → «MD», «Unlock Tool» → «UT». */
export function inicialesTool(nombre: string) {
  const partes = nombre.split(" ").filter(Boolean)
  if (partes.length === 0) return ""
  const p0 = partes[0]
  const sigla = p0.length >= 2 && p0 === p0.toUpperCase()
  return (sigla ? p0.slice(0, 2) : partes.length >= 2 ? p0[0] + partes[1][0] : p0.slice(0, 2)).toUpperCase()
}

export function LogoTool({ clave, nombre = "", size = 52, apagado = false }: { clave: string; nombre?: string; size?: number; apagado?: boolean }) {
  if (ICONOS_OK.has(clave)) {
    return <img src={`/tools/${clave}.webp`} alt="" className={`shrink-0 rounded-full object-cover ${apagado ? "opacity-45" : ""}`} style={{ width: size, height: size }} />
  }
  // Sin logo: círculo con las iniciales, como la app (Ari-Bro, 20-nov: un círculo vacío parece roto).
  return (
    <div aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-full"
      style={{ width: size, height: size, background: C.iconBg, border: `1px solid ${C.borderAlt}`, color: C.muted2, fontWeight: 600, fontSize: size <= 30 ? 12 : 14, opacity: apagado ? 0.6 : 1 }}>
      {inicialesTool(nombre)}
    </div>
  )
}

/**
 * Lleva la vista a la sección del ancla (#alquiler, #servicios) o, si viene, a su tarjeta
 * (#alquiler/unlock_tool; si la tarjeta no está, queda en la sección). Cada cosa existe dos veces,
 * una por tamaño de pantalla, así que se busca la que está a la vista (data-ancla) y no por id.
 * Se repite un rato porque la página sigue creciendo mientras llegan los precios, y se corta apenas
 * la persona mueve la pantalla (mismo criterio que layout/ScrollManager).
 */
const REINTENTOS_MS = [0, 80, 200, 400, 700, 1000]

export function useAncla() {
  const { hash, key } = useLocation()
  useEffect(() => {
    if (!hash) return
    const [seccion, tarjeta] = decodeURIComponent(hash.slice(1)).split("/")
    let cancelado = false
    const acomodar = () => {
      if (cancelado) return
      const visibles = Array.from(document.querySelectorAll<HTMLElement>("[data-ancla]")).filter((el) => el.offsetParent !== null)
      const buscar = (nombre?: string) => (nombre ? visibles.find((el) => el.dataset.ancla?.split(" ").includes(nombre)) : undefined)
      const en = buscar(tarjeta)
      if (en) en.scrollIntoView({ behavior: "auto", block: "center" })
      else buscar(seccion)?.scrollIntoView({ behavior: "auto", block: "start" })
    }
    const temporizadores = REINTENTOS_MS.map((ms) => window.setTimeout(acomodar, ms))
    const cancelar = () => {
      cancelado = true
      temporizadores.forEach(window.clearTimeout)
    }
    const opciones = { passive: true } as const
    window.addEventListener("wheel", cancelar, opciones)
    window.addEventListener("touchstart", cancelar, opciones)
    window.addEventListener("keydown", cancelar, opciones)
    return () => {
      cancelar()
      window.removeEventListener("wheel", cancelar)
      window.removeEventListener("touchstart", cancelar)
      window.removeEventListener("keydown", cancelar)
    }
  }, [hash, key])
}

const MENU = [
  { t: "Servicios", to: RUTAS.servicios },
  { t: "App AriTool", to: RUTAS.app },
  { t: "Novedades", to: RUTAS.novedades },
]

function PaisSelector({ datos }: { datos: Precios | null }) {
  const { pais, setPais } = usePais()
  const [abierto, setAbierto] = useState(false)
  const actual = datos?.pais
  const moneda = actual ? simboloMoneda(actual.moneda) : ""
  const etiqueta = !actual ? "País" : actual.nombre.includes(moneda) ? actual.nombre : `${actual.nombre} · ${moneda}`
  return (
    <div className="relative">
      <button type="button" onClick={() => setAbierto((v) => !v)} className="flex items-center gap-2 whitespace-nowrap" style={{ border: `1px solid ${C.borderSoft}`, borderRadius: 8, padding: "7px 10px" }}>
        <Flag code={pais.toLowerCase()} shape="rect" style={{ width: 18, height: 12 }} />
        <span style={{ color: C.muted2, fontWeight: 500, fontSize: 13 }}>{etiqueta}</span>
        <ChevronDown className="size-[14px]" style={{ color: C.faint }} />
      </button>
      {abierto ? (
        <div className="absolute right-0 z-50 mt-2 w-52 overflow-hidden rounded-xl py-1" style={{ border: `1px solid ${C.border}`, background: C.card }}>
          {paisesDisponibles(datos).map((p) => (
            <button key={p.codigo} type="button" onClick={() => { setPais(p.codigo); setAbierto(false) }} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-white/5" style={{ color: pais === p.codigo ? C.text : C.muted2, fontSize: 13 }}>
              <Flag code={p.codigo.toLowerCase()} shape="rect" style={{ width: 18, height: 12 }} />
              {p.nombre}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Lo que va a la derecha de la barra: "Ingresar" o, con la sesión iniciada, el nombre del cliente
 * (en celular, sus iniciales). Al tocarlo va directo a Mi cuenta (regla W8 #11; W12 1099:27 / 1104:84).
 */
function CuentaBarra({ movil }: { movil?: boolean }) {
  const s = useSesion()
  if (s.estado === "cargando") return null
  if (s.estado === "sin") {
    return movil ? (
      <Link to={RUTAS.cuenta} className="flex h-[35px] items-center gap-1.5 rounded-lg" style={{ background: C.cardAlt, boxShadow: ANILLO, padding: "0 13.5px" }}><LogIn className="size-[15px]" style={{ color: C.link }} /><span style={{ color: C.text, fontWeight: 600, fontSize: 13, lineHeight: "16px" }}>Ingresar</span></Link>
    ) : (
      <Link to={RUTAS.cuenta} className="flex items-center gap-2 whitespace-nowrap" style={{ background: C.cardAlt, boxShadow: ANILLO, borderRadius: 8, padding: "11.5px 19.5px 11.5px 17.5px" }}>
        <LogIn className="size-[16px]" style={{ color: C.link }} />
        <span style={{ color: C.text, fontWeight: 600, fontSize: 14, lineHeight: "17px" }}>Ingresar</span>
      </Link>
    )
  }
  const letras = iniciales(s.nombre || s.correo.split("@")[0])
  const avatar = (lado: number) => <span className="flex shrink-0 items-center justify-center rounded-full" style={{ width: lado, height: lado, background: "#1e3a8a", color: "#dbeafe", fontWeight: 700, fontSize: 12, lineHeight: "15px" }}>{letras}</span>
  if (movil) return <Link to={RUTAS.miCuenta} aria-label="Mi cuenta">{avatar(34)}</Link>
  return (
    <Link to={RUTAS.miCuenta} className="flex items-center gap-2.5 whitespace-nowrap rounded-full" style={{ background: C.cardAlt, border: `1px solid ${C.borderAlt}`, padding: "6px 14px 6px 6px" }}>
      {avatar(30)}
      {s.nombre ? <span style={{ color: C.text, fontWeight: 600, fontSize: 14, lineHeight: "17px" }}>{s.nombre}</span> : <span className="h-3 w-20 animate-pulse rounded" style={{ background: C.border }} />}
    </Link>
  )
}

export function HeaderDesktop({ datos, active }: { datos: Precios | null; active?: string }) {
  return (
    <header className="sticky top-0 z-40 backdrop-blur" style={{ borderBottom: `1px solid ${C.border}`, background: `${C.page}f2` }}>
      <Cont className="flex items-center py-[18px]">
        <Link to={RUTAS.inicio} className="flex shrink-0 items-center gap-2.5">
          <img src="/aritool-logo-192.webp" alt="AriTool" className="size-[38px] rounded-lg" />
          <span style={{ color: C.title, fontWeight: 700, fontSize: 19 }}>AriTool</span>
        </Link>
        <nav className="ml-5 flex items-center gap-4 xl:ml-9 xl:gap-7">
          {MENU.map((m) => (
            <Link key={m.t} to={m.to} className="whitespace-nowrap transition-colors hover:text-white" style={{ color: active === m.t ? C.title : C.muted2, fontWeight: 500, fontSize: 14 }}>{m.t}</Link>
          ))}
        </nav>
        <div className="flex-1" />
        <div className="flex items-center gap-2 xl:gap-9">
          <a href={datos?.soporte.whatsapp ?? WA} target="_blank" rel="noreferrer" className="flex items-center gap-2.5 whitespace-nowrap" style={{ background: C.waBg, border: `1px solid ${C.waBorder}`, borderRadius: 999, padding: "5px 14px 5px 5px" }}>
            <span className="flex size-[30px] items-center justify-center rounded-full" style={{ background: C.waGreen }}><IconoWA className="size-[18px]" style={{ color: "#fff" }} /></span>
            <span className="flex flex-col leading-tight">
              <span style={{ color: C.waText, fontWeight: 700, fontSize: 9, letterSpacing: "0.8px" }}>SOPORTE WHATSAPP</span>
              <span style={{ color: C.title, fontWeight: 600, fontSize: 14 }}>+51 940 558 951</span>
            </span>
          </a>
          <PaisSelector datos={datos} />
          <CuentaBarra />
        </div>
      </Cont>
    </header>
  )
}

export function PieDesktop() {
  return (
    <footer style={{ borderTop: `1px solid ${C.border}` }}>
      <Cont className="flex items-center gap-7 py-7">
        <div className="flex items-center gap-2.5">
          <img src="/aritool-logo-192.webp" alt="" className="size-6 rounded-md" />
          <span style={{ color: C.text, fontWeight: 700, fontSize: 15 }}>AriTool</span>
          <span style={{ color: C.faint, fontSize: 13 }}>© 2026</span>
        </div>
        <Link to="/legal/terminos" style={{ color: C.muted, fontSize: 13 }}>Términos</Link>
        <Link to="/legal/privacidad" style={{ color: C.muted, fontSize: 13 }}>Privacidad</Link>
      </Cont>
    </footer>
  )
}

export function HeaderMobile({ onMenu, mostrarIngresar = true, mostrarBuscar = true }: { onMenu: () => void; mostrarIngresar?: boolean; mostrarBuscar?: boolean }) {
  const [buscando, setBuscando] = useState(false)
  return (
    <header className="sticky top-0 z-40" style={{ borderBottom: `1px solid ${C.border}`, background: `${C.page}f2` }}>
      <div className="flex items-center px-5 py-[14px]">
        <Link to={RUTAS.inicio} className="flex items-center gap-2.5"><img src="/aritool-logo-192.webp" alt="AriTool" className="size-7 rounded-lg" /><span style={{ color: C.title, fontWeight: 700, fontSize: 17 }}>AriTool</span></Link>
        <div className="flex-1" />
        {mostrarIngresar ? <CuentaBarra movil /> : null}
        {mostrarBuscar ? <button type="button" aria-label="Buscar" onClick={() => setBuscando(true)} className="-my-1 -mr-1 ml-[22px] p-1"><Search className="size-[22px]" style={{ color: C.muted2 }} /></button> : null}
        <button type="button" aria-label="Menú" onClick={onMenu} className="-my-1 -mr-1 ml-[24px] p-1"><Menu className="size-[22px]" style={{ color: C.text }} /></button>
      </div>
      {buscando ? <Suspense fallback={null}><BuscadorCelular onClose={() => setBuscando(false)} /></Suspense> : null}
    </header>
  )
}

export function FranjaSoporte({ datos }: { datos: Precios | null }) {
  return (
    <a href={datos?.soporte.whatsapp ?? WA} target="_blank" rel="noreferrer" className="flex h-9 items-center justify-center gap-2" style={{ background: C.waBg, borderBottom: "1px solid #14532d" }}>
      <IconoWA className="size-4" style={{ color: C.waGreen }} />
      <span style={{ color: "#86efac", fontWeight: 500, fontSize: 13 }}>Soporte</span>
      <span style={{ color: C.title, fontWeight: 700, fontSize: 14 }}>+51 940 558 951</span>
    </a>
  )
}

export function PieMobile() {
  return (
    <footer style={{ borderTop: `1px solid ${C.border}` }}>
      <div className="p-5">
        <div className="flex items-center gap-2">
          <img src="/aritool-logo-192.webp" alt="" className="size-[22px] rounded-md" />
          <span style={{ color: C.text, fontWeight: 700, fontSize: 14 }}>AriTool</span>
          <span style={{ color: C.faint, fontSize: 12 }}>© 2026</span>
        </div>
        <div className="mt-3.5 flex gap-1" style={{ color: C.muted, fontSize: 12, lineHeight: "15px" }}><Link to="/legal/terminos">Términos</Link><span aria-hidden>·</span><Link to="/legal/privacidad">Privacidad</Link></div>
      </div>
    </footer>
  )
}

export function MenuMobile({ datos, onClose }: { datos: Precios | null; onClose: () => void }) {
  const { pais, setPais } = usePais()
  const r = useRelease()
  const sesion = useSesion()
  const [paisOpen, setPaisOpen] = useState(false)
  const paisTxt = datos ? `${datos.pais.nombre} · precios en ${nombreMoneda(datos.pais.moneda)}` : "País"
  const opciones = [
    { t: "Servicios", s: "Alquiler de herramientas, Xiaomi FRP y Cuenta MI", to: RUTAS.servicios },
    { t: "App AriTool", s: "Security Plugin y AntiCrack", to: RUTAS.app },
    { t: "Novedades", s: `versión ${r.version}`, to: RUTAS.novedades },
  ]
  return (
    <div className="fixed inset-0 z-50 flex flex-col lg:hidden" style={{ background: C.page }}>
      <div className="flex h-[57px] items-center justify-between px-5" style={{ borderBottom: `1px solid ${C.border}` }}>
        <div className="flex items-center gap-2.5"><img src="/aritool-logo-192.webp" alt="" className="size-7 rounded-lg" /><span style={{ color: C.title, fontWeight: 700, fontSize: 17 }}>AriTool</span></div>
        <button type="button" aria-label="Cerrar" onClick={onClose} className="p-1"><X className="size-[22px]" style={{ color: C.text }} /></button>
      </div>
      <nav className="flex flex-col px-5 pt-2">
        {opciones.map((o) => (
          <Link key={o.t} to={o.to} onClick={onClose} className="flex items-center justify-between" style={{ height: 72, borderBottom: `1px solid ${C.border}` }}>
            <span className="flex flex-col">
              <span style={{ color: C.text, fontWeight: 600, fontSize: 17, lineHeight: "21px" }}>{o.t}</span>
              <span className="mt-0.5" style={{ color: C.muted, fontSize: 13, lineHeight: "16px" }}>{o.s}</span>
            </span>
            <ChevronRight className="size-[18px]" style={{ color: C.faint }} />
          </Link>
        ))}
      </nav>
      <div className="flex flex-col gap-3 px-5 pb-6 pt-6">
        <div className="relative">
          <button type="button" onClick={() => setPaisOpen((v) => !v)} className="flex h-[43px] w-full items-center gap-2" style={{ border: `1px solid ${C.borderSoft}`, borderRadius: 10, padding: "0 12px" }}>
            <Flag code={pais.toLowerCase()} shape="rect" style={{ width: 18, height: 12 }} />
            <span style={{ color: C.muted2, fontWeight: 500, fontSize: 14 }}>{paisTxt}</span>
            <span className="flex-1" />
            <ChevronDown className="size-4" style={{ color: C.faint }} />
          </button>
          {paisOpen ? (
            <div className="absolute bottom-[48px] left-0 z-50 max-h-64 w-full overflow-auto rounded-xl py-1" style={{ border: `1px solid ${C.border}`, background: C.card }}>
              {paisesDisponibles(datos).map((p) => (
                <button key={p.codigo} type="button" onClick={() => { setPais(p.codigo); setPaisOpen(false) }} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-white/5" style={{ color: pais === p.codigo ? C.text : C.muted2, fontSize: 14 }}>
                  <Flag code={p.codigo.toLowerCase()} shape="rect" style={{ width: 18, height: 12 }} />{p.nombre}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <Link to={sesion.estado === "con" ? RUTAS.miCuenta : RUTAS.cuenta} onClick={onClose} className="flex h-11 items-center justify-center gap-2" style={{ background: C.cardAlt, boxShadow: ANILLO, borderRadius: 10 }}>
          {sesion.estado === "con" ? <UserRound className="size-[16px]" style={{ color: C.link }} /> : <LogIn className="size-[16px]" style={{ color: C.link }} />}
          <span style={{ color: C.text, fontWeight: 600, fontSize: 14 }}>{sesion.estado === "con" ? "Mi cuenta" : "Ingresar"}</span>
        </Link>
        <a href={datos?.soporte.whatsapp ?? WA} target="_blank" rel="noreferrer" className="flex items-center gap-3" style={{ background: C.waBg, border: `1px solid ${C.waBorder}`, borderRadius: 12, padding: 12 }}>
          <span className="flex size-9 items-center justify-center rounded-full" style={{ background: C.waGreen }}><IconoWA className="size-[21px]" style={{ color: "#fff" }} /></span>
          <span className="flex flex-col gap-px"><span style={{ color: "#86efac", fontWeight: 500, fontSize: 12, lineHeight: "15px" }}>Soporte por WhatsApp</span><span style={{ color: C.title, fontWeight: 700, fontSize: 17, lineHeight: "21px" }}>+51 940 558 951</span></span>
        </a>
      </div>
    </div>
  )
}
