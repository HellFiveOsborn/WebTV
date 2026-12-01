/**
 * Testes do contrato de pareamento (frontend-v2/src/lib/pairing.ts).
 *
 * O que estes testes fixam:
 *   - normalizeCode/isValidCode/codeError: o codigo so existe como 6
 *     DIGITOS - separadores de colagem ("482 619", "482.619") nao
 *     podem criar codigos "validos" com outro tamanho;
 *   - parseDevices/parseIdentity: a defesa contra o que o app nativo
 *     devolver (JSON quebrado, lixo, duplicata) - a interface nao
 *     pode quebrar por mudanca de versao do lado nativo;
 *   - transmitBlockReason: OFF bloqueia, e a mensagem fala o estado;
 *   - connectByCode/disconnectByCode/transmitTo: as tres regras de
 *     NEGACAO locais (sem bridge, codigo proprio, ja pareado) e o
 *     caminho de erro quando o nativo devolve `{ok:false}`;
 *   - pairSupported: sem `window.WebTVBridge.pairGetCode` o pareamento
 *     NAO existe (navegador puro) - e a interface precisa saber.
 *
 * Run: node --test frontend-v2/tests/pairing.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const V2_ROOT = resolve(HERE, '..')
const OUT_DIR = resolve(V2_ROOT, 'src/lib/__compiled__/pairing')

/** Compila o modulo TS e importa o JS gerado. */
async function loadModule() {
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })

  execFileSync(
    process.execPath,
    [
      resolve(V2_ROOT, 'node_modules/typescript/bin/tsc'),
      resolve(V2_ROOT, 'src/lib/pairing.ts'),
      '--outDir',
      OUT_DIR,
      '--module',
      'esnext',
      '--target',
      'es2020',
      '--moduleResolution',
      'bundler',
      '--skipLibCheck',
      '--strict',
      '--lib',
      'es2020,dom',
    ],
    { stdio: 'pipe', cwd: V2_ROOT },
  )

  return import(pathToFileURL(resolve(OUT_DIR, 'pairing.js')).href)
}

/**
 * Bridge nativo falso: grava as chamadas e devolve o JSON preparado.
 *
 * @param {object} handlers respostas por metodo
 */
function fakeBridge(handlers) {
  const calls = []
  const bridge = {
    pairGetCode: () => JSON.stringify(handlers.identity),
    pairGetDevices: () => JSON.stringify(handlers.devices ?? []),
    pairConnect: code => {
      calls.push(['pairConnect', code])
      return JSON.stringify(handlers.connect)
    },
    pairRemove: code => {
      calls.push(['pairRemove', code])
      return JSON.stringify(handlers.remove)
    },
    pairTransmit: (code, channelJson) => {
      calls.push(['pairTransmit', code, channelJson])
      return JSON.stringify(handlers.transmit)
    },
  }
  return { bridge, calls }
}

// ---------------------------------------------------------------- codigo

test('normalizeCode reduz a entrada a digitos', async () => {
  const { normalizeCode } = await loadModule()
  assert.equal(normalizeCode('482 619'), '482619')
  assert.equal(normalizeCode('482-619'), '482619')
  assert.equal(normalizeCode('482.619'), '482619')
  assert.equal(normalizeCode(' 482619 '), '482619')
  assert.equal(normalizeCode('abc482def619!!!'), '482619')
  assert.equal(normalizeCode(''), '')
  assert.equal(normalizeCode(null), '')
  assert.equal(normalizeCode(undefined), '')
  // Nao-string: nao pode lancar (a entrada vem de input/evento).
  assert.equal(normalizeCode(482619), '482619')
})

test('isValidCode so aceita 6 digitos', async () => {
  const { isValidCode } = await loadModule()
  assert.equal(isValidCode('482619'), true)
  assert.equal(isValidCode('048261'), true)
  assert.equal(isValidCode('48261'), false)
  assert.equal(isValidCode('4826199'), false)
  assert.equal(isValidCode('4826a9'), false)
  assert.equal(isValidCode(''), false)
})

