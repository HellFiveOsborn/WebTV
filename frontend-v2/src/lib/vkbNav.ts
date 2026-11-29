/**
 * Navegacao do teclado virtual pelo controle remoto (D-pad).
 *
 * Modulo PURO (sem React, sem DOM): a logica fica isolada para poder
 * ser testada em Node - ver `tests/vkbNav.test.mjs`.
 *
 * O teclado tem duas areas de foco:
 *
 *   - a GRADE de teclas (letras/numeros/simbolos);
 *   - o BOTAO "Recolher teclado", no cabecalho (acima da grade).
 *
 * Regras:
 *   - subir a partir da PRIMEIRA linha da grade vai para o botao de
 *     recolher (e o unico alvo acima do teclado);
 *   - descer do botao de recolher devolve o foco para a grade;
 *   - esquerda/direita andam dentro da linha; na borda o foco PARA
 *     (nunca "da a volta" - no controle remoto isso parece um bug);
 *   - subir/descer preservam a coluna quando a linha de destino e menor.
 */

/** Direcao do D-pad. */
export type VkbDirection = 'up' | 'down' | 'left' | 'right'

/** Estado da selecao do teclado virtual. */
export interface VkbSelection {
  /** true = o foco esta no botao "Recolher teclado" (no cabecalho). */
  onHide: boolean
  /** Linha ativa da grade (0 = primeira linha). */
  row: number
  /** Coluna ativa da grade. */
  col: number
}

/** Selecao inicial: a primeira tecla da primeira linha. */
export const VKB_INITIAL_SELECTION: VkbSelection = { onHide: false, row: 0, col: 0 }

/** Limita um valor ao intervalo [min, max]. */
function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

/**
 * Move a selecao do teclado virtual.
 *
 * @param current Selecao atual.
 * @param direction Direcao do D-pad.
 * @param rowLengths Quantidade de teclas de cada linha da grade.
 * @returns A nova selecao (a mesma quando o movimento nao e possivel).
 */
export function moveVkbSelection(
  current: VkbSelection,
  direction: VkbDirection,
  rowLengths: readonly number[],
): VkbSelection {
  if (rowLengths.length === 0) return current

  /*
   * O botao de recolher esta SOZINHO no cabecalho: a unica saida e
   * descer de volta para a grade.
   */
  if (current.onHide) {
    if (direction === 'down') return { ...current, onHide: false }
    return current
  }

  const row = clamp(current.row, 0, rowLengths.length - 1)
  const width = Math.max(1, rowLengths[row])
  const col = clamp(current.col, 0, width - 1)

  switch (direction) {
    case 'left':
      return { onHide: false, row, col: Math.max(0, col - 1) }

    case 'right':
      return { onHide: false, row, col: Math.min(width - 1, col + 1) }

    case 'up':
      // Da primeira linha para cima: o botao de recolher o teclado.
      if (row === 0) return { onHide: true, row, col }
      return {
        onHide: false,
        row: row - 1,
        col: clamp(col, 0, Math.max(0, rowLengths[row - 1] - 1)),
      }

    case 'down': {
      if (row === rowLengths.length - 1) return { onHide: false, row, col }
      return {
        onHide: false,
        row: row + 1,
        col: clamp(col, 0, Math.max(0, rowLengths[row + 1] - 1)),
      }
    }
  }
}
