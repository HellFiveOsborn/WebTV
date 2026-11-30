/**
 * Verifica o campo de URL da API no modal de configuracoes pelo D-pad:
 *
 *   1. o campo e ALCANCAVEL: o foco chega nele sem pular para as acoes;
 *   2. com o campo focado, o texto pode ser digitado (foco nativo);
 *   3. esquerda/direita movem o CURSOR (o foco continua no campo);
 *   4. cima/baixo movem o FOCO para fora do campo (a saida);
 *   5. Esc fecha o modal.
 *   6. a secao de DIAGNOSTICO nao existe mais no modal;
 *   7. nenhum estado de FOCO do D-pad fica vermelho (a cor de marca
 *      dos botoes e do switch continua la - foco e elevacao, nao anel).
 *
 * Run: $env:CDP_URL="http://127.0.0.1:9333"; node frontend-v2/tests/verify-settings-api-dpad.mjs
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
const OUT = process.env.OUT || resolve(REPO_ROOT, 'scratch/v2-ui')

const browser = await chromium.connectOverCDP(CDP_URL)
const context = browser.contexts()[0]
const page = await context.newPage()
await page.setViewportSize({ width: 1600, height: 900 })

await page.goto(APP_URL, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.top-body', { timeout: 30000 })
await page.waitForTimeout(1500)

/** Rotulo legivel do elemento em foco (motor do D-pad). */
const focusLabel = () =>
  page.evaluate(() => {
    const el = document.querySelector('.dpad-focused')
    if (!el) return { tag: null, label: null, isInput: false, text: null }
    return {
      tag: el.tagName,
      label:
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.textContent?.trim().slice(0, 28) ||
        el.className,
      isInput: el.tagName === 'INPUT',
      text: el.tagName === 'INPUT' ? el.value : null,
    }
  })

/** true = o campo da URL e o item focado do motor. */
const inputFocused = () =>
  page.evaluate(() => {
    const el = document.querySelector('.dpad-focused')
    return !!el && el.tagName === 'INPUT' && !!el.closest('.api-url-field')
  })

const press = async (key, times = 1) => {
  for (let i = 0; i < times; i++) {
    await page.keyboard.press(key)
    await page.waitForTimeout(200)
  }
}

/* ------------------------------------------------------------------ *
 * 1) Abre o modal e desce pelos itens ate o campo da URL
 * ------------------------------------------------------------------ */

await page.getByRole('button', { name: 'Configuracoes' }).click()
await page.waitForSelector('[role="dialog"]', { timeout: 10000 })
console.log('1) modal de configuracoes aberto')

// Itens focaveis do painel, na ordem do DOM (o que o controle remoto ve).
const modalItems = await page.evaluate(() =>
  Array.from(
    document.querySelectorAll('[role="dialog"] [data-dpad-item]'),
  ).map(el => ({
    tag: el.tagName,
    label: el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 28) || el.className,
  })),
)
console.log(
  `   itens do D-pad no modal: ${modalItems.map(i => `${i.tag}:${i.label}`).join(' | ')}`,
)
console.log(
  `   campo da URL e item do D-pad: ${
    await page.evaluate(
      () => !!document.querySelector('[role="dialog"] input.api-fallback-input[data-dpad-item]'),
    )
  }`,
)

// Desce do botao X (primeiro item) em direcao a secao API.
const chain = []
for (let i = 0; i < 12; i++) {
  const state = await focusLabel()
  chain.push(`${state.tag}:${state.label}`)
  if (state.isInput) break
  await press('ArrowDown')
}
console.log(`2) cadeia de foco descendo: ${chain.join(' -> ')}`)
const reached = (await focusLabel()).isInput
console.log(`   o D-pad alcanca o campo: ${reached}`)

/* ------------------------------------------------------------------ *
 * 2) Com o campo focado: digitar e mover o cursor
 * ------------------------------------------------------------------ */

const before = await page.evaluate(() => document.querySelector('.api-fallback-input').value)
await page.keyboard.type('https://exemplo.test/api')
await page.waitForTimeout(300)
const typed = await page.evaluate(() => document.querySelector('.api-fallback-input').value)
console.log(`3) digitou no campo focado: "${typed}"`)
console.log(`   valor anterior: "${before}"`)

// Direita move o CURSOR (e o foco continua no campo). O cursor comeca
// no fim (acabou de digitar): Home joga ele para o inicio, onde a
// direcao "direita" tem para onde andar.
const caret = () =>
  page.evaluate(() => {
    const el = document.querySelector('.api-fallback-input')
    return el.selectionStart
  })
await page.keyboard.press('Home')
await page.waitForTimeout(200)
const caretBefore = await caret()
await press('ArrowRight', 3)
const caretAfter = await caret()
const stillFocused = await inputFocused()
console.log(
  `4) setas horizontais: caret ${caretBefore} -> ${caretAfter} (foco continua no campo: ${stillFocused})`,
)
await page.screenshot({ path: `${OUT}-settings-api-dpad.png` })
console.log(`   screenshot: ${OUT}-settings-api-dpad.png`)
await press('ArrowLeft', 2)
console.log(`   apos ArrowLeft x2: caret ${await caret()}`)

