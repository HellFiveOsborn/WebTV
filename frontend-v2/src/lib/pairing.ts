/**
 * Pareamento de dispositivos (comunicacao LAN, sem servidor externo).
 *
 * ## O contrato
 *
 * Cada dispositivo (app Android, app desktop) roda um servidor LOCAL:
 * um beacon UDP em broadcast na rede + um servidor HTTP na LAN. Um
 * dispositivo descobre o outro pelo CODIGO de 6 digitos, pareia, e
 * depois pode "transmitir" um canal para ele.
 *
 * Este modulo e a metade do FRONTEND desse contrato: tipos, logica pura
 * e a ponte com o app nativo (`window.WebTVBridge.pair*`).
 *
 * A outra metade (servidor UDP + HTTP, servico em segundo plano) vive
 * no app Kotlin - ver `kotlin-app/app/src/main/kotlin/com/webtv/pair/` e
 * `docs/EVENTS_API.md` (secao "Pareamento de dispositivos").
 *
 * ## Regras de presenca
 *
 * O ponto verde/vermelho da lista NAO e "o app esta aberto": e "o
 * dispositivo esta ligado e alcancavel na rede". Quem decide isso e o
 * servidor nativo, que ouve os beacons dos outros dispositivos e conta
 * ha quanto tempo o ultimo chegou. O frontend so desenha o resultado.
 *
 * O modulo nao importa NADA de proposito: assim compila isolado para os
 * testes em Node (tests/pairing.test.mjs), como `lib/noDragSelect.ts`.
 */

/** Um dispositivo pareado (como a lista mostra). */
export interface PairedDevice {
  /** Codigo de 6 digitos (a chave: um par nao depende de IP). */
  code: string
  /** Nome do aparelho (ex.: "TV da sala"). */
  name: string
  /**
   * true = beacon visto recentemente (dispositivo ligado e na rede).
   * false = sem sinal ha tempo suficiente (ou sem resposta ao ping).
   */
  online: boolean
  /**
   * Nome do canal ABERTO no dispositivo (null = nenhum).
   *
   * Vem do beacon (`ch`), cortado pelo app nativo. OFF, o beacon nao
   * chega e o canal e null - nao ha como saber o que um aparelho
   * desligado estava tocando.
   */
  channel: string | null
}

/** Identidade deste dispositivo (codigo + nome). */
export interface PairIdentity {
  code: string
  name: string
}

/** Canal transmitido para outro dispositivo. */
export interface PairChannelPayload {
  /**
   * Id do canal no catalogo. Pode ser numero (o catalogo usa ids
   * numericos) - e o que amarra o canal recebido ao canal local.
   */
  id: string | number
  name: string
  /** Endereco do canal no catalogo (o `href` do card). */
  url?: string
  type?: string
}

/** Resultado de uma acao de pareamento. */
export type PairResult<T> = { ok: true; value: T } | { ok: false; error: string }

/* ------------------------------------------------------------------ *
 * Codigo: normalizacao e validacao
 * ------------------------------------------------------------------ */

/** Tamanho fixo do codigo de pareamento. */
export const PAIR_CODE_LENGTH = 6

/**
 * Reduz a entrada do usuario a digitos.
 *
 * Aceita o que a colagem de um codigo trouxer: "482 619", "482-619",
 * "482.619" ("4 8 2 6 1 9"). Espacos e separadores sao lixo de
 * formatacao; os digitos sao o codigo.
 */
export function normalizeCode(raw: string): string {
  return String(raw ?? '').replace(/\D+/g, '')
}

/** true se o codigo tem exatamente 6 digitos. */
export function isValidCode(code: string): boolean {
  return /^\d{6}$/.test(code)
}

/**
 * Mensagem de erro do codigo digitado, ou `null` se esta utilizavel.
 *
 * A mensagem fala o PROBLEMA, nao a regra: "o codigo tem 6 digitos"
 * em vez de "formato invalido".
 */
export function codeError(raw: string): string | null {
  const digits = normalizeCode(raw)
  if (digits.length === 0) return 'Digite o código do outro dispositivo.'
  if (digits.length !== PAIR_CODE_LENGTH) return 'O código tem 6 dígitos.'
  return null
}

/* ------------------------------------------------------------------ *
 * Lista de dispositivos: saneamento e consulta
 * ------------------------------------------------------------------ */

/**
 * Converte o JSON cru do bridge nativo em lista de dispositivos.
 *
 * O nativo e a fonte da verdade. Este parser e a DEFESA: ele descarta
 * entrada malformada em vez de deixar a interface quebrar (o nativo
 * pode mudar de versao independente do bundle).
 */
export function parseDevices(raw: string | null | undefined): PairedDevice[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  const seen = new Set<string>()
  const out: PairedDevice[] = []

  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue
    const code = normalizeCode((entry as { code?: unknown }).code as string)
    if (!isValidCode(code) || seen.has(code)) continue
    seen.add(code)

    const name = String((entry as { name?: unknown }).name ?? '').trim()
    out.push({
      code,
      name: name || `Dispositivo ${code.slice(-4)}`,
      online: (entry as { online?: unknown }).online === true,
      // Canal aberto (ou null). `truncateChannel` tambem e a defesa:
      // lixo do nativo nao vira texto na tela.
      channel: truncateChannel((entry as { channel?: unknown }).channel),
    })
  }

  return out
}

