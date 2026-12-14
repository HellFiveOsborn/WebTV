/**
 * Backend WebTV v2 - proxy do catalogo de canais (servidor Node).
 *
 * O frontend v2 e 100% estatico (GitHub Pages, sem Node no runtime), entao
 * este servico busca o catalogo no servidor (sem restricao de CORS) e devolve
 * JSON com `Access-Control-Allow-Origin: *`.
 *
 * Mapeamento atual das fontes:
 *   - v1 (/channels) -> API JSON `api.reidoscanais.im`.
 *   - v2 (/v2)       -> API JSON `embedprime.lat` (`/api/canais` + `/api/jogos`).
 *   - v3 (/v3)       -> API JSON do painel IPTV (`player_api.php`).
 *
 * Os catalogos usam o mesmo schema.
 *
 * ## Rotas
 *
 *   GET /channels          -> catalogo v1 (api.reidoscanais.im)
 *   GET /channels?fresh=1  -> ignora cache e re-busca a API
 *   GET /health            -> status do servico
 *   GET /v2                -> catalogo v2 (embedprime.lat)
 *   GET /v2/channels       -> catalogo v2 (endpoint que o app monta)
 *   GET /v2/health         -> status do catalogo v2
 *   GET /v3                -> catalogo v3 (lista IPTV: stream direto)
 *   GET /v3/channels       -> catalogo v3 (endpoint que o app monta)
 *   GET /v3/health         -> status do catalogo v3
 *   OPTIONS *              -> preflight (204 + headers CORS)
 *
 * ## A logica de rota esta em `backend/reidoscanaisApi.mjs` (v1),
 * ## `backend/embedprimeApi.mjs` (v2) e `backend/hypetvApi.mjs` (v3).
 * ## `backend/catalogApi.mjs` fica com a infraestrutura
 * ## compartilhada (cache/CORS/UA) e o parser legado do embedcanais.
 *
 * Os mesmos modulos sao usados pelas Netlify Functions
 * (`netlify/functions/`), que sao o runtime de producao. Compartir evita
 * que os runtimes divirjam.
 *
 * Cache: o catalogo muda pouco; o servico reusa a ultima extracao por
 * CACHE_TTL_MS (padrao 10 min) para nao martelar a origem.
 */

import { createServer } from 'node:http'
import { createCatalogCache } from './catalogApi.mjs'
import { EMBEDPRIME_BASE_URL, handleEmbedprimeRequest } from './embedprimeApi.mjs'
import { handleReidoscanaisRequest } from './reidoscanaisApi.mjs'
import { handleHypetvRequest, parseExcludedCategories } from './hypetvApi.mjs'

const PORT = Number(process.env.PORT || 8080)
const SOURCE_URL = EMBEDPRIME_BASE_URL
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10 * 60 * 1000)
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 15000)

const cache = createCatalogCache({ ttlMs: CACHE_TTL_MS })
const v2Cache = createCatalogCache({ ttlMs: CACHE_TTL_MS })
const v3Cache = createCatalogCache({ ttlMs: CACHE_TTL_MS })
const v3Excluded = parseExcludedCategories()

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)

    let result
    if (url.pathname === '/v3' || url.pathname.startsWith('/v3/')) {
      // Catalogo v3: lista IPTV (stream direto). A rota publica e
      // `/v3/channels`; o handler aceita `/v3` tambem.
      result = await handleHypetvRequest({
        method: req.method || 'GET',
        url,
        cache: v3Cache,
        timeoutMs: UPSTREAM_TIMEOUT_MS,
        excluded: v3Excluded,
      })
    } else {
      const isV2 = url.pathname === '/v2' || url.pathname.startsWith('/v2/')

      result = isV2
        ? await handleEmbedprimeRequest({
            method: req.method || 'GET',
            url,
            cache: v2Cache,
            timeoutMs: UPSTREAM_TIMEOUT_MS,
            baseUrl: SOURCE_URL,
          })
        : await handleReidoscanaisRequest({
            method: req.method || 'GET',
            url,
            cache,
            prefix: '',
            timeoutMs: UPSTREAM_TIMEOUT_MS,
          })
    }

    const { status, body, headers } = result

    if (body === null) {
      res.writeHead(status, headers)
      res.end()
      return
    }

    const payload = JSON.stringify(body)
    res.writeHead(status, {
      ...headers,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
    })
    res.end(payload)
  } catch (err) {
    const payload = JSON.stringify({ error: err.message })
    res.writeHead(500, {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
    })
    res.end(payload)
  }
})

server.listen(PORT, () => {
  console.log(`[webtv-backend] ouvindo na porta ${PORT}`)
  console.log(`[webtv-backend] origem: ${SOURCE_URL}`)
})
