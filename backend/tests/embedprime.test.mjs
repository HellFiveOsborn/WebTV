/**
 * Testes do catalogo v2 (`backend/embedprimeApi.mjs`).
 *
 * O v2 passou a consumir a API JSON publica do EmbedPrime:
 * `/api/canais` (canais) + `/api/jogos` (jogos, virando a categoria
 * `Jogos`). O schema do catalogo continua o mesmo dos outros.
 *
 * Estes testes cobrem:
 *   - mapeamento canais+jogos para o contrato (campos, ids, URLs);
 *   - descarte de entradas incompletas/duplicadas;
 *   - cache (fresh, force, stale, 502 sem cache);
 *   - roteamento de `/v2`, `/v2/channels`, `/v2/health`, 405 e 404;
 *   - a Function da Netlify e o servidor Node local (integracao).
 *
 * A integracao com a origem real e marcada como skip quando o
 * upstream esta indisponivel (mesmo padrao dos outros testes).
 *
 * Run: node --test backend/tests/embedprime.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

import { createCatalogCache } from '../catalogApi.mjs'
import netlifyV2 from '../../netlify/functions/channels-v2.mjs'
import {
  EMBEDPRIME_BASE_URL,
  EMBEDPRIME_CHANNELS_URL,
  EMBEDPRIME_GAMES_URL,
  EMBEDPRIME_SOURCE_URL,
  JOGOS_CATEGORY,
  embedprimeChannelsResponse,
  embedprimeHealthResponse,
  isAdultCategory,
  embedprimeSourceUrl,
  fetchEmbedprimeCatalog,
  handleEmbedprimeRequest,
  mapEmbedprimeCatalog,
} from '../embedprimeApi.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BACKEND = resolve(HERE, '..', 'server.mjs')

// Porta propria (8099=v1, 8101=v3): o `node --test` roda arquivos em paralelo.
const PORT = 8102
const BASE = `http://127.0.0.1:${PORT}`

/* ------------------------------------------------------------------ *
 * Fixtures - recortes reais de `/api/canais` e `/api/jogos`.
 * ------------------------------------------------------------------ */

const CHANNELS_PAYLOAD = [
  {
    nome: 'BandSports',
    categoria: 'Canais | Esportes',
    logo: 'https://exemplo.com/bandsports.png',
    epg_id: '426069',
    id: 'a4311971-6df6-4ea1-8723-d76f9d6a6162',
    slug: 'bandsports',
    tipo: 'm3u8',
    player: 'https://embedprime.lat/e/?canal=bandsports',
  },
  {
    nome: 'TV Cultura',
    categoria: 'Canais | Abertos',
    logo: 'https://exemplo.com/tvcultura.png',
    epg_id: '523305',
    id: '489714d3-d998-4db1-b55a-fa653dec2637',
    slug: 'tvcultura',
    tipo: 'm3u8',
    player: 'https://embedprime.lat/e/?canal=tvcultura',
  },
  {
    // Categoria adulta COM A GRAFIA ERRADA da API ("Abultos"): fora.
    nome: 'Canal Proibido',
    categoria: 'Canais | Abultos',
    slug: 'canal-proibido',
    player: 'https://embedprime.lat/e/?canal=canal-proibido',
  },
  {
    // Slug repetido: o primeiro ganha.
    nome: 'BandSports ALT',
    categoria: 'Canais | Esportes',
    slug: 'bandsports',
    player: 'https://embedprime.lat/e/?canal=bandsports-alt',
  },
  {
    // Sem player nao toca: descartado.
    nome: 'CANAL SEM PLAYER',
    categoria: 'Canais | Abertos',
    slug: 'sem-player',
  },
  {
    // Sem nome: descartado.
    categoria: 'Canais | Abertos',
    slug: 'sem-nome',
    player: 'https://embedprime.lat/e/?canal=sem-nome',
  },
]

