/**
 * Testes do bloqueio de selecao de texto e arrasto de imagens
 * (frontend-v2/src/lib/noDragSelect.ts).
 *
 * O que estes testes fixam:
 *   - os DOIS eventos (`selectstart`, `dragstart`) instalados em CAPTURE
 *     no document - sem capture o listener rodaria depois dos handlers
 *     da interface e depois do default do browser;
 *   - selecao de texto cancelada em alvo comum, PRESERVADA em campo
 *     editavel (`<input>`, `<textarea>`, `[contenteditable]`) e nos
 *     filhos deles (`closest`);
 *   - arrasto cancelado em QUALQUER alvo (link, imagem, texto) - o app
 *     nao tem recurso de arrastar;
 *   - idempotencia (StrictMode / hot reload nao duplica listeners);
 *   - ausencia de DOM nao quebra a instalacao.
 *
 * Run: node --test frontend-v2/tests/noDragSelect.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const V2_ROOT = resolve(HERE, '..')
const OUT_DIR = resolve(V2_ROOT, 'src/lib/__compiled__/noDragSelect')

/** Compila o modulo TS e importa o JS gerado. */
async function loadModule() {
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })

  execFileSync(
    process.execPath,
    [
      resolve(V2_ROOT, 'node_modules/typescript/bin/tsc'),
      resolve(V2_ROOT, 'src/lib/noDragSelect.ts'),
      '--outDir',
      OUT_DIR,
      '--module',
      'esnext',
      '--target',
      'es2020',
      '--moduleResolution',
      'bundler',
      '--skipLibCheck',
      '--strict',
      '--lib',
      'es2020,dom',
    ],
    { stdio: 'pipe', cwd: V2_ROOT },
  )

  return import(pathToFileURL(resolve(OUT_DIR, 'noDragSelect.js')).href)
}

/**
 * `document` falso que guarda os listeners registrados.
 *
 * @returns {{doc: object, dispatch: Function, count: Function}}
 */
function makeDocument() {
  const listeners = new Map()

  const doc = {
    addEventListener(type, handler, capture) {
      const list = listeners.get(type) || []
      list.push({ handler, capture: Boolean(capture) })
      listeners.set(type, list)
    },
  }

  return {
    doc,
    dispatch: (type, event) => {
      for (const entry of listeners.get(type) || []) entry.handler(event)
    },
    count: type => (listeners.get(type) || []).length,
    captured: type => (listeners.get(type) || []).every(entry => entry.capture),
  }
}

/** Elemento falso com tag e (opcional) `closest`. */
function element(tag, { closest = null, editable = false } = {}) {
  return {
    tagName: tag,
    isContentEditable: editable,
    closest: typeof closest === 'function' ? closest : () => null,
  }
}

/** Evento falso que registra se foi cancelado. */
function event(target) {
  const state = { prevented: false }
  return {
    target,
    preventDefault() {
      state.prevented = true
    },
    get prevented() {
      return state.prevented
    },
  }
}

/** Instala o modulo num `document` falso e devolve os cabos de teste. */
async function install() {
  const mod = await loadModule()
  const { doc, dispatch, count, captured } = makeDocument()

  globalThis.document = doc
  globalThis.window = { __webtvNoDragSelect: undefined }

  const installed = mod.installNoDragSelect()
  return { mod, dispatch, count, captured, installed }
}

test('noDragSelect: instala selectstart e dragstart em capture', async t => {
  const harness = await install()
  t.after(() => {
    delete globalThis.document
    delete globalThis.window
  })

  assert.equal(harness.installed, true, 'a primeira chamada instala')
  assert.equal(harness.count('selectstart'), 1)
  assert.equal(harness.count('dragstart'), 1)
  // Capture e o ponto: sem ele o listener roda depois do default.
  assert.equal(harness.captured('selectstart'), true)
  assert.equal(harness.captured('dragstart'), true)
})

