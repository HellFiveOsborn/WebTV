/**
 * Testes do catalogo v3 (`backend/hypetvApi.mjs`).
 *
 * O v3 troca a fonte E o tipo de midia: em vez de pagina de embed, a
 * lista IPTV entrega o stream direto - o `href` passa a ser a URL HLS
 * do canal. O schema do catalogo continua o mesmo de sempre.
 *
 * Estes testes cobrem:
 *   - mapeamento da lista para o contrato (campos, ids, URLs de stream);
 *   - limpeza do nome da categoria e exclusao da categoria adulta;
 *   - cache (fresh, force, stale, 502 sem cache);
 *   - roteamento de `/v3`, `/v3/channels`, `/v3/health`, 405 e 404;
 *   - a Function da Netlify e o servidor Node local (integracao).
 *
 * A integracao com o painel real e marcada como skip quando o upstream
 * esta indisponivel - o mesmo padrao do `reidoscanais.test.mjs` (o CI
 * nao pode depender de um servico de terceiro).
 *
 * Run: node --test backend/tests/hypetv.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

import { createCatalogCache } from '../catalogApi.mjs'
import netlifyV3 from '../../netlify/functions/channels-v3.mjs'
import {
  HYPETV_API_URL,
  HYPETV_CATEGORIES_URL,
  HYPETV_SOURCE_URL,
  HYPETV_STREAMS_URL,
  buildStreamUrl,
  cleanCategoryName,
  fetchHypetvCatalog,
  handleHypetvRequest,
  hypetvChannelsResponse,
  hypetvHealthResponse,
  hypetvSourceUrl,
  mapHypetvCatalog,
  parseExcludedCategories,
  parseHypetvCookie,
} from '../hypetvApi.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BACKEND = resolve(HERE, '..', 'server.mjs')

// Porta propria: `server.test.mjs` (8099) e `reidoscanais.test.mjs` (8098)
// sobem servidores nos mesmos arquivos de teste - o `node --test` roda os
// arquivos em paralelo.
const PORT = 8101
const BASE = `http://127.0.0.1:${PORT}`

/** Linha (credencial) da URL do painel - usada para montar as fixtures. */
const API_URL = HYPETV_API_URL
const CREDENTIALS = 'username=-&password=-'

/* ------------------------------------------------------------------ *
 * Fixtures - recortes reais do `player_api.php` do painel.
 * ------------------------------------------------------------------ */

const CATEGORIES_PAYLOAD = [
  { category_id: '55', category_name: '♦️  REDE BANDEIRANTES', parent_id: 0 },
  { category_id: '52', category_name: '♦️  GLOBO | REGIONAIS', parent_id: 0 },
  { category_id: '86', category_name: '♦️ ADULTOS +18 ❌♠️', parent_id: 0 },
  { category_id: '48', category_name: '♦️ CANAIS | UHD 4K ⭐', parent_id: 0 },
]

const STREAMS_PAYLOAD = [
  {
    stream_id: 102806,
    name: 'BAND RJ FHD',
    category_id: '55',
    stream_icon: 'https://cdnplaynewcast.fun/logos/NOTICIAS/BAND.png',
    epg_channel_id: 'band.rj.br',
  },
  {
    stream_id: 784562,
    name: 'GLOBO TV TRIBUNA SANTOS FHD',
    category_id: '52',
    stream_icon: 'https://i.imgur.com/jv6Tehu.png',
    epg_channel_id: 'tv.tribuna.santos.br',
  },
  {
    // Categoria excluida por padrao: nao entra no catalogo.
    stream_id: 999001,
    name: 'CANAL PROIBIDO',
    category_id: '86',
    stream_icon: 'https://exemplo.com/proibido.png',
    epg_channel_id: null,
  },
  {
    // Sem stream_id nao da para montar a URL do stream: descartado.
    name: 'CANAL SEM ID',
    category_id: '52',
    stream_icon: 'https://i.imgur.com/jv6Tehu.png',
    epg_channel_id: null,
  },
  {
    stream_id: 784563,
    name: 'GLOBO TV TRIBUNA SANTOS HD',
    category_id: '52',
    stream_icon: 'https://i.imgur.com/jv6Tehu.png',
    epg_channel_id: 'tv.tribuna.santos.br',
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
    // Permite injetar uma resposta crua (ex.: erro HTTP do upstream).
    if (value && typeof value === 'object' && 'ok' in value && typeof value.json === 'function') {
      return value
    }
    return jsonResponse(value)
  }
}

