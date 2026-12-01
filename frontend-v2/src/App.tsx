import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Attempt,
  API_URL,
  STRATEGY_LABEL,
  clearLocalCache,
  getEffectiveApiUrl,
  getLocalCacheStatus,
} from './lib/catalogSource'
import { CacheStatus } from './lib/catalogCache'
import { loadInitialCatalog, revalidateCatalog } from './lib/catalogLoader'
import { clearApiUrl, resolveChannelsUrl, writeApiUrl } from './lib/apiUrl'
import { EmbedcanaisCatalog, EmbedcanaisChannel } from './lib/parseEmbedcanais'
import { Theme, readTheme, writeTheme } from './lib/theme'
import { readPreviewEnabled, writePreviewEnabled } from './lib/previewSettings'
import { UsageMap, readUsage, recordOpen } from './lib/usage'
import { RankedChannel, rankChannels } from './lib/ranking'
import { eventBus } from './lib/events'
import {
  PairChannelPayload,
  PairedDevice,
  PairIdentity,
  connectByCode,
  disconnectByCode,
  parseDevices,
  pairSupported,
  readDevices,
  readIdentity,
  transmitTo,
} from './lib/pairing'
import { useBridgeIntegration } from './lib/useBridge'
import {
  channelFromPair,
  channelKeyOf,
  pairChannelOf,
} from './lib/channelSession'
import { Header } from './components/Header'
import { TopRow } from './components/TopRow'
import { Row } from './components/Row'
import { ChannelCard } from './components/ChannelCard'
import { SettingsPanel } from './components/SettingsPanel'
import { TransmitMenu } from './components/TransmitMenu'
import { ApiFallbackScreen } from './components/ApiFallbackScreen'
import { StatusToast } from './components/StatusToast'
import { CatalogSkeleton } from './components/CatalogSkeleton'
import { Footer } from './components/Footer'
import { DpadProvider } from './components/DpadContext'
import { useDpad, useDpadGroup } from './components/useDpad'

/** Altura da barra superior fixa (a rolagem do D-pad respeita). */
const TOPBAR_HEIGHT = 96

interface CatalogState {
  catalog: EmbedcanaisCatalog
  strategy: keyof typeof STRATEGY_LABEL
  source: string
  fetchedAt: number
}
export default function App() {
  return (
    <DpadProvider stickyTop={TOPBAR_HEIGHT}>
      <AppContent />
    </DpadProvider>
  )
}

