import { BentoGridSection } from "@/components/BentoGridSection"
import { DevicesSection } from "@/components/DevicesSection"
import { FaqSection } from "@/components/FaqSection"
import { FeaturesSection } from "@/components/FeaturesSection"
import { GuideSection } from "@/components/GuideSection"
import { Hero } from "@/components/Hero"
import { PricingSection } from "@/components/PricingSection"
import { ServiciosSection } from "@/components/ServiciosSection"
import { SupportSection } from "@/components/SupportSection"
import { useSeo } from "@/utils/seo"

export function HomePage() {
  useSeo({
    titulo: "AriadGSM — Ari-Tool (Security Plugin y AntiCrack), Xiaomi FRP, Cuentas MI y Motorola",
    descripcion:
      "AriadGSM: software y servicios remotos para técnicos. Ari-Tool remueve el Security Plugin (MDM) y el AntiCrack en Tecno, Infinix e itel con MediaTek (424 modelos, Android 15 y 16). Además Xiaomi Reset + FRP, Cuentas MI, Motorola F4 y servicios especiales.",
    ruta: "/",
  })

  return (
    <>
      <Hero />
      {/* Primero el catálogo completo: el cliente ve de una todo lo que hacemos.
          Después, el detalle de Ari-Tool (producto, dispositivos, precios...). */}
      <ServiciosSection />
      <BentoGridSection />
      <FeaturesSection />
      <DevicesSection />
      <PricingSection />
      {/* La guia y el soporte vivian en /guia y /soporte. Ahora son secciones
          de la portada: el sitio publico queda con una sola direccion y el
          tecnico no tiene que saltar de pagina para leer como se usa. */}
      <GuideSection />
      <FaqSection />
      <SupportSection />
    </>
  )
}
