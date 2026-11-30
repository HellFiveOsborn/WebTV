import { useEffect, useState } from 'react'

/** Espera evita carregar players enquanto o D-pad apenas passa pelos cards. */
const PREVIEW_DELAY_MS = 650

interface ChannelPreviewProps {
  href: string
  /** true somente enquanto o card correspondente tem foco. */
  active: boolean
}

/**
 * Monta a URL do player em modo de previa silenciosa.
 * Os dois parametros `mute` e `muted` cobrem players com convencoes
 * diferentes; `playsinline` evita abrir o player nativo no Android.
 */
function channelPreviewUrl(href: string): string {
  const url = new URL(href, window.location.href)
  url.searchParams.set('autoplay', '1')
  url.searchParams.set('mute', '1')
  url.searchParams.set('muted', '1')
  url.searchParams.set('playsinline', '1')
  url.searchParams.set('controls', '0')
  return url.toString()
}

/**
 * Previa do canal dentro da thumbnail.
 *
 * O iframe so entra no DOM depois de uma pequena permanencia no foco e sai
 * assim que o foco muda: nunca ficam varios canais carregando ao mesmo tempo.
 * Ele nao recebe ponteiro nem Tab, portanto o card continua sendo o unico
 * alvo do D-pad e do Enter.
 */
export function ChannelPreview({ href, active }: ChannelPreviewProps) {
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    if (!active) {
      setLoaded(false)
      return
    }

    const timer = window.setTimeout(() => setLoaded(true), PREVIEW_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [active])

  if (!loaded) return null

  return (
    <iframe
      className="channel-preview"
      src={channelPreviewUrl(href)}
      tabIndex={-1}
      aria-hidden="true"
      allow="autoplay; encrypted-media; picture-in-picture"
      referrerPolicy="strict-origin-when-cross-origin"
    />
  )
}
