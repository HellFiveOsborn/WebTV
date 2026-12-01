/**
 * Testes do catalogo v2 (`backend/reidoscanaisApi.mjs`).
 *
 * O v2 troca a fonte do catalogo: em vez de raspar o HTML de
 * `embedcanais.online` (bloqueado por Cloudflare em datacenter), consome a
 * API JSON publica `api.reidoscanais.im` e publica o resultado em `/v2`,
 * mantendo EXATAMENTE o schema do catalogo v1.
 *
 * Estes testes cobrem:
 *   - mapeamento da API para o contrato (campos, ids sequenciais, filtros);
 *   - cache (fresh, force, stale, 502 sem cache);
 *   - roteamento de `/v2`, `/v2/channels`, `/v2/health`, 405 e 404;
 *   - o servidor Node local roteando `/v2` (integracao).
 *
 * A integracao com a API real e marcada como skip quando o upstream esta
 * indisponivel - o mesmo padrao do `server.test.mjs` (o CI nao pode
 * depender de um servico de terceiro).
 *
 * Run: node --test backend/tests/reidoscanais.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

import { createCatalogCache } from '../catalogApi.mjs'
import netlifyV1 from '../../netlify/functions/channels.mjs'
import netlifyV2 from '../../netlify/functions/channels-v2.mjs'
import {
  REIDOSCANAIS_SOURCE_URL,
  fetchReidoscanaisCatalog,
  handleReidoscanaisRequest,
  mapReidoscanaisCatalog,
  reidoscanaisChannelsResponse,
  reidoscanaisHealthResponse,
} from '../reidoscanaisApi.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BACKEND = resolve(HERE, '..', 'server.mjs')

const PORT = 8098
const BASE = `http://127.0.0.1:${PORT}`

/* ------------------------------------------------------------------ *
 * Fixtures - recortes reais de `api.reidoscanais.im`.
 * ------------------------------------------------------------------ */

const CHANNELS_PAYLOAD = {
  success: true,
  total: 4,
  data: [
    {
      id: 'adultswim',
      name: 'Adult Swim',
      description: 'Bloco noturno do Cartoon Network.',
      logo_url: 'https://logocanais.pics/imagens/adultswim.png',
      category: 'Entretenimento',
      embeds: [
        {
          provider: 'Servidor Premium',
          quality: 'FULL HD',
          embed_url: 'https://rdcanais.cc/adultswim',
        },
      ],
    },
    {
      id: 'cartoon',
      name: 'Cartoon Network',
      logo_url: 'https://logocanais.pics/imagens/cartoon.png',
      category: 'Infantil',
      embeds: [
        // Primeiro embed invalido: o mapeamento precisa achar o valido.
        { provider: 'Sem URL', embed_url: '   ' },
        { provider: 'Servidor Premium', embed_url: 'https://rdcanais.cc/cartoon' },
      ],
    },
    {
      // Sem embed: nao tem player, deve ser descartado.
      id: 'sem-embed',
      name: 'Canal Sem Player',
      category: 'Outros',
      embeds: [],
    },
    {
      id: 'extra',
      name: 'Canal Extra',
      category: 'Categoria Nova',
      embeds: [{ embed_url: 'https://rdcanais.cc/extra' }],
    },
  ],
}

const CATEGORIES_PAYLOAD = {
  success: true,
  total: 4,
  data: [
    { id: 7, name: 'Canais Abertos' },
    { id: 1, name: 'Entretenimento' },
    { id: 5, name: 'Infantil' },
    { id: 3, name: 'Esportes' },
  ],
}

/** Resposta minima compativel com o que `fetchJson` consome. */
function jsonResponse(payload, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => payload }
}

/**
 * `fetch` falso que responde por URL, sem tocar na rede.
 * @param {Record<string, unknown>} routes
 */
