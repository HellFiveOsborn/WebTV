/**
 * Testes do teclado virtual (render sem browser).
 *
 * Verifica o que o controle remoto precisa encontrar na tela:
 *   - todas as teclas sao itens do D-pad;
 *   - o botao "Recolher teclado" (no cabecalho) TAMBEM e um item do
 *     D-pad - sem isso, o teclado aberto seria um beco sem saida: o
 *     controle remoto so conseguiria fechar a busca inteira (Esc).
 *
 * Run: node --test frontend-v2/tests/virtualKeyboard.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const HERE = dirname(fileURLToPath(import.meta.url))
const V2_ROOT = resolve(HERE, '..')
const OUT_DIR = resolve(V2_ROOT, 'src/lib/__compiled__/virtualKeyboard')

/**
 * O codigo do app importa os vizinhos SEM extensao (o Vite resolve);
 * o Node ESM exige a extensao. Corrige os imports relativos do que
 * foi compilado.
 */
function addExtensions(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      addExtensions(full)
      continue
    }
    if (!entry.name.endsWith('.js')) continue
    const code = readFileSync(full, 'utf8')
    const fixed = code.replace(/from '(\.\.?\/[^']+?)'/g, (match, spec) =>
      /\.[a-z]+$/.test(spec) ? match : `from '${spec}.js'`,
    )
    if (fixed !== code) writeFileSync(full, fixed)
  }
}

rmSync(OUT_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })
execFileSync(
  process.execPath,
  [
    resolve(V2_ROOT, 'node_modules/typescript/bin/tsc'),
    resolve(V2_ROOT, 'src/components/VirtualKeyboard.tsx'),
    '--target',
    'es2022',
    '--module',
    'esnext',
    '--moduleResolution',
    'bundler',
    '--jsx',
    'react-jsx',
    '--outDir',
    OUT_DIR,
  ],
  { cwd: V2_ROOT, stdio: 'pipe' },
)
addExtensions(OUT_DIR)

const { VirtualKeyboard } = await import(
  pathToFileURL(resolve(OUT_DIR, 'components/VirtualKeyboard.js')).href
)
const { DpadProvider } = await import(
  pathToFileURL(resolve(OUT_DIR, 'components/DpadContext.js')).href
)

const html = renderToStaticMarkup(
  React.createElement(
    DpadProvider,
    null,
    React.createElement(VirtualKeyboard, {
      value: '',
      onChange: () => {},
      onOk: () => {},
      onHide: () => {},
      onClose: () => {},
    }),
  ),
)

test('teclado virtual: as teclas sao itens do D-pad', () => {
  // 10 + 9 + 7 letras/numeros + 6 teclas de acao.
  assert.equal((html.match(/class="vkb-key[^"]*"[^>]*data-dpad-item/g) || []).length, 32)
  assert.match(html, /data-dpad-capture-arrows/)
})

test('teclado virtual: o botao de recolher e alcancavel pelo D-pad', () => {
  assert.match(html, /aria-label="Recolher teclado"/)
  const hide = html.match(/<button[^>]*aria-label="Recolher teclado"[^>]*>/)
  assert.ok(hide, 'o botao de recolher deveria existir')
  assert.match(hide[0], /data-dpad-item/)
  assert.match(hide[0], /tabindex="-1"/)
})
