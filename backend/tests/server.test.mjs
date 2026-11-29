/**
 * Testes do backend WebTV (backend/server.mjs).
 *
 * Valida o que resolve o problema de CORS: o servico busca o site no servidor
 * e devolve JSON limpo com `Access-Control-Allow-Origin: *`.
 *
 * Run: node --test backend/tests/server.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const BACKEND = resolve(HERE, '..', 'server.mjs')

const PORT = 8099
const BASE = `http://127.0.0.1:${PORT}`

/** Sobe o backend numa porta livre e devolve o handle. */
function startBackend(env = {}) {
  const child = spawn(process.execPath, [BACKEND], {
    env: { ...process.env, PORT: String(PORT), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return child
}

/** Espera o servidor responder. */
async function waitReady(timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/health`)
      if (res.ok) return true
    } catch {
      /* ainda subindo */
    }
    await new Promise(r => setTimeout(r, 200))
  }
  return false
}

async function stop(child) {
  child.kill()
  await new Promise(r => setTimeout(r, 300))
}

test('backend: /health responde com CORS', async t => {
  const child = startBackend()
  t.after(() => stop(child))

  assert.ok(await waitReady(), 'backend deveria subir')

  const health = await fetch(`${BASE}/health`)
  assert.equal(health.status, 200)
  assert.equal(health.headers.get('access-control-allow-origin'), '*')
  const healthBody = await health.json()
  assert.equal(healthBody.ok, true)
})

test('backend: /channels traz o catalogo com CORS', async t => {
  const child = startBackend()
  t.after(() => stop(child))

  assert.ok(await waitReady(), 'backend deveria subir')

  const res = await fetch(`${BASE}/channels`, { headers: { Origin: 'https://exemplo.com' } })

  // O CORS vem do proprio backend: vale mesmo quando o upstream falha.
  assert.equal(res.headers.get('access-control-allow-origin'), '*', 'precisa liberar CORS')

  if (res.status === 502) {
    // O catalogo vem de um site de terceiro (embedcanais.online). Quando
    // ele esta fora do ar - ou bloqueia a rede do runner do CI - o
    // backend responde 502. O CI nao pode depender de um site externo:
    // o teste e marcado como "skipped" (o mesmo padrao do `test:parser:live`
    // da v2). Localmente, com o site no ar, ele roda inteiro.
    const body = await res.json().catch(() => ({}))
    t.skip(`upstream indisponivel: ${body.error || `HTTP ${res.status}`}`)
    return
  }

  assert.equal(res.status, 200)

  const body = await res.json()
  assert.ok(body.count > 50, `esperava >50 canais, veio ${body.count}`)
  assert.ok(Array.isArray(body.categories))
  assert.ok(body.categories.length > 0)
  // Agora /channels e a v1, servida pela API publica api.reidoscanais.im.
  assert.equal(body.source, 'https://api.reidoscanais.im/')

  for (const ch of body.channels) {
    assert.ok(ch.name, `canal sem nome: ${JSON.stringify(ch)}`)
    assert.ok(ch.slug, `canal sem slug: ${JSON.stringify(ch)}`)
    assert.ok(ch.category, `canal sem categoria: ${JSON.stringify(ch)}`)
    assert.ok(ch.href, `canal sem href: ${JSON.stringify(ch)}`)
    assert.ok(ch.image, `canal sem image: ${JSON.stringify(ch)}`)
  }
})

test('backend: preflight OPTIONS responde 204 com CORS', async t => {
  const child = startBackend()
  t.after(() => stop(child))
  assert.ok(await waitReady())

  const res = await fetch(`${BASE}/channels`, { method: 'OPTIONS' })
  assert.equal(res.status, 204)
  assert.equal(res.headers.get('access-control-allow-origin'), '*')
})

test('backend: rota desconhecida devolve 404 em JSON', async t => {
  const child = startBackend()
  t.after(() => stop(child))
  assert.ok(await waitReady())

  const res = await fetch(`${BASE}/nao-existe`)
  assert.equal(res.status, 404)
  assert.equal(res.headers.get('access-control-allow-origin'), '*')
  const body = await res.json()
  assert.ok(body.error)
})

test('backend: com upstream invalido devolve 502 (sem cache)', async t => {
  // O catalogo v2 (embedcanais) agora aceita override por env var.
  const child = startBackend({ EMBEDCANAIS_SOURCE_URL: 'https://localhost:9/nao-existe' })
  t.after(() => stop(child))
  assert.ok(await waitReady())

  // V2 = embedcanais.online, entao e a rota /v2 que deve falhar.
  const res = await fetch(`${BASE}/v2/channels`)
  assert.equal(res.status, 502)
  const body = await res.json()
  assert.ok(body.error)
})
