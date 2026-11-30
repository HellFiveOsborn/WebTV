/**
 * Testes do motor de D-pad (frontend-v2/src/lib/dpad.ts).
 *
 * O modulo e PURO (nao importa nada): os testes rodam direto em Node,
 * sem browser.
 *
 * Cobre a heuristica espacial (a mesma dos sistemas de TV):
 *   - a direcao e respeitada (o alvo precisa estar do lado pedido);
 *   - o alinhamento perpendicular e prioridade (o "pulo" de linha);
 *   - o alvo mais proximo ganha;
 *   - os limites (`maxCross`, `directionTolerance`);
 *   - o utilitario de lista (`nextInList`).
 *
 * Run: node --test frontend-v2/tests/dpad.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const V2_ROOT = resolve(HERE, '..')
const REPO_ROOT = resolve(V2_ROOT, '..')
const OUT_DIR = resolve(V2_ROOT, 'src/lib/__compiled__/dpad')

/** Compila o modulo TS e importa o JS gerado. */
async function loadModule() {
  rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })

  const tsc = resolve(V2_ROOT, 'node_modules/typescript/bin/tsc')
  execFileSync(
    process.execPath,
    [
      tsc,
      resolve(V2_ROOT, 'src/lib/dpad.ts'),
      '--target',
      'es2022',
      '--module',
      'esnext',
      '--moduleResolution',
      'bundler',
      '--outDir',
      OUT_DIR,
    ],
    { cwd: REPO_ROOT, stdio: 'pipe' },
  )

  const file = resolve(OUT_DIR, 'dpad.js')
  assert.ok(existsSync(file), 'o modulo compilado deveria existir')
  return import(pathToFileURL(file).href)
}

const mod = await loadModule()
const {
  findDpadTarget,
  findFormTarget,
  groupRows,
  projectRect,
  nextInList,
  directionBetween,
  DPAD_DEFAULTS,
} = mod

/* ------------------------------------------------------------------ *
 * Helpers de geometria
 * ------------------------------------------------------------------ */

/** Retangulo a partir de left/top (tamanho padrao 100x100). */
const rect = (left, top, width = 100, height = 100) => ({ left, top, width, height })

/** Item do motor a partir de um retangulo. */
const item = (id, left, top, width = 100, height = 100) => ({
  target: id,
  rect: rect(left, top, width, height),
})

/* ------------------------------------------------------------------ *
 * Projecao
 * ------------------------------------------------------------------ */

test('projectRect: mede a distancia na direcao e o desalinhamento', () => {
  const from = rect(0, 0)
  const right = rect(200, 10)

  const p = projectRect(from, right, 'right')
  assert.equal(p.primary, 100, 'distancia a direita = 200 - 100')
  // Centro do alvo: (200+50, 10+50) = (250, 60). Centro da origem: (50, 50).
  assert.equal(p.cross, 10, 'desalinhamento vertical = |60 - 50|')

  const left = projectRect(from, rect(-200, 0), 'left')
  assert.equal(left.primary, 100, 'distancia a esquerda = 0 - (-200 + 100)')
  assert.equal(left.cross, 0)

  const down = projectRect(from, rect(0, 300), 'down')
  assert.equal(down.primary, 200, 'distancia abaixo = 300 - 100')
  assert.equal(down.cross, 0)
})

/* ------------------------------------------------------------------ *
 * Heuristica espacial
 * ------------------------------------------------------------------ */

test('findDpadTarget: respeita a direcao pedida', () => {
  const from = rect(0, 0, 100, 100)
  const items = [
    item('direita', 300, 0),
    item('esquerda', -300, 0),
    item('baixo', 0, 300),
    item('acima', 0, -300),
  ]

  assert.equal(findDpadTarget(from, items, 'right').target, 'direita')
  assert.equal(findDpadTarget(from, items, 'left').target, 'esquerda')
  assert.equal(findDpadTarget(from, items, 'down').target, 'baixo')
  assert.equal(findDpadTarget(from, items, 'up').target, 'acima')
})

test('findDpadTarget: devolve null quando nao ha nada na direcao', () => {
  const from = rect(0, 0)
  assert.equal(findDpadTarget(from, [item('baixo', 0, 300)], 'right'), null)
  assert.equal(findDpadTarget(from, [], 'right'), null)
})

test('findDpadTarget: o alinhamento perpendicular tem prioridade', () => {
  // Dois candidatos a direita: um alinhado (mesma linha) e um
  // desalinhado (60px abaixo). O alinhado deve vencer, mesmo estando
  // um pouco mais longe.
  const from = rect(0, 0, 100, 100)
  const items = [
    item('desalinhado', 260, 110),
    item('alinhado', 300, 0),
  ]

  const target = findDpadTarget(from, items, 'right')
  assert.equal(target.target, 'alinhado', 'o alvo alinhado deve vencer')
})

test('findDpadTarget: sem alinhamento, vence o mais proximo', () => {
  const from = rect(0, 0, 100, 100)
  const items = [
    item('longe', 500, 120),
    item('perto', 260, 110),
  ]

  const target = findDpadTarget(from, items, 'right')
  assert.equal(target.target, 'perto')
})

