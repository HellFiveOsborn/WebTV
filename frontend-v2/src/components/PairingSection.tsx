import { useState } from 'react'
import { DPAD_ITEM_ATTR } from '../lib/dpad.js'
import {
  PairedDevice,
  PairIdentity,
  codeError,
  groupPairCode,
  normalizeCode,
  truncateChannel,
} from '../lib/pairing.js'

interface PairingSectionProps {
  /** Identidade deste dispositivo (null = sem app nativo). */
  identity: PairIdentity | null
  devices: PairedDevice[]
  /** Pareia pelo codigo digitado. */
  onPair: (code: string) => void
  /** Remove um pareado da lista. */
  onRemove: (code: string) => void
  /** Resultado da ultima acao (erro ou sucesso). */
  feedback: string | null
}

/**
 * Secao de pareamento de dispositivos (modal de configuracoes).
 *
 * Tres pedacos, na ordem em que o usuario usa:
 *
 *   1. **Codigo deste dispositivo** - o numero para PASSAR ao outro
 *      aparelho. Ele e gerado pelo app nativo (nao aqui: o codigo
 *      precisa sobreviver ao fechamento do app);
 *   2. **Codigo do outro dispositivo** - onde DIGITAR o codigo
 *      recebido, e parear;
 *   3. **Dispositivos cadastrados** - a lista dos pares, com remocao.
 *
 * ## O codigo proprio e a estrela da secao
 *
 * E o unico numero que o usuario precisa LER EM VOZ ALTA para outro
 * aparelho (ou anotar). Por isso ele tem bloco proprio: grandes,
 * tabulares e em grupos de tres (`groupPairCode`) - "quatro oito
 * dois / seis um nove" nao da erro de transcricao como seis digitos
 * soltos.
 *
 * ## Presenca na lista
 *
 * Cada linha traz o ponto verde/vermelho (o mesmo do menu
 * "Transmitir para") e o canal que o aparelho esta ASSISTINDO, quando
 * ha um - a mesma informacao que decide um destino la.
 *
 * Tudo aqui e item de D-pad (`data-dpad-item`): o campo de texto e
 * focavel pelas setas, e no app de TV o teclado do sistema abre.
 */
export function PairingSection({
  identity,
  devices,
  onPair,
  onRemove,
  feedback,
}: PairingSectionProps) {
  const [code, setCode] = useState('')
  /** Erro local (formato), mostrado no lugar da resposta do app. */
  const [localError, setLocalError] = useState<string | null>(null)

  // So mostra erro depois que o usuario digitou alguma coisa: um
  // formulario que abre acusando "o codigo tem 6 digitos" só grita
  // com quem ainda nao comecou.
  const problem = code.length > 0 ? codeError(code) : null

  const submit = () => {
    const normalized = normalizeCode(code)
    const invalid = codeError(normalized)
    if (invalid) {
      // Clicou "Parear" com codigo incompleto: fala o problema em
      // vez de silenciar (resposta nenhuma parece travamento).
      setLocalError(invalid)
      return
    }
    setLocalError(null)
    onPair(normalized)
    setCode('')
  }

  return (
    <section className="settings-section pair-section">
      <h3 className="settings-section-title">Pareamento de dispositivos</h3>

      {/* ---------- Codigo deste dispositivo ---------- */}
      <div className="pair-code-block">
        <span className="settings-label">
          Código deste dispositivo
          <span className="settings-hint">
            Passe este código para o outro aparelho
          </span>
        </span>

        {/*
          * Sem app nativo (navegador puro): explica em vez de mentir.
          * O travessao fica neutro - nao ha codigo para mostrar.
          */}
        {identity ? (
          <span
            className="pair-code ok"
            aria-label={`Código deste dispositivo: ${identity.code}`}
          >
            {groupPairCode(identity.code)}
          </span>
        ) : (
          <>
            <span className="pair-code" aria-label="Indisponível">
              —
            </span>
            <p className="pair-hint">
              O pareamento funciona no aplicativo (Android ou desktop): o servidor
              de comunicação entre os dispositivos roda dentro do app.
            </p>
          </>
        )}
      </div>

      {/* ---------- Parear por codigo ---------- */}
      <form
        className="pair-form"
        onSubmit={e => {
          e.preventDefault()
          submit()
        }}
      >
        <label className="settings-label" htmlFor="pair-code-input">
          Código do outro dispositivo
          <span className="settings-hint">Digite o código recebido</span>
        </label>

        <div className="pair-input-row">
          <input
            id="pair-code-input"
            className="pair-input"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoCorrect="off"
            spellCheck={false}
            maxLength={6}
            placeholder="Digite os 6 dígitos"
            value={code}
            {...{ [DPAD_ITEM_ATTR]: true }}
            onChange={e => {
              setLocalError(null)
              setCode(normalizeCode(e.target.value).slice(0, 6))
            }}
          />
          <button
            type="submit"
            className="primary pair-submit"
            {...{ [DPAD_ITEM_ATTR]: true }}
          >
            Parear
          </button>
        </div>

        {/*
          * Erro local (formato) tem prioridade: e o problema do que o
          * usuario digitou AGORA. A resposta do app (rede) vem quando
          * o codigo estava bem formado.
          */}
        {(localError || problem || feedback) && (
          <p
            className={`pair-feedback${
              !localError && !problem && feedback ? ' ok' : ''
            }`}
          >
            {localError ?? problem ?? feedback}
          </p>
        )}
      </form>

      {/* ---------- Lista de pareados ---------- */}
      <div className="pair-list-head">Dispositivos cadastrados</div>

      {devices.length === 0 ? (
        <p className="pair-hint">
          Nenhum dispositivo pareado ainda. Digite acima o código do outro
          aparelho — depois é só transmitir canais para ele pelo menu do card.
        </p>
      ) : (
        <ul className="pair-list">
          {devices.map(device => {
            // Canal que o aparelho esta assistindo (null = grade). O
            // nome inteiro fica no `title`; a linha e estreita.
            const watching = truncateChannel(device.channel)
            return (
              <li className="pair-device" key={device.code}>
                <span
                  className={`pair-device-dot${device.online ? ' on' : ' off'}`}
                  role="img"
                  aria-label={device.online ? 'Na rede' : 'Offline'}
                  title={device.online ? 'Na rede' : 'Offline'}
                />
                <span className="pair-device-info">
                  {/* Nome e codigo na MESMA linha: o codigo complementa
                      o nome ("TV do quarto (315704)"), nao e um dado
                      separado que mereca linha propria. */}
                  <span className="pair-device-name">
                    {device.name} <span className="pair-device-code">({device.code})</span>
                  </span>
                  {watching && (
                    <span
                      className="pair-device-channel"
                      title={`${device.name} está assistindo: ${device.channel}`}
                    >
                      {`Assistindo: ${watching}`}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="danger pair-remove"
                  title={`Remover ${device.name}`}
                  {...{ [DPAD_ITEM_ATTR]: true }}
                  onClick={() => onRemove(device.code)}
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
                  Remover
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}