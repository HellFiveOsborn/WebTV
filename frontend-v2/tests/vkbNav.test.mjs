/**
 * Testes da navegacao do teclado virtual pelo D-pad.
 *
 * O modulo e PURO (nao importa nada): os testes rodam direto em Node,
 * sem browser.
 *
 * Cobre:
 *   - a saida do teclado (botao "Recolher teclado" no cabecalho);
 *   - as bordas da grade (o foco PARA, nunca "da a volta");
 *   - a preservacao da coluna ao trocar de linha.
 *
 * Run: node --test frontend-v2/tests/vkbNav.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const V2_ROOT = resolve(HERE, '..')
const OUT_DIR = resolve(V2_ROOT, 'src/lib/__compiled__/vkbNav')

rmSync(OUT_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })
execFileSync(
  process.execPath,
  [
    resolve(V2_ROOT, 'node_modules/typescript/bin/tsc'),
    resolve(V2_ROOT, 'src/lib/vkbNav.ts'),
    '--target',
    'es2022',
    '--module',
    'esnext',
    '--moduleResolution',
    'bundler',
    '--outDir',
    OUT_DIR,
  ],
  { cwd: V2_ROOT, stdio: 'pipe' },
)

const { moveVkbSelection, VKB_INITIAL_SELECTION } = await import(
  pathToFileURL(resolve(OUT_DIR, 'vkbNav.js')).href
)

/** Larguras das linhas do teclado de letras (q..p, a..l, z..m, acoes). */
const LETTER_ROWS = [10, 9, 7, 6]

/** Atalho: move a partir de uma selecao. */
const move = (selection, direction, rows = LETTER_ROWS) =>
  moveVkbSelection(selection, direction, rows)

test('vkb: a selecao inicial e a primeira tecla da primeira linha', () => {
  assert.deepEqual(VKB_INITIAL_SELECTION, { onHide: false, row: 0, col: 0 })
})

test('vkb: subir da primeira linha vai para o botao de recolher', () => {
  assert.deepEqual(move({ onHide: false, row: 0, col: 3 }, 'up'), {
    onHide: true,
    row: 0,
    col: 3,
  })
})

test('vkb: descer do botao de recolher volta para a grade', () => {
  assert.deepEqual(move({ onHide: true, row: 0, col: 3 }, 'down'), {
    onHide: false,
    row: 0,
    col: 3,
  })
})

test('vkb: o botao de recolher ignora esquerda, direita e cima', () => {
  const onHide = { onHide: true, row: 0, col: 3 }
  assert.deepEqual(move(onHide, 'left'), onHide)
  assert.deepEqual(move(onHide, 'right'), onHide)
  assert.deepEqual(move(onHide, 'up'), onHide)
})

test('vkb: esquerda e direita andam na linha e param na borda', () => {
  assert.deepEqual(move({ onHide: false, row: 0, col: 4 }, 'left'), {
    onHide: false,
    row: 0,
    col: 3,
  })
  assert.deepEqual(move({ onHide: false, row: 0, col: 4 }, 'right'), {
    onHide: false,
    row: 0,
    col: 5,
  })
  // Borda esquerda: o foco PARA (nao da a volta).
  assert.deepEqual(move({ onHide: false, row: 0, col: 0 }, 'left'), {
    onHide: false,
    row: 0,
    col: 0,
  })
  // Borda direita: idem.
  assert.deepEqual(move({ onHide: false, row: 0, col: 9 }, 'right'), {
    onHide: false,
    row: 0,
    col: 9,
  })
})

test('vkb: cima e baixo preservam a coluna', () => {
  assert.deepEqual(move({ onHide: false, row: 1, col: 5 }, 'up'), {
    onHide: false,
    row: 0,
    col: 5,
  })
  assert.deepEqual(move({ onHide: false, row: 1, col: 5 }, 'down'), {
    onHide: false,
    row: 2,
    col: 5,
  })
})

test('vkb: a coluna e ajustada quando a linha de destino e menor', () => {
  // A 3a linha tem 7 teclas; vindo da 2a (9 teclas) na coluna 8, a
  // selecao cai na ultima tecla da linha.
  assert.deepEqual(move({ onHide: false, row: 1, col: 8 }, 'down'), {
    onHide: false,
    row: 2,
    col: 6,
  })
})

test('vkb: descer da ultima linha nao sai do teclado', () => {
  assert.deepEqual(move({ onHide: false, row: 3, col: 2 }, 'down'), {
    onHide: false,
    row: 3,
    col: 2,
  })
})

test('vkb: sem linhas a selecao nao muda', () => {
  const current = { onHide: false, row: 0, col: 0 }
  assert.deepEqual(move(current, 'right', []), current)
  assert.deepEqual(move(current, 'down', []), current)
})
