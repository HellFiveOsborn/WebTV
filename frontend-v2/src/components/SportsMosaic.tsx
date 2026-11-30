import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchFootballByDate, FootballMatch, futureDates, isMatchLive, localDateISO } from '../lib/sports'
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

function TeamCrest({ name, image }: { name: string; image?: string }) {
  return (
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
  )
}

function MatchCard({ match, live }: { match: FootballMatch; live: boolean }) {
  const time = match.datetime.slice(11, 16)
  return (
    // Card de consulta: nao recebe foco do D-pad (navegar e so pela
    // faixa de datas). A area rola quando o conteudo nao cabe.
    <article
      className="match-card"
      data-match-id={match.key}
      aria-label={[
        `${match.home.name} contra ${match.away.name}`,
        `às ${time}`,
        match.competition,
        live ? 'partida em andamento' : null,
      ]
        .filter(Boolean)
        .join(', ')}
    >
      <header className="match-card-head">
        <span className="match-card-meta">
          <span className="match-competition">{match.competition}</span>
          {live && (
            <span className="match-live">
              <span className="match-live-dot" aria-hidden="true" />
              Partida em andamento
            </span>
          )}
        </span>
        <time className="match-time" dateTime={match.datetime}>{time}</time>
      </header>

      {/* Duas linhas: escudos com o separador no meio, nomes abaixo - o
          "×" divide a linha dos escudos e sempre fica no centro deles. */}
      <div className="match-teams">
        <TeamCrest name={match.home.name} image={match.home.image} />
        <span className="match-versus" aria-hidden="true">×</span>
        <TeamCrest name={match.away.name} image={match.away.image} />
        <span className="match-team-name home">{match.home.name}</span>
        <span className="match-team-name away">{match.away.name}</span>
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
  // Relogio reavaliado enquanto o mosaico fica aberto: o aviso de "ao vivo"
  // precisa entrar e sair de cena na hora certa, nao na hora da abertura.
  const [now, setNow] = useState(() => new Date())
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
    if (!open) return
    const timer = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(timer)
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
            {/* Bola de futebol: herda a cor do estado via currentColor. */}
            <svg
              className="sports-state-icon"
              viewBox="-20 0 190 190"
              width="80"
              height="80"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M76.54 148.71c-61.79 0-59-88.29-1-88.29 57.8 0 57.46 88.29 1 88.29m29.52-46.08-16.12-7.41-1.38-19.5 12.09-.39c-6.11-5.49-14.49-9-25.17-9-.93 0-1.84 0-2.73.09l4.87 5.85-15.73 11.42-17.49-2.27a39.4 39.4 0 0 0-6 12.86l6.45 15-6 7.85A35.32 35.32 0 0 0 52.54 136l8.52-1.39 6.55 7.4c2.88.5 5.797.748 8.72.74a40.1 40.1 0 0 0 11.91-1.72l1-14.85 16.53-12 4.3 6.13a43.56 43.56 0 0 0 1.73-25.61zm-56.62 7.28 13-17.81 21.42 7v22.6l-20.7 6.5z"
                fill="currentColor"
              />
            </svg>
            <h3>{selectedDate === today ? 'Nenhum jogo masculino hoje' : 'Nenhum jogo masculino nesta data'}</h3>
            <p>Não há partidas de futebol masculino na programação desta data.</p>
            <span>Consulte os próximos dias na faixa acima.</span>
          </div>
        )}

        {status === 'success' && matches.length > 0 && (
          <div className="sports-grid">
            {matches.map(match => (
              <MatchCard match={match} key={match.key} live={isMatchLive(match, now)} />
            ))}
          </div>
        )}
      </div>
    </div>,
    getOverlayRoot(),
  )
}
