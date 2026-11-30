/**
 * Calendario esportivo Sky: futebol masculino de hoje e dos proximos dias.
 * O modulo nao depende de React para que o recorte e o parser sejam testaveis.
 */

const EVENTS_URL = 'https://api.skybr.digital/Mosaic/v1/events'
const API_KEY = 'B6Gqsp9CuvIvVovDfi6OBXq64wKh9RdX'

export interface SportsTeam {
  name: string
  image?: string
}

export interface BroadcastChannel {
  name: string
  image?: string
  number?: number
}

export interface FootballMatch {
  key: string
  competition: string
  datetime: string
  home: SportsTeam
  away: SportsTeam
  channels: BroadcastChannel[]
}

type JsonObject = Record<string, unknown>

function objectOf(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : null
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalize(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR')
}

/** Data civil local (nao UTC), no formato pedido pela API. */
export function localDateISO(now = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Datas selecionaveis: hoje e os proximos dias, nunca o passado. */
export function futureDates(start: string, count = 7): string[] {
  const base = new Date(`${start}T12:00:00`)
  return Array.from({ length: Math.max(0, count) }, (_, index) => {
    const date = new Date(base)
    date.setDate(base.getDate() + index)
    return localDateISO(date)
  })
}

export function sportsEventsUrl(date: string): string {
  const query = new URLSearchParams({ start: date, end: date, date })
  return `${EVENTS_URL}?${query}`
}

function parseTeam(value: unknown): SportsTeam | null {
  const team = objectOf(value)
  const name = textOf(team?.name)
  if (!name) return null
  const image = textOf(team?.image)
  return { name, ...(image ? { image } : {}) }
}

function parseChannel(value: unknown): BroadcastChannel | null {
  const channel = objectOf(value)
  const name = textOf(channel?.name)
  if (!name) return null
  const image = textOf(channel?.image)
  const number = numberOf(objectOf(channel?.hd)?.number) ?? numberOf(objectOf(channel?.sd)?.number)
  return { name, ...(image ? { image } : {}), ...(number !== undefined ? { number } : {}) }
}

/**
 * Achata o payload, remove outros esportes, categorias femininas e qualquer
 * evento fora da data selecionada. O filtro no cliente e intencional: a
 * tela nunca confia apenas no parametro da URL para isolar a rodada.
 */
export function parseFootballMatches(payload: unknown, selectedDate: string): FootballMatch[] {
  const root = objectOf(payload)
  const competitions = objectOf(root?.competitions)
  const groups = [competitions?.national, competitions?.international]
  const matches: FootballMatch[] = []

  for (const group of groups) {
    if (!Array.isArray(group)) continue
    for (const rawCompetition of group) {
      const competition = objectOf(rawCompetition)
      const competitionName = textOf(competition?.eventType) || 'Futebol'
      // Cobre "Paulistao Feminino", "Amistosos Inter. Feminino" etc.
      if (normalize(competitionName).includes('feminin')) continue
      if (!Array.isArray(competition?.events)) continue

      for (const rawEvent of competition.events) {
        const event = objectOf(rawEvent)
        const datetime = textOf(event?.datetime)
        if (!datetime.startsWith(`${selectedDate}T`)) continue

        const teams = objectOf(event?.teams)
        const home = parseTeam(teams?.home)
        const away = parseTeam(teams?.away)
        if (!home || !away) continue
        if (normalize(`${home.name} ${away.name}`).includes('feminin')) continue

        const channels = Array.isArray(event?.channels)
          ? event.channels.map(parseChannel).filter((channel): channel is BroadcastChannel => channel !== null)
          : []
        const id = numberOf(event?.id) ?? textOf(event?.id)
        const competitionId = numberOf(competition?.id) ?? textOf(competition?.id)
        matches.push({
          key: `${competitionId || competitionName}-${id || `${datetime}-${home.name}-${away.name}`}`,
          competition: competitionName,
          datetime,
          home,
          away,
          channels,
        })
      }
    }
  }

  return matches.sort((a, b) =>
    a.datetime.localeCompare(b.datetime) || a.competition.localeCompare(b.competition) || a.key.localeCompare(b.key),
  )
}

/** Busca uma rodada; o AbortController cancela ao trocar a data ou fechar. */
export async function fetchFootballByDate(date: string, signal?: AbortSignal): Promise<FootballMatch[]> {
  const response = await fetch(sportsEventsUrl(date), {
    headers: {
      Accept: 'application/json, text/plain, */*',
      'x-api-key': API_KEY,
      'x-consumer-system': 'SiteSKY',
      'x-user-id': 'SiteSKY',
    },
    signal,
  })
  if (!response.ok) throw new Error(`Calendario esportivo respondeu HTTP ${response.status}`)
  return parseFootballMatches(await response.json(), date)
}
