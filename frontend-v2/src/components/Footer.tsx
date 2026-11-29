import { useEffect, useState } from 'react'
import packageJson from '../../package.json'

interface FooterProps {
  /** Total de canais do catalogo; null enquanto o primeiro carregamento nao acabou. */
  total: number | null
}

/** Versao do build (package.json, sem depender de variavel de ambiente). */
const BUILD_VERSION = `v${packageJson.version}`

/** Recalcula o relogio a cada 30s (suficiente para exibir data + hora). */
const CLOCK_INTERVAL_MS = 30_000

function formatDateTime(value: Date): string {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(value)

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(part => part.type === type)?.value ?? ''

  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`
}

/**
 * Rodape do catalogo.
 *
 * Centralizado e em segundo plano: reune o total de canais, a versao do
 * build e o relogio local, sem competir com o conteudo.
 */
export function Footer({ total }: FooterProps) {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), CLOCK_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [])

  return (
    <footer className="app-footer">
      <div className="app-footer-inner">
        {total !== null && (
          <>
            <span className="app-footer-item" data-testid="footer-total">
              {`${total} canais`}
            </span>
            <span className="app-footer-sep" aria-hidden="true">
              •
            </span>
          </>
        )}
        <span className="app-footer-item">{`Versão ${BUILD_VERSION}`}</span>
        <span className="app-footer-sep" aria-hidden="true">
          •
        </span>
        <span className="app-footer-item app-footer-clock">
          {formatDateTime(now)}
        </span>
      </div>
    </footer>
  )
}