const GAMES_PAYLOAD = [
  {
    time1: 'Manchester City',
    time2: 'Bradford',
    capa1: 'https://exemplo.com/city.png',
    capa2: 'https://exemplo.com/bradford.png',
    campeonato: 'Copa da Liga Inglesa - Quartas de final',
    horario: '2026-12-15T17:00',
    tipo: 'm3u8',
    api_jogo_id: '9999999',
    id: '6c23f9cd3fa62092217b06a67be2623c',
    status: 'agendado',
    liberado: false,
    game_slug: 'assistir-manchester-city-bradford-aovivo-online',
    player: 'https://embedprime.lat/e/?e=assistir-manchester-city-bradford-aovivo-online',
  },
  {
    // Jogo sem player: descartado.
    time1: 'Time A',
    time2: 'Time B',
    game_slug: 'assistir-time-a-time-b-aovivo-online',
  },
]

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
    if (value && typeof value === 'object' && 'ok' in value && typeof value.json === 'function') {
      return value
    }
    return jsonResponse(value)
  }
}

function mappedFixture() {
  return mapEmbedprimeCatalog({ channelsPayload: CHANNELS_PAYLOAD, gamesPayload: GAMES_PAYLOAD })
}

/* ------------------------------------------------------------------ *
 * Endpoints e origem
 * ------------------------------------------------------------------ */

test('v2: endpoints vem da base configurada', () => {
  assert.equal(EMBEDPRIME_BASE_URL, 'https://embedprime.lat')
  assert.equal(EMBEDPRIME_CHANNELS_URL, 'https://embedprime.lat/api/canais')
  assert.equal(EMBEDPRIME_GAMES_URL, 'https://embedprime.lat/api/jogos')
  assert.equal(embedprimeSourceUrl(), EMBEDPRIME_SOURCE_URL)
})

/* ------------------------------------------------------------------ *
 * Mapeamento API -> contrato do catalogo
 * ------------------------------------------------------------------ */