test('codeError fala o problema, nao a regra', async () => {
  const { codeError } = await loadModule()
  assert.equal(codeError(''), 'Digite o código do outro dispositivo.')
  assert.equal(codeError('48261'), 'O código tem 6 dígitos.')
  assert.equal(codeError('4826199'), 'O código tem 6 dígitos.')
  assert.equal(codeError('482 619'), null)
})

/*
 * O codigo e lido EM VOZ ALTA para o outro aparelho: seis digitos
 * solos ("quatro oito dois seis um nove") dao erro de transcricao. Em
 * dois grupos de tres ("quatro oito dois / seis um nove") nao.
 */
test('groupPairCode poem o codigo em grupos de tres', async () => {
  const { groupPairCode, PAIR_CODE_LENGTH } = await loadModule()

  // Seis digitos em dois grupos.
  assert.equal(groupPairCode('482619'), '482 619')
  assert.equal(PAIR_CODE_LENGTH, 6)

  // Codigo fora do formato atravessa como veio (nao inventa grupo).
  assert.equal(groupPairCode('48261'), '48261')
  assert.equal(groupPairCode('4826199'), '4826199')
  assert.equal(groupPairCode(''), '')

  // Nao-string: nao pode lancar (a entrada vem do app nativo).
  assert.equal(groupPairCode(482619), '482 619')
})

// ------------------------------------------------------- lista/identidade

test('parseDevices saneia o que o nativo devolve', async () => {
  const { parseDevices } = await loadModule()

  const list = parseDevices(
    JSON.stringify([
      { code: '482619', name: 'TV da sala', online: true },
      { code: '315704', name: 'TV do quarto', online: false },
    ]),
  )
  assert.equal(list.length, 2)
  assert.equal(list[0].code, '482619')
  assert.equal(list[0].name, 'TV da sala')
  assert.equal(list[0].online, true)
  assert.equal(list[1].online, false)

  // Sem nome: rotulo derivado do codigo (a interface nao pode mostrar
  // uma linha vazia).
  assert.equal(parseDevices('[{"code":"123456"}]')[0].name, 'Dispositivo 3456')

  // online so e true quando explicitamente true.
  assert.equal(parseDevices('[{"code":"123456","online":"sim"}]')[0].online, false)

  // Codigo invalido e lixo sao descartados.
  assert.equal(parseDevices('[{"code":"123"},{"code":null},42,"x"]').length, 0)

  // Duplicata: a primeira ocorrencia vale.
  assert.equal(parseDevices('[{"code":"123456"},{"code":"123456"}]').length, 1)

  // Separadores vindos do nativo nao criam dispositivo novo.
  assert.equal(parseDevices('[{"code":"482 619"}]')[0].code, '482619')

  // JSON quebrado: lista vazia, nao explosao.
  assert.deepEqual(parseDevices('{nao eh lista}'), [])
  assert.deepEqual(parseDevices(''), [])
  assert.deepEqual(parseDevices(null), [])
})

/*
 * CANAL ABERTO no destino: o beacon carrega o nome do canal que o
 * aparelho esta tocando. A lista de destinos mostra "assistindo X" -
 * e quem transmite ve antes se o alvo esta no canal que quer mandar.
 */
test('parseDevices le o canal que cada destino esta tocando', async () => {
  const { parseDevices } = await loadModule()

  const list = parseDevices(
    JSON.stringify([
      { code: '482619', name: 'TV da sala', online: true, channel: 'Globo SP' },
      { code: '315704', name: 'TV do quarto', online: true, channel: null },
      { code: '607283', name: 'TV da cozinha', online: false },
    ]),
  )
  assert.equal(list[0].channel, 'Globo SP')
  // Sem canal (null): a linha do canal nao existe na interface.
  assert.equal(list[1].channel, null)
  // Campo ausente (payload de versao anterior): tambem nao existe.
  assert.equal(list[2].channel, null)

  // Canal nao-string (lixo) nao vira texto na tela.
  assert.equal(parseDevices('[{"code":"123456","channel":42}]')[0].channel, null)
  assert.equal(parseDevices('[{"code":"123456","channel":""}]')[0].channel, null)
  assert.equal(
    parseDevices('[{"code":"123456","channel":"  Globo SP  "}]')[0].channel,
    'Globo SP',
  )
})

