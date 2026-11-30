import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DPAD_ITEM_ATTR } from '../lib/dpad.js'
import {
  VKB_INITIAL_SELECTION,
  VkbDirection,
  VkbSelection,
  moveVkbSelection,
} from '../lib/vkbNav.js'
import { useDpad } from './useDpad'

/** Tipo de cada tecla do teclado virtual. */
type KeyKind = 'char' | 'mic' | 'space' | 'backspace' | 'ok' | 'switch' | 'hide' | 'esc'

interface KeyDef {
  kind: KeyKind
  /** Caractere digitado (kind = 'char'). */
  value?: string
  /** Rotulo acessivel. */
  ariaLabel?: string
  /** Texto exibido (usado em 'space' e 'switch'). */
  label?: string
}

interface VirtualKeyboardProps {
  /** Texto atual do campo de busca. */
  value: string
  /** Chamado quando o texto muda (digitacao ou backspace). */
  onChange: (value: string) => void
  /** Chamado no botao de microfone (omitido quando `showMic` e false). */
  onMic?: () => void
  /** Chamado no botao de confirmar (fecha a busca). */
  onOk: () => void
  /** Chamado no botao de recolher o teclado. */
  onHide: () => void
  /** Chamado no botao Esc (fecha a busca). */
  onClose: () => void
  /** true quando o microfone esta ouvindo (acende o botao). */
  listening?: boolean
  /**
   * true = o teclado virtual e o METODO DE ENTRADA exclusivo (TV/controle
   * remoto). Nesse caso as setas sempre navegam no teclado virtual e o
   * campo de texto nao recebe foco (evita o teclado nativo do sistema).
   */
  exclusive?: boolean
  /**
   * false = esconde a tecla de microfone.
   *
   * Usado quando a busca por voz nao faz sentido (digitar uma URL, por
   * exemplo).
   */
  showMic?: boolean
  /** Rotulo da tecla de confirmar (padrao: "Buscar"). */
  okLabel?: string
  /**
   * Chamado depois de digitar ou apagar (somente no modo mouse+teclado).
   *
   * Clicar numa tecla do teclado virtual tira o foco do campo de texto;
   * esse callback devolve o foco ao campo, para que o teclado fisico
   * continue funcionando.
   */
  onTyped?: () => void
}

/** Constroi as linhas do teclado de letras. */
function letterRows(showMic: boolean, okLabel: string): KeyDef[][] {
  const chars = (s: string): KeyDef[] => s.split('').map(c => ({ kind: 'char', value: c }))
  return [
    chars('qwertyuiop'),
    chars('asdfghjkl'),
    chars('zxcvbnm'),
    [
      { kind: 'switch', label: '123', ariaLabel: 'Trocar para simbolos' },
      { kind: 'esc', label: 'Esc', ariaLabel: 'Esc - fechar busca' },
      ...(showMic ? [{ kind: 'mic' as const, ariaLabel: 'Pesquisar por voz' }] : []),
      { kind: 'space', label: 'Espaco', ariaLabel: 'Espaco' },
      { kind: 'backspace', ariaLabel: 'Apagar' },
      { kind: 'ok', label: okLabel, ariaLabel: okLabel },
    ],
  ]
}

/** Constroi as linhas do teclado de numeros e simbolos. */
function symbolRows(showMic: boolean, okLabel: string): KeyDef[][] {
  const chars = (s: string): KeyDef[] => s.split('').map(c => ({ kind: 'char', value: c }))
  return [
    chars('1234567890'),
    chars('-/:;()$&@"'),
    chars('.,?!\'' + '#%+=_'),
    [
      { kind: 'switch', label: 'ABC', ariaLabel: 'Trocar para letras' },
      { kind: 'esc', label: 'Esc', ariaLabel: 'Esc - fechar busca' },
      ...(showMic ? [{ kind: 'mic' as const, ariaLabel: 'Pesquisar por voz' }] : []),
      { kind: 'space', label: 'Espaco', ariaLabel: 'Espaco' },
      { kind: 'backspace', ariaLabel: 'Apagar' },
      { kind: 'ok', label: okLabel, ariaLabel: okLabel },
    ],
  ]
}