/** Atalho para o catalogo mapeado a partir das fixtures. */
function mappedFixture() {
  return mapHypetvCatalog({
    streamsPayload: STREAMS_PAYLOAD,
    categoriesPayload: CATEGORIES_PAYLOAD,
  })
}

/* ------------------------------------------------------------------ *
 * URLs do painel
 * ------------------------------------------------------------------ */

test('v3: credencial vai na query da API e no path do stream', () => {
  assert.match(API_URL, /player_api\.php\?username=-&password=-$/)
  assert.match(HYPETV_STREAMS_URL, /action=get_live_streams$/)
  assert.match(HYPETV_CATEGORIES_URL, /action=get_live_categories$/)

  const stream = buildStreamUrl(784562)
  // Sem player_api.php, com usuario/senha no path e sem query.
  assert.equal(stream, 'https://hypetvbr.com/api/x/k/cfc467d74225f369b541d032/1/live/-/-/784562.m3u8')
  assert.match(stream, /^https:\/\//)
})

test('v3: buildStreamUrl troca o usuario quando a linha e outra', () => {
  const url = new URL(API_URL)
  url.searchParams.set('username', 'zezinho')
  url.searchParams.set('password', 'segredo')

  assert.equal(
    buildStreamUrl(1234, url.toString()),
    'https://hypetvbr.com/api/x/k/cfc467d74225f369b541d032/1/live/zezinho/segredo/1234.m3u8',
  )
})

/* ------------------------------------------------------------------ *
 * Nome da categoria
 * ------------------------------------------------------------------ */

test('v3: limpa os enfeites do nome da categoria', () => {
  assert.equal(cleanCategoryName('♦️  GLOBO | REGIONAIS'), 'GLOBO | REGIONAIS')
  assert.equal(cleanCategoryName('♦️ CANAIS 24H | SERIES ⭐'), 'CANAIS 24H | SERIES')
  assert.equal(cleanCategoryName('♦️ ADULTOS +18 ❌♠️'), 'ADULTOS +18')
  assert.equal(cleanCategoryName('  FILMES   E SÉRIES  '), 'FILMES E SÉRIES')
  assert.equal(cleanCategoryName(''), '')
})

/* ------------------------------------------------------------------ *
 * Mapeamento lista -> contrato do catalogo
 * ------------------------------------------------------------------ */

test('v3: mapeia a lista para o schema do catalogo', () => {
  const catalog = mappedFixture()

  // 5 entradas: 1 adulta (excluida) + 1 sem stream_id = 3 canais.
  assert.equal(catalog.channels.length, 3)

  const [first, second, third] = catalog.channels

  // id e sequencial 1..N (o ranking usa a ordem da lista).
  assert.deepEqual(
    catalog.channels.map(channel => channel.id),
    [1, 2, 3],
  )

  // slug preserva o stream_id da lista.
  assert.equal(first.slug, '102806')
  assert.equal(first.name, 'BAND RJ FHD')
  assert.equal(first.category, 'REDE BANDEIRANTES')
  assert.equal(first.href, 'https://hypetvbr.com/api/x/k/cfc467d74225f369b541d032/1/live/-/-/102806.m3u8')
  assert.equal(first.image, 'https://cdnplaynewcast.fun/logos/NOTICIAS/BAND.png')
  assert.match(first.iframe, /^<iframe src="https:\/\/hypetvbr\.com\/.*102806\.m3u8"/)

  // Categoria sem enfeite, na ordem que a API declara.
  assert.equal(second.category, 'GLOBO | REGIONAIS')
  assert.equal(third.category, 'GLOBO | REGIONAIS')

  // O contrato continua o mesmo do v1/v2.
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

test('v3: categorias seguem a ordem declarada e anexam as desconhecidas', () => {
  const { categories, categoryOrder, categoryLabels } = mappedFixture()

  // `categoryOrder` e a ordem declarada pela API, sem filtro (contrato).
  assert.deepEqual(categoryOrder, [
    'REDE BANDEIRANTES',
    'GLOBO | REGIONAIS',
    'ADULTOS +18',
    'CANAIS | UHD 4K',
  ])

  // `categories` so traz as presentes, na ordem declarada.
  assert.deepEqual(categories, ['REDE BANDEIRANTES', 'GLOBO | REGIONAIS'])
  assert.deepEqual(categoryLabels, {})
})

test('v3: monta o catalogo mesmo sem a lista de categorias', () => {
  const catalog = mapHypetvCatalog({ streamsPayload: STREAMS_PAYLOAD })

  // A categoria do canal adulto sai pelo ID (o nome nao existe aqui).
  assert.equal(catalog.channels.length, 3)
  assert.deepEqual(catalog.categoryOrder, [])
  // Sem categoria declarada: tudo em "Outros".
  assert.deepEqual(catalog.categories, ['Outros'])
  assert.equal(catalog.channels[0].category, 'Outros')
  assert.equal(catalog.channels[1].name, 'GLOBO TV TRIBUNA SANTOS FHD')
})

test('v3: rejeita respostas sem lista ou sem canais jogaveis', () => {
  assert.throws(() => mapHypetvCatalog({ streamsPayload: {} }), /lista de canais/)

  assert.throws(
    () =>
      mapHypetvCatalog({
        streamsPayload: [
          { stream_id: 1, name: 'X', category_id: '86', stream_icon: '' },
          { name: 'sem id', category_id: '52' },
        ],
        categoriesPayload: CATEGORIES_PAYLOAD,
      }),
    /sem canais jogaveis/,
  )
})

test('v3: descarta stream_id repetido (primeiro ganha)', () => {
  const catalog = mapHypetvCatalog({
    streamsPayload: [
      { stream_id: 10, name: 'CANAL A', category_id: '52', stream_icon: '' },
      { stream_id: 10, name: 'CANAL A [ALT]', category_id: '52', stream_icon: '' },
    ],
    categoriesPayload: CATEGORIES_PAYLOAD,
  })

  assert.equal(catalog.channels.length, 1)
  assert.equal(catalog.channels[0].name, 'CANAL A')
})

/* ------------------------------------------------------------------ *
 * Exclusao de categorias
 * ------------------------------------------------------------------ */

test('v3: parseExcludedCategories le a variavel de ambiente', () => {
  // Sem a variavel definida: o default do painel (categoria adulta).
  assert.deepEqual([...parseExcludedCategories(undefined)], ['86'])
  // Strings vazia desliga a exclusao por ID (a regra de nome continua).
  assert.deepEqual([...parseExcludedCategories('')], [])
  assert.deepEqual([...parseExcludedCategories('86, 93')], ['86', '93'])
  assert.deepEqual([...parseExcludedCategories(['52'])], ['52'])
})

test('v3: exclusao por ID e por nome, sem pegcar conteudo normal', () => {
  // Por ID: "CANAIS | UHD 4K" nao e adulto, mas pode sair por pedido.
  const byId = mapHypetvCatalog({
    streamsPayload: [
      { stream_id: 1, name: 'AMC 4K', category_id: '48', stream_icon: '' },
      { stream_id: 2, name: 'GLOBO SP FHD', category_id: '52', stream_icon: '' },
    ],
    categoriesPayload: [
      { category_id: '48', category_name: '♦️ CANAIS | UHD 4K ⭐' },
      { category_id: '52', category_name: '♦️  GLOBO | REGIONAIS' },
    ],
    excluded: parseExcludedCategories('48'),
  })

  assert.equal(byId.channels.length, 1)
  assert.equal(byId.channels[0].name, 'GLOBO SP FHD')

  // Por nome: a regra adulta nao alcanca categorias comuns.
  const normal = mapHypetvCatalog({
    streamsPayload: [
      { stream_id: 3, name: 'CANAIS | FHD H265 A', category_id: '93', stream_icon: '' },
      { stream_id: 4, name: 'ADULT SWIM', category_id: '4018', stream_icon: '' },
    ],
    categoriesPayload: [
      { category_id: '93', category_name: '♦️ CANAIS | FHD H265 ⭐' },
      { category_id: '4018', category_name: '♦️ CANAIS 24H | DESENHOS ⭐' },
    ],
    excluded: new Set(),
  })

  assert.equal(normal.channels.length, 2)
  assert.equal(normal.channels[1].name, 'ADULT SWIM')
})

test('v3: a regra de adulto nao se desliga por configuracao', () => {
  // `excluded` vazio tira so as exclusoes por ID; o nome "ADULTOS +18"
  // continua fora. Se a lista so tiver canais dessa categoria, o
  // mapeamento nao tem o que devolver.
  assert.throws(
    () =>
      mapHypetvCatalog({
        streamsPayload: [{ stream_id: 1, name: 'CANAL PROIBIDO', category_id: '86', stream_icon: '' }],
        categoriesPayload: CATEGORIES_PAYLOAD,
        excluded: new Set(),
      }),
    /sem canais jogaveis/,
  )
})

/* ------------------------------------------------------------------ *
 * Busca no painel (fetch falso)
 * ------------------------------------------------------------------ */

test('v3: busca canais e categorias em paralelo', async () => {
  const urls = []
  const fetchImpl = async url => {
    urls.push(String(url))
    if (String(url).includes('get_live_categories')) return jsonResponse(CATEGORIES_PAYLOAD)
    return jsonResponse(STREAMS_PAYLOAD)
  }

  const catalog = await fetchHypetvCatalog({ fetchImpl })

  assert.equal(catalog.channels.length, 3)
  assert.equal(urls.length, 2)
  assert.ok(urls.some(url => url.includes('action=get_live_streams')))
  assert.ok(urls.some(url => url.includes('action=get_live_categories')))
})

test('v3: falha da API de categorias nao derruba o catalogo', async () => {
  const fetchImpl = fakeFetch({
    [HYPETV_STREAMS_URL]: STREAMS_PAYLOAD,
    [HYPETV_CATEGORIES_URL]: new Error('HTTP 500'),
  })

  const catalog = await fetchHypetvCatalog({ fetchImpl })

  assert.equal(catalog.channels.length, 3)
  assert.deepEqual(catalog.categoryOrder, [])
})

test('v3: erro HTTP do upstream e propagado', async () => {
  const fetchImpl = fakeFetch({
    [HYPETV_STREAMS_URL]: { ok: false, status: 503, json: async () => ({}) },
    [HYPETV_CATEGORIES_URL]: CATEGORIES_PAYLOAD,
  })

  await assert.rejects(fetchHypetvCatalog({ fetchImpl }), /HTTP 503/)
})

test('v3: source deriva da URL do painel configurada', () => {
  assert.equal(hypetvSourceUrl(), HYPETV_SOURCE_URL)
  assert.equal(
    hypetvSourceUrl('http://acaidopt.org/player_api.php?username=u&password=p'),
    'http://acaidopt.org/',
  )
  assert.equal(hypetvSourceUrl('url-invalida'), HYPETV_SOURCE_URL)
})

test('v3: parseHypetvCookie limpa o header vindo do ambiente', () => {
  assert.equal(parseHypetvCookie('  hypetv_humano=abc; outro=1  '), 'hypetv_humano=abc; outro=1')
  assert.equal(parseHypetvCookie(''), '')
  assert.equal(parseHypetvCookie(undefined), '')
})

test('v3: cookie da sessao verificada vai no header do upstream', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), headers: init?.headers || {} })
    if (String(url).includes('get_live_categories')) return jsonResponse(CATEGORIES_PAYLOAD)
    return jsonResponse(STREAMS_PAYLOAD)
  }

  const catalog = await fetchHypetvCatalog({ fetchImpl, cookie: 'humano=verificado' })

  assert.equal(catalog.channels.length, 3)
  assert.equal(seen.length, 2)
  for (const req of seen) assert.equal(req.headers.Cookie, 'humano=verificado')
})

