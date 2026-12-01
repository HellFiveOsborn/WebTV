/**
 * Testes da interface de pareamento ( frontend-v2/src/components ).
 *
 * O que estes testes fixam:
 *   - PairingSection: codigo proprio visivel, lista de pareados com
 *     nome/codigo/Remover, estado vazio, aviso de "so no app" e os
 *     itens de D-PAD (input, Parear, Remover) marcados;
 *   - os TRES caminhos de abertura do menu de contexto existem na
 *     fonte: clique direito (onContextMenu), toque longo (pointer) e
 *     Enter segurado (dpad-hold, do motor);
 *   - a linha OFF do menu fica desabilitada (nao ha clique que chegue
 *     nela) e o ponto tem classe propria por estado;
 *   - o recebimento de um canal abre o canal pelo href (o mesmo
 *     caminho do clique no card).
 *
 * Run: node --test frontend-v2/tests/pairingUi.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const HERE = dirname(fileURLToPath(import.meta.url))
const V2_ROOT = resolve(HERE, '..')
const OUT_DIR = resolve(V2_ROOT, 'src/lib/__compiled__/pairingUi')
const SRC = (file) => readFileSync(resolve(V2_ROOT, 'src', file), 'utf8')

/** Texto visivel do HTML (as tags nao terra): o que o usuario le. */
const visibleText = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')

/** Compila a secao (TSX) e devolve o componente renderizavel. */
async function loadPairingSection() {
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })

  execFileSync(
    process.execPath,
    [
      resolve(V2_ROOT, 'node_modules/typescript/bin/tsc'),
      resolve(V2_ROOT, 'src/components/PairingSection.tsx'),
      '--target',
      'es2022',
      '--module',
      'esnext',
      '--moduleResolution',
      'bundler',
      '--jsx',
      'react-jsx',
      '--skipLibCheck',
      '--outDir',
      OUT_DIR,
    ],
    { cwd: V2_ROOT, stdio: 'pipe' },
  )

  return import(pathToFileURL(resolve(OUT_DIR, 'components', 'PairingSection.js')).href)
}

const IDENTITY = { code: '482619', name: 'TV da sala' }
const DEVICES = [
  { code: '315704', name: 'TV do quarto', online: true, channel: 'Globo SP' },
  { code: '607283', name: 'TV da cozinha', online: false, channel: null },
]

// ---------------------------------------------------------- PairingSection

test('PairingSection mostra o codigo proprio e os pares', async () => {
  const { PairingSection } = await loadPairingSection()

  const html = renderToStaticMarkup(
    React.createElement(PairingSection, {
      identity: IDENTITY,
      devices: DEVICES,
      onPair: () => {},
      onRemove: () => {},
      feedback: null,
    }),
  )

  // Codigo deste dispositivo (o que se passa ao outro aparelho).
  assert.match(html, /482\s?619/)
  assert.match(html, /Código deste dispositivo/)

  // Lista de cadastrados: nome e codigo na MESMA linha, o canal que
  // cada aparelho assiste e a saida.
  const text = visibleText(html)
  assert.match(html, /Dispositivos cadastrados/)
  assert.match(text, /TV do quarto \(315704\)/)
  assert.match(text, /TV da cozinha \(607283\)/)
  assert.match(text, /Assistindo: Globo SP/)
  assert.match(html, /Remover/)

  // Campo do outro codigo + botao Parear, ambos itens de D-pad.
  assert.match(html, /Digite os 6 dígitos/)
  assert.match(html, /id="pair-code-input"/)
  assert.match(html, /Parear/)
  // "Parear" NAO nasce desabilitado: clicar sem codigo completo
  // responde com o erro (um botao morto pareceria travado).
  assert.doesNotMatch(html, /<button type="submit"[^>]*disabled/)
})

test('PairingSection: lista vazia e sem app nativo explicam o porque', async () => {
  const { PairingSection } = await loadPairingSection()

  const empty = renderToStaticMarkup(
    React.createElement(PairingSection, {
      identity: null,
      devices: [],
      onPair: () => {},
      onRemove: () => {},
      feedback: null,
    }),
  )
  assert.match(empty, /Nenhum dispositivo pareado ainda/)
  // Sem app: o codigo aparece como travessao e o aviso explica.
  assert.match(empty, />—</)
  assert.match(empty, /O pareamento funciona no aplicativo/)

  const withFeedback = renderToStaticMarkup(
    React.createElement(PairingSection, {
      identity: IDENTITY,
      devices: [],
      onPair: () => {},
      onRemove: () => {},
      feedback: 'Código não encontrado na rede.',
    }),
  )
  assert.match(withFeedback, /Código não encontrado na rede/)
})

// --------------------------------------------------- contrato na fonte

test('ChannelCard tem os tres caminhos de abertura do menu', () => {
  const source = SRC('components/ChannelCard.tsx')
  // Clique direito do mouse e toque longo (contextmenu).
  assert.match(source, /onContextMenu/)
  // Toque longo por ponteiro (timer + supressao do clique).
  assert.match(source, /startHold/)
  assert.match(source, /HOLD_MS = 500/)
  assert.match(source, /holdFired/)
  // Enter segurado (evento do motor de D-pad).
  assert.match(source, /dpad-hold/)
})

