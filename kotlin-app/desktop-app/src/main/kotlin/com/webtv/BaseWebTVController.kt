package com.webtv

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import com.webtv.pair.DesktopPairBridge
import com.webtv.pair.PairJson
import com.webtv.pair.PairRuntime

/**
 * Lógica compartilhada do WebTV, portada de MainActivity.kt (Android).
 * Toda a comunicação com a página acontece via Events API (window.WebTV.events)
 * e via bridge injetado (WebTVBridge). A plataforma (JavaFX) fornece apenas o
 * WebView e o agendamento na thread de UI — aqui vive o comportamento.
 */
abstract class BaseWebTVController(
    protected val webView: WebViewWrapper
) {
    // ---------------------------------------------------------------------
    // Constantes (mesmas do app Android)
    // ---------------------------------------------------------------------

    /**
     * URL inicial do app.
     *
     * No desktop, a grade e servida pelo **servidor local** (`DesktopAppServer`),
     * que entrega o HTML da v2 com os shims inline - e o unico jeito de ter
     * document-start de verdade no JavaFX (o `executeScript` sempre roda
     * depois dos scripts da pagina).
     *
     * O `JavaFxWebViewWrapper.loadUrl` tambem redireciona qualquer URL do
     * GitHub Pages para o servidor local, entao voltar para a grade
     * (`navigated:home`) continua funcionando.
     */
    val startUrl: String get() = DesktopAppServer.baseUrl()

    val publicStartUrl: String = "https://hellfiveosborn.github.io/WebTV"
    val assetDomain: String = "appassets.androidplatform.net"
    val rdcanaisScriptMarker: String = "__webtv_rdcanais_v2"
    val rdcanaisParentHosts: Set<String> = setOf("rdcanais.cc", "embedzaum.st")
    val rdcanaisPlayerDomains: Set<String> = setOf("temperosdatia.site", "mastruzcomleite.site")
    val rdcanaisPlayerOrigins: Set<String> = setOf(
        "https://temperosdatia.site",
        "https://mastruzcomleite.site"
    )
    val adBlockHosts: Set<String> = setOf(
        "ay267.com", "www.ay267.com",
        "pyppo.com", "www.pyppo.com",
        "gfdkgdfkg.space", "www.gfdkgdfkg.space",
        "deo.shopeemobile.com",
        "shopee.com.br", "www.shopee.com.br",
        "llvpn.com", "dtscout.com", "histats.com",
        "afu.php"
    )

    // ---------------------------------------------------------------------
    // Estado (espelha os campos de MainActivity)
    // ---------------------------------------------------------------------
    @Volatile var activeChannelId: String? = null
    @Volatile var activeChannelName: String? = null
    @Volatile var currentPageUrl: String? = null
    @Volatile var pendingScriptInjection: Pair<String, String>? = null
    @Volatile var preloadedScriptsPayload: String? = null
    @Volatile var closedChannelPayload: String? = null
    @Volatile var widgetChannelData: String? = null
    @Volatile var listenerGuardInstalled = false
    @Volatile var closeNavigationScheduled = false
    private var engineCapsLogged = false

    // ---------------------------------------------------------------------
    // Pareamento (mesmo contrato do app Android)
    // ---------------------------------------------------------------------

    /** true quando a pagina ja instalou os listeners do barramento. */
    @Volatile private var pairPageReady: Boolean = false

    /**
     * Eventos do servidor de pareamento -> pagina.
     *
     * O servidor e UNICO (`DesktopPairBridge`): a pagina so precisa
     * saber quando a lista/presenca mudam e quando chega um "play".
     */
    private val pairEvents: com.webtv.pair.PairRuntime.Events =
        com.webtv.pair.PairRuntime.Events(
            onDevices = { runOnUiThread { emitPairDevices() } },
            onIdentity = { runOnUiThread { emitPairIdentity() } },
            onPlay = { from, channel ->
                runOnUiThread {
                    if (onFrontendPage()) {
                        // A grade da v2 esta no WebView: entrega nela. Se
                        // a pagina ainda esta carregando, o `emitPairPlay`
                        // guarda o pedido e o `onListenersReady` entrega.
                        emitPairPlay(from, channel)
                        return@runOnUiThread
                    }

                    /*
                     * FORA da grade: a WebView esta em outra pagina (a do
                     * canal).
                     *
                     * ATENCAO para a armadilha que fazia o segundo
                     * "transmitir para" falhar: o guard de eventos
                     * (`injectEventListenerGuard`) instala os listeners
                     * TAMBEM na pagina externa do canal - `pairPageReady`
                     * fica `true` ali. O evento emitido nessa pagina nao
                     * tem quem escute (quem assina `pair:play` e a grade
                     * da v2), e o pedido se perdia em silencio.
                     *
                     * Guarda o pedido e traz a grade de volta: quando os
                     * listeners sobem na pagina CERTA, o play pendente e
                     * entregue e o canal NOVO abre.
                     */
                    PairRuntime.pendingPlay = Pair(from, channel)

                    // `currentPageUrl` null = a grade ainda esta
                    // carregando: nao ha para onde voltar, so esperar.
                    if (currentPageUrl != null) {
                        navigateHomeForPairPlay()
                    }
                }
            },
            onError = { message -> runOnUiThread { emitPairError(message) } },
        )

    /** Liga os eventos do servidor a este controller (a janela aberta). */
    fun startPairing() {
        PairRuntime.events = pairEvents
        DesktopPairBridge.start()
    }

    fun stopPairing() {
        if (PairRuntime.events === pairEvents) {
            PairRuntime.events = null
        }
        DesktopPairBridge.stop()
    }

    /** Reinicia o estado quando a pagina troca (barramento novo). */
    fun onPairPageStarted() {
        pairPageReady = false
    }

    /**
     * true quando a WebView esta na pagina da v2 (a grade).
     *
     * ## Por que a URL e nao `pairPageReady`
     *
     * `pairPageReady` so diz que ALGUEM instalou os listeners do
     * barramento - e o guard de eventos faz isso na pagina do canal
     * tambem (e assim o app injeta scripts e escuta o `player:closed`
     * lah). Na pagina do canal nao existe ninguem para ouvir
     * `pair:play`: quem assina esse evento e a grade da v2.
     *
     * A URL e a unica verdade. A mesma regra ja manda no "Back"
     * (`onGrid`) e no `navigated:home`.
     */
    fun onFrontendPage(): Boolean {
        val url = currentPageUrl ?: return false
        return url.startsWith(startUrl)
    }

    fun emitPairDevices() {
        if (!pairPageReady) return
        evalPairEvent("pair:devices", JSONObject().put("devices", DesktopPairBridge.server.devicesPayload()))
    }

    fun emitPairIdentity() {
        if (!pairPageReady) return
        val store = DesktopPairBridge.store
        evalPairEvent("pair:identity", PairJson.identity(store.ownCode, store.ownName))
    }

    fun emitPairPlay(from: JSONObject, channel: JSONObject) {
        if (!pairPageReady) {
            PairRuntime.pendingPlay = Pair(from, channel)
            return
        }
        evalPairEvent("pair:play", JSONObject().put("from", from).put("channel", channel))
    }

    /**
     * Volta para a grade por causa de um "transmitir para" recebido.
     *
     * O destino estava num canal: a v2 nao esta no WebView, e o
     * `pair:play` so existe nela. A carga da grade faz os listeners
     * subirem de novo - e o play pendente (guardado pelo `onPlay`) e
     * entregue nesse momento, abrindo o canal novo.
     *
     * Nao passa pelo `playCloseAndNavigate` (que emite eventos de
     * fechamento e segura um flag): aqui nao ha pagina da v2 para
     * ouvir o fechamento, e o caminho precisa ser o mais curto.
     */
    private fun navigateHomeForPairPlay() {
        WebTVLog.d("Pair", "Play recebido com canal aberto: voltando para a grade")
        clearActiveChannel()
        loadUrl(startUrl)
    }

    /**
     * Consome um play que chegou com a pagina fechada/carregando.
     *
     * ## So na pagina certa
     *
     * O `onListenersReady` tambem dispara na pagina do canal (o guard
     * de eventos roda lah). Entregar `pair:play` ali seria perder o
     * pedido: quem escuta esse evento e a grade. Por isso a entrega
     * espera a URL da v2 (ver `onFrontendPage`) - enquanto o pedido
     * fica guardado em `PairRuntime.pendingPlay`.
     *
     * Sem esta chamada no `onListenersReady` o pedido ficaria parado
     * para sempre no desktop (a janela nao tem o `onResume` que a
     * Activity do Android usa para tentar de novo).
     */
    private fun consumePendingPairPlay() {
        if (!onFrontendPage()) return
        val pending = PairRuntime.pendingPlay ?: return
        PairRuntime.pendingPlay = null
        if (!pairPageReady) {
            // A pagina ainda nao esta pronta: devolve a fila.
            PairRuntime.pendingPlay = pending
            return
        }
        emitPairPlay(pending.first, pending.second)
    }

    fun emitPairError(message: String) {
        if (!pairPageReady) return
        evalPairEvent("pair:error", JSONObject().put("message", message))
    }

    /** Emite no barramento da pagina (Kotlin -> JS), como no Android. */
    private fun evalPairEvent(type: String, payload: JSONObject) {
        val script = (
            "(function(){try{" +
                "window.WebTV&&window.WebTV.events&&" +
                "window.WebTV.events.emit('$type', $payload)" +
                "}catch(e){}})();"
            )
        evaluateJavascript(script)
    }

    /** Cache LRU de scripts por canal/url/domínio (capacidade 50). */
    private fun <K, V> createLruMap(capacity: Int): MutableMap<K, V> =
        object : LinkedHashMap<K, V>(capacity, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?): Boolean = size > capacity
        }

    val channelScripts = createLruMap<String, MutableList<Triple<String, String, String>>>(50)
    val urlScripts = createLruMap<String, MutableList<Triple<String, String, String>>>(50)
    val domainScripts = createLruMap<String, MutableList<Triple<String, String, String>>>(50)
    val documentStartHandlers = mutableMapOf<String, DocumentStartHandler>()

    /** Ponte平台-específica: executa uma ação na thread de UI (JavaFX). */
    abstract fun runOnUiThread(action: () -> Unit)

    abstract fun postDelayed(action: () -> Unit, delayMillis: Long)

    abstract fun showExitDialog()

    abstract fun injectPreloadedScriptsInternal(payload: String, callback: ((Int) -> Unit)?)

    abstract fun loadAsset(path: String): String

    abstract fun registerRdcanaisDocumentStartScript(scriptId: String, name: String, code: String)

    abstract fun loadUrl(url: String)

    open fun evaluateJavascript(script: String, callback: ((String?) -> Unit)? = null) {
        webView.evaluateJavascript(script, callback)
    }

    // ---------------------------------------------------------------------
    // Ciclo de vida / navegação
    // ---------------------------------------------------------------------
    fun initialize() {
        // O servidor de pareamento sobe com a janela e morre com ela
        // (decisao do projeto para o desktop: sem bandeja).
        startPairing()
        loadUrl(startUrl)
    }

    fun destroy() {
        removeDocumentStartScripts()
        webView.destroy()
        stopPairing()
        stopLocalServers()
        activeChannelId = null
        activeChannelName = null
        preloadedScriptsPayload = null
        listenerGuardInstalled = false
        channelScripts.clear()
        urlScripts.clear()
        domainScripts.clear()
    }

    /**
     * Para os tres servidores HTTP locais.
     *
     * Sem isso o app "morre" na tela mas **o processo continua vivo**: o
     * `HttpServer` do JDK sobe um `ServerImpl$Dispatcher` nao-daemon, e a
     * JVM so encerra quando todas as threads nao-daemon acabam. O launcher
     * fica entao preso no `WaitForExit` segurando o mutex de instancia
     * unica - e a proxima abertura exibe "O WebTV ja esta aberto" mesmo
     * com nenhuma janela na tela.
     */
    private fun stopLocalServers() {
        try {
            DesktopAppServer.stop()
            LocalImageServer.stop()
            PlayerProxyServer.stop()
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Falha ao parar os servidores locais: ${e.message}")
        }
    }

    /**
     * Prepara o controller para um **recarregamento manual** da pagina.
     *
     * ## Por que precisa disso
     *
     * O `onPageFinished` so reinjeta o bridge e os scripts quando a URL
     * **muda** (`url != currentPageUrl`). Num reload a URL e a mesma,
     * mas o documento e **novo** - o `window.WebTV.events` e os listeners
     * do Events API renascem do zero. Sem zerar o estado aqui, o reload
     * deixaria o app sem eventos (a grade apareceria, mas nenhum clique
     * chegaria ao Kotlin).
     */
    fun prepareForReload() {
        WebTVLog.d("Main", "Reload manual: reinjetando bridge e scripts")
        currentPageUrl = null
        listenerGuardInstalled = false
        webView.injectedScriptIds.clear()
    }

    fun onPageStarted(url: String) {
        // Pagina nova = barramento novo: os eventos de pareamento
        // voltam a esperar os listeners.
        onPairPageStarted()
        val host = hostOfUrl(url) ?: return
        if (host in rdcanaisParentHosts) {
            WebTVLog.d("Main", "rdcanais parent page started: $url")
            ensureRdcanaisDocumentStartScripts()
        }
    }

    fun onPageFinished(url: String) {
        if (!engineCapsLogged) {
            engineCapsLogged = true
            logEngineCapabilities()
        }
        if (url != currentPageUrl) {
            val previousUrl = currentPageUrl
            currentPageUrl = url
            listenerGuardInstalled = false
            WebTVLog.d("Main", "Page changed: $previousUrl -> $url")

            injectAppBridgeScript()
            injectEventListenerGuard()

            if (activeChannelId != null) {
                WebTVLog.d("Main", "Channel active ($activeChannelId), injecting into new page")
                clearInjectedScriptsCache()
                resetScriptFlags()
                injectControlScript()
                injectChannelScripts(url)
                preloadedScriptsPayload?.let { injectPreloadedScripts() }
            }
        }

        val host = hostOfUrl(url) ?: ""
        if (host in rdcanaisParentHosts) {
            WebTVLog.d("Main", "rdcanais parent page finished: $url, re-registrando document-start")
            ensureRdcanaisDocumentStartScripts()
        }
        injectEventListenerGuard()
    }

    /**
     * Diagnóstico único das capacidades do motor WebView desktop.
     * O JavaFX WebKit (Windows) não expõe Media Source Extensions, o que
     * impede o hls.js de reproduzir streams .m3u8. Aqui registramos o que o
     * motor realmente suporta para orientar testes e decisões de engine.
     */
    private fun logEngineCapabilities() {
        val script = """
            (function() {
                var v = document.createElement('video');
                var caps = {
                    userAgent: navigator.userAgent,
                    mediaSource: (typeof MediaSource !== 'undefined'),
                    sourceBuffer: (typeof SourceBuffer !== 'undefined'),
                    hlsNative: v.canPlayType('application/vnd.apple.mpegurl'),
                    mp4: v.canPlayType('video/mp4; codecs="avc1.42E01E"'),
                    webm: v.canPlayType('video/webm; codecs="vp9"')
                };
                console.log('[WebTV Capabilities] ' + JSON.stringify(caps));
                return JSON.stringify(caps);
            })();
        """.trimIndent()
        evaluateJavascript(script) { result ->
            WebTVLog.i("Main", "Engine capabilities: $result")
        }
    }

    /** Retorna true se a navegação deve ser bloqueada (domínio de anúncio). */
    fun onUrlOverrideLoading(url: String): Boolean {
        val host = hostOfUrl(url) ?: return false
        WebTVLog.d("Main", "shouldOverrideUrlLoading: $url (host=$host)")
        if (adBlockHosts.any { host == it || host.contains(it) }) {
            WebTVLog.d("Main", "BLOCKED navigation to ad domain: $url")
            return true
        }
        if (url.startsWith("intent://") && host.contains("pyppo")) {
            WebTVLog.d("Main", "BLOCKED intent to pyppo: $url")
            return true
        }
        return false
    }

    fun onBackPressed(): Boolean {
        if (activeChannelId != null) {
            val closingChannelId = activeChannelId ?: "unknown"
            val closingChannelName = activeChannelName ?: "Unknown"
            val isOnGrid = currentPageUrl?.startsWith(startUrl) == true
            WebTVLog.d("WebTV", "BACK: active channel=$closingChannelId, onGrid=$isOnGrid, url=$currentPageUrl")

            val script = """
                (function() {
                    if (window.WebTVBridge && window.window.WebTVBridge.onPlayerClosed) {
                        var payload = JSON.stringify({
                            channelId: '${esc(closingChannelId)}',
                            channelName: '${esc(closingChannelName)}',
                            timestamp: Date.now()
                        });
                        window.window.WebTVBridge.onPlayerClosed(payload);
                    } else if (window.WebTV && window.WebTV.channel && window.WebTV.channel.close) {
                        window.WebTV.channel.close();
                    }
                })();
            """.trimIndent()
            evaluateJavascript(script)
            clearActiveChannel()
            webView.injectedScriptIds.clear()

            if (!isOnGrid) {
                playCloseAndNavigateWith(closingChannelId, closingChannelName)
            }
            return true
        }

        val onGrid = currentPageUrl?.startsWith(startUrl) == true &&
            !currentPageUrl!!.contains("/channel/")
        if (!onGrid) {
            WebTVLog.d("WebTV", "BACK: not on grid (url=$currentPageUrl), returning to $startUrl")
            playCloseAndNavigate()
        } else {
            showExitDialog()
        }
        return true
    }

    // ---------------------------------------------------------------------
    // Bridge handlers (JS -> Kotlin), todos em runOnUiThread
    // ---------------------------------------------------------------------
    fun onAppLoaded(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            WebTVLog.d("Bridge", "App loaded: ${json.optInt("channels", 0)} channels, ${json.optInt("categories", 0)} categories")
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing app:loaded payload", e)
        }
    }

    fun onListenersReady() = runOnUiThread {
        WebTVLog.d("Bridge", "Event listeners injected and ready")
        // Pagina pronta: o pareamento entrega a identidade, a lista e
        // o play que estava esperando(os) os listeners.
        pairPageReady = true
        emitPairIdentity()
        emitPairDevices()
        consumePendingPairPlay()
    }

    fun onChannelClicked(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            val id = json.getString("id")
            val name = json.getString("name")
            val type = json.getString("type")
            WebTVLog.d("Bridge", "Channel clicked: $name (ID: $id, type: $type)")
            setCurrentChannel(id, name)
            if (type == "redirect" || type == "mixed") {
                WebTVLog.d("Bridge", "Redirect/mixed channel detected, will inject scripts when URL loads")
                setPendingScriptInjection(id, name)
            }
            if (json.has("channels")) storeWidgetData(payload)
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing channel:clicked payload", e)
        }
    }

    fun onPlayerOpened(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            val channelId = json.getString("channelId")
            val channelName = json.getString("channelName")
            val url = json.getString("url")
            WebTVLog.d("Bridge", "Player opened: $channelName - $url")
            injectScriptsForChannel(channelId, url)
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing player:opened payload", e)
        }
    }

    fun onPlayerError(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            WebTVLog.e("Bridge", "Player error: ${json.optString("message", "Unknown")}")
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing player:error payload", e)
        }
        clearInjectedScriptsCache()
    }

    fun onScriptsPreloaded(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            val url = json.getString("url")
            WebTVLog.d("Bridge", "Scripts preloaded for URL: $url, count: ${json.getJSONArray("scripts").length()}")
            cachePreloadedScriptsForUrl(url, payload)
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing scripts:preloaded payload", e)
        }
    }

    fun onScriptsLoaded(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            val scripts = json.getJSONArray("scripts")
            WebTVLog.d("Bridge", "Scripts loaded: ${scripts.length()} scripts received")
            for (i in 0 until scripts.length()) {
                val s = scripts.getJSONObject(i)
                val scriptId = s.getString("id")
                val name = s.optString("name", "unnamed")
                val code = s.getString("code")
                s.optJSONArray("channelIds")?.let { arr ->
                    for (j in 0 until arr.length()) storeChannelScript(arr.getString(j), scriptId, name, code)
                }
                s.optJSONArray("urls")?.let { arr ->
                    for (j in 0 until arr.length()) storeUrlScript(arr.getString(j), scriptId, name, code)
                }
                s.optJSONArray("domains")?.let { arr ->
                    for (j in 0 until arr.length()) storeDomainScript(arr.getString(j), scriptId, name, code)
                }
            }
            WebTVLog.d("Bridge", "Scripts loaded: indexed ${scripts.length()} scripts by channel/url/domain")
            // O script do rdcanais precisa estar em document-start **antes**
            // do player abrir: o registro depende do catalogo, mas nao do
            // dominio em que o script foi indexado (o host do player
            // rotaciona).
            ensureRdcanaisDocumentStartScripts()
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing scripts:loaded payload", e)
        }
    }

    fun onScriptRetrieved(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            WebTVLog.d("Bridge", "Scripts retrieved for ${json.getString("url")}: ${json.optInt("count", 0)} scripts")
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing script:retrieved payload", e)
        }
    }

    fun onNavigatedHome(payload: String) = runOnUiThread { handleNavigatedHome() }

    fun onSearchChanged(payload: String) = runOnUiThread {
        try {
            WebTVLog.d("Bridge", "Search changed: ${JSONObject(payload).getString("query")}")
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing search:changed payload", e)
        }
    }

    fun onCategoryChanged(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            WebTVLog.d("Bridge", "Category changed: ${json.getString("categoryName")} (${json.optString("categoryId", "null")})")
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing category:changed payload", e)
        }
    }

    fun onFocusChanged(payload: String) = runOnUiThread {
        WebTVLog.d("Bridge", "Focus changed: $payload")
    }

    fun onPlayerClosed(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            val channelId = json.getString("channelId")
            val channelName = json.getString("channelName")
            WebTVLog.d("Bridge", "Player closed: $channelName (ID: $channelId)")
            handlePlayerClosed(channelId, channelName)
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing player:closed payload", e)
        }
    }

    fun onChannelClosed(payload: String) = runOnUiThread {
        try {
            val json = JSONObject(payload)
            val channelId = json.getString("channelId")
            val channelName = json.getString("channelName")
            WebTVLog.d("Bridge", "Channel closed: $channelName (ID: $channelId)")
            handleChannelClosed(channelId, channelName)
        } catch (e: Exception) {
            WebTVLog.e("Bridge", "Error parsing channel:close payload", e)
        }
    }

    // ---------------------------------------------------------------------
    // Injeção de scripts
    // ---------------------------------------------------------------------
    fun injectAppBridgeScript() {
        try {
            val code = loadAsset("scripts/appBridge.js")
            evaluateJavascript(code)
            WebTVLog.d("WebTV", "AppBridge script injected inline")
        } catch (e: Exception) {
            WebTVLog.e("WebTV", "Failed to load AppBridge script: ${e.message}")
        }
    }

    fun injectEventListenerGuard() {
        WebTVLog.d("Main", "injectEventListenerGuard: installed=$listenerGuardInstalled, url=$currentPageUrl")
        if (listenerGuardInstalled) {
            WebTVLog.d("Main", "Guard já instalado para página atual")
            return
        }

        val guardScript = """
            (function() {
                if (window.__webtvListenersActive) return;
                window.__webtvChannelCache = {};

                function tryInstall() {
                    if (typeof window.WebTV === 'undefined' ||
                        typeof window.WebTV.events === 'undefined' ||
                        !window.__webtvAppBridgeInjected) {
                        setTimeout(tryInstall, 100);
                        return;
                    }

                    // O bridge precisa existir antes de assinar: sem ele
                    // (WebView2 sem o shim, por exemplo) cada evento
                    // estourava "Cannot read properties of undefined" e o
                    // app perdia o Events API inteiro.
                    if (!window.WebTVBridge) {
                        setTimeout(tryInstall, 100);
                        return;
                    }

                    window.WebTV.events.on('app:loaded', function(event) {
                        window.WebTVBridge.onAppLoaded(JSON.stringify(event));
                    });
                    window.WebTV.events.on('channel:clicked', function(event) {
                        var channelId = event.id;
                        var now = Date.now();
                        var cached = window.__webtvChannelCache[channelId];
                        if (cached && (now - cached) < 500) return;
                        window.__webtvChannelCache[channelId] = now;
                        window.WebTVBridge.onChannelClicked(JSON.stringify(event));
                    });
                    window.WebTV.events.on('player:opened', function(event) {
                        window.WebTVBridge.onPlayerOpened(JSON.stringify(event));
                    });
                    window.WebTV.events.on('player:closed', function(event) {
                        window.WebTVBridge.onPlayerClosed(JSON.stringify(event));
                    });
                    window.WebTV.events.on('script:retrieved', function(event) {
                        window.WebTVBridge.onScriptRetrieved(JSON.stringify(event));
                    });
                    window.WebTV.events.on('search:changed', function(event) {
                        window.WebTVBridge.onSearchChanged(JSON.stringify(event));
                    });
                    window.WebTV.events.on('category:changed', function(event) {
                        window.WebTVBridge.onCategoryChanged(JSON.stringify(event));
                    });
                    window.WebTV.events.on('navigated:home', function(event) {
                        window.WebTVBridge.onNavigatedHome(JSON.stringify(event));
                    });
                    window.WebTV.events.on('scripts:preloaded', function(event) {
                        window.WebTVBridge.onScriptsPreloaded(JSON.stringify(event));
                    });
                    window.WebTV.events.on('scripts:loaded', function(event) {
                        window.WebTVBridge.onScriptsLoaded(JSON.stringify(event));
                    });

                    window.__webtvListenersActive = true;
                    window.WebTVBridge.onListenersReady();
                    console.log('[WebTV] Listeners installed successfully');
                }

                tryInstall();
            })();
        """.trimIndent()

        evaluateJavascript(guardScript) { listenerGuardInstalled = true }
    }

    fun injectControlScript() {
        val id = activeChannelId ?: run {
            WebTVLog.d("Main", "No active channel to inject control script")
            return
        }
        val script = """
            (function() {
                window.__webtvActiveChannelId = '$id';
                window.__webtvActiveChannelName = '${esc(activeChannelName ?: "")}';
                window.__webtvBaseUrl = '$startUrl';
                console.log('[WebTV] Active channel set:', window.__webtvActiveChannelId);
            })();
        """.trimIndent()
        WebTVLog.d("Main", "Injecting control script for channel: $id")
        webView.evaluateJavascript(script) {
            injectWidgetData()
            injectWidgetBundle()
        }
    }

    fun injectWidgetBundle() {
        if (activeChannelId == null) return
        try {
            val code = loadAsset("scripts/webtv-widget.js")
            evaluateJavascript(code)
            WebTVLog.d("Main", "Widget bundle injected")
        } catch (e: Exception) {
            WebTVLog.e("Main", "Failed to load widget bundle: ${e.message}")
        }
    }

    fun injectWidgetData() {
        val data = widgetChannelData ?: return
        try {
            val channelsJson = JSONObject(data).getJSONArray("channels").toString()
            evaluateJavascript(
                "window.__webtvWidgetData = {activeChannelId:'$activeChannelId'," +
                    "activeChannelName:'${esc(activeChannelName ?: "")}',channels:$channelsJson};"
            )
            WebTVLog.d("Main", "Widget data injected")
        } catch (e: Exception) {
            WebTVLog.e("Main", "Failed to inject widget data: ${e.message}")
        }
    }

    fun injectPreloadedScripts() {
        val payload = preloadedScriptsPayload ?: run {
            WebTVLog.d("Main", "No preloaded scripts to inject")
            return
        }
        WebTVLog.d("Main", "Injecting preloaded scripts")
        injectPreloadedScriptsInternal(payload) { count ->
            WebTVLog.d("Main", "Injected $count preloaded scripts")
        }
    }

    fun injectScriptsForChannel(channelId: String, url: String) {
        WebTVLog.d("Main", "Player opened for channel $channelId, URL: $url")
        if (preloadedScriptsPayload != null) injectPreloadedScripts()
        else WebTVLog.d("Main", "No preloaded scripts available for channel: $channelId")
    }

    /**
     * Filtro de scripts antes da injeção (sobrescrito pelo desktop).
     *
     * O desktop serve o player do rdcanais pelo proxy local, e alguns scripts
     * da v2 são específicos do player do EmbedDeCanais - eles reescrevem o
     * documento inteiro e sequestram o player. O desktop usa esse gancho
     * para barrá-los.
     */
    protected open fun shouldInjectScript(
        scriptId: String,
        name: String,
        code: String,
        url: String,
    ): Boolean = true

    fun injectChannelScripts(url: String) {
        if (activeChannelId == null) return
        val toInject = mutableListOf<Triple<String, String, String>>()
        channelScripts[activeChannelId]?.let { toInject.addAll(it) }
        val domain = hostOfUrl(url) ?: ""
        if (domain.isNotEmpty()) domainScripts[domain]?.let { toInject.addAll(it) }
        urlScripts[url]?.let { toInject.addAll(it) }

        val filtered = toInject.filter { (id, name, code) ->
            val keep = shouldInjectScript(id, name, code, url)
            if (!keep) WebTVLog.d("Main", "Script ignorado no desktop: $name ($id)")
            keep
        }

        if (filtered.isEmpty()) {
            WebTVLog.d("Main", "No scripts found for channel=$activeChannelId, url=$url")
            return
        }
        WebTVLog.d("Main", "Injecting ${filtered.size} scripts for channel=$activeChannelId on $url")
        for ((scriptId, name, code) in filtered) {
            if (webView.injectedScriptIds.contains(scriptId)) {
                WebTVLog.d("Main", "Script already injected: $name, skipping")
                continue
            }
            webView.injectedScriptIds.add(scriptId)
            val escapedCode = code.replace("\\", "\\\\").replace("'", "\\'")
                .replace("\n", "\\n").replace("\r", "")
            val injectJs = """
                (function() {
                    try {
                        var s = document.createElement('script');
                        s.textContent = '$escapedCode';
                        document.body.appendChild(s);
                        console.log('[WebTV] Script injected: $name');
                        return 'success';
                    } catch(e) {
                        return 'error: ' + e.message;
                    }
                })();
            """.trimIndent()
            evaluateJavascript(injectJs) { result ->
                if (result != null && result.contains("success")) WebTVLog.d("Main", "Script injected: $name")
                else WebTVLog.e("Main", "Failed to inject script: $name, result=$result")
            }
        }
    }

    fun resetScriptFlags() {
        evaluateJavascript(
            """
            (function() {
                window.__webtvScriptAlreadyInjected = false;
                window.__webtvAppBridgeInjected = false;
                window.WebTV = window.WebTV || {};
                window.WebTV.injectedScripts = {};
            })()
            """.trimIndent()
        )
        WebTVLog.d("WebTV", "Script flags reset before injection")
    }

    // ---------------------------------------------------------------------
    // Armazenamento / estado
    // ---------------------------------------------------------------------
    fun setCurrentChannel(channelId: String, channelName: String) {
        activeChannelId = channelId
        activeChannelName = channelName
        // O beacon de pareamento anuncia o canal aberto: os outros
        // aparelhos mostram "assistindo X" na lista de destinos.
        PairRuntime.currentChannel = channelName
    }

    /**
     * Canal ativo -> nada, nos DOIS lugares que importam.
     *
     * O campo da tela (`activeChannelId/Name`, que manda na injecao de
     * scripts) e o do pareamento (`PairRuntime.currentChannel`, que vai
     * no beacon) precisam fechar juntos: um canal que acabou de fechar
     * e ainda aparece no beacon dos outros e informacao velha.
     */
    fun clearActiveChannel() {
        activeChannelId = null
        activeChannelName = null
        PairRuntime.currentChannel = null
    }

    fun setPendingScriptInjection(channelId: String, channelName: String) {
        pendingScriptInjection = channelId to channelName
    }

    fun cachePreloadedScriptsForUrl(url: String, payload: String) {
        preloadedScriptsPayload = payload
        WebTVLog.d("Main", "Preloaded scripts cached for pending injection: $url")
    }

    fun storeChannelScript(channelId: String, scriptId: String, name: String, code: String) {
        channelScripts.getOrPut(channelId) { mutableListOf() }.add(Triple(scriptId, name, code))
    }

    fun storeUrlScript(url: String, scriptId: String, name: String, code: String) {
        urlScripts.getOrPut(url) { mutableListOf() }.add(Triple(scriptId, name, code))
    }

    fun storeDomainScript(domain: String, scriptId: String, name: String, code: String) {
        domainScripts.getOrPut(domain) { mutableListOf() }.add(Triple(scriptId, name, code))
        val normalized = domain.lowercase().removePrefix("www.")
        if (normalized in rdcanaisPlayerDomains && code.contains(rdcanaisScriptMarker)) {
            registerRdcanaisDocumentStartScript(scriptId, name, code)
        }
    }

    fun storeWidgetData(channelsPayload: String) {
        widgetChannelData = channelsPayload
        WebTVLog.d("Main", "Widget channel data stored")
    }

    fun clearInjectedScriptsCache() {
        webView.injectedScriptIds.clear()
        // Os handlers de **document-start** NAO sao removidos aqui.
        //
        // `AddScriptToExecuteOnDocumentCreated` (WebView2) registra o
        // script para os documentos que ainda vao ser criados - e o
        // player do rdcanais vive num iframe cross-origin criado
        // durante o carregamento da pagina pai. Remover o registro
        // quando a pagina muda significa que o iframe **nao** recebe
        // o script (ele e criado depois do `onPageFinished`).
        //
        // O registro so e desfeito em `destroy()`.
        preloadedScriptsPayload = null
        WebTVLog.d("Main", "Script injection cache cleared")
    }

    fun handleNavigatedHome() {
        val pendingClose = closedChannelPayload
        closedChannelPayload = null
        pendingScriptInjection = null
        clearActiveChannel()
        listenerGuardInstalled = false
        webView.injectedScriptIds.clear()
        preloadedScriptsPayload = null
        // O document-start continua registrado (ver `clearInjectedScriptsCache`):
        // o proximo canal vai abrir um iframe novo, que precisa do script
        // desde o document-start.
        closeNavigationScheduled = false
        WebTVLog.d("Main", "Navigated to home, reset injection state")
        if (pendingClose != null) {
            runOnUiThread { injectChannelCloseEvent(pendingClose) }
        }
    }

    fun handlePlayerClosed(channelId: String, channelName: String) {
        WebTVLog.d("WebTV", "Player closed via frontend: $channelName (ID: $channelId)")
        closedChannelPayload = closePayload(channelId, channelName)
        clearActiveChannel()
        playCloseAndNavigate()
    }

    fun handleChannelClosed(channelId: String, channelName: String) {
        WebTVLog.d("WebTV", "Canal fechado: $channelName (ID: $channelId)")
        closedChannelPayload = closePayload(channelId, channelName)
        clearActiveChannel()
        playCloseAndNavigate()
    }

    private fun closePayload(channelId: String, channelName: String): String = """
        {"channelId":"$channelId","channelName":"${esc(channelName)}","timestamp":${System.currentTimeMillis()}}
    """.trimIndent()

    fun playCloseAndNavigate() = playCloseAndNavigateWith(null, null)

    fun playCloseAndNavigateWith(channelId: String?, channelName: String?) {
        if (closeNavigationScheduled) {
            WebTVLog.d("Main", "Close navigation already scheduled, ignoring duplicate")
            return
        }
        closeNavigationScheduled = true
        val idJson = if (channelId != null) "'${esc(channelId)}'" else "null"
        val nameJson = if (channelName != null) "'${esc(channelName)}'" else "null"
        val script = """
            (function(){
                if(window.WebTV&&window.WebTV.events&&typeof window.WebTV.events.emit==='function'){
                    window.WebTV.events.emit('channel:closing',{});
                    window.WebTV.events.emit('player:closed', {
                        channelId: $idJson,
                        channelName: $nameJson,
                        timestamp: Date.now()
                    });
                }
            })();
        """.trimIndent()
        evaluateJavascript(script)
        postDelayed({ loadUrl(startUrl) }, 300)
    }

    fun injectChannelCloseEvent(payload: String) {
        val script = """
            (function() {
                function tryDispatch() {
                    if (typeof window.WebTV === 'undefined' || typeof window.WebTV.events === 'undefined') {
                        setTimeout(tryDispatch, 100);
                        return;
                    }
                    window.WebTV.events.emit('channel:close', $payload);
                }
                tryDispatch();
            })();
        """.trimIndent()
        evaluateJavascript(script)
        WebTVLog.d("WebTV", "channel:close event injected into grid")
    }

    // ---------------------------------------------------------------------
    // rdcanais document-start (simulado no desktop)
    // ---------------------------------------------------------------------
    fun ensureRdcanaisDocumentStartScripts() {
        // Procura o script do rdcanais em **todos** os indices do catalogo
        // (e nao apenas nos dominios fixos do player).
        //
        // ## Por que
        //
        // O host do player **rotaciona** (`temperosdatia.site`,
        // `mastruzcomleite.site`, `queijoquente.click`, ...) e o catalogo
        // pode mudar. O que identifica o script e o **marcador** no codigo,
        // nao o dominio em que ele foi indexado.
        val seen = mutableSetOf<String>()
        val candidates = sequenceOf(
            domainScripts.values.asSequence(),
            channelScripts.values.asSequence(),
            urlScripts.values.asSequence(),
        ).flatten().flatten()
        for ((scriptId, name, code) in candidates) {
            if (!seen.add(scriptId)) continue
            if (code.contains(rdcanaisScriptMarker)) {
                registerRdcanaisDocumentStartScript(scriptId, name, code)
            }
        }
    }

    fun removeDocumentStartScripts() {
        if (documentStartHandlers.isEmpty()) return
        for ((scriptId, handler) in documentStartHandlers) {
            try {
                handler.remove()
                WebTVLog.d("Main", "Document-start removido: $scriptId")
            } catch (e: Exception) {
                WebTVLog.e("Main", "Falha ao remover document-start: $scriptId", e)
            }
        }
        documentStartHandlers.clear()
    }

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------
    fun hostOfUrl(url: String): String? = try {
        URI(url).host?.lowercase()?.removePrefix("www.")
    } catch (e: Exception) {
        null
    }

    fun buildUserAgent(): String = "WebTV/1.0 (Desktop)"

    private fun esc(value: String): String = value.replace("\\", "\\\\").replace("'", "\\'")
}