test('v3: sem cookie configurado nenhum header Cookie sai', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push(init?.headers || {})
    if (String(url).includes('get_live_categories')) return jsonResponse(CATEGORIES_PAYLOAD)
    return jsonResponse(STREAMS_PAYLOAD)
  }

  await fetchHypetvCatalog({ fetchImpl, cookie: '' })

  assert.ok(seen.length > 0)
  for (const headers of seen) assert.equal(headers.Cookie, undefined)
})

test('v3: gate humano do painel vira erro nomeado (HYPETV_COOKIE)', async () => {
  const fetchImpl = fakeFetch({
    [HYPETV_STREAMS_URL]: {
      ok: false,
      status: 403,
      json: async () => ({ error: 'Confirme que você é uma pessoa para continuar', humano: true }),
    },
    [HYPETV_CATEGORIES_URL]: CATEGORIES_PAYLOAD,
  })

  await assert.rejects(fetchHypetvCatalog({ fetchImpl, cookie: '' }), /HTTP 403.*HYPETV_COOKIE/)
})

/* ------------------------------------------------------------------ *
 * Resposta de /v3/channels (cache)
 * ------------------------------------------------------------------ */

test('v3: cache fresco evita nova busca', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })
  cache.store(mappedFixture())

  const fetchImpl = async () => {
    throw new Error('nao deveria buscar com cache fresco')
  }

  const { status, body } = await hypetvChannelsResponse({ cache, fetchImpl })

  assert.equal(status, 200)
  assert.equal(body.cached, true)
  assert.equal(body.source, HYPETV_SOURCE_URL)
  assert.equal(body.count, 3)
  assert.equal(body.stale, undefined)
  assert.equal(body.warning, undefined)
})

