import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { getOverlayRoot } from '../lib/overlayRoot'

/** Tipo do aviso: o que está acontecendo com os canais. */
export type StatusToastKind = 'loading' | 'error' | 'info'

interface StatusToastProps {
  kind: StatusToastKind
  /** Texto do aviso (o problema e a saída, não o jargão). */
  message: string
  /**
   * Tempo até o aviso desaparecer sozinho, em ms.
   *
   * `null` (ou omitido) = fica até o pai remover. É o caso do
   * "carregando": ele não é um aviso que passou, é um estado em curso
   * - tirar da tela por timer seria esconder informação útil.
   */
  durationMs?: number | null
  /** Chamado quando o tempo acaba (o pai limpa o estado). */
  onDismiss?: () => void
}

/**
 * Ícone de carregando: anel girando (arco aberto).
 *
 * O anel É o ícone - não tem um segundo elemento dentro dele. A
 * tentativa anterior era o anel de 20px em volta de um ícone de canal
 * de 12px: geometricamente apertado (2.2px de traço num raio de 7.9px),
 * então qualquer desalinhamento de 1px já fazia os dois se sobrepôr.
 *
 * Sem o elemento de dentro, o anel gira sozinho e não tem com o que
 * colidir. O "que está carregando" já vem do texto ao lado.
 */
function LoadingIcon() {
  return (
    <svg
      className="status-toast-spinner"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="9.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeDasharray="30 60"
      />
    </svg>
  )
}

/** Ícone de erro: círculo com exclamação. */
function ErrorIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <circle
        cx="12"
        cy="12"
        r="8.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path
        d="M12 7.6v5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle cx="12" cy="16.2" r="1.1" fill="currentColor" />
    </svg>
  )
}

/**
 * Ícone informativo: tela com o "play".
 *
 * É o canal que chegou de outro dispositivo (pareamento). Um aviso
 * comum, sem cor de estado: a cor de estado mentiria - não há erro,
 * nem carregamento.
 */
function InfoIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <rect
        x="2.5"
        y="5"
        width="19"
        height="14"
        rx="3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path d="M10.2 9.6v4.8l4.3-2.4z" fill="currentColor" />
    </svg>
  )
}

/**
 * Aviso de status dos canais: pílula no canto inferior esquerdo.
 *
 * ## Por que existe
 *
 * Antes o aviso era um `<p className="status">` no meio do conteúdo:
 * ele empurrava a linha do Top 10 para baixo, aparecia no lugar
 * errado (o alto da página, longe de onde o usuário está olhando) e
 * nunca saía - o erro ficava grudado na tela para sempre.
 *
 * Agora é um aviso flutuante: não ocupa lugar no layout, fica no
 * canto onde o olho já pousa para procurar notíça do sistema, e
 * desaparece sozinho depois de comunicar.
 *
 * ## Não rouba o foco
 *
 * `pointer-events: none` e nenhum `data-dpad-item`: o aviso nunca é
 * alvo do D-pad - navegar com o controle não pode parar num aviso.
 * Ainda assim ele é anunciado por leitor de tela (região viva).
 *
 * ## Camadas
 *
 * `z-index` 55: acima da barra superior (50) e do conteúdo, abaixo da
 * busca (60), do mosaico (60) e dos modais (200). Enquanto uma camada
 * modal estiver aberta o aviso fica atrás dela - o que é correto: a
 * pesquisa é a tarefa, não o status da rede.
 */
export function StatusToast({
  kind,
  message,
  durationMs = null,
  onDismiss,
}: StatusToastProps) {
  useEffect(() => {
    if (durationMs == null) return
    const timer = setTimeout(() => onDismiss?.(), durationMs)
    return () => clearTimeout(timer)
  }, [durationMs, onDismiss, message])

  return createPortal(
    <div
      className={`status-toast status-toast-${kind}`}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live={kind === 'error' ? 'assertive' : 'polite'}
    >
      <span className="status-toast-icon">
        {kind === 'loading' ? (
          <LoadingIcon />
        ) : kind === 'error' ? (
          <ErrorIcon />
        ) : (
          <InfoIcon />
        )}
      </span>
      <span className="status-toast-text">{message}</span>
    </div>,
    getOverlayRoot(),
  )
}