test('DpadContext implementa o segurar-Enter', () => {
  const source = SRC('components/DpadContext.tsx')
  assert.match(source, /DPAD_HOLD_MS = 500/)
  assert.match(source, /dispatchEvent\(new CustomEvent\('dpad-hold'/)
  // O clique do toque rapido sai no keyup, nao no keydown.
  assert.match(source, /addEventListener\('keyup', onKeyUp/)
})

test('TransmitMenu: ponto por estado, linha OFF desabilitada, portal', () => {
  const source = SRC('components/TransmitMenu.tsx')
  assert.match(source, /transmit-dot/)
  assert.match(source, /disabled=\{Boolean\(blocked\)\}/)
  assert.match(source, /getOverlayRoot/)
  assert.match(source, /pushBack\(onClose\)/)
})

/*
 * A linha do destino mostra o canal que o aparelho esta tocando - e
 * quem transmite ve antes se o alvo ja esta no canal que quer mandar.
 * O nome e cortado (`truncateChannel`) e o inteiro fica no title.
 */
test('TransmitMenu mostra o canal que o destino esta tocando', () => {
  const source = SRC('components/TransmitMenu.tsx')
  // Le o campo do payload do nativo...
  assert.match(source, /truncateChannel\(device\.channel\)/)
  // ...tem classe propria para a linha do canal...
  assert.match(source, /transmit-item-channel/)
  // ...com o rotulo explicito e SEM icone (linha discreta)...
  assert.match(source, /Assistindo: \$\{watching\}/)
  assert.doesNotMatch(source, /transmit-item-channel::before/)
  // ...e o nome inteiro no tooltip (mouse em cima, le tudo).
  assert.match(source, /está assistindo: \$\{device\.channel\}/)
})

/*
 * Nome e codigo do destino na MESMA linha, nas DUAS listas: o codigo
 * complementa o nome ("TV do quarto (315704)") e nao merece linha
 * propria.
 */
test('nome e codigo do dispositivo ficam na mesma linha', () => {
  const source = SRC('components/TransmitMenu.tsx')
  assert.match(source, /\{device\.name\}/)
  assert.match(source, /\(\{device\.code\}\)/)

  const section = SRC('components/PairingSection.tsx')
  assert.match(section, /\{device\.name\}/)
  assert.match(section, /\(\{device\.code\}\)/)
  assert.doesNotMatch(section, /Código: \{device\.code\}/)

  // Nada de icone de play na lista de cadastrados tambem.
  assert.doesNotMatch(section, /pair-device-channel::before/)
})

/*
 * O canal recebido ABRE pela URL, nao pelo id: os aparelhos nao
 * compartilham catalogo (um em /channels, outro em /v2/channels) e id
 * de catalogo nao abre canal em lugar nenhum.
 */
test('App abre o canal recebido pela URL, nao pelo id', () => {
  const source = SRC('App.tsx')

  // Assina o evento de recebimento...
  assert.match(source, /eventBus\.on\('pair:play'/)

  // ...a procura no catalogo local comeca pela URL recebida...
  assert.match(source, /ch\.href === channel\.url/)

  // ...e quando NAO acha (canal de outro catalogo), abre o endereco
  // recebido com os mesmos eventos de um canal local.
  assert.match(source, /channelFromPair\(channel\)/)
  assert.match(source, /window\.open\(foreign\.href, '_blank'\)/)

  // Sem endereco no payload: a mensagem nao mente sobre o canal.
  assert.match(source, /enviou um canal sem endereço/)
})

/* O que sai daqui e o que o outro aparelho recebe. */
test('o payload transmitido carrega a URL do canal', () => {
  const source = SRC('components/ChannelCard.tsx')
  assert.match(source, /onTransmit\?\.\(channel, card\)/)

  const session = SRC('lib/channelSession.ts')
  // `pairChannelOf`: id (ajuda) + nome + URL (o que abre).
  assert.match(session, /export function pairChannelOf/)
  assert.match(session, /url: playerUrlOf\(channel\)/)
  // `channelFromPair`: o destino sem o canal no catalogo ainda toca.
  assert.match(session, /export function channelFromPair/)
})

/*
 * SEM app nativo nada de pareamento na tela: a secao sai das
 * configuracoes e o menu "Transmitir para" nao abre no card. Onde a
 * funcao nao da, a interface nao anuncia (e nao explica o porque).
 */
test('sem pareamento a interface nao oferece transmitir', () => {
  const app = SRC('App.tsx')

  // O portao e `pairSupported()` (o bridge nativo), lido uma vez.
  assert.match(app, /pairSupported\(\)/)
  // O card so recebe o handler quando existe pareamento...
  assert.match(app, /const openTransmit = pairAvailable \? handleOpenTransmit : undefined/)
  // ...e o handler portado e o que vai para as linhas/cards.
  assert.doesNotMatch(app, /onTransmit=\{handleOpenTransmit\}/)
  assert.match(app, /onTransmit=\{openTransmit\}/)

  // A secao das configuracoes tambem e condicional.
  const settings = SRC('components/SettingsPanel.tsx')
  assert.match(settings, /pairSupported: boolean/)
  assert.match(settings, /\{pairSupported && \(\s*<PairingSection/)
})