/**
 * Testes do placeholder de carregamento do catalogo.
 *
 * Run: node --test frontend-v2/tests/catalogSkeleton.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const HERE = dirname(fileURLToPath(import.meta.url))
const V2_ROOT = resolve(HERE, '..')
const OUT_DIR = resolve(V2_ROOT, 'src/lib/__compiled__/catalogSkeleton')

rmSync(OUT_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })
execFileSync(
  process.execPath,
  [
    resolve(V2_ROOT, 'node_modules/typescript/bin/tsc'),
    resolve(V2_ROOT, 'src/components/CatalogSkeleton.tsx'),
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

const { CatalogSkeleton } = await import(pathToFileURL(resolve(OUT_DIR, 'CatalogSkeleton.js')).href)
const html = renderToStaticMarkup(React.createElement(CatalogSkeleton))

test('catalog skeleton: anuncia o carregamento sem expor o placeholder visual', () => {
  assert.match(html, /role="status"/)
  assert.match(html, /aria-live="polite"/)
  assert.match(html, /Carregando catalogo\.\.\./)
  assert.match(html, /class="catalog-skeleton-visual" aria-hidden="true"/)
})

test('catalog skeleton: reproduz destaque e fileiras sem itens do D-pad', () => {
  assert.equal((html.match(/card skeleton-card/g) || []).length, 15)
  assert.equal((html.match(/class="row-item"/g) || []).length, 12)
  assert.match(html, /top-thumb skeleton-surface/)
  assert.doesNotMatch(html, /<a\b/)
  assert.doesNotMatch(html, /data-dpad-item/)
})