/*
 * O nome do canal e cortado: a linha do menu e estreita e o codigo do
 * dispositivo precisa continuar visivel. O corte e da APRESENTACAO -
 * o nome inteiro viaja no payload ate o `title`.
 */
test('truncateChannel corta o nome para a linha do menu', async () => {
  const { truncateChannel, CHANNEL_NAME_MAX } = await loadModule()

  const long = 'Canal de Noticias e Variedades 24 Horas HD'
  const cut = truncateChannel(long)
  assert.equal(cut.length, CHANNEL_NAME_MAX)
  assert.ok(cut.startsWith('Canal de Noticias'))
  assert.ok(cut.endsWith('...'))

  // Nome curto passa inteiro.
  assert.equal(truncateChannel('Globo SP'), 'Globo SP')
  // Limite exato respeitado.
  assert.equal(truncateChannel('a'.repeat(CHANNEL_NAME_MAX)), 'a'.repeat(CHANNEL_NAME_MAX))

  // Nada para mostrar: null (a linha nao existe, em vez de ficar vazia).
  assert.equal(truncateChannel(null), null)
  assert.equal(truncateChannel(undefined), null)
  assert.equal(truncateChannel(42), null)
  assert.equal(truncateChannel(''), null)
  assert.equal(truncateChannel('   '), null)
})

test('parseIdentity valida codigo e nome', async () => {
  const { parseIdentity } = await loadModule()
  assert.deepEqual(parseIdentity('{"code":"482619","name":"TV da sala"}'), {
    code: '482619',
    name: 'TV da sala',
  })
  assert.equal(parseIdentity('{"code":"482619"}').name, 'Este dispositivo')
  assert.equal(parseIdentity('{"code":"123"}'), null)
  assert.equal(parseIdentity('nao json'), null)
  assert.equal(parseIdentity(null), null)
})

test('findDevice/transmitBlockReason/removeDevice/onlineCount', async () => {
  const m = await loadModule()
  const devices = [
    { code: '482619', name: 'TV da sala', online: true },
    { code: '315704', name: 'TV do quarto', online: false },
    { code: '607283', name: 'TV da cozinha', online: true },
  ]

  assert.equal(m.findDevice(devices, '315704').name, 'TV do quarto')
  assert.equal(m.findDevice(devices, '999999'), null)

  // OFF bloqueia com mensagem que diz o estado (neutra: o nome do
  // dispositivo pode ser feminino, masculino ou um apelido).
  assert.equal(m.transmitBlockReason(devices[1]), 'TV do quarto está OFF.')
  assert.equal(m.transmitBlockReason(devices[0]), null)

  const removed = m.removeDevice(devices, '315704')
  assert.equal(removed.length, 2)
  assert.equal(m.findDevice(removed, '315704'), null)

  assert.equal(m.onlineCount(devices), 2)
  assert.equal(m.onlineCount([]), 0)
})

// --------------------------------------------------------------- bridge

test('sem bridge o pareamento nao existe', async () => {
  const m = await loadModule()
  // Node nao tem `window`.
  assert.equal(m.pairSupported(), false)
  assert.equal(await m.readIdentity(), null)
  assert.deepEqual(await m.readDevices(), [])

  const blocked = await m.connectByCode('482619', null, [])
  assert.equal(blocked.ok, false)
  assert.match(blocked.error, /apenas no app/)

  const removed = await m.disconnectByCode('482619')
  assert.equal(removed.ok, false)

  const sent = await m.transmitTo(
    { code: '482619', name: 'TV da sala', online: true },
    { id: 'x', name: 'Canal X' },
  )
  assert.equal(sent.ok, false)
})

