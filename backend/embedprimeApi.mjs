/**
 * Catalogo v2 - API JSON do EmbedPrime (`embedprime.lat`).
 *
 * ## Por que existe
 *
 * O catalogo v2 anterior raspava o HTML de `embedcanais.online`
 * (`backend/catalogApi.mjs` + `shared/parseEmbedcanais.mjs`). O
 * EmbedPrime expoe API JSON publica (`/api/canais`, `/api/jogos`, com
 * `Access-Control-Allow-Origin: *`), entao o v2 passa a consumi-la
 * direto — sem raspagem e sem depender de HTML. O backend continua no
 * meio do caminho para normalizar o schema, aplicar cache e sair com
 * CORS liberado, publicado em `/v2`.
 *
 * ## Contrato (MESMO schema do v1/v3)
 *
 *   https://webtv-api.netlify.app/v2/channels
 *
 *   id       -> sequencial 1..N (ordem da lista; o ranking usa a ordem)
 *   slug     -> `slug` do canal (ex.: "bandsports")
 *   name     -> `nome`
 *   category -> `categoria` (ex.: "Canais | Esportes")
 *   href     -> `player` (pagina de embed `https://embedprime.lat/e/?canal=...`)
 *   image    -> `logo`
 *   iframe   -> tag <iframe> montada a partir do href
 *
 * ## Jogos como categoria
 *
 * `/api/jogos` devolve os jogos (futebol ao vivo/agendados) day-by-day.
 * Cada jogo entra no catalogo como um item da categoria **`Jogos`**,
 * anexada depois das categorias de canais:
 *
 *   name     -> "<time1> x <time2>"
 *   slug     -> `game_slug`
 *   category -> "Jogos"
 *   href     -> `player` (`https://embedprime.lat/e/?e=<game_slug>`)
 *   image    -> `capa1` (escudo do primeiro time)
 *
 * A lista de jogos e dinamica (varia por dia/status): se o endpoint
 * falhar ou vier vazio, o catalogo sai so com canais, sem a categoria.
 *
 * ## Rotas
 *
 *   GET /v2                -> catalogo completo (JSON)
 *   GET /v2/channels       -> catalogo completo (JSON)
 *   GET /v2/channels?fresh=1 -> ignora o cache e re-busca a API
 *   GET /v2/health         -> status do servico
 *   OPTIONS *              -> preflight (204 + headers CORS)
 */

import { CORS_HEADERS, USER_AGENT, createCatalogCache } from './catalogApi.mjs'

// Reexportados para as Netlify Functions montarem a resposta sem
// precisar importar o modulo de infraestrutura tambem.
export { CORS_HEADERS, USER_AGENT }

/** Cache do catalogo, para as Functions nao importarem a infraestrutura. */
export { createCatalogCache as createEmbedprimeCatalogCache }

/** Base da API do EmbedPrime (sem barra final; `EMBEDPRIME_BASE_URL` troca). */
export const EMBEDPRIME_BASE_URL = String(
  process.env.EMBEDPRIME_BASE_URL || 'https://embedprime.lat',
).replace(/\/+$/, '')

/** Origem exibida no campo `source` da resposta (host padrao do painel). */
export const EMBEDPRIME_SOURCE_URL = 'https://embedprime.lat/'

/** Categoria sintetica dos jogos de `/api/jogos`. */
export const JOGOS_CATEGORY = 'Jogos'

/**
 * Categoria adulta pelo nome — incluindo a grafia errada da API.
 *
 * A lista traz `"Canais | Abultos"` (sic) em vez de "Adultos": sem o
 * `abult` no padrão, a categoria passava pelo filtro. O teste é só no
 * nome da categoria (nunca no nome do canal — "Adult Swim" fica).
 */
const ADULT_CATEGORY = /abult|adult|\+18/i

/**
 * @param {string} categoryName nome da categoria do canal
 * @returns {boolean} true se a categoria deve ficar fora do catalogo
 */
export function isAdultCategory(categoryName) {
  return ADULT_CATEGORY.test(String(categoryName || ''))
}

/** Prefixo publico das rotas v2. */
export const EMBEDPRIME_PREFIX = '/v2'

