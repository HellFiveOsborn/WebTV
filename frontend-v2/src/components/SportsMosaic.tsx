import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchFootballByDate, FootballMatch, futureDates, localDateISO } from '../lib/sports'
import { getOverlayRoot } from '../lib/overlayRoot'
import { useDpad } from './useDpad'

interface SportsMosaicProps {
  open: boolean
  onClose: () => void
}

type LoadState = 'loading' | 'success' | 'error'

function formatDate(today: string): string {
  const label = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
  }).format(new Date(`${today}T12:00:00`))
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function formatDateTab(date: string, today: string): string {
  if (date === today) return 'Hoje'
  if (date === futureDates(today, 2)[1]) return 'Amanhã'
  const label = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
  }).format(new Date(`${date}T12:00:00`))
  return label.replace('.', '')
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(part => part.length > 2)
    .slice(0, 2)
    .map(part => part.charAt(0))
    .join('')
    .toUpperCase() || name.charAt(0).toUpperCase()
}

function Team({ name, image, side }: { name: string; image?: string; side: 'home' | 'away' }) {
  return (
    <div className={`match-team ${side}`}>
      <span className="match-team-crest">
        <span aria-hidden="true">{initials(name)}</span>
        {image && (
          <img
            src={image}
            alt=""
            loading="lazy"
            onError={event => {
              event.currentTarget.style.display = 'none'
            }}
          />
        )}
      </span>
      <span className="match-team-name">{name}</span>
    </div>
  )
}

function MatchCard({ match }: { match: FootballMatch }) {
  const time = match.datetime.slice(11, 16)
  return (
    // Card de consulta: nao recebe foco do D-pad (navegar e so pela
    // faixa de datas). A area rola quando o conteudo nao cabe.
    <article
      className="match-card"
      data-match-id={match.key}
      aria-label={`${match.home.name} contra ${match.away.name}, às ${time}, ${match.competition}`}
    >
      <header className="match-card-head">
        <span className="match-competition">{match.competition}</span>
        <time className="match-time" dateTime={match.datetime}>{time}</time>
      </header>

      <div className="match-teams">
        <Team name={match.home.name} image={match.home.image} side="home" />
        <span className="match-versus" aria-hidden="true">×</span>
        <Team name={match.away.name} image={match.away.image} side="away" />
      </div>

      <footer className="match-broadcast">
        <span className="match-broadcast-label">Onde assistir</span>
        {match.channels.length > 0 ? (
          <div className="match-channels">
            {match.channels.map(channel => (
              <span className="match-channel" key={`${channel.name}-${channel.number ?? ''}`}>
                {channel.image && (
                  <img
                    src={channel.image}
                    alt=""
                    loading="lazy"
                    onError={event => {
                      event.currentTarget.style.display = 'none'
                    }}
                  />
                )}
                <span>{channel.name}</span>
                {channel.number !== undefined && <small>Canal {channel.number}</small>}
              </span>
            ))}
          </div>
        ) : (
          <span className="match-no-channel">Transmissão não informada</span>
        )}
      </footer>
    </article>
  )
}

