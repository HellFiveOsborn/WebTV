/**
 * Catalogo v3 - lista IPTV do painel HypeTV (`player_api.php`).
 *
 * ## Por que existe
 *
 * Os catalogos v1 (`api.reidoscanais.im`) e v2 (`embedcanais.online`)
 * devolvem paginas de embed: o `href` aponta para um player web. A lista
 * IPTV e diferente - entrega o STREAM DIRETO (`href` = `.m3u8`), o que
 * serve para quem tem player proprio (Hls.js, VLC, ExoPlayer) em vez de
 * iframe.
 *
 * A API do painel e publica e responde JSON com
 * `Access-Control-Allow-Origin` ausente, entao o backend continua no meio
 * do caminho: busca la, converte para o contrato do catalogo e devolve
 * com CORS liberado, publicado em `/v3`.
 *
 * ## Contrato (MESMO schema do v1/v2)
 *
 * A resposta mantem EXATAMENTE os campos de sempre, para o app so trocar
 * a base da API:
 *
 *   https://webtv-api.netlify.app/v3/channels
 *
 *   id       -> sequencial 1..N (ordem da lista; o ranking usa a ordem)
 *   slug     -> `stream_id` da lista (ex.: "784562")
 *   name     -> `name`
 *   category -> nome da categoria (`category_name`), limpo dos enfeites
 *   href     -> URL HLS do canal (`.../live/<user>/<pass>/<id>.m3u8`)
 *   image    -> `stream_icon` (logo)
 *   iframe   -> tag <iframe> montada a partir do href (compatibilidade)
 *
 * ## EPG
 *
 * O painel tem `get_short_epg`/`get_simple_data_table`, mas a grade de
 * programacao NAO entra no v3: o pedido e catalogo (canais, logos e
 * stream). Rotas de EPG ficam fora de proposito.
 *
 * ## Categorias excluidas
 *
 * A lista traz a categoria "ADULTOS +18". Ela sai do catalogo por padrao
 * (`HYPETV_EXCLUDE_CATEGORIES` aceita IDs extras, separados por virgula):
 * o WebTV e um app de TV aberto, nao e lugar de conteudo adulto. Para
 * incluir, aponte a variavel para vazio.
 *
 * ## Credencial
 *
 * A linha de acesso vem na URL (`/api/x/k/<token>/1/player_api.php`).
 * Ela e configuravel por ambiente (`HYPETV_API_URL`) para o painel poder
 * ser trocado sem rebuild do codigo.
 *
 * ## Verificacao humana (Turnstile)
 *
 * O painel passou a exigir Cloudflare Turnstile (`api/humano`) nas rotas
 * `/api/x/k/`: cliente de servidor sem a sessao verificada recebe 403
 * `{"error":"Confirme que você é uma pessoa...","humano":true}` (o
 * navegador resolve o widget e grava o cookie; ver `parseHypetvCookie`).
 * A correcao aqui e operacional, nao quebra-gate: `HYPETV_COOKIE` recebe
 * o header Cookie da sessao verificada do operador e o backend o envia
 * ao painel. Sem ela, o erro nomeia a causa em vez de um 403 generico.
 *
 * ## Rotas
 *
 *   GET /v3                -> catalogo completo (JSON)
 *   GET /v3/channels       -> catalogo completo (JSON)
 *   GET /v3/channels?fresh=1 -> ignora o cache e re-busca a lista
 *   GET /v3/health         -> status do servico
 *   OPTIONS *              -> preflight (204 + headers CORS)
 */

import { CORS_HEADERS, USER_AGENT, createCatalogCache } from './catalogApi.mjs'

// Reexportados para as Netlify Functions montarem a resposta sem
// precisar importar o modulo de infraestrutura tambem.
export { CORS_HEADERS, USER_AGENT }

/** Cache do catalogo, para as Functions nao importarem a infraestrutura. */
export { createCatalogCache as createV3CatalogCache }

/** Origem exibida no campo `source` da resposta (host do painel padrao). */
export const HYPETV_SOURCE_URL = 'https://hypetvbr.com/'

/**
 * Origem exibida no campo `source`, derivada da URL do painel em uso
 * (`HYPETV_API_URL`): trocar o painel por ambiente reflete no catalogo.
 *
 * @param {string} [apiUrl] linha do painel (default: `HYPETV_API_URL`)
 * @returns {string}
 */
export function hypetvSourceUrl(apiUrl = HYPETV_API_URL) {
  try {
    return new URL(apiUrl).origin + '/'
  } catch {
    return HYPETV_SOURCE_URL
  }
}

