/**
 * Netlify Function: catalogo v3 (fonte: lista IPTV `player_api.php`).
 *
 * O v3 e o primeiro catalogo de STREAM DIRETO: o `href` de cada canal e a
 * URL HLS (`.m3u8`) em vez de uma pagina de embed. O schema devolvido e o
 * mesmo do v1/v2 - so a origem e o conteudo do `href` mudam.
 *
 * ## Rotas
 *
 *   GET /v3                  -> catalogo completo (JSON)
 *   GET /v3/channels         -> catalogo completo (JSON)
 *   GET /v3/channels?fresh=1 -> ignora o cache e re-busca a lista
 *   GET /v3/health           -> status do servico
 *   OPTIONS *                -> preflight (204 + headers CORS)
 *
 * ## Logica compartilhada
 *
 * Rota/cache/CORS vem de `backend/hypetvApi.mjs` - o mesmo modulo do
 * servidor Node (`backend/server.mjs`). Assim os dois runtimes respondem
 * igual.
 *
 * A URL do painel (com usuario/senha) vem de `HYPETV_API_URL`; sem ela,
 * o modulo usa a linha publica padrao. A categoria "ADULTOS +18" sai do
 * catalogo por padrao.
 *
 * ## Cache
 *
 * O cache vive em memoria da instancia (warm start). Em runtime
 * serverless a instancia pode ser descartada, entao o cache e
 * melhor-esforco: o TTL evita martelar o painel de origem, mas nao e
 * garantia de persistencia. Se o painel falhar e existir cache, a
 * resposta sai com `"stale": true` e `warning`.
 */

import {
  CORS_HEADERS,
  createV3CatalogCache,
  parseExcludedCategories,
  handleHypetvRequest,
} from '../../backend/hypetvApi.mjs'

const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10 * 60 * 1000)
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 15000)

/** Cache por instancia (sobrevive enquanto a instancia ficar warm). */
const cache = createV3CatalogCache({ ttlMs: CACHE_TTL_MS })

/** Categorias fora do catalogo (adulto, por padrao). */
const excluded = parseExcludedCategories()

/**
 * Caminho interno de uma Function chamada sem o redirect do
 * `netlify.toml` (ex.: invocacao direta ou funcao agendada).
 *
 * So esse caso precisa de normalizacao: o redirect preserva o path
 * PUBLICO em `req.url` (`/v3/channels` chega como `/v3/channels`). Um
 * path publico que nao seja rota valida - inclusive um `/v3/typo` -
 * tem que chegar ao handler como esta, para virar 404 em JSON em vez
 * de ser reescrito para `/v3` e devolver o catalogo por engano.
 */
const INTERNAL_FUNCTION_PATH = /^\/\.netlify\/functions\//

export default async (req, context) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)

  const routedUrl = new URL(url.toString())
  if (INTERNAL_FUNCTION_PATH.test(routedUrl.pathname)) {
    routedUrl.pathname = '/v3'
  }

  try {
    const { status, body, headers } = await handleHypetvRequest({
      method: req.method,
      url: routedUrl,
      cache,
      timeoutMs: UPSTREAM_TIMEOUT_MS,
      excluded,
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