test('v2: mapeia canais e jogos para o schema do catalogo', () => {
  const catalog = mappedFixture()

  // 5 canais na fixture: 1 duplicado + 1 sem player + 1 sem nome = 2.
  // 2 jogos na fixture: 1 sem player = 1. Total 3.
  assert.equal(catalog.channels.length, 3)
  assert.deepEqual(
    catalog.channels.map(channel => channel.id),
    [1, 2, 3],
  )

  const [first, , game] = catalog.channels
  assert.equal(first.slug, 'bandsports')
  assert.equal(first.name, 'BandSports')
  assert.equal(first.category, 'Canais | Esportes')
  assert.equal(first.href, 'https://embedprime.lat/e/?canal=bandsports')
  assert.equal(first.image, 'https://exemplo.com/bandsports.png')
  assert.match(first.iframe, /^<iframe src="https:\/\/embedprime\.lat\/e\/\?canal=bandsports"/)

  // Jogo: nome do confronto, categoria Jogos, slug do game_slug, capa1 como logo.
  assert.equal(game.slug, 'assistir-manchester-city-bradford-aovivo-online')
  assert.equal(game.name, 'Manchester City x Bradford')
  assert.equal(game.category, JOGOS_CATEGORY)
  assert.equal(game.category, 'Jogos')
  assert.equal(game.href, 'https://embedprime.lat/e/?e=assistir-manchester-city-bradford-aovivo-online')
  assert.equal(game.image, 'https://exemplo.com/city.png')
  assert.match(game.iframe, /^<iframe src="https:\/\/embedprime\.lat\/e\/\?e=assistir-/)

  // Contrato preservado (mesmas chaves do v1/v3).
  assert.deepEqual(Object.keys(first), [
    'id',
    'slug',
    'name',
    'category',
    'href',
    'image',
    'iframe',
  ])
})

test('v2: categorias na ordem de aparicao, Jogos por ultimo', () => {
  const { categories, categoryOrder, categoryLabels } = mappedFixture()

  assert.deepEqual(categories, ['Canais | Esportes', 'Canais | Abertos', 'Jogos'])
  assert.deepEqual(categoryOrder, ['Canais | Esportes', 'Canais | Abertos', 'Jogos'])
  assert.deepEqual(categoryLabels, {})
})

test('v2: categoria adulta com grafia errada (Abultos) fica fora', () => {
  assert.equal(isAdultCategory('Canais | Abultos'), true)
  assert.equal(isAdultCategory('Canais | Adultos'), true)
  assert.equal(isAdultCategory('CANAIS: ADULTOS +18'), true)
  assert.equal(isAdultCategory('Canais | Abertos'), false)
  assert.equal(isAdultCategory('Jogos'), false)

  // O filtro e so na categoria: canal de nome "adulto" em categoria
  // normal continua no catalogo (a fixture nao cobre esse caso de
  // proposito — a regra e a mesma do v3).
  const { channels, categories } = mappedFixture()
  assert.ok(!channels.some(channel => channel.slug === 'canal-proibido'))
  assert.ok(!categories.some(category => /abult|adult/i.test(category)))
})

test('v2: sem jogos o catalogo sai so com canais', () => {
  const catalog = mapEmbedprimeCatalog({ channelsPayload: CHANNELS_PAYLOAD })

  assert.equal(catalog.channels.length, 2)
  assert.deepEqual(catalog.categories, ['Canais | Esportes', 'Canais | Abertos'])
  assert.ok(!catalog.categories.includes('Jogos'))
})

test('v2: rejeita respostas sem lista ou sem canais jogaveis', () => {
  assert.throws(() => mapEmbedprimeCatalog({ channelsPayload: {} }), /lista de canais/)

  assert.throws(
    () =>
      mapEmbedprimeCatalog({
        channelsPayload: [{ nome: 'X', slug: 'x' }],
        gamesPayload: GAMES_PAYLOAD,
      }),
    /sem canais jogaveis/,
  )
})

/* ------------------------------------------------------------------ *
 * Busca nas APIs (fetch falso)
 * ------------------------------------------------------------------ */

test('v2: busca canais e jogos em paralelo', async () => {
  const urls = []
  const fetchImpl = async url => {
    urls.push(String(url))
    if (String(url).includes('/api/jogos')) return jsonResponse(GAMES_PAYLOAD)
    return jsonResponse(CHANNELS_PAYLOAD)
  }

  const catalog = await fetchEmbedprimeCatalog({ fetchImpl })

  assert.equal(catalog.channels.length, 3)
  assert.equal(urls.length, 2)
  assert.ok(urls.some(url => url.endsWith('/api/canais')))
  assert.ok(urls.some(url => url.endsWith('/api/jogos')))
})

test('v2: falha da API de jogos nao derruba o catalogo', async () => {
  const fetchImpl = fakeFetch({
    [EMBEDPRIME_CHANNELS_URL]: CHANNELS_PAYLOAD,
    [EMBEDPRIME_GAMES_URL]: new Error('HTTP 500'),
  })

  const catalog = await fetchEmbedprimeCatalog({ fetchImpl })

  assert.equal(catalog.channels.length, 2)
  assert.ok(!catalog.categories.includes('Jogos'))
})

test('v2: erro HTTP dos canais e propagado', async () => {
  const fetchImpl = fakeFetch({
    [EMBEDPRIME_CHANNELS_URL]: { ok: false, status: 503, json: async () => ({}) },
    [EMBEDPRIME_GAMES_URL]: GAMES_PAYLOAD,
  })

  await assert.rejects(fetchEmbedprimeCatalog({ fetchImpl }), /HTTP 503/)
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

  const { status, body } = await embedprimeChannelsResponse({ cache, fetchImpl })

  assert.equal(status, 200)
  assert.equal(body.cached, true)
  assert.equal(body.source, EMBEDPRIME_SOURCE_URL)
  assert.equal(body.count, 3)
  assert.equal(body.stale, undefined)
})

test('v2: force ignora o cache e re-busca', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })
  cache.store(mappedFixture())

  const fetchImpl = fakeFetch({
    [EMBEDPRIME_CHANNELS_URL]: CHANNELS_PAYLOAD,
    [EMBEDPRIME_GAMES_URL]: GAMES_PAYLOAD,
  })

  const { status, body } = await embedprimeChannelsResponse({ cache, force: true, fetchImpl })

  assert.equal(status, 200)
  assert.equal(body.cached, false)
  assert.equal(body.count, 3)
})