test('findDpadTarget: maxCross limita o quanto o foco pode pular de linha', () => {
  const from = rect(0, 0, 100, 100)
  const items = [
    item('mesma-linha', 300, 0),
    item('outra-linha', 260, 400),
  ]

  // Sem limite: o alvo alinhado (mesma linha) vence - e o
  // comportamento de um controle remoto: o foco "pula" para a linha
  // vizinha em vez de viajar na diagonal.
  assert.equal(findDpadTarget(from, items, 'right').target, 'mesma-linha')

  // Com limite de desalinhamento (200px), a outra linha fica fora.
  const limited = findDpadTarget(from, items, 'right', { maxCross: 200 })
  assert.equal(
    limited.target,
    'mesma-linha',
    'com maxCross, o alvo muito desalinhado e descartado',
  )

  // Sem o desconto de alinhamento e sem limite, o mais proximo vence.
  const semAlinhamento = findDpadTarget(from, items, 'right', {
    alignedFactor: 1,
    alignTolerance: 0,
    maxCross: 200,
  })
  assert.equal(
    semAlinhamento.target,
    'mesma-linha',
    'com maxCross a linha distante continua fora',
  )
})

test('findDpadTarget: directionTolerance descarta itens que ainda estao atras', () => {
  const from = rect(0, 0, 100, 100)

  // Encosta na borda: primary = 0 - encosta, mas ainda esta a direita.
  assert.equal(
    findDpadTarget(from, [item('borda', 100, 0)], 'right').target,
    'borda',
    'um item encostado a direita e um candidato valido',
  )

  // 1px atras: primary = -1. A tolerancia padrao (2px) ainda aceita.
  const overlapping = [item('atras', 99, 0)]
  assert.equal(
    findDpadTarget(from, overlapping, 'right').target,
    'atras',
    'com tolerancia de 2px, um item 1px atras ainda entra',
  )

  // Sem tolerancia: qualquer item atras e descartado.
  assert.equal(
    findDpadTarget(from, overlapping, 'right', { directionTolerance: 0 }),
    null,
    'sem tolerancia, o item atras e descartado',
  )
})

test('findDpadTarget: ignora o proprio elemento e os desabilitados', () => {
  const from = rect(0, 0, 100, 100)
  const items = [
    item('atual', 0, 0),
    { target: 'desabilitado', rect: rect(200, 0), enabled: false },
    item('ok', 400, 0),
  ]

  const target = findDpadTarget(from, items, 'right', {}, 'atual')
  assert.equal(target.target, 'ok', 'o item desabilitado deve ser pulado')
})

test('findDpadTarget: um item desabilitado nunca e escolhido', () => {
  const from = rect(0, 0, 100, 100)
  const items = [
    { target: 'off', rect: rect(200, 0), enabled: false },
    { target: 'on', rect: rect(400, 0), enabled: true },
  ]

  assert.equal(findDpadTarget(from, items, 'right').target, 'on')
})

test('findDpadTarget: os valores padrao sao os esperados', () => {
  assert.equal(DPAD_DEFAULTS.crossWeight, 1.8)
  assert.equal(DPAD_DEFAULTS.alignedFactor, 0.5)
  assert.equal(DPAD_DEFAULTS.alignTolerance, 12)
  assert.equal(DPAD_DEFAULTS.maxCross, 0)
  assert.equal(DPAD_DEFAULTS.directionTolerance, 2)
})

/* ------------------------------------------------------------------ *
 * Utilitarios
 * ------------------------------------------------------------------ */

test('nextInList: avanca e recua, sem dar a volta', () => {
  const list = ['a', 'b', 'c']

  assert.equal(nextInList(list, 'a', 1), 'b')
  assert.equal(nextInList(list, 'b', -1), 'a')
  assert.equal(nextInList(list, 'c', 1), null, 'no fim, para (sem loop)')
  assert.equal(nextInList(list, 'a', -1), null, 'no inicio, para (sem loop)')
  assert.equal(nextInList(list, 'x', 1), null, 'item desconhecido')
})

test('directionBetween: a direcao dominante entre dois retangulos', () => {
  assert.equal(directionBetween(rect(0, 0), rect(300, 10)), 'right')
  assert.equal(directionBetween(rect(0, 0), rect(-300, 10)), 'left')
  assert.equal(directionBetween(rect(0, 0), rect(10, 300)), 'down')
  assert.equal(directionBetween(rect(0, 0), rect(10, -300)), 'up')
  assert.equal(directionBetween(rect(0, 0), rect(0, 0)), null)
})

/* ------------------------------------------------------------------ *
 * Navegacao de formulario (camadas modais)
 * ------------------------------------------------------------------ */

/**
 * Itens na ordem do DOM (o que o `querySelectorAll` devolve), a partir
 * de uma lista de `[id, left, top, width, height]`.
 */
