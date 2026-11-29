/**
 * Catalogo v2 - fonte `https://api.reidoscanais.im/`.
 *
 * ## Por que existe
 *
 * O catalogo v1 (`embedcanais.online`) e raspado de HTML e esta atras de
 * uma protecao Cloudflare que desafia IPs de datacenter. A Function da
 * Netlify roda na AWS e recebe 403 do upstream - o `/channels` responde
 * 502 desde que foi migrado.
 *
 * A API do Rei dos Canais e JSON publico, com `Access-Control-Allow-Origin: *`
 * e cache de 60s, e responde de datacenter. Ela vira a fonte do catalogo v2,
 * publicada no MESMO backend da Netlify em `/v2`.
 *
 * ## Contrato
 *
 * A resposta mantem EXATAMENTE o schema do catalogo v1 (o mesmo que o
 * frontend v2 consome). Assim o app so precisa trocar a base da API:
 *
 *   https://webtv-api.netlify.app       -> catalogo v1 (embedcanais)
 *   https://webtv-api.netlify.app/v2    -> catalogo v2 (reidoscanais)
 *
 * O app acrescenta `/channels` a base (`lib/apiUrl.ts`), entao o endpoint
 * efetivo e `/v2/channels`. Por conveniencia, `/v2` e `/v2/` devolvem o
 * mesmo catalogo.
 *
 * ## Mapeamento (API -> contrato)
 *
 *   id       -> sequencial 1..N (ordem da API; o ranking usa a ordem)
 *   slug     -> `id` da API (ex.: "adultswim")
 *   name     -> `name`
 *   category -> `category`
 *   href     -> `embeds[0].embed_url`
 *   image    -> `logo_url`
 *   iframe   -> tag <iframe> montada a partir do href
 *
 * Canais sem `embed_url` sao descartados (nao teriam player).
 *
 * ## Rotas
 *
 *   GET /v2                -> catalogo completo (JSON)
 *   GET /v2/channels       -> catalogo completo (JSON)
 *   GET /v2/channels?fresh=1 -> ignora o cache e re-busca a API
 *   GET /v2/health         -> status do servico
 *   OPTIONS *              -> preflight (204 + headers CORS)
 */

import { CORS_HEADERS, USER_AGENT } from './catalogApi.mjs'

/** Origem exibida no campo `source` da resposta. */
export const REIDOSCANAIS_SOURCE_URL = 'https://api.reidoscanais.im/'

/** Endpoint com a lista completa de canais. */
export const REIDOSCANAIS_CHANNELS_URL = 'https://api.reidoscanais.im/channels'

/** Endpoint com as categorias (ordem de exibicao). */
export const REIDOSCANAIS_CATEGORIES_URL = 'https://api.reidoscanais.im/channels/categories'

/** Prefixo publico das rotas v2. */
export const REIDOSCANAIS_PREFIX = '/v2'

/**
 * Busca um JSON da API, com timeout.
 *
 * @param {object} options
 * @param {string} options.url
 * @param {number} options.timeoutMs
 * @param {typeof fetch} [options.fetchImpl]
 * @returns {Promise<unknown>}
 */