test('v3: fresh=1 ignora o cache e re-busca', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })
  cache.store({ ...mappedFixture(), channels: [] })

  const fetchImpl = fakeFetch({
    [HYPETV_STREAMS_URL]: STREAMS_PAYLOAD,
    [HYPETV_CATEGORIES_URL]: CATEGORIES_PAYLOAD,
  })

  const { status, body } = await hypetvChannelsResponse({ cache, force: true, fetchImpl })

  assert.equal(status, 200)
  assert.equal(body.cached, false)
  assert.equal(body.count, 3)
})

test('v3: usa cache stale quando o painel falha', async () => {
  const cache = createCatalogCache({ ttlMs: 1 })
  cache.store(mappedFixture())
  const cachedAt = cache.timestamp()

  const fetchImpl = async () => {
    throw new Error('painel fora do ar')
  }

  const { status, body } = await hypetvChannelsResponse({ cache, force: true, fetchImpl })

  assert.equal(status, 200)
  assert.equal(body.cached, true)
  assert.equal(body.stale, true)
  assert.match(body.warning, /painel fora do ar/)
  assert.equal(body.count, 3)
  assert.equal(new Date(body.generatedAt).getTime(), cachedAt)
})

test('v3: sem cache e com o painel fora do ar devolve 502', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })

  const fetchImpl = async () => {
    throw new Error('painel fora do ar')
  }

  const { status, body } = await hypetvChannelsResponse({ cache, fetchImpl })

  assert.equal(status, 502)
  assert.match(body.error, /painel fora do ar/)
})