test('connectByCode nega codigo proprio e repetido antes da rede', async () => {
  const m = await loadModule()

  globalThis.window = {
    WebTVBridge: {
      pairGetCode: () => JSON.stringify({ code: '482619', name: 'TV da sala' }),
      pairGetDevices: () =>
        JSON.stringify([{ code: '315704', name: 'TV do quarto', online: false }]),
      pairConnect: () => JSON.stringify({ ok: true, devices: [] }),
      pairRemove: () => JSON.stringify({ ok: true, devices: [] }),
      pairTransmit: () => JSON.stringify({ ok: true }),
    },
  }

  const identity = await m.readIdentity()
  assert.equal(identity.code, '482619')
  const devices = await m.readDevices()
  assert.equal(devices.length, 1)

  const own = await m.connectByCode('482619', identity, devices)
  assert.equal(own.ok, false)
  assert.equal(own.error, 'Esse é o código deste dispositivo.')

  const repeated = await m.connectByCode('315704', identity, devices)
  assert.equal(repeated.ok, false)
  assert.equal(repeated.error, 'Esse dispositivo já está na lista.')

  const malformed = await m.connectByCode('482', identity, devices)
  assert.equal(malformed.ok, false)
  assert.match(malformed.error, /6 dígitos/)

  const { bridge, calls } = fakeBridge({
    identity,
    devices,
    connect: {
      ok: true,
      devices: [
        { code: '315704', name: 'TV do quarto', online: false },
        { code: '607283', name: 'TV da cozinha', online: true },
      ],
    },
  })
  globalThis.window = { WebTVBridge: bridge }

  const ok = await m.connectByCode('607283', identity, devices)
  assert.equal(ok.ok, true)
  assert.equal(ok.value.length, 2)
  assert.equal(calls[0][0], 'pairConnect')
  assert.equal(calls[0][1], '607283')

  // Erro do nativo (codigo nao encontrado na rede) volta como mensagem.
  const { bridge: failBridge } = fakeBridge({
    connect: { ok: false, error: 'Código não encontrado na rede.' },
  })
  globalThis.window = { WebTVBridge: failBridge }
  const fail = await m.connectByCode('111111', identity, devices)
  assert.equal(fail.ok, false)
  assert.equal(fail.error, 'Código não encontrado na rede.')

  // Excecao no bridge nao escapa como crash (o bridge precisa existir
  // para a chamada ser tentada - dai o pairGetCode).
  globalThis.window = {
    WebTVBridge: {
      pairGetCode: () => JSON.stringify(identity),
      pairConnect: () => {
        throw new Error('boom')
      },
    },
  }
  const crash = await m.connectByCode('111111', identity, devices)
  assert.equal(crash.ok, false)
  assert.match(crash.error, /boom/)

  delete globalThis.window
})