test('noDragSelect: selecao de texto comum e cancelada', async t => {
  const harness = await install()
  t.after(() => {
    delete globalThis.document
    delete globalThis.window
  })

  for (const target of [element('DIV'), element('P'), element('BUTTON'), null]) {
    const ev = event(target)
    harness.dispatch('selectstart', ev)
    assert.equal(ev.prevented, true, `deveria cancelar em ${target?.tagName || 'alvo vazio'}`)
  }
})

test('noDragSelect: selecao continua valendo em campo editavel', async t => {
  const harness = await install()
  t.after(() => {
    delete globalThis.document
    delete globalThis.window
  })

  // O proprio campo...
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
    const ev = event(element(tag))
    harness.dispatch('selectstart', ev)
    assert.equal(ev.prevented, false, `nao deveria cancelar em <${tag}>`)
  }

  // ...o contenteditable...
  const editable = event(element('DIV', { editable: true }))
  harness.dispatch('selectstart', editable)
  assert.equal(editable.prevented, false, 'nao deveria cancelar em contenteditable')

  // ...e o no de texto FILHO do campo (o `selectstart` nasce nele).
  const child = event(element('#text', { closest: selector => selector.includes('input') }))
  harness.dispatch('selectstart', child)
  assert.equal(child.prevented, false, 'nao deveria cancelar dentro de um input')
})

test('noDragSelect: arrasto e cancelado em qualquer alvo', async t => {
  const harness = await install()
  t.after(() => {
    delete globalThis.document
    delete globalThis.window
  })

  // Fantasma do link: foi ASSIM que o defeito apareceu - o card do
  // canal e um <a href> inteiro, e arrastar mostrava nome + URL.
  const link = event(element('A'))
  harness.dispatch('dragstart', link)
  assert.equal(link.prevented, true, 'deveria cancelar o arrasto do link')

  // Fantasma da imagem...
  const img = event(element('IMG'))
  harness.dispatch('dragstart', img)
  assert.equal(img.prevented, true, 'deveria cancelar o arrasto da imagem')

  // ...de SVG...
  const svg = event(element('image'))
  harness.dispatch('dragstart', svg)
  assert.equal(svg.prevented, true, 'deveria cancelar o arrasto do <image> de SVG')

  // ...e o fantasma do texto selecionado.
  const text = event(element('#text'))
  harness.dispatch('dragstart', text)
  assert.equal(text.prevented, true, 'deveria cancelar o arrasto do texto')

  // O app nao tem UM recurso de arrastar: bloquear tudo e a regra.
  const div = event(element('DIV'))
  harness.dispatch('dragstart', div)
  assert.equal(div.prevented, true, 'nao deveria sobrar arrasto nenhum')

  const semAlvo = event(null)
  harness.dispatch('dragstart', semAlvo)
  assert.equal(semAlvo.prevented, true, 'arrasto sem alvo conhecido tambem cancela')
})

test('noDragSelect: instalar duas vezes nao duplica listeners', async t => {
  const mod = await loadModule()
  const { doc, count } = makeDocument()

  globalThis.document = doc
  globalThis.window = {}

  t.after(() => {
    delete globalThis.document
    delete globalThis.window
  })

  assert.equal(mod.installNoDragSelect(), true)
  assert.equal(mod.installNoDragSelect(), false, 'a segunda chamada nao reinstala')
  assert.equal(mod.installNoDragSelect(), false)

  assert.equal(count('selectstart'), 1, 'sem listener duplicado')
  assert.equal(count('dragstart'), 1, 'sem listener duplicado')
})

test('noDragSelect: sem DOM a instalacao nao quebra', async t => {
  const mod = await loadModule()

  // Node puro: sem document e sem window.
  t.after(() => {
    delete globalThis.document
    delete globalThis.window
  })

  delete globalThis.document
  delete globalThis.window

  assert.equal(mod.installNoDragSelect(), false, 'sem DOM nao instala e nao lanca')
})