async function fetchJson({ url, timeoutMs, fetchImpl = fetch }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      redirect: 'follow',
    })

    if (!res.ok) throw new Error(`upstream respondeu HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Monta a tag <iframe> a partir da URL do embed.
 *
 * O frontend so le o `src` desta tag (`channelSession.iframeSrc`). Como o
 * catalogo v2 sempre preenche `href`, o tipo do canal e `redirect` e a tag
 * fica como compatibilidade de contrato.
 *
 * @param {string} url
 * @returns {string}
 */
function buildIframe(url) {
  const safe = String(url)
    .replace(/"/g, '%22')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
  return `<iframe src="${safe}" allowfullscreen></iframe>`
}

/**
 * Converte a resposta da API do Rei dos Canais no contrato do catalogo.
 *
 * @param {object} payload
 * @param {object} [payload.channelsPayload] resposta de `/channels`
 * @param {object|null} [payload.categoriesPayload] resposta de `/channels/categories`
 * @returns {{channels: object[], categories: string[], categoryOrder: string[], categoryLabels: Record<string, string>}}
 */
export function mapReidoscanaisCatalog({ channelsPayload, categoriesPayload } = {}) {
  if (channelsPayload && channelsPayload.success === false) {
    throw new Error(`upstream: ${channelsPayload.error || 'resposta sem sucesso'}`)
  }

  const list = channelsPayload?.data
  if (!Array.isArray(list)) throw new Error('upstream sem a lista de canais')

  const channels = []
  for (const raw of list) {
    const name = typeof raw?.name === 'string' ? raw.name.trim() : ''
    const slug = raw?.id != null ? String(raw.id).trim() : ''
    if (!name || !slug) continue

    const embed = Array.isArray(raw.embeds)
      ? raw.embeds.find(item => item && typeof item.embed_url === 'string' && item.embed_url.trim())
      : null
    const href = embed ? embed.embed_url.trim() : ''
    if (!href) continue

    const category =
      typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : 'Outros'

    channels.push({
      id: channels.length + 1,
      slug,
      name,
      category,
      href,
      image: typeof raw.logo_url === 'string' ? raw.logo_url.trim() : '',
      iframe: buildIframe(href),
    })
  }

  if (channels.length === 0) throw new Error('upstream sem canais jogaveis')

  // Categorias: a API declara a ordem em `/channels/categories`. Categorias
  // que aparecerem nos canais mas nao estiverem na lista entram no fim, em
  // ordem alfabetica - mesmo comportamento do parser v1.
  const present = new Set(channels.map(channel => channel.category))
  const declared = Array.isArray(categoriesPayload?.data)
    ? categoriesPayload.data
        .map(item => (typeof item?.name === 'string' ? item.name.trim() : ''))
        .filter(Boolean)
    : []

  const categoryOrder = [...new Set(declared)]
  const categories = [
    ...categoryOrder.filter(category => present.has(category)),
    ...[...present]
      .filter(category => !categoryOrder.includes(category))
      .sort((a, b) => a.localeCompare(b, 'pt-BR')),
  ]

  return { channels, categories, categoryOrder, categoryLabels: {} }
}

/**
 * Busca e converte o catalogo v2.
 *
 * As duas requisicoes sao paralelas. Se a lista de categorias falhar, o
 * catalogo ainda e montado com as categorias derivadas dos canais.
 *
 * @param {object} [options]
 * @param {number} [options.timeoutMs]
 * @param {typeof fetch} [options.fetchImpl]
 */
export async function fetchReidoscanaisCatalog({ timeoutMs = 15000, fetchImpl = fetch } = {}) {
  const [channelsPayload, categoriesPayload] = await Promise.all([
    fetchJson({ url: REIDOSCANAIS_CHANNELS_URL, timeoutMs, fetchImpl }),
    fetchJson({ url: REIDOSCANAIS_CATEGORIES_URL, timeoutMs, fetchImpl }).catch(() => null),
  ])

  return mapReidoscanaisCatalog({ channelsPayload, categoriesPayload })
}

/**
 * Monta o corpo JSON de `/v2/channels` (mesmo schema do v1).
 *
 * @param {object} catalog
 * @param {object} options
 * @param {boolean} options.cached
 * @param {boolean} [options.stale]
 * @param {string} [options.warning]
 * @param {string} [options.generatedAt]
 */
function buildCatalogBody(catalog, { cached, stale = false, warning = '', generatedAt }) {
  const body = {
    generatedAt: generatedAt || new Date().toISOString(),
    source: REIDOSCANAIS_SOURCE_URL,
    cached,
    count: catalog.channels.length,
    categories: catalog.categories,
    categoryOrder: catalog.categoryOrder,
    categoryLabels: catalog.categoryLabels,
    channels: catalog.channels,
  }

  if (stale) body.stale = true
  if (warning) body.warning = warning

  return body
}

/**
 * Resposta de `/v2/channels`.
 *
 * @param {object} options
 * @param {ReturnType<import('./catalogApi.mjs').createCatalogCache>} options.cache
 * @param {boolean} [options.force] ignora o cache
 * @param {number} [options.timeoutMs]
 * @param {typeof fetch} [options.fetchImpl]
 * @returns {Promise<{status: number, body: object}>}
 */
export async function reidoscanaisChannelsResponse({
  cache,
  force = false,
  timeoutMs = 15000,
  fetchImpl = fetch,
}) {
  if (!force && cache.isFresh()) {
    return { status: 200, body: buildCatalogBody(cache.peek(), { cached: true }) }
  }

  try {
    const catalog = await fetchReidoscanaisCatalog({ timeoutMs, fetchImpl })
    cache.store(catalog)
    return { status: 200, body: buildCatalogBody(catalog, { cached: false }) }
  } catch (err) {
    // Cache stale como fallback: melhor um catalogo antigo do que 502.
    const stale = cache.peek()
    if (stale) {
      return {
        status: 200,
        body: buildCatalogBody(stale, {
          cached: true,
          stale: true,
          warning: `falha ao atualizar: ${err.message}`,
          generatedAt: new Date(cache.timestamp()).toISOString(),
        }),
      }
    }

    return { status: 502, body: { error: err.message } }
  }
}

/**
 * Resposta de `/v2/health`.
 *
 * @param {object} options
 * @param {ReturnType<import('./catalogApi.mjs').createCatalogCache>} options.cache
 */
export function reidoscanaisHealthResponse({ cache }) {
  const catalog = cache.peek()

  return {
    status: 200,
    body: {
      ok: true,
      source: REIDOSCANAIS_SOURCE_URL,
      cached: Boolean(catalog),
      channels: catalog ? catalog.channels.length : 0,
      cacheAgeMs: catalog ? Date.now() - cache.timestamp() : null,
    },
  }
}

/**
 * Resolve uma requisicao das rotas v2 em `{status, body, headers}`.
 *
 * @param {object} options
 * @param {string} options.method
 * @param {URL} options.url
 * @param {ReturnType<import('./catalogApi.mjs').createCatalogCache>} options.cache
 * @param {number} [options.timeoutMs]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.prefix] prefixo das rotas ('' = raiz, '/v2' = v2)
 */
export async function handleReidoscanaisRequest({
  method,
  url,
  cache,
  prefix = REIDOSCANAIS_PREFIX,
  timeoutMs = 15000,
  fetchImpl = fetch,
}) {
  const pathname = url.pathname.replace(/\/+$/, '') || '/'
  const channelsPath = prefix || '/channels'
  const channelsAlias = prefix ? `${prefix}/channels` : '/v1/channels'
  const healthPath = prefix ? `${prefix}/health` : '/health'

  if (method === 'OPTIONS') {
    return { status: 204, body: null, headers: { ...CORS_HEADERS } }
  }

  if (method !== 'GET') {
    return {
      status: 405,
      body: { error: 'metodo nao permitido' },
      headers: { ...CORS_HEADERS },
    }
  }

  // Com prefixo '/v2': `/v2` e `/v2/channels`. Sem prefixo (raiz):
  // `/channels` e o alias `/v1/channels`.
  if (pathname === channelsPath || pathname === channelsAlias) {
    const force = url.searchParams.get('fresh') === '1'
    const { status, body } = await reidoscanaisChannelsResponse({
      cache,
      force,
      timeoutMs,
      fetchImpl,
    })
    return { status, body, headers: { ...CORS_HEADERS } }
  }

  if (pathname === healthPath) {
    const { status, body } = reidoscanaisHealthResponse({ cache })
    return { status, body, headers: { ...CORS_HEADERS } }
  }

  return {
    status: 404,
    body: { error: 'rota nao encontrada' },
    headers: { ...CORS_HEADERS },
  }
}
