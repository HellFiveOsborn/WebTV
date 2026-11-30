/**
 * Verifica SOMENTE a previa dos canais e a sua preferencia:
 *
 *   1. o iframe nao abre ao apenas passar pelo foco;
 *   2. depois da pequena espera, cobre a thumbnail com fade suave;
 *   3. a URL pede autoplay sem som e reproducao inline;
 *   4. trocar o foco desmonta a previa anterior (no maximo um player);
 *   5. o dialog permite desligar e a escolha sobrevive ao reload;
 *   6. ao reativar, os cards normais e o destaque voltam a ter previa.
 *
 * Os documentos dos iframes sao substituidos por um stub local: o teste
 * verifica a integracao sem depender do player externo nem tocar audio.
 *
 * Run: $env:CDP_URL="http://127.0.0.1:9333"; node frontend-v2/tests/verify-channel-preview.mjs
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
const OUT = process.env.OUT || resolve(REPO_ROOT, 'scratch/channel-preview.png')

const browser = await chromium.connectOverCDP(CDP_URL)
const context = browser.contexts()[0]
const page = await context.newPage()
await page.setViewportSize({ width: 1600, height: 900 })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const previewUrls = []
await page.route('**/*', async route => {
  const request = route.request()
  if (request.resourceType() === 'document' && request.frame() !== page.mainFrame()) {
    previewUrls.push(request.url())
    await route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body style="margin:0;background:linear-gradient(135deg,#003f31,#00a57c);color:white;font:700 24px sans-serif;display:grid;place-items:center;height:100vh">PRÉVIA SEM SOM</body></html>',
    })
    return
  }
  await route.continue()
})

const openSettings = async () => {
  await page.getByRole('button', { name: 'Configuracoes' }).click()
  await page.waitForSelector('[role="dialog"]')
  await page.waitForTimeout(250)
}

const previewSwitch = () => page.getByRole('switch', { name: 'Prévia dos canais', exact: true })
const firstCard = () => page.locator('.row-item .card').first()
const storedPreview = () =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('webtv-v2')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          if (!db.objectStoreNames.contains('preview')) {
            db.close()
            resolve(null)
            return
          }
          const get = db.transaction('preview', 'readonly').objectStore('preview').get('')
          get.onsuccess = () => {
            db.close()
            resolve(get.result ?? null)
          }
          get.onerror = () => reject(get.error)
        }
      }),
  )

try {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.top-body', { timeout: 30000 })
  await page.waitForTimeout(1000)

  // Garante um ponto de partida conhecido sem apagar as outras preferencias.
  await openSettings()
  if ((await previewSwitch().getAttribute('aria-pressed')) !== 'true') {
    await previewSwitch().click()
    await page.waitForTimeout(200)
  }
  await page.keyboard.press('Escape')
  await page.waitForTimeout(350)

  await firstCard().focus()
  await page.waitForTimeout(300)
  check('espera curta nao carrega o player', (await page.locator('.channel-preview').count()) === 0)

  await page.waitForSelector('.row-item .channel-preview', { timeout: 3000 })
  await page.waitForTimeout(550)
  const preview = page.locator('.channel-preview')
  check('foco prolongado abre uma previa', (await preview.count()) === 1)

  const src = await preview.getAttribute('src')
  const params = new URL(src).searchParams
  check(
    'URL usa autoplay mutado e inline',
    params.get('autoplay') === '1' &&
      params.get('mute') === '1' &&
      params.get('muted') === '1' &&
      params.get('playsinline') === '1',
    src,
  )
  check(
    'iframe nao captura ponteiro nem Tab',
    (await preview.getAttribute('tabindex')) === '-1' &&
      (await preview.getAttribute('aria-hidden')) === 'true' &&
      (await preview.evaluate(el => getComputedStyle(el).pointerEvents)) === 'none',
  )

  const geometry = await preview.evaluate(el => {
    const thumb = el.parentElement.getBoundingClientRect()
    const frame = el.getBoundingClientRect()
    return {
      sameWidth: Math.abs(thumb.width - frame.width) < 1,
      sameHeight: Math.abs(thumb.height - frame.height) < 1,
      opacity: getComputedStyle(el).opacity,
      animation: getComputedStyle(el).animationName,
    }
  })
  check('previa cobre exatamente a caixa do logo', geometry.sameWidth && geometry.sameHeight)
  check('previa termina o fade totalmente visivel', geometry.opacity === '1', geometry.animation)
  await page.screenshot({ path: OUT })

  await page.locator('.row-item .card').nth(1).focus()
  await page.waitForTimeout(100)
  check('trocar o foco remove imediatamente a previa anterior', (await preview.count()) === 0)
  await page.waitForSelector('.row-item:nth-of-type(2) .channel-preview', { timeout: 3000 })
  check('somente o novo card mantem player', (await page.locator('.channel-preview').count()) === 1)

  await openSettings()
  check('dialog mostra a previa ligada', (await previewSwitch().getAttribute('aria-pressed')) === 'true')
  await previewSwitch().click()
  await page.waitForTimeout(350)
  check('dialog permite desligar', (await previewSwitch().getAttribute('aria-pressed')) === 'false')
  check('escolha desligada foi persistida', (await storedPreview())?.enabled === false)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(350)

  await firstCard().focus()
  await page.waitForTimeout(1000)
  check('desligada, nenhuma previa abre', (await page.locator('.channel-preview').count()) === 0)

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.top-body', { timeout: 30000 })
  await page.waitForTimeout(800)
  await openSettings()
  check('preferencia desligada sobrevive ao reload', (await previewSwitch().getAttribute('aria-pressed')) === 'false')
  await previewSwitch().click()
  await page.waitForTimeout(250)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(350)

  await firstCard().focus()
  await page.waitForSelector('.row-item .channel-preview', { timeout: 3000 })
  check('reativar devolve a previa aos cards', (await page.locator('.channel-preview').count()) === 1)

  await page.locator('.top-thumb').focus()
  await page.waitForSelector('.top-thumb .channel-preview', { timeout: 3000 })
  check('destaque do Top 10 tambem tem previa', (await page.locator('.top-thumb .channel-preview').count()) === 1)
  check('troca para o destaque nao deixa players orfaos', (await page.locator('.channel-preview').count()) === 1)
  check('todas as navegacoes de iframe foram interceptadas', previewUrls.length >= 3, `${previewUrls.length} cargas`)
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error))
  console.error(error)
} finally {
  await page.close()
  await browser.close()
}

console.log(`\nRESULT: ${failures.length === 0 ? 'PASS' : 'FAIL'}`)
if (failures.length > 0) console.log(`Falhas: ${failures.join(' | ')}`)
process.exit(failures.length === 0 ? 0 : 1)