/**
 * Endpoint `player_api.php` do painel (com usuario/senha na query).
 *
 * Padrao: a linha publica usada hoje. `HYPETV_API_URL` troca painel,
 * usuario ou senha sem mexer no codigo.
 */
export const HYPETV_API_URL =
  process.env.HYPETV_API_URL ||
  'https://hypetvbr.com/api/x/k/cfc467d74225f369b541d032/1/player_api.php?username=-&password=-'

/** Prefixo publico das rotas v3. */
export const HYPETV_PREFIX = '/v3'

/**
 * Categorias que nunca entram no catalogo, por padrao.
 *
 * A lista e uma IPTV completa, incluindo "ADULTOS +18". O padrao tira o
 * que e adulto (adulto/Adult Swim nao casa: o teste e no NOME da
 * categoria, nao no canal).
 */
const ADULT_CATEGORY = /adulto|\+18/i

/**
 * IDs de categoria excluidos por padrao.
 *
 * A regra de nome precisa do `get_live_categories`; quando essa chamada
 * falha o nome nao existe e so o ID salva. O `86` e a categoria
 * "ADULTOS +18" do painel padrao - por isso ele e o default.
 */
const DEFAULT_EXCLUDED_CATEGORIES = '86'

/**
 * IDs de categoria excluidos, alem da regra de nome.
 *
 * @param {string|string[]} [raw] lista separada por virgula (env).
 *   `undefined` (variavel nao definida) usa o default do painel; string
 *   vazia desliga a exclusao por ID (a regra de nome continua valendo).
 * @returns {Set<string>}
 */
export function parseExcludedCategories(raw = process.env.HYPETV_EXCLUDE_CATEGORIES) {
  const value = raw === undefined ? DEFAULT_EXCLUDED_CATEGORIES : raw
  const list = Array.isArray(value) ? value : String(value || '').split(',')
  return new Set(list.map(item => String(item).trim()).filter(Boolean))
}

/**
 * Cookie de sessao verificada do painel, vindo do ambiente.
 *
 * O painel passou a exigir verificacao humana (Cloudflare Turnstile,
 * `api/humano`) nas rotas `/api/x/k/`: sem o cookie emitido apos a
 * verificacao, o `player_api.php` responde 403
 * `{"error":"Confirme que você é uma pessoa para continuar","humano":true}`
 * para qualquer cliente de servidor (Node/Netlify). No navegador o
 * widget resolve e o cookie e gravado pela origem.
 *
 * Este modulo NAO resolve o desafio nem extrai cookie de navegador:
 * quem opera a integracao cola, na variavel `HYPETV_COOKIE`, o header
 * `Cookie:` da propria sessao verificada (o mesmo papel de uma chave
 * de API). Vazio (padrao) = comportamento anterior, com erro claro
 * quando o gate aparece.
 *
 * @param {string} [raw] valor do header Cookie completo (`nome=valor; ...`)
 * @returns {string}
 */
export function parseHypetvCookie(raw = process.env.HYPETV_COOKIE) {
  return String(raw || '').trim()
}

/**
 * Monta a URL de uma action do `player_api.php`.
 *
 * @param {string} action ex.: 'get_live_categories'
 * @returns {string}
 */
export function hypetvApiUrl(action) {
  const url = new URL(HYPETV_API_URL)
  url.searchParams.set('action', action)
  return url.toString()
}

/** Endpoint com as categorias (ordem de exibicao). */
export const HYPETV_CATEGORIES_URL = hypetvApiUrl('get_live_categories')

/** Endpoint com a lista de canais ao vivo. */
export const HYPETV_STREAMS_URL = hypetvApiUrl('get_live_streams')

/**
 * URL HLS do canal, no formato do painel:
 * `.../live/<usuario>/<senha>/<stream_id>.m3u8`.
 *
 * @param {string|number} streamId
 * @param {string} [apiUrl] linha do painel (default: `HYPETV_API_URL`)
 * @returns {string}
 */
export function buildStreamUrl(streamId, apiUrl = HYPETV_API_URL) {
  const url = new URL(apiUrl)
  const username = url.searchParams.get('username') || '-'
  const password = url.searchParams.get('password') || '-'

  const parts = url.pathname.split('/').filter(Boolean)
  const idx = parts.lastIndexOf('player_api.php')
  const base = idx > 0 ? parts.slice(0, idx) : parts.slice(0, -1)

  url.pathname = `/${[...base, 'live', username, password, `${streamId}.m3u8`].join('/')}`
  url.search = ''
  url.hash = ''
  return url.toString()
}

/**
 * Busca um JSON da API, com timeout.
 *
 * @param {object} options
 * @param {string} options.url
 * @param {number} options.timeoutMs
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.cookie] header Cookie da sessao verificada (env)
 * @returns {Promise<unknown>}
 */
