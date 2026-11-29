/**
 * Script de injecao: dados do canal para a faixa de informacoes.
 *
 * ## O que ele faz
 *
 * Nada alem de definir `window.__webtv_channel_info` com o nome e o logo do
 * canal aberto. E um **prefixo**: o app o injeta no documento principal e o
 * script de player que vem depois le esses dados.
 *
 * ## Para que serve
 *
 * A faixa de informacoes (logo + nome do canal + horario, aberta pelo OK do
 * controle) existe em dois scripts:
 *
 * - no player simples do **EmbedDeCanais** (`simplePlayerScript.ts`), o
 *   prefixo viaja embutido no proprio codigo do player;
 * - no **rdcanais v2** (`frontend/docs/scripts/rdcanais-v2-replace-content.js`)
 *   a pagina do player e um iframe cross-origin em host rotativo
 *   (`temperosdatia.site`, `mastruzcomleite.site`): la so existe o slug.
 *
 * Para o rdcanais o prefixo precisa rodar no **parent** (`rdcanais.cc` /
 * `embedzaum.st`), que e o documento principal. O script do parent le
 * `__webtv_channel_info` e repassa ao iframe por `postMessage`
 * (`{source:'webtv', type:'channel-info'}`).
 *
 * ## Por que nao embutir no script do rdcanais
 *
 * O rdcanais v2 vem do Gist (indexado por dominio), nao do bundle da v2: nao
 * ha como personalizar o codigo por canal. Um script a parte indexado por
 * `channelIds` e o caminho rotation-proof do Kotlin - o mesmo que o
 * `simplePlayerScript` usa.
 */

/** Id do script (usado pelo Kotlin na deduplicacao). */
export const CHANNEL_INFO_SCRIPT_ID = 'webtv-channel-info'

/** Nome legivel (aparece no log de injecao do app). */
export const CHANNEL_INFO_SCRIPT_NAME = 'WebTV - Dados do canal (faixa de info)'

/**
 * Dados do canal para a faixa de informacoes.
 */
export interface ChannelInfoScriptChannel {
  /** Nome do canal como aparece no catalogo. */
  name?: string
  /** URL do logo do canal. */
  image?: string
}

/**
 * Serializa os dados sem deixar caracteres que quebram parsers antigos de
 * WebView (`<`, `>`, U+2028, U+2029).
 */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * Monta o prefixo que define `window.__webtv_channel_info`.
 *
 * Sem canal util, devolve string vazia - o chamador simplesmente nao empurra
 * o script (nao ha o que anunciar).
 */
export function channelInfoScript(channel?: ChannelInfoScriptChannel): string {
  if (!channel) return ''

  const name = String(channel.name ?? '').trim()
  const image = String(channel.image ?? '').trim()
  if (!name && !image) return ''

  return 'window.__webtv_channel_info = ' + jsonForScript({ name, image }) + ';\n'
}