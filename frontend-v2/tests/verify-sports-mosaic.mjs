/**
 * Teste especifico do mosaico esportivo (API stubbada, sem dependencia de rede).
 * Run: $env:CDP_URL="http://127.0.0.1:9333"; node frontend-v2/tests/verify-sports-mosaic.mjs
 */
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const REVIEW = resolve(REPO_ROOT, '.impeccable/review')
mkdirSync(REVIEW, { recursive: true })
const { chromium } = await import(
  pathToFileURL(resolve(REPO_ROOT, 'frontend/node_modules/playwright-core/index.mjs')).href
)
const browser = await chromium.connectOverCDP(process.env.CDP_URL || 'http://127.0.0.1:9333')
const context = browser.contexts()[0]
const page = await context.newPage()
await page.setViewportSize({ width: 1600, height: 900 })
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(name)
}
const dateISO = date => new Intl.DateTimeFormat('en-CA', {
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date)
const now = new Date()
const today = dateISO(now)
const tomorrowDate = new Date(now)
tomorrowDate.setDate(now.getDate() + 1)
const tomorrow = dateISO(tomorrowDate)
// Relogio de Brasilia (o mesmo do datetime da API), deslocado do agora:
// um jogo encerrado, um no ar e dois futuros - o "ao vivo" nunca depende
// da hora real em que o teste roda.
const clockAt = offsetMinutes => {
  const moment = new Date(now.getTime() + offsetMinutes * 60_000)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(moment)
  const value = type => parts.find(part => part.type === type)?.value ?? '00'
  const hour = String(Math.min(23, Number(value('hour')))).padStart(2, '0')
  return `${hour}:${value('minute')}`
}
const liveTime = clockAt(0)
const team = (name, color) => ({
  name,
  image: `https://img.test/${encodeURIComponent(name)}.svg?color=${color}`,
})
const event = (id, datetime, home, away, channels = []) => ({
  id, datetime,
  teams: { home: team(home[0], home[1]), away: team(away[0], away[1]) },
  channels,
})
const maleEvents = [
  event(1, `${today}T${clockAt(-300)}`, ['Coritiba', '00875f'], ['Flamengo', 'c93131'], [
    { name: 'Premiere', hd: { number: 633 }, image: 'https://img.test/premiere.svg' },
    { name: 'Globo', hd: { number: 400 }, image: 'https://img.test/globo.svg' },
  ]),
  event(2, `${today}T${liveTime}`, ['Mirassol', 'e4c82f'], ['Santos', '333333'], [
    { name: 'Sportv', hd: { number: 622 }, image: 'https://img.test/sportv.svg' },
  ]),
  event(3, `${today}T${clockAt(180)}`, ['Real Madrid', '345caa'], ['Barcelona', '772f68'], []),
  event(4, `${today}T${clockAt(360)}`, ['Bahia', '3377bb'], ['Vitória', 'aa3333'], [
    { name: 'Premiere', sd: { number: 233 }, image: 'https://img.test/premiere.svg' },
  ]),
]
const payload = {
  competitions: {
    national: [
      { id: 21, eventType: 'Brasileirão - Série A', events: [maleEvents[0], maleEvents[1], maleEvents[3]] },
      { id: 99, eventType: 'Paulistão Feminino', events: [event(90, `${today}T15:00:00`, ['Time Feminino', 'aaa'], ['Outro Time', 'bbb'])] },
    ],
    international: [
      { id: 50, eventType: 'Champions League', events: [maleEvents[2]] },
      { id: 51, eventType: 'Inglês', events: [event(91, '2020-01-01T16:00:00', ['Jogo Antigo', 'aaa'], ['Nao Exibir', 'bbb'])] },
    ],
    sports: [{ id: 70, eventType: 'Basquete', events: [event(92, `${today}T20:00:00`, ['Basquete A', 'aaa'], ['Basquete B', 'bbb'])] }],
  },
}
let responseMode = 'success'
let lastRequest = null
await page.route('https://api.skybr.digital/Mosaic/v1/events*', async route => {
  lastRequest = route.request()
  if (responseMode === 'error') {
    await route.fulfill({ status: 503, body: 'indisponivel' })
  } else {
    const requestedDate = new URL(route.request().url()).searchParams.get('date') || today
    const datedPayload = JSON.parse(JSON.stringify(payload).replaceAll(today, requestedDate))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(responseMode === 'empty' ? { competitions: { national: [], international: [], sports: [] } } : datedPayload),
    })
  }
})
await page.route('https://img.test/*', async route => {
  const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop().replace('.svg', ''))
  const color = new URL(route.request().url()).searchParams.get('color') || '00a57c'
  await route.fulfill({
    contentType: 'image/svg+xml',
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" rx="18" fill="#${color}"/><text x="40" y="48" text-anchor="middle" font-family="Arial" font-size="22" font-weight="700" fill="white">${name.slice(0, 3).toUpperCase()}</text></svg>`,
  })
})
const open = async () => {
  await page.getByRole('button', { name: 'Jogos de hoje', exact: true }).click()
  await page.waitForSelector('.sports-overlay')
}
const close = async () => {
  await page.keyboard.press('Escape')
  await page.waitForTimeout(350)
}