test('disconnectByCode e transmitTo', async () => {
  const m = await loadModule()
  const identity = { code: '482619', name: 'TV da sala' }

  // Remocao devolve a lista sem o removido.
  globalThis.window = {
    WebTVBridge: {
      pairGetCode: () => JSON.stringify(identity),
      pairGetDevices: () =>
        JSON.stringify([
          { code: '315704', name: 'TV do quarto', online: true },
          { code: '607283', name: 'TV da cozinha', online: true },
        ]),
      pairRemove: () =>
        JSON.stringify({
          ok: true,
          devices: [{ code: '607283', name: 'TV da cozinha', online: true }],
        }),
      pairTransmit: () => JSON.stringify({ ok: true }),
    },
  }

  const removed = await m.disconnectByCode('315704')
  assert.equal(removed.ok, true)
  assert.equal(removed.value.length, 1)
  assert.equal(removed.value[0].code, '607283')

  const badRemove = await m.disconnectByCode('315')
  assert.equal(badRemove.ok, false)

  const { bridge, calls } = fakeBridge({ transmit: { ok: true } })
  globalThis.window = {
    WebTVBridge: { ...bridge, pairGetCode: () => JSON.stringify(identity) },
  }

  // Transmissao leva o canal como JSON.
  const sent = await m.transmitTo(
    { code: '607283', name: 'TV da cozinha', online: true },
    { id: 'amc', name: 'AMC Séries', url: 'https://x/player.php?id=1', type: 'mixed' },
  )
  assert.equal(sent.ok, true)
  assert.equal(calls[0][0], 'pairTransmit')
  assert.equal(calls[0][1], '607283')
  const channel = JSON.parse(calls[0][2])
  assert.equal(channel.id, 'amc')
  assert.equal(channel.name, 'AMC Séries')

  // Destino OFF e bloqueado ANTES de tocar a rede.
  const { bridge: offBridge, calls: offCalls } = fakeBridge({
    transmit: { ok: true },
  })
  globalThis.window = {
    WebTVBridge: { ...offBridge, pairGetCode: () => JSON.stringify(identity) },
  }
  const off = await m.transmitTo(
    { code: '111111', name: 'TV desligada', online: false },
    { id: 'amc', name: 'AMC Séries' },
  )
  assert.equal(off.ok, false)
  assert.equal(off.error, 'TV desligada está OFF.')
  assert.equal(offCalls.length, 0)

  // Erro do nativo na transmissao volta como mensagem.
  globalThis.window = {
    WebTVBridge: {
      ...offBridge,
      pairTransmit: () => JSON.stringify({ ok: false, error: 'Destino não respondeu.' }),
      pairGetCode: () => JSON.stringify(identity),
    },
  }
  const fail = await m.transmitTo(
    { code: '607283', name: 'TV da cozinha', online: true },
    { id: 'amc', name: 'AMC Séries' },
  )
  assert.equal(fail.ok, false)
  assert.equal(fail.error, 'Destino não respondeu.')

  delete globalThis.window
})

test('pairSupported reconhece o bridge pela presenca de pairGetCode', async () => {
  const m = await loadModule()

  globalThis.window = { WebTVBridge: { onChannelClicked: () => {} } }
  assert.equal(m.pairSupported(), false)

  globalThis.window = { WebTVBridge: { pairGetCode: () => '{}' } }
  assert.equal(m.pairSupported(), true)

  delete globalThis.window
})

/*
 * DESKTOP: o WebView2 nao tem retorno sincrono. O shim injetado na
 * pagina devolve uma PROMISE (o host resolve por
 * `__webtvPairResolve`). O contrato do frontend precisa engolir os
 * dois: o `await` de um valor que ja e string resolve na hora.
 */
test('bridge assincrono (desktop) funciona igual', async () => {
  const m = await loadModule()

  const identity = { code: '482619', name: 'PC da sala' }
  const paired = [
    { code: '315704', name: 'Celular', online: true },
  ]

  globalThis.window = {
    WebTVBridge: {
      pairGetCode: () => Promise.resolve(JSON.stringify(identity)),
      pairGetDevices: () => Promise.resolve(JSON.stringify(paired)),
      pairConnect: code =>
        Promise.resolve(
          JSON.stringify({ ok: true, devices: [...paired, { code, name: 'Novo', online: true }] }),
        ),
      pairRemove: () => Promise.resolve(JSON.stringify({ ok: true, devices: [] })),
      pairTransmit: () => Promise.resolve(JSON.stringify({ ok: true })),
    },
  }

  assert.equal(m.pairSupported(), true)
  assert.equal((await await m.readIdentity()).code, '482619')
  assert.equal((await await m.readDevices()).length, 1)

  const ok = await await m.connectByCode('607283', await await m.readIdentity(), await await m.readDevices())
  assert.equal(ok.ok, true)
  assert.equal(ok.value.length, 2)

  const removed = await await m.disconnectByCode('315704')
  assert.equal(removed.ok, true)
  assert.equal(removed.value.length, 0)

  const sent = await await m.transmitTo(
    { code: '315704', name: 'Celular', online: true },
    { id: 'amc', name: 'AMC' },
  )
  assert.equal(sent.ok, true)

  delete globalThis.window
})