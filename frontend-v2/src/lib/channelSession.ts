/**
 * Sessao de canal: abre e fecha um canal, mantendo o app Kotlin
 * sincronizado.
 *
 * O catalogo da v2 tem, por canal, uma URL "redirect" (`href`) e uma tag
 * `<iframe>` pronta. Isso determina o TIPO do canal, que o Kotlin usa
 * para decidir o que fazer:
 *
 *   - `redirect` -> o WebView navega para a URL externa do canal. E o
 *                   que a v2 faz: o card e um link (`<a href>`), e o
 *                   Kotlin intercepta o popup e navega o WebView
 *                   principal. Como o tipo e `redirect`, o Kotlin arma
 *                   a injecao de scripts (`setPendingScriptInjection`)
 *                   e injeta na pagina que carregar.
 *   - `iframe`   -> o player abriria DENTRO do app (modal). A v2 nao
 *                   usa esse modo, mas o tipo continua valido para
 *                   quem quiser.
 *   - `mixed`    -> os dois.
 *
 * O catalogo do embedcanais tem os dois campos para TODOS os canais, e
 * apontam para a mesma URL (`.../index.php?canal=<slug>`). Como a v2
 * navega o WebView (nao abre player embutido), o tipo e `redirect`.
 */

import { EmbedcanaisChannel } from './parseEmbedcanais.js'
import { PairChannelPayload } from './pairing.js'

/** Tipo de canal, no vocabulario do app Kotlin. */
export type ChannelType = 'iframe' | 'redirect' | 'mixed'

/**
 * Extrai a URL do `src` de uma tag `<iframe>`.
 *
 * O catalogo traz a tag pronta (ex.:
 * `<iframe src="https://.../index.php?canal=globo" ...>`), entao o
 * `src` e lido do texto - sem `DOMParser` (funciona em Node e no
 * browser).
 */
export function iframeSrc(iframe: string): string {
  if (!iframe) return ''
  const match = iframe.match(/\bsrc\s*=\s*["']([^"']+)["']/i)
  return match ? match[1] : ''
}

/**
 * Descobre o tipo do canal a partir do catalogo.
 *
 * Com `href` -> `redirect` (o WebView navega para a pagina do canal).
 * Sem `href`, mas com iframe -> `iframe`.
 * Sem nenhum dos dois -> `redirect` (o app ainda tenta abrir).
 */
export function channelTypeOf(channel: EmbedcanaisChannel): ChannelType {
  if (channel.href) return 'redirect'
  if (iframeSrc(channel.iframe)) return 'iframe'
  return 'redirect'
}

/**
 * URL do canal - a que o WebView navega e a que os scripts casam.
 *
 * A `href` do catalogo e a pagina do canal (o mesmo endereco que o
 * `<iframe>` do catalogo aponta, com barra final).
 */
export function playerUrlOf(channel: EmbedcanaisChannel): string {
  return channel.href || iframeSrc(channel.iframe) || ''
}

/**
 * Identificador do canal.
 *
 * O Kotlin trata o id como `String` (`json.getString("id")`), e o
 * catalogo usa id numerico. O slug e mais legivel, e o id numerico
 * entra na chave porque o slug `tnt` aparece em duas categorias.
 */
export function channelKeyOf(channel: EmbedcanaisChannel): string {
  return `${channel.id}-${channel.slug}`
}

/* ------------------------------------------------------------------ *
 * Pareamento: o canal como VIAJA para o outro aparelho
 * ------------------------------------------------------------------ */

/**
 * Canal como vai no pareamento (`POST /play`).
 *
 * ## Por que a URL viaja (e o id nao basta)
 *
 * O par nao compartilha catalogo: um aparelho pode estar apontado
 * para `/channels` (v1), outro para `/v2/channels` (v2) - os ids sao
 * de sites diferentes e nao significam nada um para o outro. O que
 * ABRE o canal em qualquer aparelho e a URL do player.
 *
 * Por isso o payload leva nome + URL, e o id (a chave local) entra
 * apenas como ajuda: se o destino tiver o MESMO canal no catalogo
 * dele, casa pelo id/href e usa a entrada local.
 *
 * O id aqui e a chave local (`channelKeyOf`, `${id}-${slug}`): o valor
 * numerico puro seria ambiguo entre catalogos diferentes (o id 12 da v1
 * nao e o id 12 da v2). O destino casa pela URL primeiro, e so usa o
 * id quando os dois aparelhos tem o MESMO catalogo.
 */
export function pairChannelOf(channel: EmbedcanaisChannel): PairChannelPayload {
  return {
    id: channelKeyOf(channel),
    name: channel.name,
    url: playerUrlOf(channel),
    type: channelTypeOf(channel),
  }
}

/**
 * Canal recebido de outro aparelho como entrada do catalogo LOCAL.
 *
 * O destino pode nao ter esse canal (catalogo diferente) - o endereco
 * que veio no payload e o suficiente para tocar: devolve um canal
 * sintetico, com o mesmo caminho de abertura de um canal local
 * (`openChannel` emite `scripts:loaded` + `channel:clicked` - sem eles
 * o app Kotlin nao indexa script nenhum e o usuario fica preso no
 * canal).
 *
 * @returns o canal, ou null se o payload nao trouxe endereco.
 */
export function channelFromPair(channel: PairChannelPayload): EmbedcanaisChannel | null {
  const url = typeof channel.url === 'string' ? channel.url.trim() : ''
  if (!url) return null

  // O slug entra na CHAVE (`channelKeyOf` = `${id}-${slug}`): com o
  // id 0, e ele que diferencia um canal recebido de outro.
  const key = String(channel.id ?? channel.name ?? 'canal')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 24) || 'canal'

  return {
    id: 0,
    slug: `pair-${key}`,
    name: channel.name || 'Canal',
    category: '',
    href: url,
    image: '',
    iframe: '',
  }
}