test('v2: usa cache stale quando a origem falha', async () => {
  const cache = createCatalogCache({ ttlMs: 1 })
  cache.store(mappedFixture())
  // TTL de 1ms: garante que o cache expirou antes da chamada.
  await new Promise(resolve => setTimeout(resolve, 10))

  const fetchImpl = async () => {
    throw new Error('origem fora do ar')
  }

  const { status, body } = await embedprimeChannelsResponse({ cache, fetchImpl })

  assert.equal(status, 200)
  assert.equal(body.cached, true)
  assert.equal(body.stale, true)
  assert.match(body.warning, /origem fora do ar/)
  assert.equal(body.count, 3)
})

test('v2: sem cache e com a origem fora devolve 502', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })

  const fetchImpl = async () => {
    throw new Error('origem fora do ar')
  }

  const { status, body } = await embedprimeChannelsResponse({ cache, fetchImpl })

  assert.equal(status, 502)
  assert.match(body.error, /origem fora do ar/)
})

test('v2: /v2/health reporta o cache do catalogo', () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })

  const empty = embedprimeHealthResponse({ cache })
  assert.equal(empty.status, 200)
  assert.equal(empty.body.ok, true)
  assert.equal(empty.body.cached, false)
  assert.equal(empty.body.channels, 0)
  assert.equal(empty.body.cacheAgeMs, null)

  cache.store(mappedFixture())
  const filled = embedprimeHealthResponse({ cache })
  assert.equal(filled.body.cached, true)
  assert.equal(filled.body.channels, 3)
  assert.ok(filled.body.cacheAgeMs >= 0)
})

/* ------------------------------------------------------------------ *
 * Roteamento de /v2/*
 * ------------------------------------------------------------------ */

function makeHandler({ cache = createCatalogCache({ ttlMs: 60_000 }) } = {}) {
  const fetchImpl = fakeFetch({
    [EMBEDPRIME_CHANNELS_URL]: CHANNELS_PAYLOAD,
    [EMBEDPRIME_GAMES_URL]: GAMES_PAYLOAD,
  })

  return (path, { method = 'GET', search = '' } = {}) =>
    handleEmbedprimeRequest({
      method,
      url: new URL(`https://api.exemplo.com${path}${search}`),
      cache,
      fetchImpl,
    })
}