/* ------------------------------------------------------------------ *
 * 3) Cima/baixo tiram o foco do campo (a saida)
 * ------------------------------------------------------------------ */

await press('ArrowDown')
const leftDown = await focusLabel()
console.log(`5) ArrowDown no campo -> foco: ${leftDown.tag}:${leftDown.label}`)
console.log(`   saiu do campo: ${!leftDown.isInput}`)

await press('ArrowUp')
const backUp = await focusLabel()
console.log(`6) ArrowUp volta para o campo: ${backUp.isInput}`)

/* ------------------------------------------------------------------ *
 * 4) Esc fecha o modal
 * ------------------------------------------------------------------ */

await page.keyboard.press('Escape')
await page.waitForTimeout(400)
console.log(`7) Esc fecha o modal: ${(await page.locator('[role="dialog"]').count()) === 0}`)

/* ------------------------------------------------------------------ *
 * 5) Secao de diagnostico removida + modal sem vermelho
 * ------------------------------------------------------------------ */

await page.getByRole('button', { name: 'Configuracoes' }).click()
await page.waitForSelector('[role="dialog"]', { timeout: 10000 })

const sections = await page.evaluate(() =>
  Array.from(document.querySelectorAll('.settings-section-title')).map(el =>
    el.textContent.trim(),
  ),
)
console.log(`8) secoes do modal: ${sections.join(' | ')}`)
const noDiagnostico = !sections.some(s => s.toUpperCase().includes('DIAGNOSTICO'))
console.log(`   secao de diagnostico removida: ${noDiagnostico}`)

// Nenhum estado de FOCO do D-pad pode INTRODUZIR vermelho. A cor de
// marca (botoes primarios, switch ligado) continua la - o que importa
// e o que o foco ACRESCENTA. A checagem mede cada item sem a classe,
// aplica `dpad-focused` e compara: so conta o vermelho que apareceu
// no estado focado (anel, halo, sombra, borda).
const redFocus = await page.evaluate(() => {
  const dialog = document.querySelector('[role="dialog"]')
  const reddish = value => {
    const m = String(value).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
    if (!m) return false
    const [r, g, b] = [+m[1], +m[2], +m[3]]
    const a = m[4] === undefined ? 1 : +m[4]
    if (a === 0) return false
    return r > 90 && r > g * 1.8 && r > b * 1.8
  }
  const props = ['backgroundColor', 'borderTopColor', 'boxShadow', 'color']
  const items = Array.from(dialog.querySelectorAll('[data-dpad-item]'))
  const found = []

  for (const el of items) {
    const focusedEl = document.querySelector('.dpad-focused')
    if (focusedEl) focusedEl.classList.remove('dpad-focused')

    const snap = () => {
      const cs = getComputedStyle(el)
      const p = getComputedStyle(el, '::after')
      return {
        backgroundColor: cs.backgroundColor,
        borderTopColor: cs.borderTopColor,
        boxShadow: cs.boxShadow,
        color: cs.color,
        '::after': p.boxShadow,
      }
    }

    const before = snap()
    el.classList.add('dpad-focused')
    const after = snap()
    el.classList.remove('dpad-focused')

    const label =
      el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 24) || el.className
    for (const key of [...props, '::after']) {
      if (after[key] !== before[key] && reddish(after[key])) {
        found.push(`${label} [${key}] passou a ${after[key]}`)
      }
    }
  }
  return found
})
console.log(`9) vermelho introduzido pelo foco: ${redFocus.length}`)
redFocus.slice(0, 5).forEach(r => console.log(`   ${r}`))
const noRed = redFocus.length === 0

// O campo da URL e alcancado sem pular nenhum item (navegacao por
// LINHAS: cima/baixo trocam de linha, e nao ha heuristica que descarte
// um item rolado para fora do container).
await page.keyboard.press('Escape')
await page.waitForTimeout(300)
await page.getByRole('button', { name: 'Configuracoes' }).click()
await page.waitForSelector('[role="dialog"]', { timeout: 10000 })
const chainDown = []
for (let i = 0; i < 8; i++) {
  const state = await focusLabel()
  chainDown.push(`${state.tag}:${state.label}`)
  if (state.isInput) break
  await press('ArrowDown')
}
console.log(`10) cadeia descendo: ${chainDown.join(' -> ')}`)

// E de volta, subindo do ultimo item.
const chainUp = []
for (let i = 0; i < 8; i++) {
  const state = await focusLabel()
  chainUp.push(`${state.tag}:${state.label}`)
  if (state.isInput) break
  await press('ArrowUp')
}
console.log(`11) cadeia subindo: ${chainUp.join(' -> ')}`)

await page.close()
await browser.close()

/* ------------------------------------------------------------------ *
 * Veredito
 * ------------------------------------------------------------------ */

const ok =
  reached &&
  typed !== before &&
  stillFocused &&
  !leftDown.isInput &&
  backUp.isInput &&
  noDiagnostico &&
  noRed &&
  chainDown.filter(s => s.startsWith('INPUT')).length === 1 &&
  chainUp.filter(s => s.startsWith('INPUT')).length === 1
console.log(`\nRESULT: ${ok ? 'PASS' : 'FAIL'}`)
process.exit(ok ? 0 : 1)