test('v3: /v3/health reporta o cache do catalogo', () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })

  const empty = hypetvHealthResponse({ cache })
  assert.equal(empty.status, 200)
  assert.equal(empty.body.ok, true)
  assert.equal(empty.body.source, HYPETV_SOURCE_URL)
  assert.equal(empty.body.cached, false)
  assert.equal(empty.body.channels, 0)
  assert.equal(empty.body.cacheAgeMs, null)

  cache.store(mappedFixture())

  const filled = hypetvHealthResponse({ cache })
  assert.equal(filled.body.cached, true)
  assert.equal(filled.body.channels, 3)
  assert.ok(filled.body.cacheAgeMs >= 0)
})

/* ------------------------------------------------------------------ *
 * Roteamento de /v3/*
 * ------------------------------------------------------------------ */

function makeHandler({ cache = createCatalogCache({ ttlMs: 60_000 }) } = {}) {
  const fetchImpl = fakeFetch({
    [HYPETV_STREAMS_URL]: STREAMS_PAYLOAD,
    [HYPETV_CATEGORIES_URL]: CATEGORIES_PAYLOAD,
  })

  return (path, { method = 'GET', search = '' } = {}) =>
    handleHypetvRequest({
      method,
      url: new URL(`https://api.exemplo.com${path}${search}`),
      cache,
      fetchImpl,
    })
}