try {
  await page.goto(process.env.APP_URL || 'http://localhost:3001/WebTV/v2/', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.top-body', { timeout: 30000 })
  await page.waitForTimeout(700)
  const order = await page.locator('.topbar-right button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))
  check('botao bento fica entre pesquisa e configuracoes', JSON.stringify(order) === JSON.stringify(['Pesquisar', 'Jogos de hoje', 'Configuracoes']), order.join(' | '))

  await open()
  await page.waitForSelector('.match-card', { timeout: 10000 })
  await page.waitForTimeout(600)
  check('abre como dialog modal', (await page.locator('.sports-overlay[aria-modal="true"]').count()) === 1)
  check('fundo fica inerte', await page.locator('#root[inert]').count() === 1)
  check('rolagem do fundo fica travada', await page.evaluate(() => document.body.style.overflow === 'hidden'))
  check('quatro jogos masculinos de hoje', (await page.locator('.match-card').count()) === 4)
  const text = await page.locator('.sports-overlay').innerText()
  check('nao exibe feminino, outros esportes nem datas antigas', !/Feminino|Basquete|Jogo Antigo|Nao Exibir/.test(text))
  check('mostra escudos e transmissoes', (await page.locator('.match-team-crest img').count()) === 8 && (await page.locator('.match-channel').count()) >= 4)
  check('horario e competicao aparecem', text.includes('Brasileirão - Série A') && text.includes(liveTime))
  check('competicao aparece como badge', await page.locator('.match-card .match-competition').first().evaluate(el => {
    const style = getComputedStyle(el)
    return parseFloat(style.borderRadius) >= 9 && parseFloat(style.paddingTop) >= 3 && parseFloat(style.paddingLeft) >= 6
  }))
  check('so o jogo no ar leva o aviso ao vivo', (await page.locator('.match-card .match-live').count()) === 1)
  check('aviso ao vivo diz "Partida em andamento"', (await page.locator('.match-live').first().innerText()).includes('Partida em andamento'))
  check('aviso ao vivo e amarelo no tema escuro', await page.locator('.match-live').first().evaluate(el => getComputedStyle(el).color === 'rgb(255, 214, 10)'))
  check('aviso ao vivo nao esconde o horario', await page.locator('.match-card').filter({ has: page.locator('.match-live') }).locator('.match-time').innerText() === liveTime)
  check('separador entre times e um x tipografico, sem disco', await page.locator('.match-versus').first().evaluate(el => {
    const style = getComputedStyle(el)
    return style.backgroundColor === 'rgba(0, 0, 0, 0)' && parseFloat(style.fontSize) === 26
  }))
  check('separador fica no centro dos escudos', await page.evaluate(() => {
    const versus = document.querySelector('.match-versus').getBoundingClientRect()
    const crest = document.querySelector('.match-team-crest').getBoundingClientRect()
    return Math.abs((versus.top + versus.height / 2) - (crest.top + crest.height / 2)) <= 2
  }))
  check('cada escudo fica centrado sobre o proprio nome', await page.evaluate(() => {
    return [...document.querySelectorAll('.match-teams')].every(block => {
      const crests = block.querySelectorAll('.match-team-crest')
      const names = block.querySelectorAll('.match-team-name')
      return [0, 1].every(index => {
        const crest = crests[index].getBoundingClientRect()
        const name = names[index].getBoundingClientRect()
        const crestCenter = crest.left + crest.width / 2
        const nameCenter = name.left + name.width / 2
        return Math.abs(crestCenter - nameCenter) <= 2
      })
    })
  }))
  await page.screenshot({ path: resolve(REVIEW, 'desktop.png') })
  // Tema claro: o amarelo escurece para manter contraste.
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  await page.waitForTimeout(350)
  check('aviso ao vivo continua amarelo no tema claro', await page.locator('.match-live').first().evaluate(el => getComputedStyle(el).color === 'rgb(161, 98, 7)'))
  await page.screenshot({ path: resolve(REVIEW, 'light.png') })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await page.waitForTimeout(250)
  const requestUrl = new URL(lastRequest.url())
  check('API consulta somente a data atual', ['start', 'end', 'date'].every(key => requestUrl.searchParams.get(key) === today), requestUrl.search)
  check('headers publicos da API sao enviados', lastRequest.headers()['x-consumer-system'] === 'SiteSKY' && !!lastRequest.headers()['x-api-key'])
  check('cards nao sao itens de D-pad', (await page.locator('.match-card[data-dpad-item]').count()) === 0)
  check('foco comeca na data ativa', await page.locator('.sports-date.active').evaluate(el => el.classList.contains('dpad-focused')))
  check('foco da data nao tem contorno', await page.locator('.sports-date.active').evaluate(el => getComputedStyle(el).boxShadow === 'none'))
  check('area de rolagem permite rolar', await page.evaluate(() => getComputedStyle(document.querySelector('.sports-scroll')).overflowY === 'auto'))
  check('rodape de fonte foi removido', (await page.locator('.sports-source').count()) === 0)

  const beforeUrl = page.url()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  check('Enter nao abre canal nem fecha o mosaico', page.url() === beforeUrl && (await page.locator('.sports-overlay').count()) === 1)
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(250)
  check('D-pad anda para a data seguinte', await page.locator(`[data-date="${tomorrow}"]`).evaluate(el => el.classList.contains('dpad-focused')))
  await page.keyboard.press('Enter')
  await page.waitForTimeout(800)
  check('D-pad seleciona o dia seguinte', (await page.locator(`[data-date="${tomorrow}"]`).getAttribute('aria-pressed')) === 'true')
  check('API consulta a data futura escolhida', new URL(lastRequest.url()).searchParams.get('date') === tomorrow, lastRequest.url())
  check('jogos futuros aparecem no mosaico', (await page.locator('.match-card').count()) === 4)
  check('data futura nao mostra jogo ao vivo', (await page.locator('.match-live').count()) === 0)
  check('foco continua na data para navegar outros dias', await page.locator(`[data-date="${tomorrow}"]`).evaluate(el => el.classList.contains('dpad-focused')))
  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(250)
  check('D-pad alcanca o fechar da camada', await page.locator('.sports-close').evaluate(el => el.classList.contains('dpad-focused')))
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(250)
  check('D-pad volta para a faixa de datas', await page.locator('.sports-date.dpad-focused').count() === 1)
  check('faixa nunca oferece datas anteriores', await page.locator('.sports-date').evaluateAll((buttons, currentDay) => buttons.every(button => button.dataset.date >= currentDay), today))

  // Tela baixa: os cards nao cabem, a area rola com as setas verticais.
  await page.setViewportSize({ width: 1280, height: 520 })
  await page.waitForTimeout(400)
  check('conteudo transborda e precisa rolar', await page.evaluate(() => {
    const box = document.querySelector('.sports-scroll')
    return box.scrollHeight > box.clientHeight
  }))
  const scrollTop0 = await page.evaluate(() => document.querySelector('.sports-scroll').scrollTop)
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(700)
  const scrollTop1 = await page.evaluate(() => document.querySelector('.sports-scroll').scrollTop)
  check('seta para baixo rola os cards', scrollTop1 > scrollTop0, `${scrollTop0} -> ${scrollTop1}`)
  // Subir volta para o fechar (regra de tela de TV); sem mais itens acima,
  // a area rola de volta.
  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(250)
  check('subir ainda alcanca o fechar da camada', await page.locator('.sports-close').evaluate(el => el.classList.contains('dpad-focused')))
  const scrollTop2 = await page.evaluate(() => document.querySelector('.sports-scroll').scrollTop)
  check('subir nao rouba a rolagem ja feita', scrollTop2 === scrollTop1, `${scrollTop1} -> ${scrollTop2}`)
  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(700)
  const scrollTop3 = await page.evaluate(() => document.querySelector('.sports-scroll').scrollTop)
  check('seta para cima rola de volta', scrollTop3 < scrollTop1, `${scrollTop1} -> ${scrollTop3}`)
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.waitForTimeout(300)
  await close()
  check('Esc fecha e restaura o fundo', (await page.locator('.sports-overlay').count()) === 0 && (await page.locator('#root[inert]').count()) === 0)

  await page.setViewportSize({ width: 390, height: 844 })
  await open()
  await page.waitForSelector('.match-card')
  await page.waitForTimeout(450)
  check('mobile mantem uma coluna sem overflow', await page.evaluate(() => {
    const columns = getComputedStyle(document.querySelector('.sports-grid')).gridTemplateColumns.split(' ').length
    return columns === 1 && document.documentElement.scrollWidth <= window.innerWidth
  }))
  await page.screenshot({ path: resolve(REVIEW, 'mobile.png') })
  await close()

  responseMode = 'empty'
  await open()
  await page.waitForSelector('.sports-state')
  // Texto enxuto de proposito: o titulo diz o que aconteceu e a linha
  // seguinte diz o que fazer. Sem repetir "masculino" (o mosaico ja e
  // de futebol) nem remar a mesma informacao em tres linhas.
  check('estado vazio fala somente da data atual', (await page.locator('.sports-state').innerText()).includes('Sem jogos hoje'))
  await page.screenshot({ path: resolve(REVIEW, 'empty.png') })
  await close()

  responseMode = 'error'
  await open()
  await page.waitForSelector('[role="alert"]')
  check('erro oferece recuperacao', (await page.getByRole('button', { name: 'Tentar novamente' }).count()) === 1)
  check('erro move o foco para a recuperacao', await page.getByRole('button', { name: 'Tentar novamente' }).evaluate(el => el.classList.contains('dpad-focused')))
  responseMode = 'success'
  await page.getByRole('button', { name: 'Tentar novamente' }).click()
  await page.waitForSelector('.match-card')
  check('retry recupera a programacao', (await page.locator('.match-card').count()) === 4)
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error))
  console.error(error)
} finally {
  await page.close()
  await browser.close()
}
console.log(`\nRESULT: ${failures.length === 0 ? 'PASS' : 'FAIL'}`)
if (failures.length) console.log(failures.join(' | '))
process.exit(failures.length === 0 ? 0 : 1)