test('v2: /v2 e /v2/channels devolvem o catalogo com Jogos', async () => {
  const handle = makeHandler()

  for (const path of ['/v2', '/v2/', '/v2/channels']) {
    const { status, body, headers } = await handle(path)
    assert.equal(status, 200, `rota ${path}`)
    assert.equal(headers['Access-Control-Allow-Origin'], '*')
    assert.equal(body.count, 3)
    assert.ok(body.categories.includes('Jogos'), `rota ${path} sem a categoria Jogos`)
    for (const channel of body.channels) {
      assert.match(channel.href, /^https:\/\/embedprime\.lat\/e\//, `href inesperado: ${channel.href}`)
    }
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
  assert.equal(body.source, EMBEDPRIME_SOURCE_URL)
})

test('v2: OPTIONS responde 204 e POST responde 405', async () => {
  const handle = makeHandler()

  const preflight = await handle('/v2/channels', { method: 'OPTIONS' })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.body, null)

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

test('v2: Function da Netlify responde /v2/health e OPTIONS', async () => {
  const health = await netlifyV2(new Request('https://webtv-api.netlify.app/v2/health'), {})
  assert.equal(health.status, 200)
  assert.equal(health.headers.get('access-control-allow-origin'), '*')

  const body = await health.json()
  assert.equal(body.ok, true)
  assert.equal(body.source, EMBEDPRIME_SOURCE_URL)
  // A Function guarda o path publico: health nao vira catalogo.
  assert.equal(body.channels, 0)

  const preflight = await netlifyV2(
    new Request('https://webtv-api.netlify.app/v2/channels', { method: 'OPTIONS' }),
    {},
  )
  assert.equal(preflight.status, 204)
})

test('v2: Function devolve 404 para rota publica inexistente', async () => {
  const naoExiste = await netlifyV2(new Request('https://webtv-api.netlify.app/v2/nao-existe'), {})

  assert.equal(naoExiste.status, 404)
  assert.equal(naoExiste.headers.get('access-control-allow-origin'), '*')
  const body = await naoExiste.json()
  assert.match(body.error, /rota nao encontrada/)
})

/* ------------------------------------------------------------------ *
 * Integracao - servidor Node local + origem real
 * ------------------------------------------------------------------ */

function startBackend(env = {}) {
  return spawn(process.execPath, [BACKEND], {
    env: { ...process.env, PORT: String(PORT), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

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

function stop(child) {
  if (!child.killed) child.kill()
}

test('v2: servidor local expoe /v2/channels no schema do catalogo', async t => {
  const child = startBackend()
  t.after(() => stop(child))

  assert.ok(await waitReady(), 'backend deveria subir')

  const res = await fetch(`${BASE}/v2/channels`, {
    headers: { Origin: 'https://exemplo.com' },
  })

  assert.equal(res.headers.get('access-control-allow-origin'), '*', 'precisa liberar CORS')

  if (res.status === 502) {
    const body = await res.json().catch(() => ({}))
    t.skip(`upstream indisponivel: ${body.error || `HTTP ${res.status}`}`)
    return
  }

  assert.equal(res.status, 200)

  const body = await res.json()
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

  assert.equal(body.source, EMBEDPRIME_SOURCE_URL)
  assert.ok(body.count > 50, `esperava >50 itens, veio ${body.count}`)
  assert.equal(body.channels.length, body.count)
  assert.ok(body.categories.length > 0)

  for (const channel of body.channels) {
    assert.equal(typeof channel.id, 'number')
    assert.ok(channel.slug, `canal sem slug: ${JSON.stringify(channel)}`)
    assert.ok(channel.name, `canal sem nome: ${JSON.stringify(channel)}`)
    assert.ok(channel.category, `canal sem categoria: ${JSON.stringify(channel)}`)
    assert.match(channel.href, /^https:\/\//, `href invalido: ${channel.href}`)
    assert.equal(typeof channel.image, 'string', `image precisa ser string: ${channel.image}`)
    assert.match(channel.iframe, /^<iframe /)
  }

  // Jogos sao dinamicos (a lista pode estar vazia em um momento):
  // se a categoria estiver presente, os itens sao do confronto.
  if (body.categories.includes('Jogos')) {
    const games = body.channels.filter(channel => channel.category === 'Jogos')
    assert.ok(games.length > 0)
    for (const game of games) {
      assert.match(game.name, / x /, `jogo sem confronto no nome: ${game.name}`)
      assert.match(game.href, /\/e\/\?e=/, `jogo sem player de jogo: ${game.href}`)
    }
  }
})

test('v2: servidor local mantem /v2/health e 404 de /v2/*', async t => {
  const child = startBackend()
  t.after(() => stop(child))
  assert.ok(await waitReady())

  const health = await fetch(`${BASE}/v2/health`)
  assert.equal(health.status, 200)
  const healthBody = await health.json()
  assert.equal(healthBody.ok, true)
  assert.equal(healthBody.source, EMBEDPRIME_SOURCE_URL)

  const missing = await fetch(`${BASE}/v2/nao-existe`)
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('access-control-allow-origin'), '*')
  const missingBody = await missing.json()
  assert.ok(missingBody.error)

  // O v1 continua na raiz.
  const v1 = await fetch(`${BASE}/health`)
  assert.equal(v1.status, 200)
})