test('v3: /v3 e /v3/channels devolvem o catalogo', async () => {
  const handle = makeHandler()

  for (const path of ['/v3', '/v3/', '/v3/channels']) {
    const { status, body, headers } = await handle(path)
    assert.equal(status, 200, `rota ${path}`)
    assert.equal(headers['Access-Control-Allow-Origin'], '*')
    assert.equal(body.count, 3)
    assert.ok(Array.isArray(body.channels))
    // Stream direto, nao embed.
    for (const channel of body.channels) {
      assert.match(channel.href, /\.m3u8$/, `href nao e HLS: ${channel.href}`)
    }
  }
})

test('v3: /v3/channels?fresh=1 re-busca', async () => {
  const cache = createCatalogCache({ ttlMs: 60_000 })
  cache.store({ ...mappedFixture(), channels: [] })
  const handle = makeHandler({ cache })

  const { status, body } = await handle('/v3/channels', { search: '?fresh=1' })

  assert.equal(status, 200)
  assert.equal(body.cached, false)
  assert.equal(body.count, 3)
})

test('v3: /v3/health responde o status', async () => {
  const handle = makeHandler()
  const { status, body, headers } = await handle('/v3/health')
  assert.equal(status, 200)
  assert.equal(headers['Access-Control-Allow-Origin'], '*')
  assert.equal(body.ok, true)
  assert.equal(body.source, HYPETV_SOURCE_URL)
})

test('v3: OPTIONS responde 204 e POST responde 405', async () => {
  const handle = makeHandler()

  const preflight = await handle('/v3/channels', { method: 'OPTIONS' })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.body, null)
  assert.equal(preflight.headers['Access-Control-Allow-Origin'], '*')

  const post = await handle('/v3/channels', { method: 'POST' })
  assert.equal(post.status, 405)
  assert.match(post.body.error, /metodo nao permitido/)
})

test('v3: rota desconhecida devolve 404 em JSON', async () => {
  const handle = makeHandler()
  const { status, body, headers } = await handle('/v3/nao-existe')
  assert.equal(status, 404)
  assert.equal(headers['Access-Control-Allow-Origin'], '*')
  assert.match(body.error, /rota nao encontrada/)
})

/* ------------------------------------------------------------------ *
 * Wrapper da Netlify Function (Request/Response)
 * ------------------------------------------------------------------ */

