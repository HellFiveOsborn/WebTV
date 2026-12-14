/**
 * Netlify Function: catalogo v2 (fonte: API JSON do EmbedPrime).
 *
 * O v2 consome `https://embedprime.lat/api/canais` (+ `/api/jogos`,
 * que entra como categoria `Jogos`) e devolve o mesmo schema dos
 * outros catalogos. Substitui a fonte antiga (HTML raspado de
 * `embedcanais.online`).
 *
 * ## Rotas
 *
 *   GET /v2                  -> catalogo completo (JSON)
 *   GET /v2/channels         -> catalogo completo (JSON)
 *   GET /v2/channels?fresh=1 -> ignora o cache e re-busca a API
 *   GET /v2/health           -> status do servico
 *   OPTIONS *                -> preflight (204 + headers CORS)
 *
 * ## Logica compartilhada
 *
 * Rota/cache/CORS vem de `backend/embedprimeApi.mjs` - o mesmo modulo do
 * servidor Node (`backend/server.mjs`). Assim os dois runtimes respondem
 * igual.
 *
 * A base da API vem de `EMBEDPRIME_BASE_URL`; sem ela, o modulo usa
 * `https://embedprime.lat`.
 *
 * ## Cache
 *
 * O cache vive em memoria da instancia (warm start). Em runtime
 * serverless a instancia pode ser descartada, entao o cache e
 * melhor-esforco: o TTL evita martelar a origem, mas nao e garantia
 * de persistencia. Se a origem falhar e existir cache, a resposta
 * sai com `"stale": true` e `warning`.
 */

import {
  CORS_HEADERS,
  EMBEDPRIME_BASE_URL,
  createEmbedprimeCatalogCache,
  handleEmbedprimeRequest,
} from '../../backend/embedprimeApi.mjs'

const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10 * 60 * 1000)
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 15000)

/** Cache por instancia (sobrevive enquanto a instancia ficar warm). */
const cache = createEmbedprimeCatalogCache({ ttlMs: CACHE_TTL_MS })

/**
 * Caminho interno de uma Function chamada sem o redirect do
 * `netlify.toml` (ex.: invocacao direta ou funcao agendada).
 *
 * So esse caso precisa de normalizacao: o redirect preserva o path
 * PUBLICO em `req.url` (`/v2/channels` chega como `/v2/channels`). Um
 * path publico que nao seja rota valida - inclusive um `/v2/typo` -
 * tem que chegar ao handler como esta, para virar 404 em JSON em vez
 * de ser reescrito para `/v2` e devolver o catalogo por engano.
 */
const INTERNAL_FUNCTION_PATH = /^\/\.netlify\/functions\//

export default async (req, context) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)

  const routedUrl = new URL(url.toString())
  if (INTERNAL_FUNCTION_PATH.test(routedUrl.pathname)) {
    routedUrl.pathname = '/v2'
  }

  try {
    const { status, body, headers } = await handleEmbedprimeRequest({
      method: req.method,
      url: routedUrl,
      cache,
      timeoutMs: UPSTREAM_TIMEOUT_MS,
      baseUrl: EMBEDPRIME_BASE_URL,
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
