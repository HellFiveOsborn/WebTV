/**
 * Netlify Function: catalogo v1 (fonte `api.reidoscanais.im`).
 *
 * A rota publica `/channels` continua igual; o que muda e a fonte: agora
 * vem da API JSON publica `api.reidoscanais.im` em vez do HTML de
 * `embedcanais.online` (que ficou na rota `/v2`). O schema devolvido e o
 * mesmo de sempre - so a origem dos dados trocou.
 *
 * ## Rotas
 *
 *   GET /channels          -> catalogo completo (JSON)
 *   GET /channels?fresh=1  -> ignora o cache e re-busca a API
 *   GET /health            -> status do servico
 *   OPTIONS *              -> preflight (204 + headers CORS)
 *
 * A Netlify serve a Function em `/.netlify/functions/<nome>`; o
 * `netlify.toml` mapeia `/channels` e `/health` direto para ela.
 *
 * ## Logica compartilhada
 *
 * Toda a rota/cache/CORS/mapeamento vem de `backend/reidoscanaisApi.mjs`
 * (o mesmo modulo do servidor Node). Assim os dois runtimes respondem igual.
 *
 * ## Cache
 *
 * O cache vive em memoria da instancia (warm start). Em runtime
 * serverless a instancia pode ser descartada, entao o cache e
 * melhor-esforco: o TTL evita martelar a API de origem, mas nao e
 * garantia de persistencia. Se a API falhar e existir cache, a resposta
 * sai com `"stale": true` e `warning`; sem cache, 502.
 */

import { CORS_HEADERS, createCatalogCache } from '../../backend/catalogApi.mjs'
import { handleReidoscanaisRequest } from '../../backend/reidoscanaisApi.mjs'

const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10 * 60 * 1000)
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 15000)

/** Cache por instancia (sobrevive enquanto a instancia ficar warm). */
const cache = createCatalogCache({ ttlMs: CACHE_TTL_MS })

export default async (req, context) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)

  try {
    const { status, body, headers } = await handleReidoscanaisRequest({
      method: req.method,
      url,
      cache,
      prefix: '',
      timeoutMs: UPSTREAM_TIMEOUT_MS,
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
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'application/json; charset=utf-8',
      },
    })
  }
}