/**
 * Origem exibida no campo `source`, derivada da base em uso.
 *
 * @param {string} [baseUrl] base da API (default: `EMBEDPRIME_BASE_URL`)
 * @returns {string}
 */
export function embedprimeSourceUrl(baseUrl = EMBEDPRIME_BASE_URL) {
  try {
    return new URL(baseUrl).origin + '/'
  } catch {
    return EMBEDPRIME_SOURCE_URL
  }
}

/**
 * Monta a URL de um endpoint da API a partir da base.
 *
 * @param {string} path ex.: '/api/canais'
 * @param {string} [baseUrl] base da API (default: `EMBEDPRIME_BASE_URL`)
 * @returns {string}
 */
export function embedprimeUrl(path, baseUrl = EMBEDPRIME_BASE_URL) {
  return `${String(baseUrl).replace(/\/+$/, '')}${path}`
}

/** Endpoint com a lista de canais. */
export const EMBEDPRIME_CHANNELS_URL = embedprimeUrl('/api/canais')

/** Endpoint com a lista de jogos (futebol). */
export const EMBEDPRIME_GAMES_URL = embedprimeUrl('/api/jogos')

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

/** Texto limpo (trim) ou string vazia para valores nao-string. */
function cleanText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Converte as respostas de `/api/canais` e `/api/jogos` no contrato do catalogo.
 *
 * @param {object} payload
 * @param {unknown} [payload.channelsPayload] resposta de `/api/canais` (array)
 * @param {unknown} [payload.gamesPayload] resposta de `/api/jogos` (array, opcional)
 * @returns {{channels: object[], categories: string[], categoryOrder: string[], categoryLabels: Record<string, string>}}
 */
export function mapEmbedprimeCatalog({ channelsPayload, gamesPayload } = {}) {
  if (!Array.isArray(channelsPayload)) throw new Error('upstream sem a lista de canais')

  const seen = new Set()
  const channels = []
  const categoryOrder = []

  const noteCategory = category => {
    if (!categoryOrder.includes(category)) categoryOrder.push(category)
  }

  for (const raw of channelsPayload) {
    const name = cleanText(raw?.nome)
    const slug = cleanText(raw?.slug) || (raw?.id != null ? String(raw.id).trim() : '')
    const href = cleanText(raw?.player)
    if (!name || !slug || !href || seen.has(slug)) continue

    const category = cleanText(raw?.categoria) || 'Outros'
    if (isAdultCategory(category)) continue

    seen.add(slug)
    noteCategory(category)

    channels.push({
      id: channels.length + 1,
      slug,
      name,
      category,
      href,
      image: cleanText(raw?.logo),
      iframe: buildIframe(href),
    })
  }

  if (channels.length === 0) throw new Error('upstream sem canais jogaveis')

  // Jogos entram como categoria propria, depois das categorias de canais.
  let gamesCount = 0
  if (Array.isArray(gamesPayload)) {
    for (const raw of gamesPayload) {
      const team1 = cleanText(raw?.time1)
      const team2 = cleanText(raw?.time2)
      const slug = cleanText(raw?.game_slug) || (raw?.id != null ? String(raw.id).trim() : '')
      const href = cleanText(raw?.player)
      if (!team1 || !team2 || !slug || !href || seen.has(slug)) continue

      seen.add(slug)
      gamesCount++
      channels.push({
        id: channels.length + 1,
        slug,
        name: `${team1} x ${team2}`,
        category: JOGOS_CATEGORY,
        href,
        image: cleanText(raw?.capa1),
        iframe: buildIframe(href),
      })
    }
  }
  if (gamesCount > 0) noteCategory(JOGOS_CATEGORY)

  return { channels, categories: [...categoryOrder], categoryOrder, categoryLabels: {} }
}

/**
 * Busca e converte o catalogo v2.
 *
 * As duas requisicoes sao paralelas. Se a lista de jogos falhar, o
 * catalogo ainda e montado so com canais (a categoria `Jogos` some).
 *
 * @param {object} [options]
 * @param {number} [options.timeoutMs]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.baseUrl] base da API (default: `EMBEDPRIME_BASE_URL`)
 */
