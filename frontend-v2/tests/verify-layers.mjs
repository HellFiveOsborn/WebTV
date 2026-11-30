/**
 * Verifica o isolamento das CAMADAS do D-pad (configuracoes e busca):
 *
 *   1. com uma camada aberta, o fundo (`#root`) fica `inert` e a pagina
 *      de tras nao rola;
 *   2. as setas nunca movem o foco para itens da pagina de tras;
 *   3. o topo da tela (barra superior) nao fica clicavel por cima da
 *      camada;
 *   4. no desktop, cima/baixo ENTRAM no teclado virtual e as setas
 *      navegam nas teclas (o teclado nao fica "morto");
 *   5. no modo TV (ponteiro grosso), o teclado virtual e o foco
 *      exclusivo e o campo e somente-leitura;
 *   6. ao fechar, o fundo volta a ser interativo e a rolagem e
 *      restaurada.
 *
 * Run: $env:CDP_URL="http://127.0.0.1:9333"; node frontend-v2/tests/verify-layers.mjs
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const { chromium } = await import(
  pathToFileURL(resolve(REPO_ROOT, 'frontend/node_modules/playwright-core/index.mjs')).href
)

const CDP_URL = process.env.CDP_URL || 'http://127.0.0.1:9333'
const APP_URL = process.env.APP_URL || 'http://localhost:3001/WebTV/v2/'

const browser = await chromium.connectOverCDP(CDP_URL)
const context = browser.contexts()[0]
const page = await context.newPage()
await page.setViewportSize({ width: 1600, height: 900 })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

/** Estado do foco/camada/fundo. */
const state = () =>
  page.evaluate(() => {
    const focus = document.querySelector('.dpad-focused')
    const layer = document.querySelector('.search-overlay, .modal-panel')
    const root = document.getElementById('root')
    const label = el =>
      el
        ? el.getAttribute('aria-label') ||
          el.getAttribute('placeholder') ||
          el.textContent?.trim().slice(0, 24) ||
          el.className
        : null
    return {
      focusTag: focus?.tagName ?? null,
      focusLabel: label(focus),
      focusInsideLayer: !!(focus && layer && layer.contains(focus)),
      rootInert: root?.hasAttribute('inert') ?? false,
      bodyOverflow: getComputedStyle(document.body).overflow,
      modal: !!document.querySelector('.modal-panel'),
      search: !!document.querySelector('.search-overlay'),
      vkb: !!document.querySelector('.vkb'),
      activeTag: document.activeElement?.tagName ?? null,
      activeLabel: label(document.activeElement),
      activeIsVkbKey: !!document.activeElement?.closest?.('.vkb'),
      inputReadOnly: document.querySelector('.search-overlay-input')?.readOnly ?? null,
      inputValue: document.querySelector('.search-overlay-input')?.value ?? null,
      topElement: (() => {
        const el = document.elementFromPoint(60, 30)
        return el ? `${el.tagName}.${String(el.className).split(' ')[0]}` : null
      })(),
    }
  })

const press = async (key, times = 1) => {
  for (let i = 0; i < times; i++) {
    await page.keyboard.press(key)
    await page.waitForTimeout(220)
  }
}

