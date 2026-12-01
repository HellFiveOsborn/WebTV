import { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useDpad } from './useDpad'
import { DPAD_ITEM_ATTR } from '../lib/dpad.js'
import { getOverlayRoot } from '../lib/overlayRoot'
import {
  PairedDevice,
  PairChannelPayload,
  transmitBlockReason,
  truncateChannel,
} from '../lib/pairing.js'

/** Itens focaveis do menu (o botao desabilitado nao entra). */
const FOCUSABLE = 'button:not(:disabled)'

interface TransmitMenuProps {
  /** O canal a transmitir. */
  channel: PairChannelPayload
  /** O card que abriu o menu (a posicao sai da borda dele). */
  anchor: HTMLElement
  /** Pareados conhecidos (com presenca). */
  devices: PairedDevice[]
  /** Chamado ao escolher um destino. */
  onTransmit: (device: PairedDevice) => void
  /** Chamado ao fechar (Esc, Back, clique fora). */
  onClose: () => void
}

/** Distancia entre o card e o menu. */
const GAP = 10
/** Margem minima das bordas da viewport. */
const EDGE = 12

/**
 * Menu de contexto do card: "Transmitir para: <dispositivo>".
 *
 * ## Como abre
 *
 * Tres caminhos, todos equivalentes (o usuario escolhe pelo controle
 * que tem na mao):
 *   - mouse: clique direito no card (`contextmenu`);
 *   - toque: segurar o card (long press);
 *   - controle remoto/teclado: segurar o Enter por ~0,5s no card
 *     focado (ver `DpadContext`).
 *
 * ## Presenca
 *
 * Cada linha traz um ponto verde/vermelho: verde = dispositivo ligado
 * e alcancavel na rede, vermelho = OFF. A linha OFF fica desabilitada
 * - nao existe caminho de clique que chegue nela, nem pelo D-pad (o
 * motor ignora `disabled`) nem pelo mouse.
 *
 * ## O canal que o destino esta tocando
 *
 * O beacon de cada aparelho carrega o canal aberto (quando ha um). A
 * linha mostra "assistindo X" logo abaixo do nome - e a decisao fica
 * muito mais facil: da para ver que a TV da sala ja esta no canal que
 * se quer mandar, ou que ela esta ocupada com outro.
 *
 * O nome vem cortado pelo app nativo (40) e cortado DE NOVO aqui
 * (`truncateChannel`, 28), porque a linha e estreita: o codigo do
 * dispositivo precisa continuar visivel. O nome inteiro fica no
 * `title` (tooltip) - mouse em cima, e la esta ele.
 */
export function TransmitMenu({
  channel,
  anchor,
  devices,
  onTransmit,
  onClose,
}: TransmitMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)

  // --- Camada do D-pad: setas presas no menu, Back fecha ------------
  const { pushLayer, pushBack, setFocus } = useDpad()

  useEffect(() => {
    const remove = pushLayer({
      id: 'pair:transmit',
      root: menuRef.current,
      lockScroll: false,
      scrollWindow: false,
    })
    return remove
  }, [pushLayer])

  useEffect(() => {
    return pushBack(onClose)
  }, [onClose, pushBack])

  // Foca o primeiro destino disponivel (nunca o OFF).
  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLElement>(FOCUSABLE)
    ;(first ?? menuRef.current)?.focus()
  }, [])

  // Ao fechar, o foco volta ao card que abriu o menu.
  useEffect(() => {
    return () => setFocus(null)
  }, [setFocus])

  // --- Posicao: encosta no card, sem sair da tela --------------------
  // Mede DEPOIS de pintar (o menu precisa existir para ter tamanho) e
  // reencaixa se a tela girar/rolar enquanto esta aberto.
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return

    const place = () => {
      const rect = anchor.getBoundingClientRect()
      const width = menu.offsetWidth
      const height = menu.offsetHeight

      let left = rect.right + GAP
      if (left + width > window.innerWidth - EDGE) {
        left = rect.left - width - GAP
      }
      if (left < EDGE) {
        // Nao cabe dos dois lados: centraliza (telas estreitas).
        left = Math.max(EDGE, (window.innerWidth - width) / 2)
      }

      let top = rect.top - GAP
      if (top + height > window.innerHeight - EDGE) {
        top = window.innerHeight - height - EDGE
      }
      if (top < EDGE) top = EDGE

      menu.style.left = `${Math.round(left)}px`
      menu.style.top = `${Math.round(top)}px`
    }

    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor])

  // --- Clique fora fecha --------------------------------------------
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (menuRef.current?.contains(target)) return
      if (anchor.contains(target)) return
      onClose()
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [anchor, onClose])

  const online = devices.filter(d => d.online)
  const title =
    online.length === 0
      ? 'Nenhum dispositivo ligado'
      : `Transmitir para: ${channel.name || 'canal'}`

  return createPortal(
    <div
      className="transmit-menu"
      role="menu"
      aria-label={title}
      tabIndex={-1}
      ref={menuRef}
      onContextMenu={e => e.preventDefault()}
    >
      <div className="transmit-menu-title">Transmitir para:</div>

      {devices.length === 0 && (
        <p className="transmit-menu-empty">Nenhum dispositivo pareado.</p>
      )}

      <ul className="transmit-list">
        {devices.map(device => {
          const blocked = transmitBlockReason(device)
          // Canal que o destino esta tocando (null = grade). O nome
          // inteiro fica no `title`: a linha e estreita e o codigo do
          // dispositivo precisa continuar visivel.
          const watching = truncateChannel(device.channel)
          return (
            <li key={device.code}>
              <button
                type="button"
                className={`transmit-item${blocked ? ' off' : ''}`}
                role="menuitem"
                disabled={Boolean(blocked)}
                title={blocked ?? `Transmitir para ${device.name}`}
                {...{ [DPAD_ITEM_ATTR]: true }}
                onClick={() => {
                  onTransmit(device)
                  onClose()
                }}
              >
                <span
                  className={`transmit-dot${device.online ? ' on' : ' off'}`}
                  aria-hidden="true"
                />
                <span className="transmit-item-info">
                  {/* Nome e codigo na MESMA linha: o codigo complementa
                      o nome ("TV do quarto (315704)") - duas linhas
                      para um destino duplicavam a informacao. */}
                  <span className="transmit-item-name">
                    {device.name}{' '}
                    <span className="transmit-item-code">({device.code})</span>
                  </span>
                  {watching && (
                    <span
                      className="transmit-item-channel"
                      title={`${device.name} está assistindo: ${device.channel}`}
                    >
                      {`Assistindo: ${watching}`}
                    </span>
                  )}
                </span>
                {!device.online && <span className="transmit-item-off">Offline</span>}
              </button>
            </li>
          )
        })}
      </ul>
    </div>,
    getOverlayRoot(),
  )
}