import { useCallback, useEffect, useRef, useState } from 'react'
import { EmbedcanaisChannel } from '../lib/parseEmbedcanais'
import { DPAD_ITEM_ATTR } from '../lib/dpad.js'
import { ChannelPreview } from './ChannelPreview'

interface ChannelCardProps {
  channel: EmbedcanaisChannel
  /** Numero gigante ao fundo (estilo "Top 10"). */
  rank?: number
  /**
   * Chamado no clique (alem da navegacao nativa do `<a>`).
   *
   * O `href` continua navigating: dentro do app Android, isso faz o
   * WebView abrir o canal (o Kotlin intercepta o popup). O callback
   * existe so para avisar o app Kotlin de qual canal foi escolhido.
   */
  onSelect?: (channel: EmbedcanaisChannel) => void
  /** Exibe o canal sem som sobre o logo depois que o card recebe foco. */
  previewEnabled?: boolean
  /**
   * Chamado para ABRIR O MENU DE CONTEXTO ("transmitir para").
   *
   * Tres caminhos chegam aqui, todos equivalentes:
   *   - clique direito do mouse (`contextmenu`);
   *   - toque longo (long press);
   *   - Enter SEGURADO no card focado (evento `dpad-hold`, do motor
   *     do D-pad - ver `DpadContext`).
   */
  onTransmit?: (channel: EmbedcanaisChannel, anchor: HTMLElement) => void
}

/** Tempo do toque longo considerado "segurar" (ms). */
const HOLD_MS = 500

/**
 * Card de canal (thumbnail 16:9 com o logo do canal).
 *
 * O `href` e o endereco "redirect" do catalogo (o player do canal no
 * site de origem):
 *
 *   - **fora do app Android** (navegador): o clique segue o link e abre
 *     o canal em outra aba - o comportamento normal da web;
 *   - **dentro do app**: o WebView abre o canal e o Kotlin injeta os
 *     scripts do player na pagina carregada.
 *
 * O `data-dpad-item` marca o card como alvo do controle remoto.
 */
export function ChannelCard({
  channel,
  rank,
  onSelect,
  previewEnabled = true,
  onTransmit,
}: ChannelCardProps) {
  const [focused, setFocused] = useState(false)
  const cardRef = useRef<HTMLAnchorElement>(null)

  /*
   * Toque longo: o timer corre no `pointerdown` e morre no
   * `pointerup`/`pointerleave`/`pointercancel`. Se completar os 500ms,
   * o menu abre e o CLIQUE que viria depois (o `<a>` completaria a
   * navegação) e SUPRIMIDO - segurar nao pode abrir o canal E o menu.
   */
  const holdTimer = useRef<number | null>(null)
  const holdFired = useRef(false)

  const openMenu = useCallback(() => {
    const card = cardRef.current
    if (card) onTransmit?.(channel, card)
  }, [channel, onTransmit])

  const startHold = () => {
    holdFired.current = false
    holdTimer.current = window.setTimeout(() => {
      holdFired.current = true
      openMenu()
    }, HOLD_MS)
  }

  const cancelHold = () => {
    if (holdTimer.current === null) return
    clearTimeout(holdTimer.current)
    holdTimer.current = null
  }

  // Enter segurando (motor do D-pad): o evento chega no proprio card.
  // O `openMenu` e estavel pelas dependencias dele (`channel`,
  // `onTransmit`) - o listener so e refeito quando o canal muda.
  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    const onHold = () => {
      holdFired.current = true
      openMenu()
    }
    card.addEventListener('dpad-hold', onHold)
    return () => card.removeEventListener('dpad-hold', onHold)
  }, [openMenu])

  return (
    <a
      ref={cardRef}
      className="card"
      href={channel.href}
      target="_blank"
      rel="noopener noreferrer"
      title={`${channel.name} - ${channel.category}`}
      {...{ [DPAD_ITEM_ATTR]: true }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPointerDown={() => {
        if (onTransmit) startHold()
      }}
      onPointerUp={cancelHold}
      onPointerLeave={cancelHold}
      onPointerCancel={cancelHold}
      onClick={e => {
        // O toque longo abriu o menu: engole o clique que viria.
        if (holdFired.current) {
          holdFired.current = false
          e.preventDefault()
          return
        }
        onSelect?.(channel)
      }}
      onContextMenu={e => {
        // Clique direito (mouse) e toque longo (navegadores de toque
        // disparam `contextmenu`): o menu do proprio app, no lugar do
        // menu do sistema.
        if (!onTransmit) return
        e.preventDefault()
        cancelHold()
        openMenu()
      }}
    >
      {rank !== undefined && (
        <span className="card-rank" aria-hidden="true">
          {rank}
        </span>
      )}

      <span className="card-thumb">
        {channel.image ? (
          <img
            src={channel.image}
            alt={`Logo ${channel.name}`}
            loading="lazy"
            onError={e => {
              // Logo quebrado: mostra a inicial do canal no lugar.
              const el = e.currentTarget
              el.style.display = 'none'
              el.parentElement?.classList.add('thumb-fallback')
            }}
          />
        ) : (
          <span className="thumb-fallback" aria-hidden="true">
            {(channel.name || '?').charAt(0).toUpperCase()}
          </span>
        )}
        <ChannelPreview href={channel.href} active={previewEnabled && focused} />
      </span>
      <span className="card-name">{channel.name || '(sem nome)'}</span>
      <span className="card-cat">{channel.category}</span>
    </a>
  )
}