export async function fetchEmbedprimeCatalog({
  timeoutMs = 15000,
  fetchImpl = fetch,
  baseUrl = EMBEDPRIME_BASE_URL,
} = {}) {
  const [channelsPayload, gamesPayload] = await Promise.all([
    fetchJson({ url: embedprimeUrl('/api/canais', baseUrl), timeoutMs, fetchImpl }),
    fetchJson({ url: embedprimeUrl('/api/jogos', baseUrl), timeoutMs, fetchImpl }).catch(() => null),
  ])

  return mapEmbedprimeCatalog({ channelsPayload, gamesPayload })
}

/**
 * Monta o corpo JSON de `/v2/channels` (mesmo schema do v1/v3).
 *
 * @param {object} catalog
 * @param {object} options
 * @param {boolean} options.cached
 * @param {string} options.baseUrl
 * @param {boolean} [options.stale]
 * @param {string} [options.warning]
 * @param {string} [options.generatedAt]
 */
function buildCatalogBody(catalog, { cached, baseUrl, stale = false, warning = '', generatedAt }) {
  const body = {
    generatedAt: generatedAt || new Date().toISOString(),
    source: embedprimeSourceUrl(baseUrl),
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
 * @param {string} [options.baseUrl] base da API (default: `EMBEDPRIME_BASE_URL`)
 * @returns {Promise<{status: number, body: object}>}
 */
export async function embedprimeChannelsResponse({
  cache,
  force = false,
  timeoutMs = 15000,
  fetchImpl = fetch,
  baseUrl = EMBEDPRIME_BASE_URL,
}) {
  if (!force && cache.isFresh()) {
    return { status: 200, body: buildCatalogBody(cache.peek(), { cached: true, baseUrl }) }
  }

  try {
    const catalog = await fetchEmbedprimeCatalog({ timeoutMs, fetchImpl, baseUrl })
    cache.store(catalog)
    return { status: 200, body: buildCatalogBody(catalog, { cached: false, baseUrl }) }
  } catch (err) {
    // Cache stale como fallback: melhor um catalogo antigo do que 502.
    const stale = cache.peek()
    if (stale) {
      return {
        status: 200,
        body: buildCatalogBody(stale, {
          cached: true,
          baseUrl,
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
 * @param {string} [options.baseUrl] base da API (default: `EMBEDPRIME_BASE_URL`)
 */
export function embedprimeHealthResponse({ cache, baseUrl = EMBEDPRIME_BASE_URL }) {
  const catalog = cache.peek()

  return {
    status: 200,
    body: {
      ok: true,
      source: embedprimeSourceUrl(baseUrl),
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
 * @param {string} [options.prefix] prefixo das rotas ('/v2')
 * @param {string} [options.baseUrl] base da API (default: `EMBEDPRIME_BASE_URL`)
 */
export async function handleEmbedprimeRequest({
  method,
  url,
  cache,
  timeoutMs = 15000,
  fetchImpl = fetch,
  prefix = EMBEDPRIME_PREFIX,
  baseUrl = EMBEDPRIME_BASE_URL,
}) {
  const pathname = url.pathname.replace(/\/+$/, '') || '/'
  const channelsPath = prefix
  const channelsAlias = `${prefix}/channels`
  const healthPath = `${prefix}/health`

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

  // `/v2` e `/v2/channels` devolvem o mesmo catalogo.
  if (pathname === channelsPath || pathname === channelsAlias) {
    const force = url.searchParams.get('fresh') === '1'
    const { status, body } = await embedprimeChannelsResponse({
      cache,
      force,
      timeoutMs,
      fetchImpl,
      baseUrl,
    })
    return { status, body, headers: { ...CORS_HEADERS } }
  }

  if (pathname === healthPath) {
    const { status, body } = embedprimeHealthResponse({ cache, baseUrl })
    return { status, body, headers: { ...CORS_HEADERS } }
  }

  return {
    status: 404,
    body: { error: 'rota nao encontrada' },
    headers: { ...CORS_HEADERS },
  }
}