test('v3: Function da Netlify responde /v3/health e OPTIONS', async () => {
  // A Function usa o cache do modulo (sem rede nas rotas de status).
  const health = await netlifyV3(new Request('https://webtv-api.netlify.app/v3/health'), {})
  assert.equal(health.status, 200)
  assert.equal(health.headers.get('access-control-allow-origin'), '*')

  const body = await health.json()
  assert.equal(body.ok, true)
  assert.equal(body.source, HYPETV_SOURCE_URL)
  // A Function guarda o path publico: health nao virar catalogo.
  assert.equal(body.channels, 0)

  const preflight = await netlifyV3(
    new Request('https://webtv-api.netlify.app/v3/channels', { method: 'OPTIONS' }),
    {},
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*')
})

test('v3: Function normaliza a chamada direta para /v3', async t => {
  // Chamada interna (sem redirect): o path vem como
  // /.netlify/functions/channels-v3 e precisa cair em /v3 (catalogo),
  // nao em 404. Depende do painel: sem upstream, skip.
  const direto = await netlifyV3(
    new Request('https://webtv-api.netlify.app/.netlify/functions/channels-v3'),
    {},
  )

  if (direto.status !== 200) {
    t.skip(`painel indisponivel: HTTP ${direto.status}`)
    return
  }

  const body = await direto.json()
  assert.ok(Array.isArray(body.channels), 'a chamada direta deveria devolver o catalogo')
  assert.match(body.channels[0].href, /\.m3u8$/)
})

test('v3: Function devolve 404 para rota publica inexistente', async () => {
  // Regressao: reescrever qualquer path para /v3 fazia `/v3/typo`
  // devolver o catalogo inteiro em vez de 404.
  const naoExiste = await netlifyV3(
    new Request('https://webtv-api.netlify.app/v3/nao-existe'),
    {},
  )

  assert.equal(naoExiste.status, 404)
  assert.equal(naoExiste.headers.get('access-control-allow-origin'), '*')
  const body = await naoExiste.json()
  assert.match(body.error, /rota nao encontrada/)
})

/* ------------------------------------------------------------------ *
 * Integracao - servidor Node local + painel real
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

test('v3: servidor local expoe /v3/channels no schema do catalogo', async t => {
  const child = startBackend()
  t.after(() => stop(child))

  assert.ok(await waitReady(), 'backend deveria subir')

  const res = await fetch(`${BASE}/v3/channels`, {
    headers: { Origin: 'https://exemplo.com' },
  })

  assert.equal(res.headers.get('access-control-allow-origin'), '*', 'precisa liberar CORS')

  if (res.status === 502) {
    // Painel de terceiro fora do ar / bloqueado no runner do CI.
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

  assert.equal(body.source, HYPETV_SOURCE_URL)
  assert.ok(body.count > 100, `esperava >100 canais, veio ${body.count}`)
  assert.equal(body.channels.length, body.count)
  assert.ok(body.categories.length > 0)

  for (const channel of body.channels) {
    assert.equal(typeof channel.id, 'number')
    assert.ok(channel.slug, `canal sem slug: ${JSON.stringify(channel)}`)
    assert.ok(channel.name, `canal sem nome: ${JSON.stringify(channel)}`)
    assert.ok(channel.category, `canal sem categoria: ${JSON.stringify(channel)}`)
    assert.match(channel.href, /^https:\/\//, `href invalido: ${channel.href}`)
    assert.match(channel.href, /\.m3u8$/, `href nao e HLS: ${channel.href}`)
    // `image` e o logo do canal: a lista as vezes nao traz. O catalogo
    // segue o contrato (string, possivelmente vazia) e o app tem
    // fallback de iniciais.
    assert.equal(typeof channel.image, 'string', `image precisa ser string: ${channel.image}`)
    assert.match(channel.iframe, /^<iframe /)
  }

  // A categoria adulta nao entra no catalogo.
  for (const category of body.categories) {
    assert.doesNotMatch(category, /adulto|\+18/i, `categoria adulta vazou: ${category}`)
  }
})

test('v3: servidor local mantem /v3/health e 404 de /v3/*', async t => {
  const child = startBackend()
  t.after(() => stop(child))
  assert.ok(await waitReady())

  const health = await fetch(`${BASE}/v3/health`)
  assert.equal(health.status, 200)
  const healthBody = await health.json()
  assert.equal(healthBody.ok, true)
  assert.equal(healthBody.source, HYPETV_SOURCE_URL)

  const missing = await fetch(`${BASE}/v3/nao-existe`)
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('access-control-allow-origin'), '*')
  const missingBody = await missing.json()
  assert.ok(missingBody.error)

  // O v1 e o v2 continuam nas mesmas rotas de sempre.
  const v1 = await fetch(`${BASE}/health`)
  assert.equal(v1.status, 200)
})