async function fetchJson({ url, timeoutMs, fetchImpl = fetch, cookie = parseHypetvCookie() }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const headers = {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    }
    const sessionCookie = parseHypetvCookie(cookie)
    if (sessionCookie) headers.Cookie = sessionCookie

    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers,
      redirect: 'follow',
    })

    if (!res.ok) {
      // Gate de verificacao humana do painel (Turnstile/`api/humano`):
      // 403 `{"error":"Confirme que você é uma pessoa...","humano":true}`.
      // Nao e erro transitorio: sem a sessao verificada, re-tentar nao adianta.
      let humano = false
      try {
        const body = await (typeof res.clone === 'function' ? res.clone() : res).json()
        humano = Boolean(body && (body.humano === true || /pessoa para continuar/i.test(String(body.error || ''))))
      } catch {
        humano = false
      }
      if (humano) {
        throw new Error(
          `upstream respondeu HTTP ${res.status} (verificacao humana/Turnstile do painel: configure HYPETV_COOKIE com a sessao verificada)`,
        )
      }
      throw new Error(`upstream respondeu HTTP ${res.status}`)
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Limpa o nome da categoria dos enfeites da lista.
 *
 * A API devolve coisas como "♦️  GLOBO | REGIONAIS" ou "♦️ CANAIS 24H |
 * SERIES ⭐". No contrato do catalogo o nome e texto corrido: saem os
 * simbolos e as sobras de espaco.
 *
 * @param {string} raw
 * @returns {string}
 */
export function cleanCategoryName(raw) {
  return String(raw || '')
    // Emoji e simbolos decorativos (inclui variantes FE0F e o 2B50).
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2764}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Monta a tag <iframe> a partir da URL do stream.
 *
 * O frontend so le o `src` desta tag. Um `.m3u8` dentro de iframe nao
 * toca sozinho, mas o contrato e o mesmo dos outros catalogos - o app
 * continua sabendo onde esta a midia.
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
 * true se a categoria esta fora do catalogo.
 *
 * @param {string|number} categoryId
 * @param {string} categoryName
 * @param {Set<string>} excluded
 */
export function isExcludedCategory(categoryId, categoryName, excluded) {
  if (excluded.has(String(categoryId))) return true
  return ADULT_CATEGORY.test(cleanCategoryName(categoryName))
}

/**
 * Converte a resposta do `player_api.php` no contrato do catalogo.
 *
 * @param {object} payload
 * @param {Array} [payload.streamsPayload] resposta de `get_live_streams`
 * @param {Array} [payload.categoriesPayload] resposta de `get_live_categories`
 * @param {Set<string>} [payload.excluded]
 * @returns {{channels: object[], categories: string[], categoryOrder: string[], categoryLabels: Record<string, string>}}
 */
export function mapHypetvCatalog({ streamsPayload, categoriesPayload, excluded } = {}) {
  const list = Array.isArray(streamsPayload) ? streamsPayload : null
  if (!list) throw new Error('upstream sem a lista de canais')

  // Sem `excluded` explicito, vale o padrao do painel (categoria adulta).
  const excludedCategories = excluded instanceof Set ? excluded : parseExcludedCategories()

  // id -> nome da categoria, na ordem que a API declara.
  const declared = new Map()
  if (Array.isArray(categoriesPayload)) {
    for (const raw of categoriesPayload) {
      const id = raw?.category_id != null ? String(raw.category_id).trim() : ''
      const name = cleanCategoryName(raw?.category_name)
      if (id && name) declared.set(id, name)
    }
  }

  const seen = new Set()
  const channels = []
  const present = new Set()

  for (const raw of list) {
    const name = typeof raw?.name === 'string' ? raw.name.trim() : ''
    const slug = raw?.stream_id != null ? String(raw.stream_id).trim() : ''
    if (!name || !slug || seen.has(slug)) continue

    const categoryId = typeof raw?.category_id === 'string' ? raw.category_id.trim() : ''
    const categoryName = declared.get(categoryId) || 'Outros'
    if (isExcludedCategory(categoryId, categoryName, excludedCategories)) continue

    seen.add(slug)
    present.add(categoryName)

    const href = buildStreamUrl(slug)

    channels.push({
      id: channels.length + 1,
      slug,
      name,
      category: categoryName,
      href,
      image: typeof raw?.stream_icon === 'string' ? raw.stream_icon.trim() : '',
      iframe: buildIframe(href),
    })
  }

  if (channels.length === 0) throw new Error('upstream sem canais jogaveis')

  // Categorias: a ordem declarada vem de `get_live_categories`. As que
  // aparecerem nos canais mas nao estiverem na lista entram no fim, em
  // ordem alfabetica - mesmo comportamento dos outros catalogos.
  const categoryOrder = [...declared.values()]
  const categories = [
    ...categoryOrder.filter(category => present.has(category)),
    ...[...present]
      .filter(category => !categoryOrder.includes(category))
      .sort((a, b) => a.localeCompare(b, 'pt-BR')),
  ]

  return { channels, categories, categoryOrder, categoryLabels: {} }
}

/**
 * Busca e converte o catalogo v3.
 *
 * As duas requisicoes sao paralelas. Se a lista de categorias falhar, o
 * catalogo ainda e montado com o rotulo "Outros" (o stream continua
 * valido - a categoria e so organizacao).
 *
 * @param {object} [options]
 * @param {number} [options.timeoutMs]
 * @param {Set<string>} [options.excluded]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.cookie] header Cookie da sessao verificada (env)
 */
export async function fetchHypetvCatalog({
  timeoutMs = 15000,
  excluded = parseExcludedCategories(),
  fetchImpl = fetch,
  cookie = parseHypetvCookie(),
} = {}) {
  const [streamsPayload, categoriesPayload] = await Promise.all([
    fetchJson({ url: HYPETV_STREAMS_URL, timeoutMs, fetchImpl, cookie }),
    fetchJson({ url: HYPETV_CATEGORIES_URL, timeoutMs, fetchImpl, cookie }).catch(() => null),
  ])

  return mapHypetvCatalog({ streamsPayload, categoriesPayload, excluded })
}

/**
 * Monta o corpo JSON de `/v3/channels` (mesmo schema do v1/v2).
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
    source: hypetvSourceUrl(),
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
 * Resposta de `/v3/channels`.
 *
 * @param {object} options
 * @param {ReturnType<import('./catalogApi.mjs').createCatalogCache>} options.cache
 * @param {boolean} [options.force] ignora o cache
 * @param {number} [options.timeoutMs]
 * @param {Set<string>} [options.excluded]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.cookie] header Cookie da sessao verificada (env)
 * @returns {Promise<{status: number, body: object}>}
 */
export async function hypetvChannelsResponse({
  cache,
  force = false,
  timeoutMs = 15000,
  excluded = parseExcludedCategories(),
  fetchImpl = fetch,
  cookie = parseHypetvCookie(),
}) {
  if (!force && cache.isFresh()) {
    return { status: 200, body: buildCatalogBody(cache.peek(), { cached: true }) }
  }

  try {
    const catalog = await fetchHypetvCatalog({ timeoutMs, excluded, fetchImpl, cookie })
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
 * Resposta de `/v3/health`.
 *
 * @param {object} options
 * @param {ReturnType<import('./catalogApi.mjs').createCatalogCache>} options.cache
 */
export function hypetvHealthResponse({ cache }) {
  const catalog = cache.peek()

  return {
    status: 200,
    body: {
      ok: true,
      source: hypetvSourceUrl(),
      cached: Boolean(catalog),
      channels: catalog ? catalog.channels.length : 0,
      cacheAgeMs: catalog ? Date.now() - cache.timestamp() : null,
    },
  }
}

/**
 * Resolve uma requisicao das rotas v3 em `{status, body, headers}`.
 *
 * @param {object} options
 * @param {string} options.method
 * @param {URL} options.url
 * @param {ReturnType<import('./catalogApi.mjs').createCatalogCache>} options.cache
 * @param {number} [options.timeoutMs]
 * @param {Set<string>} [options.excluded]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.prefix] prefixo das rotas ('/v3')
 * @param {string} [options.cookie] header Cookie da sessao verificada (env)
 */
export async function handleHypetvRequest({
  method,
  url,
  cache,
  timeoutMs = 15000,
  excluded = parseExcludedCategories(),
  fetchImpl = fetch,
  prefix = HYPETV_PREFIX,
  cookie = parseHypetvCookie(),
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

  // `/v3` e `/v3/channels` devolvem o mesmo catalogo.
  if (pathname === channelsPath || pathname === channelsAlias) {
    const force = url.searchParams.get('fresh') === '1'
    const { status, body } = await hypetvChannelsResponse({
      cache,
      force,
      timeoutMs,
      excluded,
      fetchImpl,
      cookie,
    })
    return { status, body, headers: { ...CORS_HEADERS } }
  }

  if (pathname === healthPath) {
    const { status, body } = hypetvHealthResponse({ cache })
    return { status, body, headers: { ...CORS_HEADERS } }
  }

  return {
    status: 404,
    body: { error: 'rota nao encontrada' },
    headers: { ...CORS_HEADERS },
  }
}