function AppContent() {
  const [state, setState] = useState<CatalogState | null>(null)
  const [loading, setLoading] = useState(true)
  /**
   * true quando a carga terminou (com sucesso ou sem). Sem isso, a
   * tela de fallback apareceria durante o "Carregando catalogo...".
   */
  const [loadFinished, setLoadFinished] = useState(false)
  const [livePending, setLivePending] = useState(false)
  const [attempts, setAttempts] = useState<Attempt[]>([])
  const [liveError, setLiveError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  /** Idade do cache local em ms (null se nao veio do cache). */
  const [cacheAgeMs, setCacheAgeMs] = useState<number | null>(null)
  /** Status do cache local (idade + freshness), para o painel de config. */
  const [cacheStatus, setCacheStatus] = useState<CacheStatus<EmbedcanaisCatalog> | null>(null)
  /** Tema da interface (dark = padrao). */
  const [theme, setTheme] = useState<Theme>('dark')
  /** Previa silenciosa dos canais ao receber foco. */
  const [previewEnabled, setPreviewEnabled] = useState(true)
  /** Historico de uso dos canais (alimenta o ranking do Top 10). */
  const [usage, setUsage] = useState<UsageMap>({})
  /**
   * URL efetiva da API (override do usuario ou a do build).
   * `null` enquanto ainda nao foi lida do storage.
   */
  const [apiUrl, setApiUrl] = useState<string | null>(null)

  /* --------------------------------------------------------------- *
   * Pareamento de dispositivos (comunicacao LAN).
   *
   * A identidade e a lista de pareados vem do APP NATIVO (bridge) e
   * sao empurradas de volta pelos eventos `pair:identity` e
   * `pair:devices`. Sem app (navegador puro), ficam vazios e a secao
   * das configuracoes explica o porque.
   * --------------------------------------------------------------- */

  /** Identidade deste dispositivo (codigo + nome). */
  const [pairIdentity, setPairIdentity] = useState<PairIdentity | null>(null)
  /** Dispositivos pareados (com presenca: online/offline). */
  const [pairDevices, setPairDevices] = useState<PairedDevice[]>([])
  /** Resultado da ultima acao de pareamento (erro ou sucesso). */
  const [pairFeedback, setPairFeedback] = useState<string | null>(null)
  /**
   * true quando o APP NATIVO com pareamento esta presente.
   *
   * E o portao de TODA a interface de pareamento: sem bridge, a secao
   * Some das configuracoes e o menu "Transmitir para" nao abre no
   * card. Antes a secao aparecia sempre, explicando que "so funciona
   * no app" - uma funcao que na pagina NAO existe nao e explicacao, e
   * ruido. (O bridge e injetado no document-start: a resposta nao
   * muda depois do carregamento, uma leitura basta.)
   */
  const [pairAvailable] = useState(() => pairSupported())
  /** Card que abriu o menu "Transmitir para" (null = fechado). */
  const [transmitTarget, setTransmitTarget] = useState<{
    channel: PairChannelPayload
    anchor: HTMLElement
  } | null>(null)
  /** Aviso do canal recebido de outro dispositivo. */
  const [receivedFrom, setReceivedFrom] = useState<string | null>(null)

  // Carrega preferencias e historico do storage unificado (assincrono).
  useEffect(() => {
    void readTheme().then(setTheme)
    void readPreviewEnabled().then(setPreviewEnabled)
    void readUsage().then(setUsage)
  }, [])

  /**
   * Le a URL efetiva da API (override do usuario ou a do build).
   *
   * O override vive no storage do aparelho: ele permite trocar a API
   * sem rebuild (ver `lib/apiUrl.ts`).
   */
  useEffect(() => {
    void getEffectiveApiUrl().then(setApiUrl)
  }, [])

  // Aplica o tema no <html> (as cores sao controladas por CSS vars).
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  const handleToggleTheme = useCallback(() => {
    setTheme(prev => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark'
      void writeTheme(next)
      return next
    })
  }, [])

  const handleTogglePreview = useCallback(() => {
    setPreviewEnabled(prev => {
      const next = !prev
      void writePreviewEnabled(next)
      return next
    })
  }, [])

  /**
   * Carrega o catalogo.
   *
   * @param forceRefresh true = limpa o cache e ignora o TTL (botao "Atualizar")
   */
  const run = useCallback(async (forceRefresh = false) => {
    setLoading(true)
    setLivePending(true)
    setLiveError(null)

    try {
      // A URL BASE (override do usuario ou a do build) e o que a tela
      // mostra. O endpoint de catalogo e derivado dela (+ /channels).
      const effectiveApiUrl = await getEffectiveApiUrl()
      setApiUrl(effectiveApiUrl)

      // 1) Cache local / snapshot do build: instantaneo, sem rede.
      const initial = await loadInitialCatalog({ forceRefresh })

      if (initial.result) {
        setState(initial.result)
        setCacheAgeMs(initial.cacheAgeMs)
      }

      // Status do cache para o painel de configuracoes.
      void getLocalCacheStatus().then(setCacheStatus)

      // 2) Cache fresco: nada a fazer, nenhuma requisicao de rede.
      if (!initial.needsRevalidation) return

      // 3) Revalidacao em background (stale-while-revalidate).
      const res = await revalidateCatalog({ apiUrl: resolveChannelsUrl(effectiveApiUrl) })

      setAttempts(res.attempts)

      if (res.result) {
        // Dados frescos: substituem o cache/snapshot.
        setState(res.result)
        setCacheAgeMs(null)
      } else if (initial.result) {
        // Rede falhou: mantem o que ja esta em tela (cache/snapshot) e avisa.
        setLiveError('Nao foi possivel atualizar os canais online.')
      } else {
        // Nada em tela: a tela de fallback assume (ela tem a troca de URL).
        setLiveError('Nao foi possivel consultar os canais online.')
      }
    } finally {
      // `loading` SEMPRE volta a false: e o que libera a tela de fallback
      // quando nao ha nada para renderizar.
      setLoading(false)
      setLivePending(false)
      setLoadFinished(true)
    }
  }, [])

  useEffect(() => {
    void run()
  }, [run])

  const catalog = state?.catalog ?? null

  /** Canais filtrados pela busca (case/accent-insensitive). */
  const searched = useMemo(() => {
    if (!catalog) return []
    const q = query.trim().toLocaleLowerCase('pt-BR')
    if (!q) return catalog.channels
    return catalog.channels.filter(ch =>
      `${ch.name} ${ch.category} ${ch.slug}`.toLocaleLowerCase('pt-BR').includes(q),
    )
  }, [catalog, query])

  /** Canais da categoria selecionada ("" = todas). */
  const byCategory = useMemo(() => {
    if (!catalog) return []
    if (!category) return searched
    return searched.filter(ch => ch.category === category)
  }, [catalog, searched, category])

  /**
   * Top 10 ranqueado: sinais do catalogo (categoria, posicao no site,
   * marca) + sinais do usuario (frequencia, recencia). Ver lib/ranking.ts.
   */
  const featured = useMemo<RankedChannel[]>(() => {
    if (!catalog) return []
    return rankChannels(catalog.channels, usage, Date.now(), 10)
  }, [catalog, usage])

  /** Registra a abertura de um canal (alimenta o ranking futuro). */
  const handleChannelOpen = useCallback((channel: { slug: string }) => {
    void recordOpen(channel.slug).then(() => readUsage()).then(setUsage)
  }, [])

  /*
   * Integracao com o app Kotlin (Events API).
   *
   * O `openChannel` e o que substitui o `href` do card: ele emite
   * `channel:clicked` (com `id`/`name`/`type` no nivel raiz do
   * payload) e mantem o Kotlin sincronizado com o canal ativo.
   */
  const { active, openChannel, closeChannel, notifyNavigatedHome } =
    useBridgeIntegration({
      channels: catalog?.channels.length ?? 0,
      categories: catalog?.categories.length ?? 0,
      onOpen: handleChannelOpen,
    })

  /* --------------------------------------------------------------- *
   * Pareamento: le o estado do app nativo e assina os eventos dele.
   *
   * O nativo e a fonte da verdade (o codigo e os pares precisam
   * sobreviver ao app fechado - o servico em segundo plano e quem
   * mantem a lista). Aqui so sincroniza a tela.
   * --------------------------------------------------------------- */

  useEffect(() => {
    void readIdentity().then(setPairIdentity)
    void readDevices().then(setPairDevices)
  }, [])

  useEffect(() => {
    // Lista de pareados mudou (pareou, removeu, presenca): o parser
    // é o mesmo do bridge - a defesa funciona nos dois caminhos.
    const offDevices = eventBus.on('pair:devices', ({ devices }) => {
      setPairDevices(parseDevices(JSON.stringify(devices ?? [])))
    })
    const offIdentity = eventBus.on('pair:identity', identity => {
      setPairIdentity(identity)
    })
    const offError = eventBus.on('pair:error', ({ message }) => {
      setPairFeedback(message)
    })
    return () => {
      offDevices()
      offIdentity()
      offError()
    }
  }, [])

  /**
   * Chegou um "transmitir para" de outro dispositivo.
   *
   * O app nativo ja trouxe o app para frente (e o tocou se estava
   * fechado). Aqui o canal ABRE.
   *
   * ## A URL e que abre - o id nao
   *
   * Os aparelhos nao compartilham catalogo: um pode estar apontado
   * para `/channels`, outro para `/v2/channels` (ou `/v3/channels`) -
   * os ids vem de sites diferentes e nao significam nada entre si. O
   * endereco do player, sim: abre em qualquer um.
   *
   * Por isso a procura no catalogo local e pela URL primeiro. Quando
   * acha, usa a entrada local (mesmo caminho do clique no card).
   * Quando NAO acha (canal de outro catalogo), abre o endereco
   * recebido com os MESMOS eventos de um canal local - sem o
   * `scripts:loaded`/`channel:clicked` o Kotlin nao indexa script e o
   * usuario ficaria preso no canal.
   */
  useEffect(
    () =>
      eventBus.on('pair:play', ({ from, channel }) => {
        // 1) URL recebida: o que abre em qualquer aparelho.
        const known =
          (channel.url
            ? catalog?.channels.find(ch => ch.href === channel.url)
            : undefined) ??
          // Ajuda: mesmo canal no catalogo local, por id.
          catalog?.channels.find(ch => String(ch.id) === String(channel.id)) ??
          catalog?.channels.find(ch => channelKeyOf(ch) === channel.id) ??
          null

        if (known) {
          openChannel(known)
          window.open(known.href, '_blank')
          setReceivedFrom(`${from.name} enviou: ${channel.name || known.name}`)
          return
        }

        // 2) Canal de outro catalogo: o endereco basta para tocar.
        const foreign = channelFromPair(channel)
        if (foreign) {
          openChannel(foreign)
          window.open(foreign.href, '_blank')
          setReceivedFrom(`${from.name} enviou: ${channel.name || foreign.name}`)
          return
        }

        // Sem endereco (payload antigo): nao ha o que abrir - e a
        // mensagem nao pode dizer que o canal chegou.
        setReceivedFrom(`${from.name} enviou um canal sem endereço.`)
      }),
    [catalog, openChannel],
  )

  /** Pareia pelo codigo digitado nas configuracoes. */
  const handlePair = useCallback(
    async (code: string) => {
      const result = await connectByCode(code, pairIdentity, pairDevices)
      if (result.ok) {
        setPairDevices(result.value)
        setPairFeedback('Dispositivo pareado.')
      } else {
        setPairFeedback(result.error)
      }
    },
    [pairIdentity, pairDevices],
  )

  /** Remove um pareado da lista. */
  const handlePairRemove = useCallback(async (code: string) => {
    const result = await disconnectByCode(code)
    if (result.ok) {
      setPairDevices(result.value)
      setPairFeedback('Dispositivo removido.')
    } else {
      setPairFeedback(result.error)
    }
  }, [])

  /**
   * Abre o menu "Transmitir para" de um card.
   *
   * O canal viaja com a URL (`pairChannelOf`): o destino pode estar
   * num catalogo diferente, e id de catalogo nao abre canal em lugar
   * nenhum.
   */
  const handleOpenTransmit = useCallback(
    (channel: EmbedcanaisChannel, anchor: HTMLElement) => {
      setTransmitTarget({ channel: pairChannelOf(channel), anchor })
    },
    [],
  )
  /**
   * Portao do menu de contexto: so existe com o app nativo.
   *
   * `undefined` desliga o toque longo e o clique direito do card (nao
   * ha destino possivel para oferecer) - uma funcao que a pagina nao
   * tem nao deve aparecer.
   */
  const openTransmit = pairAvailable ? handleOpenTransmit : undefined

  /** Envia o canal do menu para o destino escolhido. */
  const handleTransmit = useCallback(
    async (device: PairedDevice) => {
      if (!transmitTarget) return
      const result = await transmitTo(device, transmitTarget.channel)
      const name = transmitTarget.channel.name || 'canal'
      setPairFeedback(
        result.ok ? `"${name}" enviado para ${device.name}.` : result.error,
      )
    },
    [transmitTarget],
  )

  /*
   * "Back" (Esc / Backspace / BrowserBack / GoBack) fecha o canal aberto.
   *
   * O tratador fica na pilha do D-pad. A pilha e LIFO: o ultimo
   * registrado e o primeiro a responder - e os modais (configuracoes,
   * busca) sao registrados DEPOIS do canal, entao eles fecham antes.
   *
   * O "Back" da pagina do canal (a pagina externa, injetada pelo
   * Kotlin) e tratado pelo script do player simples - ver
   * `lib/embedcanais-simple-player.js`.
   */
  const { pushBack } = useDpad()
  useEffect(() => {
    if (!active) return
    return pushBack(closeChannel)
  }, [active, closeChannel, pushBack])

  /**
   * Linhas horizontais: agrupadas por categoria.
   *
   * TODAS as categorias do catalogo viram fileira - inclusive a do
   * destaque do "Top 10": o destaque nao substitui a fileira, ele apenas
   * antecipa o primeiro canal daquela categoria.
   */
  const rows = useMemo(() => {
    if (!catalog) return []
    return catalog.categories
      .map(cat => ({
        category: cat,
        label: catalog.categoryLabels[cat] || cat,
        channels: searched.filter(ch => ch.category === cat),
      }))
      .filter(row => row.channels.length > 0)
  }, [catalog, searched])

  const handleSelectCategory = (next: string) => {
    setCategory(next)
    // Voltar para a Home limpa a busca: a busca e um filtro global e
    // esconderia a home inteira enquanto estiver preenchida.
    if (next === '') setQuery('')
    window.scrollTo({ top: 0, behavior: 'smooth' })

    // Avisa o app Kotlin qual categoria foi escolhida.
    eventBus.emit('category:changed', {
      categoryId: next || null,
      categoryName: next
        ? catalog?.categoryLabels[next] || next
        : 'Início',
    })

    // Voltar para a home reseta o estado de injecao do Kotlin.
    if (next === '') notifyNavigatedHome()
  }

  /**
   * Avisa o app Kotlin que a busca mudou.
   *
   * O `query` e controlled pelo Header (a busca vive em tela cheia),
   * entao o evento sai daqui, no unico lugar que conhece o valor.
   */
  const handleQueryChange = useCallback((next: string) => {
    setQuery(next)
    eventBus.emit('search:changed', { query: next })
  }, [])

  const handleClearCache = () => {
    // Limpa o cache e recarrega a pagina: a proxima carga parte do zero.
    void clearLocalCache().then(() => window.location.reload())
  }

  /**
   * Grava a URL da API escolhida pelo usuario e recarrega o app.
   *
   * O `mode` diz como interpretar a URL digitada:
   *   - `base`  : a URL e a base; o `/channels` e acrescentado;
   *   - `exact` : a URL ja e o endpoint; e usada como esta.
   *
   * O override fica no storage do aparelho - ele NAO altera o bundle
   * publicado. Serve para o aparelho do usuario continuar funcionando
   * enquanto a API oficial volta: sem rebuild, sem deploy, sem push.
   */
  const handleSaveApiUrl = useCallback((url: string) => {
    void writeApiUrl(url).then(saved => {
      if (!saved) return
      // Recarrega: a carga inicial ja le o override e usa a nova URL.
      window.location.reload()
    })
  }, [])

  /**
   * Apaga o override: a app volta a usar a URL embutida no build.
   */
  const handleResetApiUrl = useCallback(() => {
    void clearApiUrl().then(() => {
      setApiUrl(API_URL)
      window.location.reload()
    })
  }, [])

  /**
   * Tenta consultar a API de novo (sem trocar a URL).
   *
   * A tela de fallback e mostrada quando nao ha NADA para renderizar,
   * entao a tentativa precisa forcar a rede (o cache esta vazio).
   */
  const handleRetryApi = useCallback(() => {
    void run(true)
  }, [run])

  /**
   * O grid (categoria ou resultado de busca) e um grupo do D-pad com as
   * QUATRO direcoes: as setas andam entre os cards (em linha e em
   * coluna), como em um app de TV.
   */
  const gridRef = useRef<HTMLUListElement | null>(null)
  const setGridRef = useDpadGroup('grid', {
    priority: 80,
    axes: 'both',
  })

  const attachGrid = useCallback(
    (node: HTMLUListElement | null) => {
      gridRef.current = node
      setGridRef(node)
    },
    [setGridRef],
  )

  /*
   * Tela de fallback: NAO ha nada para renderizar (nem cache, nem
   * snapshot, nem rede) E o usuario pode trocar a URL da API.
   *
   * A tela e renderizada NO LUGAR do conteudo - e nao como modal,
   * porque nao ha conteudo atras dela para desfocar.
   */
  const showFallback = loadFinished && !state

  if (showFallback) {
    return (
      <div className="app" data-strategy="">
        <ApiFallbackScreen
          buildApiUrl={API_URL}
          currentApiUrl={apiUrl ?? API_URL}
          attempts={attempts}
          busy={loading || livePending}
          onSave={handleSaveApiUrl}
          onRetry={handleRetryApi}
          onReset={handleResetApiUrl}
        />
      </div>
    )
  }

  return (
    <div className="app" data-strategy={state?.strategy ?? ''}>
      <Header
        categories={catalog?.categories ?? []}
        categoryLabels={catalog?.categoryLabels ?? {}}
        activeCategory={category}
        onSelectCategory={handleSelectCategory}
        query={query}
        onQueryChange={handleQueryChange}
        settingsTitle="Configuracoes"
        settings={
          <SettingsPanel
            cacheAgeMs={cacheAgeMs ?? cacheStatus?.ageMs ?? null}
            cacheFresh={cacheStatus?.fresh ?? false}
            strategyLabel={state ? STRATEGY_LABEL[state.strategy] : '-'}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            previewEnabled={previewEnabled}
            onTogglePreview={handleTogglePreview}
            onRefresh={() => void run(true)}
            onClearCache={handleClearCache}
            buildApiUrl={API_URL}
            currentApiUrl={apiUrl ?? API_URL}
            onSaveApiUrl={handleSaveApiUrl}
            onResetApiUrl={handleResetApiUrl}
            pairIdentity={pairIdentity}
            pairDevices={pairDevices}
            onPair={handlePair}
            onPairRemove={handlePairRemove}
            pairFeedback={pairFeedback}
            pairSupported={pairAvailable}
          />
        }
      />

      <main className="content" aria-busy={loading && !state}>
        {loading && !state && <CatalogSkeleton />}

        {livePending && state && <StatusToast kind="loading" message="Atualizando canais..." />}

        {liveError && (
          <StatusToast
            /* A chave reinicia o timer quando a mensagem muda. */
            key={liveError}
            kind="error"
            message={liveError}
            durationMs={6000}
            onDismiss={() => setLiveError(null)}
          />
        )}

        {receivedFrom && (
          <StatusToast
            key={receivedFrom}
            kind="info"
            message={receivedFrom}
            durationMs={4000}
            onDismiss={() => setReceivedFrom(null)}
          />
        )}

        {/* Menu de contexto do card: transmitir para outro dispositivo. */}
        {transmitTarget && (
          <TransmitMenu
            channel={transmitTarget.channel}
            anchor={transmitTarget.anchor}
            devices={pairDevices}
            onTransmit={handleTransmit}
            onClose={() => setTransmitTarget(null)}
          />
        )}

        {!loading && !state && <p className="status error">Nao foi possivel carregar os canais.</p>}

        {/* ---------- HOME ---------- */}
        {catalog && !category && !query && (
          <>
            <TopRow
              title="Top 10"
              subtitle={
                Object.keys(usage).length > 0 ? 'seus canais mais vistos' : 'canais em destaque'
              }
              channels={featured}
              onOpen={openChannel}
              onTransmit={openTransmit}
              previewEnabled={previewEnabled}
            />

            {rows.map(row => (
              <Row
                key={row.category}
                title={row.label}
                subtitle={`${row.channels.length} canais`}
                channels={row.channels}
                onOpen={openChannel}
                onTransmit={openTransmit}
                previewEnabled={previewEnabled}
              />
            ))}
          </>
        )}

        {/* ---------- CATEGORIA ---------- */}
        {catalog && category && !query && (
          <>
            <section className="section-head">
              <h2 className="section-title">
                {catalog.categoryLabels[category] || category}
              </h2>
              <p className="section-sub">
                {byCategory.length} canais nesta categoria
              </p>
            </section>

            <ul className="grid" ref={attachGrid}>
              {byCategory.map(ch => (
                <li key={ch.id || ch.slug}>
                  <ChannelCard
                    channel={ch}
                    onSelect={openChannel}
                    onTransmit={openTransmit}
                    previewEnabled={previewEnabled}
                  />
                </li>
              ))}
            </ul>
          </>
        )}

        {/* ---------- BUSCA ---------- */}
        {catalog && query && (
          <>
            <section className="section-head">
              <h2 className="section-title">
                Resultados para &quot;{query}&quot;
              </h2>
              <p className="section-sub">{byCategory.length} canais encontrados</p>
            </section>

            {byCategory.length > 0 ? (
              <ul className="grid" ref={attachGrid}>
                {byCategory.map(ch => (
                  <li key={ch.id || ch.slug}>
                    <ChannelCard
                    channel={ch}
                    onSelect={openChannel}
                    onTransmit={openTransmit}
                    previewEnabled={previewEnabled}
                  />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="status">Nenhum canal encontrado.</p>
            )}
          </>
        )}
      </main>

      <Footer total={catalog?.channels.length ?? null} />
    </div>
  )
}