function fakeFetch(routes) {
  return async url => {
    const key = String(url)
    if (!(key in routes)) throw new Error(`fetch inesperado: ${key}`)
    const value = routes[key]
    if (value instanceof Error) throw value
    // Permite injetar uma resposta crua (ex.: erro HTTP do upstream).
    if (value && typeof value === 'object' && 'ok' in value && typeof value.json === 'function') {
      return value
    }
    return jsonResponse(value)
  }
}

/** Atalho para o catalogo mapeado a partir das fixtures. */
function mappedFixture() {
  return mapReidoscanaisCatalog({
    channelsPayload: CHANNELS_PAYLOAD,
    categoriesPayload: CATEGORIES_PAYLOAD,
  })
}

/* ------------------------------------------------------------------ *
 * Mapeamento API -> contrato v1
 * ------------------------------------------------------------------ */

test('v2: mapeia a API para o schema do catalogo', () => {
  const catalog = mappedFixture()

  // Canal sem embed e descartado.
  assert.equal(catalog.channels.length, 3)

  const [first, second, third] = catalog.channels

  // id e sequencial 1..N (o ranking usa a ordem da API).
  assert.deepEqual(
    catalog.channels.map(channel => channel.id),
    [1, 2, 3],
  )

  // slug preserva o id textual da API.
  assert.equal(first.slug, 'adultswim')
  assert.equal(first.name, 'Adult Swim')
  assert.equal(first.category, 'Entretenimento')
  assert.equal(first.href, 'https://rdcanais.cc/adultswim')
  assert.equal(first.image, 'https://logocanais.pics/imagens/adultswim.png')
  assert.match(first.iframe, /^<iframe src="https:\/\/rdcanais\.cc\/adultswim"/)

  // O embed valido e escolhido mesmo quando o primeiro esta vazio.
  assert.equal(second.slug, 'cartoon')
  assert.equal(second.href, 'https://rdcanais.cc/cartoon')

  // Categoria ausente na API vira 'Outros'.
  assert.equal(third.category, 'Categoria Nova')
})

test('v2: categorias seguem a ordem declarada e anexam as desconhecidas', () => {
  const { categories, categoryOrder, categoryLabels } = mappedFixture()

  // `categoryOrder` e a ordem declarada pela API, sem filtro (contrato v1).
  assert.deepEqual(categoryOrder, [
    'Canais Abertos',
    'Entretenimento',
    'Infantil',
    'Esportes',
  ])

  // `categories` so traz as presentes, na ordem declarada; a categoria que
  // nao esta na lista entra no fim.
  assert.deepEqual(categories, ['Entretenimento', 'Infantil', 'Categoria Nova'])
  assert.deepEqual(categoryLabels, {})
})

test('v2: monta o catalogo mesmo sem a lista de categorias', () => {
  const catalog = mapReidoscanaisCatalog({ channelsPayload: CHANNELS_PAYLOAD })

  assert.equal(catalog.channels.length, 3)
  assert.deepEqual(catalog.categoryOrder, [])
  // Sem ordem declarada: ordem alfabetica (pt-BR).
  assert.deepEqual(catalog.categories, ['Categoria Nova', 'Entretenimento', 'Infantil'])
})

test('v2: rejeita respostas de erro ou sem lista de canais', () => {
  assert.throws(
    () =>
      mapReidoscanaisCatalog({
        channelsPayload: { success: false, error: 'banco indisponivel' },
      }),
    /banco indisponivel/,
  )

  assert.throws(() => mapReidoscanaisCatalog({ channelsPayload: {} }), /lista de canais/)

  assert.throws(
    () =>
      mapReidoscanaisCatalog({
        channelsPayload: { success: true, data: [{ id: 'x', name: 'X', embeds: [] }] },
      }),
    /sem canais jogaveis/,
  )
})

/* ------------------------------------------------------------------ *
 * Busca na API (fetch falso)
 * ------------------------------------------------------------------ */

