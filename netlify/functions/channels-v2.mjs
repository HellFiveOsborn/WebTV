/**
 * Netlify Function: catalogo v2 (fonte `embedcanais.online`).
 *
 * ## Funcao
 *
 * O catalogo v2 e o HTML raspado de `embedcanais.online`, servido em `/v2`.
 * O catalogo v1 (`/channels`) vem da API JSON publica `api.reidoscanais.im`,
 * isolada em outra Function para nao mexer no contrato existente.
 *
 * ## Rotas
 *
 *   GET /v2                  -> catalogo completo (JSON)
 *   GET /v2/channels         -> catalogo completo (JSON)
 *   GET /v2/channels?fresh=1 -> ignora o cache e re-busca o site
 *   GET /v2/health           -> status do servico
 *   OPTIONS *                -> preflight (204 + headers CORS)
 *
 * ## Logica compartilhada
 *
 * Rota/cache/CORS vem de `backend/catalogApi.mjs` - o mesmo modulo do
 * servidor Node. O parser e unico em `shared/parseEmbedcanais.mjs`.
 *
 * ## Cache
 *
 * O cache vive em memoria da instancia (warm start). Em runtime serverless a
 * instancia pode ser descartada, entao o cache e melhor-esforco: o TTL evita
 * martelar o site de origem, mas nao e garantia de persistencia. Se o site
 * falhar e existir cache, a resposta sai com `"stale": true` e `warning`.
 */

import {
  CORS_HEADERS,
  createCatalogCache,
  handleRequest,
} from '../../backend/catalogApi.mjs'

const SOURCE_URL =
  process.env.EMBEDCANAIS_SOURCE_URL || 'https://embedcanais.online/'
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10 * 60 * 1000)
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 15000)

/** Cache por instancia (sobrevive enquanto a instancia ficar warm). */
const cache = createCatalogCache({ ttlMs: CACHE_TTL_MS })

/** Rotas publicas desta Function (as rotas v1 ficam na outra Function). */
const ROOT_PATHS = new Set(['/v2', '/v2/channels'])
const CHANNELS_PATHS = ROOT_PATHS
const HEALTH_PATHS = new Set(['/v2/health'])

export default async (req, context) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)

  const routedUrl = new URL(url.toString())
  const pathname = routedUrl.pathname.replace(/\/+$/, '') || '/'
  if (!ROOT_PATHS.has(pathname) && !HEALTH_PATHS.has(pathname)) {
    // A Function e chamada diretamente em /.netlify/functions/channels-v2;
    // normalize esse caminho para as rotas publicas esperadas pelo handler.
    routedUrl.pathname = '/v2'
  }

  try {
    const { status, body, headers } = await handleRequest({
      method: req.method,
      url: routedUrl,
      cache,
      sourceUrl: SOURCE_URL,
      ttlMs: CACHE_TTL_MS,
      timeoutMs: UPSTREAM_TIMEOUT_MS,
      channelsPaths: CHANNELS_PATHS,
      healthPaths: HEALTH_PATHS,
    })

    if (body === null) {
      // Preflight: 204 sem corpo.
      return new Response(null, { status, headers })
    }

    return new Response(JSON.stringify(body), {
      status,
      headers: {
        ...headers,
        'Content-Type': 'application/json; charset=utf-8',
      },
    })
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
      },
    })
  }
}