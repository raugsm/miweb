/**
 * Hook de precios/catálogo EN VIVO para el país elegido.
 *
 * Expone los tres estados que pide la regla W8: `cargando` (barra gris, nunca un precio viejo ni "S/ 0"),
 * `error` (no se pudo leer → la web muestra "Precio en la app", nunca inventa un número) y `datos`.
 * Reacciona al cambio de país. Usa la caché de 60 s de `traerPrecios`.
 */
import { useEffect, useState } from "react"

import { usePais } from "@/utils/pais"
import { traerPrecios, type Precios } from "@/services/precios"

type EstadoPrecios = {
  cargando: boolean
  error: boolean
  datos: Precios | null
}

export function usePrecios(): EstadoPrecios & { pais: string; refrescar: () => void } {
  const { pais } = usePais()
  const [estado, setEstado] = useState<EstadoPrecios>({ cargando: true, error: false, datos: null })
  const [intento, setIntento] = useState(0)

  useEffect(() => {
    let vivo = true
    // Al cambiar de país no se arrastran los precios del país anterior (W8: nunca un precio viejo).
    setEstado({ cargando: true, error: false, datos: null })
    traerPrecios(pais)
      .then((datos) => {
        if (vivo) setEstado({ cargando: false, error: false, datos })
      })
      .catch(() => {
        if (vivo) setEstado({ cargando: false, error: true, datos: null })
      })
    return () => {
      vivo = false
    }
  }, [pais, intento])

  // Nunca entregar datos de otro país, ni siquiera en el frame en que cambia el selector.
  const datos = estado.datos && (estado.datos.pais?.codigo ?? "").toUpperCase() === pais ? estado.datos : null
  return { ...estado, datos, pais, refrescar: () => setIntento((n) => n + 1) }
}