test('v2: busca canais e categorias em paralelo', async () => {
  const urls = []
  const fetchImpl = async url => {
    urls.push(String(url))
    if (String(url).endsWith('/channels/categories')) return jsonResponse(CATEGORIES_PAYLOAD)
    return jsonResponse(CHANNELS_PAYLOAD)
  }

  const catalog = await fetchReidoscanaisCatalog({ fetchImpl })

  assert.equal(catalog.channels.length, 3)
  assert.deepEqual(urls.sort(), [
    'https://api.reidoscanais.im/channels',
    'https://api.reidoscanais.im/channels/categories',
  ])
})

test('v2: falha da API de categorias nao derruba o catalogo', async () => {
  const fetchImpl = fakeFetch({
    'https://api.reidoscanais.im/channels': CHANNELS_PAYLOAD,
    'https://api.reidoscanais.im/channels/categories': new Error('HTTP 500'),
  })

  const catalog = await fetchReidoscanaisCatalog({ fetchImpl })

  assert.equal(catalog.channels.length, 3)
  assert.deepEqual(catalog.categoryOrder, [])
})

test('v2: erro HTTP do upstream e propagado', async () => {
  const fetchImpl = fakeFetch({
    'https://api.reidoscanais.im/channels': { ok: false, status: 503, json: async () => ({}) },
    'https://api.reidoscanais.im/channels/categories': CATEGORIES_PAYLOAD,
  })

  await assert.rejects(fetchReidoscanaisCatalog({ fetchImpl }), /HTTP 503/)
})

/* ------------------------------------------------------------------ *
 * Resposta de /v2/channels (cache)
 * ------------------------------------------------------------------ */

test('v2: cache fresco evita nova busca', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })
  cache.store(mappedFixture())

  const fetchImpl = async () => {
    throw new Error('nao deveria buscar com cache fresco')
  }

  const { status, body } = await reidoscanaisChannelsResponse({ cache, fetchImpl })

  assert.equal(status, 200)
  assert.equal(body.cached, true)
  assert.equal(body.source, REIDOSCANAIS_SOURCE_URL)
  assert.equal(body.count, 3)
  assert.equal(body.stale, undefined)
  assert.equal(body.warning, undefined)
})

test('v2: fresh=1 ignora o cache e re-busca', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })
  cache.store({ ...mappedFixture(), channels: [] })

  const fetchImpl = fakeFetch({
    'https://api.reidoscanais.im/channels': CHANNELS_PAYLOAD,
    'https://api.reidoscanais.im/channels/categories': CATEGORIES_PAYLOAD,
  })

  const { status, body } = await reidoscanaisChannelsResponse({
    cache,
    force: true,
    fetchImpl,
  })

  assert.equal(status, 200)
  assert.equal(body.cached, false)
  assert.equal(body.count, 3)
})

test('v2: usa cache stale quando a API falha', async () => {
  const cache = createCatalogCache({ ttlMs: 1 })
  cache.store(mappedFixture())
  const cachedAt = cache.timestamp()

  const fetchImpl = async () => {
    throw new Error('upstream fora do ar')
  }

  const { status, body } = await reidoscanaisChannelsResponse({
    cache,
    force: true,
    fetchImpl,
  })

  assert.equal(status, 200)
  assert.equal(body.cached, true)
  assert.equal(body.stale, true)
  assert.match(body.warning, /upstream fora do ar/)
  assert.equal(body.count, 3)
  assert.equal(new Date(body.generatedAt).getTime(), cachedAt)
})

test('v2: sem cache e com API fora do ar devolve 502', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })

  const fetchImpl = async () => {
    throw new Error('upstream fora do ar')
  }

  const { status, body } = await reidoscanaisChannelsResponse({ cache, fetchImpl })

  assert.equal(status, 502)
  assert.match(body.error, /upstream fora do ar/)
})

