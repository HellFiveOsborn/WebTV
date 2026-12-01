/**
 * Bloqueio de selecao de texto e de arrasto (fantasma).
 *
 * ## Por que existe
 *
 * A navegacao do app e por D-pad/controle, nao por mouse. Num toque
 * desajeitado (ou num arrasto de polegar no controle), o browser entra
 * em modo de selecao: o texto ganha um highlight azul, a rolagem
 * trava e o foco some da interface. Pior e o ARRASTO - o browser monta
 * um "fantasma" do que esta sob o cursor. O card do canal e um `<a
 * href>`, entao arrastar um card gerava um fantasma com o nome do canal
 * e a URL; e na WebView do Android esse arrasto pode virar
 * navegacao/arquivo, jogando o usuario FORA do app no meio da sessao.
 *
 * Ou seja: os dois comportamentos sao de MOUSE. O app nao tem mouse.
 *
 * ## Como bloqueia
 *
 * Dois mecanismos, em camadas:
 *
 *   1. CSS (`styles.css`): `user-select: none` no documento e
 *      `-webkit-user-drag: none` em imagens e links. Cobre o caso
 *      comum sem custo de runtime.
 *   2. Este modulo: `selectstart` e `dragstart` em CAPTURA no document,
 *      com `preventDefault()`. Rede de seguranca para a WebView, onde o
 *      CSS de selecao as vezes nao pega (nos injetados, <video> e
 *      variações antigas do Chromium do Android TV).
 *
 * Capture (`true`) e obrigatorio nos dois: em capture o listener roda
 * antes dos handlers da interface e antes do default do browser. Sem
 * isso, um handler interno poderia reabilitar a selecao.
 *
 * ## As excecoes
 *
 * **Selecao de texto** volta em `<input>`, `<textarea>`, `<select>` e
 * `[contenteditable]`: o campo de busca e o campo de URL da API sao
 * `<input>` - sem edicao nao da para corrigir um endereco digitado
 * errado. O teste e no ALVO e nos seus ancestrais (`closest`), porque o
 * `selectstart` nasce no no de texto filho do input.
 *
 * **Arrasto** nao tem excecao: o app nao tem recurso nenhum de
 * arrastar (nada com `draggable`), entao todo `dragstart` e acidente.
 * Ver `onDragStart`.
 *
 * O modulo nao importa NADA de proposito: assim compila isolado para os
 * testes em Node (tests/noDragSelect.test.mjs).
 */

/** Flag de idempotencia (instalar duas vezes nao duplica listeners). */
interface NoDragSelectGlobal {
  __webtvNoDragSelect?: boolean
}

/** Alvo de evento no formato minimo que o modulo precisa. */
interface EventTargetLike {
  tagName?: unknown
  isContentEditable?: unknown
  closest?: unknown
}

/** Evento no formato minimo que o modulo precisa. */
interface EventLike {
  target?: unknown
  preventDefault?: unknown
}

/** Tags de campo editavel. */
const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

/** Seletor dos lugares onde selecionar texto continua valendo. */
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]'

/**
 * Le a tag do alvo, ou '' se nao for um elemento.
 *
 * @param {unknown} target
 * @returns {string}
 */
function tagOf(target: unknown): string {
  const tag = (target as EventTargetLike | null)?.tagName
  return typeof tag === 'string' ? tag.toUpperCase() : ''
}

/**
 * true se o alvo (ou um ancestral) e campo editavel.
 *
 * @param {unknown} target
 * @returns {boolean}
 */
function isEditable(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as EventTargetLike

  if (el.isContentEditable === true) return true
  if (EDITABLE_TAGS.has(tagOf(el))) return true

  if (typeof el.closest === 'function') {
    return Boolean((el.closest as (selector: string) => unknown)(EDITABLE_SELECTOR))
  }
  return false
}

/**
 * Cancela o comeco de uma selecao de texto.
 *
 * @param {EventLike} event
 */
function onSelectStart(event: EventLike): void {
  if (isEditable(event.target)) return
  if (typeof event.preventDefault === 'function') event.preventDefault()
}

/**
 * Cancela QUALQUER arrasto - o fantasma que segue o cursor.
 *
 * Sem excecao de alvo, e de proposito. O app nao tem UM recurso de
 * arrastar (nao ha lista reordenavel, nada com `draggable`): todo
 * `dragstart` que acontece aqui e acidente de mouse. E a lista de
 * acidentes e maior do que parece:
 *
 *   - `<a>`    -> fantasma com o nome do canal e a URL (o card INTEIRO
 *                  e um link, foi assim que o defeito apareceu);
 *   - `<img>`  -> fantasma da imagem, so o logo;
 *   - texto    -> fantasma do texto selecionado.
 *
 * Manter uma lista de tags permitidas seria uma lista para manter e
 * para esquecer. Bloqueia tudo; se um dia o app ganhar arrasto de
 * verdade, e aqui que entra a excecao - com teste.
 *
 * @param {EventLike} event
 */
function onDragStart(event: EventLike): void {
  if (typeof event.preventDefault === 'function') event.preventDefault()
}

/**
 * Instala os bloqueios. Idempotente: a segunda chamada nao faz nada
 * (o React StrictMode e o hot reload remontam o app).
 *
 * @returns {boolean} true se instalou agora, false se ja estava
 */
export function installNoDragSelect(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    // Ambiente sem DOM (teste em Node ou SSR): nada a instalar.
    return false
  }

  const globals = window as unknown as NoDragSelectGlobal
  if (globals.__webtvNoDragSelect) return false
  globals.__webtvNoDragSelect = true

  document.addEventListener('selectstart', onSelectStart as EventListener, true)
  document.addEventListener('dragstart', onDragStart as EventListener, true)
  return true
}