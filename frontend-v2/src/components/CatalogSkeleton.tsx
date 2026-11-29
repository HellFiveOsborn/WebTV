const TOP_CARDS = ['top-2', 'top-3', 'top-4']
const ROWS = ['row-1', 'row-2']
const ROW_CARDS = ['card-1', 'card-2', 'card-3', 'card-4', 'card-5', 'card-6']

/** Card com a mesma geometria do ChannelCard, sem conteudo ou foco. */
function SkeletonCard() {
  return (
    <div className="card skeleton-card">
      <span className="card-thumb skeleton-surface" />
      <span className="skeleton-line skeleton-card-name" />
      <span className="skeleton-line skeleton-card-cat" />
    </div>
  )
}

/**
 * Placeholder da primeira carga do catalogo.
 *
 * Reutiliza as classes do Top 10 e das fileiras para ocupar as mesmas
 * medidas do conteudo real. Nao contem links nem `data-dpad-item`: o
 * controle remoto continua no Header enquanto os canais nao existem.
 */
export function CatalogSkeleton() {
  return (
    <div className="catalog-skeleton" role="status" aria-live="polite">
      <span className="sr-only">Carregando catalogo...</span>

      <div className="catalog-skeleton-visual" aria-hidden="true">
        <section className="top-section">
          <div className="row-title skeleton-heading">
            <span className="skeleton-line skeleton-heading-name" />
            <span className="skeleton-line skeleton-heading-subtitle" />
          </div>

          <div className="top-body">
            <div className="top-feature">
              <div className="top-thumb skeleton-surface" />
              <div className="top-info">
                <span className="skeleton-line skeleton-top-name" />
                <div className="top-meta">
                  <span className="skeleton-line skeleton-badge" />
                  <span className="skeleton-line skeleton-badge" />
                  <span className="skeleton-line skeleton-badge skeleton-badge-short" />
                </div>
              </div>
            </div>

            <ul className="top-list skeleton-list">
              {TOP_CARDS.map(key => (
                <li className="top-list-item" key={key}>
                  <span className="skeleton-rank" />
                  <SkeletonCard />
                </li>
              ))}
            </ul>
          </div>
        </section>

        {ROWS.map(row => (
          <section className="row" key={row}>
            <div className="row-title skeleton-heading">
              <span className="skeleton-line skeleton-heading-name" />
              <span className="skeleton-line skeleton-heading-count" />
            </div>

            <div className="row-body">
              <ul className="row-track skeleton-list">
                {ROW_CARDS.map(card => (
                  <li className="row-item" key={`${row}-${card}`}>
                    <SkeletonCard />
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