test('v2: /v2/health reporta o cache do catalogo', () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })

  const empty = reidoscanaisHealthResponse({ cache })
  assert.equal(empty.status, 200)
  assert.equal(empty.body.ok, true)
  assert.equal(empty.body.source, REIDOSCANAIS_SOURCE_URL)
  assert.equal(empty.body.cached, false)
  assert.equal(empty.body.channels, 0)
  assert.equal(empty.body.cacheAgeMs, null)

  cache.store(mappedFixture())

  const filled = reidoscanaisHealthResponse({ cache })
  assert.equal(filled.body.cached, true)
  assert.equal(filled.body.channels, 3)
  assert.ok(filled.body.cacheAgeMs >= 0)
})

/* ------------------------------------------------------------------ *
 * Roteamento de /v2/*
 * ------------------------------------------------------------------ */

function makeHandler({ cache = createCatalogCache({ ttlMs: 60_000 }) } = {}) {
  const fetchImpl = fakeFetch({
    'https://api.reidoscanais.im/channels': CHANNELS_PAYLOAD,
    'https://api.reidoscanais.im/channels/categories': CATEGORIES_PAYLOAD,
  })

  return (path, { method = 'GET', search = '' } = {}) =>
    handleReidoscanaisRequest({
      method,
      url: new URL(`https://api.exemplo.com${path}${search}`),
      cache,
      fetchImpl,
    })
}

test('v2: /v2 e /v2/channels devolvem o catalogo', async () => {
  const handle = makeHandler()

  for (const path of ['/v2', '/v2/', '/v2/channels']) {
    const { status, body, headers } = await handle(path)
    assert.equal(status, 200, `rota ${path}`)
    assert.equal(headers['Access-Control-Allow-Origin'], '*')
    assert.equal(body.count, 3)
    assert.ok(Array.isArray(body.channels))
  }
})

test('v2: /v2/channels?fresh=1 re-busca', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })
  cache.store({ ...mappedFixture(), channels: [] })
  const handle = makeHandler({ cache })

  const { status, body } = await handle('/v2/channels', { search: '?fresh=1' })

  assert.equal(status, 200)
  assert.equal(body.cached, false)
  assert.equal(body.count, 3)
})

test('v2: /v2/health responde o status', async () => {
  const handle = makeHandler()
  const { status, body, headers } = await handle('/v2/health')

  assert.equal(status, 200)
  assert.equal(headers['Access-Control-Allow-Origin'], '*')
  assert.equal(body.ok, true)
  assert.equal(body.source, REIDOSCANAIS_SOURCE_URL)
})

test('v2: OPTIONS responde 204 e POST responde 405', async () => {
  const handle = makeHandler()

  const preflight = await handle('/v2/channels', { method: 'OPTIONS' })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.body, null)
  assert.equal(preflight.headers['Access-Control-Allow-Origin'], '*')

  const post = await handle('/v2/channels', { method: 'POST' })
  assert.equal(post.status, 405)
  assert.match(post.body.error, /metodo nao permitido/)
})

test('v2: rota desconhecida devolve 404 em JSON', async () => {
  const handle = makeHandler()
  const { status, body, headers } = await handle('/v2/nao-existe')

  assert.equal(status, 404)
  assert.equal(headers['Access-Control-Allow-Origin'], '*')
  assert.match(body.error, /rota nao encontrada/)
})

/* ------------------------------------------------------------------ *
 * Wrapper da Netlify Function (Request/Response)
 * ------------------------------------------------------------------ */