/** Converte o JSON da identidade (codigo + nome deste aparelho). */
export function parseIdentity(raw: string | null | undefined): PairIdentity | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { code?: unknown; name?: unknown }
    const code = normalizeCode(parsed?.code as string)
    if (!isValidCode(code)) return null
    const name = String(parsed?.name ?? '').trim()
    return { code, name: name || 'Este dispositivo' }
  } catch {
    return null
  }
}

/** Busca um dispositivo pareado pelo codigo. */
export function findDevice(
  devices: PairedDevice[],
  code: string,
): PairedDevice | null {
  const target = normalizeCode(code)
  return devices.find(d => d.code === target) ?? null
}

/**
 * Motivo pelo qual um dispositivo nao pode receber transmissao,
 * ou `null` se pode.
 *
 * O unico bloqueio real e o dispositivo estar OFF (sem beacon). Fora
 * dele a transmissao e enviada e o destino decide o resto.
 */
export function transmitBlockReason(device: PairedDevice): string | null {
  if (!device.online) {
    return `${device.name} está OFF.`
  }
  return null
}

/**
 * Remove um dispositivo da lista pelo codigo.
 *
 * A remocao e LOCAL: este dispositivo esquece o outro. O outro so
 * esquece este quando tambem remover (a comunicacao e entre pares,
 * nao ha servidor central para distribuir a noticia).
 */
export function removeDevice(
  devices: PairedDevice[],
  code: string,
): PairedDevice[] {
  const target = normalizeCode(code)
  return devices.filter(d => d.code !== target)
}

/**
 * Tamanho maximo do nome do canal na lista de destinos.
 *
 * O nome que o app nativo manda no beacon ja vem cortado (40). Aqui o
 * corte e da LINHA da interface: um nome de canal gigante numa lista
 * de destinos empurra o codigo do dispositivo fora da tela. O nome
 * inteiro continua no `title` (tooltip) de quem quiser ler.
 */
export const CHANNEL_NAME_MAX = 28

/**
 * Nome do canal pronto para a linha da interface (ou null).
 *
 * Aceita o que o nativo mandar: string vazia, numero, null. A linha
 * so existe quando ha canal - esconder a linha vazia e melhor que
 * mostrar um espaco.
 *
 * O corte conta as reticencias: o resultado nunca passa de `max`
 * caracteres (a linha do menu e estreita).
 */
export function truncateChannel(
  raw: unknown,
  max: number = CHANNEL_NAME_MAX,
): string | null {
  if (typeof raw !== 'string') return null
  const clean = raw.trim()
  if (!clean) return null
  if (clean.length <= max) return clean
  const keep = Math.max(1, max - 3)
  return `${clean.slice(0, keep).trimEnd()}...`
}

/** Quantos pareados estao alcancaveis agora. */
export function onlineCount(devices: PairedDevice[]): number {
  return devices.reduce((total, d) => (d.online ? total + 1 : total), 0)
}

/**
 * Codigo em grupos de tres digitos: "482619" -> "482 619".
 *
 * O codigo e lido EM VOZ ALTA para outro aparelho (e digitado na mao).
 * Seis digitos soltos ("quatro oito dois seis um nove") dao erro de
 * transcricao; em dois grupos de tres ("quatro oito dois / seis um
 * nove") nao. A exibicao e so isso - o valor guardado, copiado e
 * comparado continua sendo os seis digitos.
 */
export function groupPairCode(code: string): string {
  const digits = normalizeCode(code)
  if (digits.length !== PAIR_CODE_LENGTH) return code
  return digits.replace(/(\d{3})(?=\d)/g, '$1 ')
}

/* ------------------------------------------------------------------ *
 * Ponte com o app nativo
 * ------------------------------------------------------------------ */

/**
 * Metodos de pareamento do bridge nativo (`window.WebTVBridge`).
 /**
 * Metodos do bridge nativo (`window.WebTVBridge`).
 *
 * O RETORNO e `string | Promise<string>` de proposito:
 *   - **Android**: o `@JavascriptInterface` devolve a string na hora
 *     (chamada sincrona);
 *   - **desktop** (WebView2): o shim devolve uma Promise - o canal
 *     `postMessage` do WebView2 e assincrono e nao tem retorno.
 *
 * Quem consome faz `await`, e `await` de um valor que ja e string
 * resolve imediatamente: os DOIS caminhos funcionam com o mesmo
 * codigo.
 */
export interface PairBridge {
  /** `{code, name}` deste dispositivo. */
  pairGetCode(): string | Promise<string>
  /** Lista de pareados, ja com `online` (presenca). */
  pairGetDevices(): string | Promise<string>
  /** Pareia pelo codigo; devolve a lista atualizada. */
  pairConnect(code: string): string | Promise<string>
  /** Remove pelo codigo; devolve a lista atualizada. */
  pairRemove(code: string): string | Promise<string>
  /** Envia um canal para o destino; devolve `{ok}` ou `{error}`. */
  pairTransmit(code: string, channelJson: string): string | Promise<string>
}