await page.goto(APP_URL, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.top-body', { timeout: 30000 })
await page.waitForTimeout(1200)

/* ------------------------------------------------------------------ *
 * 1) Modal de configuracoes: fundo inerte e foco preso
 * ------------------------------------------------------------------ */
await page.getByRole('button', { name: 'Configuracoes' }).click()
await page.waitForSelector('[role="dialog"]', { timeout: 10000 })
await page.waitForTimeout(500)

let s = await state()
check('modal: fundo #root inerte', s.rootInert)
check('modal: rolagem do fundo travada', s.bodyOverflow === 'hidden', s.bodyOverflow)
check('modal: topo coberto pela camada', s.topElement === 'DIV.modal-backdrop', s.topElement)
check('modal: foco dentro da camada', s.focusInsideLayer, s.focusLabel)

let leaked = false
for (let i = 0; i < 10; i++) {
  await press(i % 2 === 0 ? 'ArrowDown' : 'ArrowRight')
  const st = await state()
  if (!st.focusInsideLayer) {
    leaked = true
    console.log(`   vazou para: ${st.focusTag}:${st.focusLabel}`)
  }
}
check('modal: 10 setas sem vazar para o fundo', !leaked)

await page.keyboard.press('Escape')
await page.waitForTimeout(600)
s = await state()
check('modal: fechou com Esc', !s.modal)
check('modal: fundo volta a ser interativo', !s.rootInert)
check('modal: rolagem restaurada', s.bodyOverflow !== 'hidden', s.bodyOverflow)

/* ------------------------------------------------------------------ *
 * 2) Busca no desktop: camada modal + teclado virtual vivo
 * ------------------------------------------------------------------ */
await page.locator('[aria-label="Pesquisar"]').click()
await page.waitForSelector('.search-overlay', { timeout: 10000 })
await page.waitForTimeout(500)

s = await state()
check('busca: fundo #root inerte', s.rootInert)
check('busca: topo coberto pela busca', s.topElement === 'DIV.search-overlay', s.topElement)
check('busca: foco inicial no campo', s.focusTag === 'INPUT', s.focusTag)
check('busca: campo editavel no desktop', s.inputReadOnly === false)

await page.locator('.vkb-show').click()
await page.waitForSelector('.vkb', { timeout: 10000 })
await page.waitForTimeout(400)

s = await state()
check('busca: teclado aberto com foco no campo', s.focusTag === 'INPUT' && s.activeTag === 'INPUT')

await press('ArrowDown')
s = await state()
check('busca desktop: ArrowDown entra no teclado', s.activeIsVkbKey, s.activeLabel)
check('busca desktop: foco do D-pad dentro da camada', s.focusInsideLayer)

const activeBefore = await page.evaluate(
  () => document.querySelector('.vkb-key.active')?.getAttribute('aria-label') ?? null,
)
await press('ArrowRight', 2)
const activeAfter = await page.evaluate(
  () => document.querySelector('.vkb-key.active')?.getAttribute('aria-label') ?? null,
)
check(
  'busca desktop: setas andam nas teclas',
  !!activeBefore && !!activeAfter && activeBefore !== activeAfter,
  `${activeBefore} -> ${activeAfter}`,
)

await press('Enter')
await page.waitForTimeout(400)
s = await state()
check('busca desktop: Enter digita a tecla ativa', !!s.inputValue, s.inputValue)
check('busca desktop: teclado continua aberto', s.vkb)

await page.keyboard.press('Escape')
await page.waitForTimeout(500)
s = await state()
check('busca desktop: Esc recolhe o teclado', !s.vkb && s.search)
check('busca desktop: foco volta ao campo', s.focusTag === 'INPUT', s.focusTag)

await page.keyboard.press('Escape')
await page.waitForTimeout(500)
s = await state()
check('busca: fechou com Esc', !s.search)
check('busca: fundo volta a ser interativo', !s.rootInert)

/* ------------------------------------------------------------------ *
 * 3) Modo TV: teclado virtual exclusivo
 * ------------------------------------------------------------------ */
await page.evaluate(() => {
  const orig = window.matchMedia.bind(window)
  window.matchMedia = query => {
    if (String(query).includes('pointer: coarse')) {
      return {
        matches: true,
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        onchange: null,
        dispatchEvent() {
          return false
        },
      }
    }
    return orig(query)
  }
})

await page.locator('[aria-label="Pesquisar"]').click()
await page.waitForSelector('.search-overlay', { timeout: 10000 })
await page.waitForTimeout(600)

s = await state()
check('TV: campo somente-leitura', s.inputReadOnly === true)
check('TV: foco inicial em "Mostrar teclado"', s.focusLabel === 'Mostrar teclado', s.focusLabel)

await press('Enter')
await page.waitForSelector('.vkb', { timeout: 10000 })
await page.waitForTimeout(400)

s = await state()
check('TV: Enter abre o teclado virtual', s.vkb)
check('TV: foco na tecla ativa', s.activeIsVkbKey, s.activeLabel)

const tvBefore = await page.evaluate(
  () => document.querySelector('.vkb-key.active')?.getAttribute('aria-label') ?? null,
)
await press('ArrowRight', 2)
const tvAfter = await page.evaluate(
  () => document.querySelector('.vkb-key.active')?.getAttribute('aria-label') ?? null,
)
check(
  'TV: setas andam nas teclas',
  !!tvBefore && !!tvAfter && tvBefore !== tvAfter,
  `${tvBefore} -> ${tvAfter}`,
)

await press('Enter')
await page.waitForTimeout(400)
s = await state()
check('TV: Enter digita a tecla ativa', !!s.inputValue, s.inputValue)

await page.keyboard.press('Escape')
await page.waitForTimeout(500)
s = await state()
check('TV: Esc recolhe o teclado', !s.vkb && s.search)
check('TV: foco volta para "Mostrar teclado"', s.focusLabel === 'Mostrar teclado', s.focusLabel)

await page.keyboard.press('Escape')
await page.waitForTimeout(500)
s = await state()
check('TV: Esc fecha a busca', !s.search)
check('TV: fundo volta a ser interativo', !s.rootInert)

await page.close()
await browser.close()

console.log(`\nRESULT: ${failures.length === 0 ? 'PASS' : 'FAIL'}`)
if (failures.length > 0) console.log(`Falhas: ${failures.join(' | ')}`)
process.exit(failures.length === 0 ? 0 : 1)