test('reidoscanais: Function da Netlify responde /health e OPTIONS na raiz', async () => {
  const health = await netlifyV1(
    new Request('https://webtv-api.netlify.app/health'),
    {},
  )

  assert.equal(health.status, 200)
  assert.equal(health.headers.get('access-control-allow-origin'), '*')
  const body = await health.json()
  assert.equal(body.ok, true)
  assert.equal(body.source, REIDOSCANAIS_SOURCE_URL)

  const preflight = await netlifyV1(
    new Request('https://webtv-api.netlify.app/channels', { method: 'OPTIONS' }),
    {},
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*')
})

test('v2: Function devolve 404 para rota publica inexistente', async () => {
  // Regressao: a Function reescrevia qualquer path para /v2, entao
  // `/v2/typo` devolvia o catalogo (ou 502, com a origem fora do ar)
  // em vez de 404 em JSON.
  const naoExiste = await netlifyV2(
    new Request('https://webtv-api.netlify.app/v2/nao-existe'),
    {},
  )

  assert.equal(naoExiste.status, 404)
  assert.equal(naoExiste.headers.get('access-control-allow-origin'), '*')
  const body = await naoExiste.json()
  assert.match(body.error, /rota nao encontrada/)
})

/* ------------------------------------------------------------------ *
 * Integracao - servidor Node local + API real
 * ------------------------------------------------------------------ */

/** Sobe o backend numa porta livre e devolve o handle. */
function startBackend(env = {}) {
  return spawn(process.execPath, [BACKEND], {
    env: { ...process.env, PORT: String(PORT), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

/** Espera o servidor responder. */
async function waitReady(timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1000) })
      if (res.ok) return true
    } catch {
      /* ainda subindo */
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  return false
}

/** Encerra o servidor. */
function stop(child) {
  if (!child.killed) child.kill()
}

test('reidoscanais: servidor local expoe /channels no schema do catalogo', async t => {
  const child = startBackend()
  t.after(() => stop(child))

  assert.ok(await waitReady(), 'backend deveria subir')

  const res = await fetch(`${BASE}/channels`, {
    headers: { Origin: 'https://exemplo.com' },
  })

  assert.equal(res.headers.get('access-control-allow-origin'), '*', 'precisa liberar CORS')

  if (res.status === 502) {
    // API de terceiro fora do ar / bloqueada no runner do CI.
    const body = await res.json().catch(() => ({}))
    t.skip(`upstream indisponivel: ${body.error || `HTTP ${res.status}`}`)
    return
  }

  assert.equal(res.status, 200)

  const body = await res.json()

  // Contrato preservado (o app so troca a base da API).
  for (const key of [
    'generatedAt',
    'source',
    'cached',
    'count',
    'categories',
    'categoryOrder',
    'categoryLabels',
    'channels',
  ]) {
    assert.ok(key in body, `resposta sem a chave ${key}`)
  }

  assert.equal(body.source, REIDOSCANAIS_SOURCE_URL)
  assert.ok(body.count > 50, `esperava >50 canais, veio ${body.count}`)
  assert.equal(body.channels.length, body.count)
  assert.ok(body.categories.length > 0)

  for (const channel of body.channels) {
    assert.equal(typeof channel.id, 'number')
    assert.ok(channel.slug, `canal sem slug: ${JSON.stringify(channel)}`)
    assert.ok(channel.name, `canal sem nome: ${JSON.stringify(channel)}`)
    assert.ok(channel.category, `canal sem categoria: ${JSON.stringify(channel)}`)
    assert.match(channel.href, /^https?:\/\//, `href invalido: ${channel.href}`)
    assert.ok(channel.image, `canal sem image: ${JSON.stringify(channel)}`)
    assert.match(channel.iframe, /^<iframe /)
  }
})

test('reidoscanais: servidor local mantem /health e 404 da raiz', async t => {
  const child = startBackend()
  t.after(() => stop(child))
  assert.ok(await waitReady())

  const health = await fetch(`${BASE}/health`)
  assert.equal(health.status, 200)
  const healthBody = await health.json()
  assert.equal(healthBody.ok, true)
  assert.equal(healthBody.source, REIDOSCANAIS_SOURCE_URL)

  const missing = await fetch(`${BASE}/nao-existe`)
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('access-control-allow-origin'), '*')
  const missingBody = await missing.json()
  assert.ok(missingBody.error)
})