/**
 * Teclado virtual (on-screen), no estilo Android TV.
 *
 * Navegavel pelo controle remoto: setas movem a tecla ativa, Enter
 * digita. O botao "Recolher teclado" (no cabecalho) tambem entra na
 * navegacao - sem ele, o teclado aberto seria um beco sem saida.
 *
 * O teclado fisico continua funcionando - o campo de texto acima do
 * teclado permanece editavel.
 */
export function VirtualKeyboard({
  value,
  onChange,
  onMic,
  onOk,
  onHide,
  onClose,
  listening = false,
  exclusive = false,
  showMic = true,
  okLabel = 'Buscar',
  onTyped,
}: VirtualKeyboardProps) {
  const [symbols, setSymbols] = useState(false)
  /** Selecao do D-pad: a grade de teclas ou o botao de recolher. */
  const [selection, setSelection] = useState<VkbSelection>(VKB_INITIAL_SELECTION)
  const keyRefs = useRef<Array<Array<HTMLButtonElement | null>>>([])
  const hideRef = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const { setFocus, pushLayer } = useDpad()

  const rows = useMemo(
    () => (symbols ? symbolRows(showMic, okLabel) : letterRows(showMic, okLabel)),
    [symbols, showMic, okLabel],
  )
  /** Quantidade de teclas de cada linha (a logica de navegacao usa). */
  const rowLengths = useMemo(() => rows.map(row => row.length), [rows])

  const { row, col, onHide: hideFocused } = selection

  /**
   * O teclado virtual e a PROPRIA camada do D-pad.
   *
   * `captureArrows: true`: as setas sao do teclado (ele tem o proprio
   * listener) - o motor nao pode roubar a tecla.
   *
   * `autoFocus: false`: o foco nao vai para o primeiro item do DOM, e
   * sim para a TECLA ATIVA - que e o que o usuario ve destacado.
   */
  useEffect(() => {
    return pushLayer({
      id: 'vkb',
      root: rootRef.current,
      captureArrows: true,
      autoFocus: false,
    })
  }, [pushLayer])

  /** Move a selecao conforme a direcao do D-pad. */
  const move = useCallback(
    (direction: VkbDirection) => {
      setSelection(current => moveVkbSelection(current, direction, rowLengths))
    },
    [rowLengths],
  )

  /** Executa a tecla ativa. */
  const press = useCallback(
    (key: KeyDef) => {
      switch (key.kind) {
        case 'char':
          if (key.value) {
            onChange(value + key.value)
            if (!exclusive) onTyped?.()
          }
          break
        case 'space':
          onChange(value + ' ')
          if (!exclusive) onTyped?.()
          break
        case 'backspace':
          onChange(value.slice(0, -1))
          if (!exclusive) onTyped?.()
          break
        case 'mic':
          onMic?.()
          break
        case 'ok':
          onOk()
          break
        case 'switch':
          setSymbols(s => !s)
          setSelection(VKB_INITIAL_SELECTION)
          break
        case 'esc':
          onClose()
          break
        case 'hide':
          onHide()
          break
      }
    },
    [value, onChange, onMic, onOk, onHide, onClose, exclusive, onTyped],
  )

  // Setas e Enter (controle remoto do Android TV).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const typingInField = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA'

      // No modo exclusivo, as setas SEMPRE navegam no teclado virtual.
      // No modo mouse+teclado, esquerda/direita pertencem ao campo de
      // texto (cursor), mas cima/baixo ENTRAM no teclado: sem isso o
      // controle remoto/teclado fisico ficaria preso no campo, com as
      // setas sem efeito (o teclado virtual e o motor ignoravam a tecla).
      if (typingInField && !exclusive) {
        if (e.key === 'Enter') {
          e.preventDefault()
          onOk()
          return
        }

        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          const el = hideFocused ? hideRef.current : keyRefs.current[row]?.[col]
          if (el) {
            setFocus(el)
            el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          }
        }
        return
      }

      /*
       * O "Back" fisico (Esc) RECOLHE o teclado: quem decide o que
       * fazer depois (fechar a busca, por exemplo) e a tela que
       * abriu o teclado. A tecla "Esc" do teclado (o botao na grade)
       * e a acao explicita de fechar a busca.
       */
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        press({ kind: 'hide' })
        return
      }

      switch (e.key) {
        case 'ArrowLeft':
          e.preventDefault()
          move('left')
          break
        case 'ArrowRight':
          e.preventDefault()
          move('right')
          break
        case 'ArrowUp':
          e.preventDefault()
          move('up')
          break
        case 'ArrowDown':
          e.preventDefault()
          move('down')
          break
        case 'Enter':
          e.preventDefault()
          e.stopPropagation()
          // Com o foco no cabecalho, o OK recolhe o teclado.
          if (hideFocused) press({ kind: 'hide' })
          else press(rows[row][col])
          break
        case 'Backspace':
          e.preventDefault()
          press({ kind: 'backspace' })
          break
        case ' ':
          e.preventDefault()
          press({ kind: 'space' })
          break
      }
    }

    document.addEventListener('keydown', onKeyDown, { capture: true })
    return () => document.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [row, col, rows, move, press, exclusive, onOk, hideFocused, setFocus])

  // Mantem a tecla ativa visivel.
  useEffect(() => {
    if (hideFocused) return
    const el = keyRefs.current[row]?.[col]
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [row, col, hideFocused])

  /**
   * No modo exclusivo (TV), a tecla ativa recebe o foco do D-pad: e o
   * que o usuario ve destacado e o que o "OK" (Enter) aciona.
   *
   * No desktop, o teclado so assume o foco quando ele JA esta dentro
   * dele (o usuario entrou com cima/baixo ou clicou numa tecla); com o
   * foco no campo de texto, o teclado fisico continua digitando.
   *
   * O botao "Recolher teclado" tambem recebe o foco quando o D-pad sobe
   * ate o cabecalho: e a saida do teclado para o controle remoto.
   */
  useEffect(() => {
    const root = rootRef.current
    const ownsFocus = exclusive || !!root?.contains(document.activeElement)
    if (!ownsFocus) return

    if (hideFocused) {
      const el = hideRef.current
      if (el) setFocus(el)
      return
    }
    const el = keyRefs.current[row]?.[col]
    if (!el) return
    setFocus(el)
  }, [row, col, exclusive, hideFocused, setFocus])

  return (
    <div className="vkb" aria-label="Teclado virtual" ref={rootRef} data-dpad-capture-arrows>
      <div className="vkb-head">
        <span className="vkb-title">{symbols ? 'Simbolos' : 'Letras'}</span>
        <button
          type="button"
          ref={hideRef}
          className={`vkb-hide${hideFocused ? ' active' : ''}`}
          aria-label="Recolher teclado"
          title="Recolher teclado"
          tabIndex={-1}
          {...{ [DPAD_ITEM_ATTR]: true }}
          onClick={onHide}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path
              d="M6 9l6 6 6-6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>

      <div className="vkb-rows">
        {rows.map((rowKeys, r) => (
          <div className="vkb-row" key={r}>
            {rowKeys.map((key, c) => {
              const isActive = !hideFocused && r === row && c === col
              const label =
                key.kind === 'char'
                  ? key.value
                  : key.kind === 'switch' || key.kind === 'esc' || key.kind === 'ok'
                    ? key.label
                    : key.kind === 'space'
                      ? ''
                      : ''

              return (
                <button
                  key={`${r}-${c}`}
                  type="button"
                  ref={el => {
                    if (!keyRefs.current[r]) keyRefs.current[r] = []
                    keyRefs.current[r][c] = el
                  }}
                  className={[
                    'vkb-key',
                    `vkb-key--${key.kind}`,
                    isActive ? 'active' : '',
                    key.kind === 'mic' && listening ? 'listening' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-label={key.ariaLabel ?? key.value}
                  tabIndex={-1}
                  {...{ [DPAD_ITEM_ATTR]: true }}
                  onClick={() => {
                    setSelection({ onHide: false, row: r, col: c })
                    press(key)
                    if (exclusive) {
                      // A tecla clicada recebe o foco: assim o Enter
                      // seguinte e enviado para o teclado virtual (e nao
                      // para o campo de texto, que fecharia a busca).
                      keyRefs.current[r]?.[c]?.focus({ preventScroll: true })
                    }
                  }}
                >
                  {key.kind === 'mic' ? (
                    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                      <path
                        d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 0 0-7 0v5A3.5 3.5 0 0 0 12 15m6-3.5a6 6 0 0 1-12 0M12 18v3"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  ) : key.kind === 'backspace' ? (
                    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                      <path
                        d="M9 5h11v14H9L3 12zM17 9l-5 6M12 9l5 6"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  ) : (
                    label
                  )}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
