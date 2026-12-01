import { formatAge } from '../lib/catalogCache'
import { Theme } from '../lib/theme'
import { DPAD_ITEM_ATTR } from '../lib/dpad.js'
import { PairedDevice, PairIdentity } from '../lib/pairing'
import { ApiUrlField } from './ApiUrlField'
import { PairingSection } from './PairingSection'

interface SettingsPanelProps {
  /** Idade do cache local em ms (null se nao houver). */
  cacheAgeMs: number | null
  /** true se o cache ainda esta dentro do TTL. */
  cacheFresh: boolean
  /** Rotulo da via que forneceu os dados (ex.: "cache local"). */
  strategyLabel: string
  /** Tema atual. */
  theme: Theme
  /** Alterna o tema (claro <-> escuro). */
  onToggleTheme: () => void
  /** Previa silenciosa ao focar um canal. */
  previewEnabled: boolean
  onTogglePreview: () => void
  onRefresh: () => void
  onClearCache: () => void
  /** URL da API embutida no build (o padrao). */
  buildApiUrl: string
  /** URL efetiva em uso (override do usuario ou a do build). */
  currentApiUrl: string
  /** Grava a URL escolhida. */
  onSaveApiUrl: (url: string) => void
  /** Volta para a URL do build (apaga o override). */
  onResetApiUrl: () => void
  /** Identidade deste dispositivo no pareamento (null = sem app nativo). */
  pairIdentity: PairIdentity | null
  /** Dispositivos pareados (com presenca). */
  pairDevices: PairedDevice[]
  /** Pareia pelo codigo. */
  onPair: (code: string) => void
  /** Remove um pareado. */
  onPairRemove: (code: string) => void
  /** Resultado da ultima acao de pareamento. */
  pairFeedback: string | null
  /**
   * true quando o app nativo com pareamento esta presente.
   *
   * Sem ele a secao de pareamento NAO e renderizada: uma funcao que a
   * pagina nao tem nao deve aparecer (e explicar o porque so
   * preencheria a tela com texto sobre algo ausente).
   */
  pairSupported: boolean
}

/**
 * Conteudo do modal de configuracoes.
 *
 * Concentra o tema da interface e as acoes de cache, que antes ficavam
 * no rodape da pagina.
 *
 * O log das tentativas de rede (diagnostico) NAO entra aqui: ele e
 * detalhe de suporte, nao de uso. Quando ha algo a relatar, a pagina
 * mostra o proprio status (`liveError`), e a tela de fallback - que so
 * aparece quando nao ha NADA para exibir - mantem os detalhes.
 */
export function SettingsPanel({
  cacheAgeMs,
  cacheFresh,
  strategyLabel,
  theme,
  onToggleTheme,
  previewEnabled,
  onTogglePreview,
  onRefresh,
  onClearCache,
  buildApiUrl,
  currentApiUrl,
  onSaveApiUrl,
  onResetApiUrl,
  pairIdentity,
  pairDevices,
  onPair,
  onPairRemove,
  pairFeedback,
  pairSupported,
}: SettingsPanelProps) {
  const isDark = theme === 'dark'

  return (
    <div className="settings-body">
      {/* ---------- Aparencia ---------- */}
      <section className="settings-section">
        <h3 className="settings-section-title">Aparencia</h3>

        <div className="settings-row">
          <span className="settings-label">
            Tema {isDark ? 'escuro' : 'claro'}
            <span className="settings-hint">
              {isDark
                ? 'Visual padrao, otimizado para TV'
                : 'Fundo claro para ambientes iluminados'}
            </span>
          </span>

          <button
            type="button"
            className="settings-toggle"
            role="switch"
            aria-checked={isDark}
            aria-pressed={isDark}
            aria-label="Tema escuro"
            title={isDark ? 'Tema escuro (ativo)' : 'Tema claro'}
            {...{ [DPAD_ITEM_ATTR]: true }}
            onClick={onToggleTheme}
          />
        </div>

        <div className="settings-row">
          <span className="settings-label">
            Prévia dos canais
            <span className="settings-hint">Exibe uma prévia ao focar em um canal</span>
          </span>

          <button
            type="button"
            className="settings-toggle"
            role="switch"
            aria-checked={previewEnabled}
            aria-pressed={previewEnabled}
            aria-label="Prévia dos canais"
            title={previewEnabled ? 'Prévia dos canais (ativa)' : 'Prévia dos canais (desativada)'}
            {...{ [DPAD_ITEM_ATTR]: true }}
            onClick={onTogglePreview}
          />
        </div>
      </section>

      {/* ---------- Canais ---------- */}
      <section className="settings-section">
        <h3 className="settings-section-title">Canais</h3>

        <div className="settings-row">
          <span className="settings-label">Cache local</span>
          <span className={`settings-value${cacheFresh ? ' ok' : ''}`}>
            {cacheAgeMs !== null ? formatAge(cacheAgeMs) : 'vazio'}
          </span>
        </div>

        <div className="settings-row">
          <span className="settings-label">Origem dos dados</span>
          <span className="settings-value">{strategyLabel}</span>
        </div>

        <div className="settings-actions">
          <button
            type="button"
            className="primary"
            {...{ [DPAD_ITEM_ATTR]: true }}
            onClick={onRefresh}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path
                d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Atualizar
          </button>

          <button
            type="button"
            className="danger"
            {...{ [DPAD_ITEM_ATTR]: true }}
            onClick={onClearCache}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path
                d="M4 7h16M9 7V5h6v2m-8 0 1 13h8l1-13"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Limpar cache
          </button>
        </div>
      </section>

      {/* ---------- API ---------- */}
      <section className="settings-section">
        <h3 className="settings-section-title">API</h3>

        <ApiUrlField
          buildApiUrl={buildApiUrl}
          currentApiUrl={currentApiUrl}
          onSave={onSaveApiUrl}
          onReset={onResetApiUrl}
        />
      </section>

      {/* ---------- Pareamento de dispositivos ---------- */}
      {/*
        * So no app: sem o bridge nativo a secao nem existe. Onde a
        * funcao nao da, a interface nao anuncia.
        */}
      {pairSupported && (
        <PairingSection
          identity={pairIdentity}
          devices={pairDevices}
          onPair={onPair}
          onRemove={onPairRemove}
          feedback={pairFeedback}
        />
      )}
    </div>
  )
}