const form = (specs) =>
  specs.map(([id, left, top, width, height], index) => ({
    target: id,
    index,
    rect: rect(left, top, width, height),
  }))

/**
 * O modal de configuracoes, com as medidas proximas das reais:
 *   linha 0: X (fechar)
 *   linha 1: switch do tema
 *   linha 2: Atualizar | Limpar cache
 *   linha 3: campo da URL
 *   linha 4: Usar esta URL
 */
const SETTINGS = form([
  ['fechar', 740, 164, 38, 38],
  ['tema', 722, 251, 48, 29],
  ['atualizar', 361, 379, 204, 44],
  ['limpar', 575, 379, 204, 44],
  ['url', 361, 481, 418, 46],
  ['usar', 361, 543, 418, 43],
])

test('groupRows: separa as linhas visuais do modal', () => {
  const rows = groupRows(SETTINGS)
  assert.equal(rows.length, 5, 'cinco linhas: X, tema, botoes, URL, usar')
  assert.deepEqual(
    rows.map(r => r.map(i => i.target)),
    [['fechar'], ['tema'], ['atualizar', 'limpar'], ['url'], ['usar']],
  )
})

test('groupRows: itens com 1px de diferenca de topo ficam na mesma linha', () => {
  const rows = groupRows(
    form([
      ['a', 0, 100, 200, 40],
      ['b', 220, 101, 200, 40],
      ['c', 0, 300, 200, 40],
    ]),
  )
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0].map(i => i.target), ['a', 'b'])
})

test('findFormTarget: cima/baixo trocam de LINHA pelo primeiro item do DOM', () => {
  // O foco comeca no X (linha 0): descer vai para o primeiro item da
  // proxima linha, nao para o "mais alinhado" - que seria o Limpar cache.
  assert.equal(findFormTarget(SETTINGS, 'fechar', 'down').target, 'tema')
  assert.equal(findFormTarget(SETTINGS, 'tema', 'down').target, 'atualizar')
  assert.equal(findFormTarget(SETTINGS, 'atualizar', 'down').target, 'url')
  assert.equal(findFormTarget(SETTINGS, 'limpar', 'down').target, 'url')
  assert.equal(findFormTarget(SETTINGS, 'url', 'down').target, 'usar')
})

test('findFormTarget: o campo da URL e alcancado nos dois sentidos', () => {
  // Descendo pelo formulario (o cenario do bug: o campo era pulado).
  assert.equal(findFormTarget(SETTINGS, 'limpar', 'down').target, 'url')
  // Subindo, de volta do "Usar esta URL".
  assert.equal(findFormTarget(SETTINGS, 'usar', 'up').target, 'url')
})

test('findFormTarget: nenhum item e pulado quando o container rolou', () => {
  /*
   * O modal rolado: o campo da URL subiu e agora esta ACIMA da area
   * visivel (top negativo). A heuristica espacial descartava o item
   * (ele nao esta "na direcao" do foco) e o campo ficava inalcancavel -
   * foi exatamente esse o bug.
   *
   * Com linhas, a posicao na tela nao entra na conta: so a ordem do
   * DOM. O campo continua sendo o alvo.
   *
   * A rolagem move o container INTEIRO (420px para cima), como acontece
   * de verdade - nao um item isolado.
   */
  const scroll = (items, delta) =>
    items.map(i => ({ ...i, rect: rect(i.rect.left, i.rect.top - delta, i.rect.width, i.rect.height) }))

  const scrolled = scroll(SETTINGS, 420)

  // O campo da URL agora esta em 61..107: visivel, mas ACIMA do
  // "Usar esta URL" (123..166) e do "Limpar cache" (-41..3, que ficou
  // fora da tela por cima).
  assert.equal(findFormTarget(scrolled, 'usar', 'up').target, 'url')
  assert.equal(findFormTarget(scrolled, 'limpar', 'down').target, 'url')
})

test('findFormTarget: esquerda/direita andam dentro da linha', () => {
  assert.equal(findFormTarget(SETTINGS, 'atualizar', 'right').target, 'limpar')
  assert.equal(findFormTarget(SETTINGS, 'limpar', 'left').target, 'atualizar')
})

test('findFormTarget: nas pontas da linha o foco para (nao vaza nem volta)', () => {
  assert.equal(findFormTarget(SETTINGS, 'atualizar', 'left'), null)
  assert.equal(findFormTarget(SETTINGS, 'limpar', 'right'), null)
  // Linha de item unico: nada para os lados.
  assert.equal(findFormTarget(SETTINGS, 'url', 'left'), null)
  assert.equal(findFormTarget(SETTINGS, 'url', 'right'), null)
  // Primeira e ultima linha: cima/baixo param.
  assert.equal(findFormTarget(SETTINGS, 'fechar', 'up'), null)
  assert.equal(findFormTarget(SETTINGS, 'usar', 'down'), null)
})

test('findFormTarget: item desconhecido devolve null', () => {
  assert.equal(findFormTarget(SETTINGS, 'nao-existe', 'down'), null)
})