/** true quando o app nativo com pareamento esta presente. */
export function pairSupported(): boolean {
  if (typeof window === 'undefined') return false
  const bridge = (window as { WebTVBridge?: Partial<PairBridge> }).WebTVBridge
  return typeof bridge?.pairGetCode === 'function'
}

/** Le a identidade deste dispositivo (ou null sem bridge). */
export async function readIdentity(): Promise<PairIdentity | null> {
  if (!pairSupported()) return null
  try {
    const bridge = (window as unknown as { WebTVBridge: PairBridge }).WebTVBridge
    return parseIdentity(await bridge.pairGetCode())
  } catch {
    return null
  }
}

/** Le a lista de pareados (ou array vazio sem bridge). */
export async function readDevices(): Promise<PairedDevice[]> {
  if (!pairSupported()) return []
  try {
    const bridge = (window as unknown as { WebTVBridge: PairBridge }).WebTVBridge
    return parseDevices(await bridge.pairGetDevices())
  } catch {
    return []
  }
}

/**
 * Pareia com o codigo digitado.
 *
 * A checagem "nao pode parear consigo mesmo" e feita AQUI tambem: o
 * feedback e instantaneo, sem depender da viagem de rede. O nativo
 * repete a checagem (a defesa precisa existir dos dois lados).
 */
export async function connectByCode(
  code: string,
  identity: PairIdentity | null,
  devices: PairedDevice[],
): Promise<PairResult<PairedDevice[]>> {
  if (!pairSupported()) {
    return { ok: false, error: 'Pareamento disponível apenas no app.' }
  }

  const normalized = normalizeCode(code)
  const problem = codeError(normalized)
  if (problem) return { ok: false, error: problem }

  if (identity && normalized === identity.code) {
    return { ok: false, error: 'Esse é o código deste dispositivo.' }
  }
  if (findDevice(devices, normalized)) {
    return { ok: false, error: 'Esse dispositivo já está na lista.' }
  }

  try {
    const bridge = (window as unknown as { WebTVBridge: PairBridge }).WebTVBridge
    const parsed = JSON.parse(await bridge.pairConnect(normalized)) as {
      ok?: boolean
      error?: string
      devices?: unknown
    }

    if (parsed?.ok === false) {
      return { ok: false, error: parsed.error || 'Não foi possível parear.' }
    }

    const list = Array.isArray(parsed?.devices)
      ? parseDevices(JSON.stringify(parsed.devices))
      : await readDevices()
    return { ok: true, value: list }
  } catch (error) {
    return {
      ok: false,
      error: `Falha ao chamar o app: ${(error as Error)?.message ?? 'desconhecida'}`,
    }
  }
}

/** Remove um pareado pelo codigo (devolve a lista atualizada). */
export async function disconnectByCode(
  code: string,
): Promise<PairResult<PairedDevice[]>> {
  if (!pairSupported()) {
    return { ok: false, error: 'Pareamento disponível apenas no app.' }
  }

  const normalized = normalizeCode(code)
  if (!isValidCode(normalized)) {
    return { ok: false, error: 'Código inválido.' }
  }

  try {
    const bridge = (window as unknown as { WebTVBridge: PairBridge }).WebTVBridge
    const parsed = JSON.parse(await bridge.pairRemove(normalized)) as {
      ok?: boolean
      error?: string
      devices?: unknown
    }

    if (parsed?.ok === false) {
      return { ok: false, error: parsed.error || 'Não foi possível remover.' }
    }

    const list = Array.isArray(parsed?.devices)
      ? parseDevices(JSON.stringify(parsed.devices))
      : await readDevices()
    return { ok: true, value: list }
  } catch (error) {
    return {
      ok: false,
      error: `Falha ao chamar o app: ${(error as Error)?.message ?? 'desconhecida'}`,
    }
  }
}

/**
 * Envia o canal para o dispositivo de destino.
 *
 * O destino so e alcancavel se estiver com o beacon em dia (ponto
 * verde). OFF, o app nativo devolve erro antes de tentar a rede.
 */
export async function transmitTo(
  device: PairedDevice,
  channel: PairChannelPayload,
): Promise<PairResult<null>> {
  if (!pairSupported()) {
    return { ok: false, error: 'Pareamento disponível apenas no app.' }
  }

  const blocked = transmitBlockReason(device)
  if (blocked) return { ok: false, error: blocked }

  try {
    const bridge = (window as unknown as { WebTVBridge: PairBridge }).WebTVBridge
    const parsed = JSON.parse(
      await bridge.pairTransmit(device.code, JSON.stringify(channel)),
    ) as { ok?: boolean; error?: string }

    if (parsed?.ok === false) {
      return {
        ok: false,
        error: parsed.error || `Não foi possível enviar para ${device.name}.`,
      }
    }
    return { ok: true, value: null }
  } catch (error) {
    return {
      ok: false,
      error: `Falha ao chamar o app: ${(error as Error)?.message ?? 'desconhecida'}`,
    }
  }
}