/** Mosaico esportivo modal, com o foco isolado pela mesma pilha da busca. */
export function SportsMosaic({ open, onClose }: SportsMosaicProps) {
  const overlayRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const retryRef = useRef<HTMLButtonElement>(null)
  const previouslyFocused = useRef<HTMLElement | null>(null)
  const autoFocused = useRef(false)
  const [today, setToday] = useState(localDateISO)
  const [selectedDate, setSelectedDate] = useState(localDateISO)
  const [matches, setMatches] = useState<FootballMatch[]>([])
  const [status, setStatus] = useState<LoadState>('loading')
  const [attempt, setAttempt] = useState(0)
  const { pushLayer, pushBack, setFocus } = useDpad()
  const dateLabel = useMemo(() => formatDate(selectedDate), [selectedDate])
  const dates = useMemo(() => futureDates(today), [today])

  // Cada abertura comeca em hoje; trocar a data nao reinicia a selecao.
  useEffect(() => {
    if (!open) return
    const day = localDateISO()
    autoFocused.current = false
    setToday(day)
    setSelectedDate(day)
  }, [open])

  useEffect(() => {
    if (!open || selectedDate < today) return
    const controller = new AbortController()
    setMatches([])
    setStatus('loading')

    void fetchFootballByDate(selectedDate, controller.signal)
      .then(result => {
        setMatches(result)
        setStatus('success')
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        setStatus('error')
      })

    return () => controller.abort()
  }, [open, today, selectedDate, attempt])

  useEffect(() => {
    if (!open) return
    return pushLayer({
      id: 'sports-mosaic',
      root: overlayRef.current,
      autoFocus: false,
      lockScroll: true,
      scrollWindow: false,
      // Os cards nao sao focaveis: quando nao ha para onde ir com as
      // setas verticais, a area de jogos rola no lugar.
      scrollContainer: () =>
        overlayRef.current?.querySelector<HTMLElement>('.sports-scroll') ?? null,
    })
  }, [open, pushLayer])

  useEffect(() => {
    if (!open) return
    return pushBack(onClose)
  }, [open, onClose, pushBack])

  useEffect(() => {
    if (!open) return
    previouslyFocused.current = document.activeElement as HTMLElement | null
    return () => {
      const previous = previouslyFocused.current
      requestAnimationFrame(() => previous?.focus())
    }
  }, [open])

  // Foco inicial na data ativa (a faixa e o unico meio de navegar os
  // dias - os cards sao apenas consulta). Depois disso o foco nao e
  // mexido pelo carregamento: trocar de data nao rouba o foco do usuario.
  useEffect(() => {
    if (!open) {
      setFocus(null)
      return
    }
    if (status === 'error') {
      if (retryRef.current) setFocus(retryRef.current)
      return
    }
    if (autoFocused.current) return
    const active = overlayRef.current?.querySelector<HTMLElement>('.sports-date.active')
    if (active) {
      setFocus(active)
      autoFocused.current = true
    } else if (closeRef.current) {
      setFocus(closeRef.current)
      autoFocused.current = true
    }
  }, [open, status, setFocus])

  if (!open) return null

  return createPortal(
    <div
      className="sports-overlay"
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="sports-title"
    >
      <header className="sports-header">
        <div>
          <h2 id="sports-title">Mosaico de jogos</h2>
          <p>
            {dateLabel}
            {status === 'success' && matches.length > 0 && (
              <span> · {matches.length} {matches.length === 1 ? 'partida' : 'partidas'}</span>
            )}
          </p>
        </div>
        <button
          type="button"
          className="sports-close icon-button"
          ref={closeRef}
          aria-label="Fechar jogos"
          data-dpad-item
          onClick={onClose}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
      </header>

      <nav className="sports-dates" aria-label="Escolher data">
        {dates.map(date => (
          <button
            type="button"
            className={`sports-date${selectedDate === date ? ' active' : ''}`}
            key={date}
            data-date={date}
            data-dpad-item
            aria-pressed={selectedDate === date}
            title={formatDate(date)}
            onClick={event => {
              if (date < today) return
              const target = event.currentTarget
              setSelectedDate(date)
              // Espera o React atualizar `active`: a classe do D-pad e
              // imperativa e seria sobrescrita pelo novo `className`.
              requestAnimationFrame(() => setFocus(target))
            }}
          >
            {formatDateTab(date, today)}
          </button>
        ))}
      </nav>

      <div className="sports-scroll">
        {status === 'loading' && (
          <div className="sports-grid sports-loading" role="status" aria-live="polite">
            <span className="sr-only">Carregando jogos desta data...</span>
            {Array.from({ length: 6 }, (_, index) => (
              <div className="match-card match-card-skeleton" key={index} aria-hidden="true">
                <span className="skeleton-line skeleton-match-head" />
                <div className="skeleton-match-teams">
                  <span className="skeleton-surface" /><span className="skeleton-surface" />
                </div>
                <span className="skeleton-line skeleton-match-footer" />
              </div>
            ))}
          </div>
        )}

        {status === 'error' && (
          <div className="sports-state" role="alert">
            <h3>Não foi possível carregar os jogos</h3>
            <p>Verifique sua conexão e tente consultar o calendário novamente.</p>
            <button
              type="button"
              className="primary"
              ref={retryRef}
              data-dpad-item
              onClick={() => setAttempt(value => value + 1)}
            >
              Tentar novamente
            </button>
          </div>
        )}

        {status === 'success' && matches.length === 0 && (
          <div className="sports-state" role="status">
            <svg className="sports-state-icon" viewBox="0 0 48 48" width="52" height="52" aria-hidden="true">
              <circle cx="24" cy="24" r="19" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M24 15l6 4.5-2.3 7h-7.4l-2.3-7L24 15Zm0-10v10M11 17l7 2.5M13 36l7.3-9.5M35 36l-7.3-9.5M37 17l-7 2.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
            </svg>
            <h3>{selectedDate === today ? 'Nenhum jogo masculino hoje' : 'Nenhum jogo masculino nesta data'}</h3>
            <p>Não há partidas de futebol masculino na programação desta data.</p>
            <span>Consulte os próximos dias na faixa acima.</span>
          </div>
        )}

        {status === 'success' && matches.length > 0 && (
          <div className="sports-grid">
            {matches.map(match => <MatchCard match={match} key={match.key} />)}
          </div>
        )}
      </div>
    </div>,
    getOverlayRoot(),
  )
}
