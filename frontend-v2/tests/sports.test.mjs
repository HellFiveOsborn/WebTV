/**
 * Teste especifico do recorte da API esportiva.
 * Run: node --test frontend-v2/tests/sports.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const V2_ROOT = resolve(HERE, '..')
const OUT_DIR = resolve(V2_ROOT, 'src/lib/__compiled__/sports')
rmSync(OUT_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })
execFileSync(process.execPath, [
  resolve(V2_ROOT, 'node_modules/typescript/bin/tsc'),
  resolve(V2_ROOT, 'src/lib/sports.ts'),
  '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--outDir', OUT_DIR,
], { cwd: V2_ROOT, stdio: 'pipe' })
const outFile = resolve(OUT_DIR, 'sports.js')
assert.ok(existsSync(outFile))
const { localDateISO, futureDates, sportsEventsUrl, parseFootballMatches, isMatchLive } = await import(pathToFileURL(outFile).href)

const team = (name, image = `https://img.test/${name}.png`) => ({ name, image })
const event = (id, datetime, home, away, channels = []) => ({
  id, datetime, teams: { home: team(home), away: team(away) }, channels,
})

const TODAY = '2026-11-30'
const payload = {
  competitions: {
    national: [
      {
        id: 21,
        eventType: 'Brasileirão - Série A',
        events: [
          event(2, `${TODAY}T21:30:00`, 'Flamengo', 'Santos', [
            { name: 'Premiere', hd: { number: 633 }, sd: { number: 233 }, image: 'https://img.test/premiere.png' },
          ]),
          event(1, `${TODAY}T16:00:00`, 'Coritiba', 'Bahia', [
            { name: 'Globo', sd: { number: 400 } },
          ]),
          event(99, '2026-11-29T16:00:00', 'Jogo', 'Ontem'),
        ],
      },
      {
        id: 99,
        eventType: 'Paulistão Feminino',
        events: [event(3, `${TODAY}T18:00:00`, 'Time A', 'Time B')],
      },
    ],
    international: [
      {
        id: 50,
        eventType: 'Amistosos Inter. Feminino',
        events: [event(4, `${TODAY}T12:00:00`, 'Seleção A', 'Seleção B')],
      },
      {
        id: 51,
        eventType: 'Champions League',
        events: [event(5, '2026-12-01T17:00:00', 'Clube A', 'Clube B')],
      },
    ],
    sports: [
      { eventType: 'Basquete', events: [event(6, `${TODAY}T20:00:00`, 'Time A', 'Time B')] },
    ],
  },
}

test('sports: data usa o calendario local e a URL consulta somente hoje', () => {
  assert.equal(localDateISO(new Date(2026, 10, 30, 23, 59)), TODAY)
  const url = new URL(sportsEventsUrl(TODAY))
  assert.equal(url.searchParams.get('start'), TODAY)
  assert.equal(url.searchParams.get('end'), TODAY)
  assert.equal(url.searchParams.get('date'), TODAY)
})

test('sports: faixa inclui hoje e futuros, inclusive 02/12, nunca o passado', () => {
  const dates = futureDates(TODAY)
  assert.equal(dates.length, 7)
  assert.equal(dates[0], TODAY)
  assert.equal(dates[2], '2026-12-02')
  assert.ok(dates.every(date => date >= TODAY))
  assert.deepEqual(futureDates(TODAY, 0), [])
})

test('sports: mantem apenas futebol masculino de hoje e ordena por horario', () => {
  const matches = parseFootballMatches(payload, TODAY)
  assert.equal(matches.length, 2)
  assert.deepEqual(matches.map(match => match.home.name), ['Coritiba', 'Flamengo'])
  assert.ok(matches.every(match => match.datetime.startsWith(`${TODAY}T`)))
  assert.ok(matches.every(match => !match.competition.toLocaleLowerCase().includes('feminino')))
})

test('sports: conserva logos e transmissoes, preferindo o numero HD', () => {
  const matches = parseFootballMatches(payload, TODAY)
  assert.equal(matches[0].home.image, 'https://img.test/Coritiba.png')
  assert.deepEqual(matches[0].channels[0], { name: 'Globo', number: 400 })
  assert.deepEqual(matches[1].channels[0], {
    name: 'Premiere', number: 633, image: 'https://img.test/premiere.png',
  })
})

test('sports: payload vazio ou parcialmente invalido nao quebra a tela', () => {
  assert.deepEqual(parseFootballMatches(null, TODAY), [])
  assert.deepEqual(parseFootballMatches({}, TODAY), [])
  assert.deepEqual(parseFootballMatches({ competitions: { national: [{ events: [{}] }] } }, TODAY), [])
})

test('sports: ao vivo segue a janela de transmissao no relogio de Brasilia', () => {
  // 20:30 UTC = 17:30 em Brasilia.
  const now = new Date('2026-11-30T20:30:00Z')
  assert.equal(isMatchLive({ datetime: '2026-11-30T16:00:00' }, now), true)
  // 1h50 de jogo: ainda no ar.
  assert.equal(isMatchLive({ datetime: '2026-11-30T15:40:00' }, now), true)
  // 3h de jogo: acabou.
  assert.equal(isMatchLive({ datetime: '2026-11-30T14:00:00' }, now), false)
  // Ainda nao comecou.
  assert.equal(isMatchLive({ datetime: '2026-11-30T20:00:00' }, now), false)
  // Outro dia, mesmo horario.
  assert.equal(isMatchLive({ datetime: '2026-11-29T16:00:00' }, now), false)
  assert.equal(isMatchLive({ datetime: 'datetime invalido' }, now), false)
})
