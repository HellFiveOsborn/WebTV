package com.webtv

import com.sun.jna.platform.win32.WinDef.HWND
import com.webtv.pair.DesktopPairBridge
import com.webtv.webview2.WebView2Engine
import com.webtv.win32.Win32
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File

/**
 * Implementação desktop do WebView usando **WebView2** (Edge/Chromium).
 *
 * ## O que muda em relação ao JavaFX (WebKit)
 *
 *  - `evaluateJavascript` -> `ICoreWebView2::ExecuteScript` (resultado em JSON,
 *    igual ao Android).
 *  - `document-start` -> **de verdade**: `AddScriptToExecuteOnDocumentCreated`
 *    roda antes de qualquer script da página e vale para **todos** os frames
 *    (inclusive o iframe cross-origin do player rdcanais).
 *  - bloqueio de navegação -> `NavigationStarting` + `Cancel` (o `shouldOverrideUrlLoading`
 *    do Android).
 *  - bridge JS -> Kotlin -> `window.chrome.webview.postMessage` (o WebView2 não
 *    injeta objetos Java na página, então injetamos um shim que recria o
 *    contrato `window.WebTVBridge`).
 */
class WebView2Wrapper : WebViewWrapper {

    override val injectedScriptIds: MutableSet<String> = linkedSetOf()

    var onPageStarted: (String) -> Unit = {}
    var onPageFinished: (String) -> Unit = {}

    private var urlBlocker: (String) -> Boolean = { false }
    private var playerProxyRedirect: (String) -> String? = { null }
    private var engine: WebView2Engine? = null
    private var pendingUrl: String? = null

    /** Scripts de document-start registrados (id -> código). */
    private val documentStartScripts = linkedMapOf<String, String>()

    /** Origens permitidas por script de document-start (id -> origens). */
    private val documentStartOrigins = linkedMapOf<String, Set<String>>()

    /** Id do script de document-start -> id devolvido pelo WebView2. */
    private val documentStartIds = linkedMapOf<String, String>()

    /** Scripts que já foram registrados no motor (evita duplicar). */
    private val documentStartRegistered = mutableSetOf<String>()

    /** Controlador (para as mensagens do bridge). */
    private var controller: BaseWebTVController? = null

    init {
        // O shim do bridge precisa existir antes de qualquer script da página:
        // o frontend v2 chama `window.WebTVBridge.onXxx(...)`.
        addDocumentStartScript(BRIDGE_SCRIPT_ID, bridgeShim, emptySet())
    }

    /** Liga o wrapper ao controller (para despachar as mensagens do bridge). */
    fun bindController(controller: BaseWebTVController) {
        this.controller = controller
    }

    /**
     * Cria o motor WebView2 dentro da janela informada.
     *
     * @param onReady chamado quando o webview está pronto para navegar.
     */
    fun attach(parent: HWND, onReady: () -> Unit) {
        // O perfil do navegador e **exclusivo por processo**: dois WebView2
        // com a mesma pasta de usuario disputam o lock e o segundo morre.
        // O app portable aponta para uma pasta propria (`webtv.profile.dir`),
        // assim o build de desenvolvimento (`gradlew runDesktop`) e o .exe
        // empacotado podem rodar ao mesmo tempo.
        val profileRoot = System.getProperty("webtv.profile.dir")
            ?: File(System.getProperty("java.io.tmpdir"), "webtv-webview2-profile").absolutePath
        val userData = File(profileRoot, "webview2-profile")
        userData.mkdirs()
        WebView2Engine.create(
            parent = parent,
            userDataFolder = userData,
            browserArguments = System.getProperty("webtv.browserArgs") ?: BROWSER_ARGUMENTS,
            onReady = { created ->
                engine = created
                // Os scripts de document-start pedidos antes do motor existir
                // (o shim do bridge, por exemplo) entram na fila e precisam
                // ser registrados agora - sem o shim, `window.WebTVBridge`
                // não existe e o Events API não chega ao Kotlin.
                documentStartScripts.keys.toList().forEach { registerDocumentStart(it) }
                created.onNavigationStarting = { url -> handleNavigation(url) }
                created.onNavigationCompleted = { url, success ->
                    WebTVLog.d("Main", "onPageFinished: $url (sucesso=$success)")
                    onPageFinished(url)
                }
                created.onWebMessage = { json -> handleWebMessage(json) }
                created.onNewWindowRequested = { url ->
                    WebTVLog.d("Main", "Popup: $url")
                    if (!urlBlocker(url)) loadUrl(url)
                    else WebTVLog.d("Main", "Popup bloqueado (ad domain): $url")
                }
                created.onAcceleratorKey = { key ->
                    when (key) {
                        VK_ESCAPE -> {
                            WebTVLog.d("Main", "ESC pressionado")
                            controller?.onBackPressed()
                        }

                        VK_F5 -> {
                            WebTVLog.d("Main", "F5 pressionado")
                            reloadPage()
                        }

                        VK_LEFT -> {
                            // Alt+Left = voltar (como no navegador).
                            if (isAltPressed()) {
                                WebTVLog.d("Main", "Alt+Left pressionado")
                                goBackOrClose()
                            }
                        }
                    }
                }
                // Bounds iniciais + resize.
                applyBounds(parent)
                pendingUrl?.let { url ->
                    pendingUrl = null
                    loadUrl(url)
                }
                onReady()
            },
            onError = { message ->
                WebTVLog.e("Main", "WebView2: $message")
            },
        )
    }

    /**
     * Altura da barra de titulo desenhada pelo app.
     *
     * O webview comeca **abaixo** dela (a caption faz parte da area cliente
     * no modo `customFrame`).
     */
    var topInset: Int = 0

    /** Ajusta o webview ao tamanho da janela. */
    fun resize(width: Int, height: Int) {
        val current = engine ?: return
        current.setBounds(0, topInset, width, (height - topInset).coerceAtLeast(1))
        current.notifyParentPositionChanged()
    }

    private fun applyBounds(parent: HWND) {
        val current = engine ?: return
        if (System.getProperty("webtv.skipBounds") == "true") return
        // A area cliente real (e nao um valor fixo): a janela tem borda e
        // barra de titulo, e um webview maior que a area cliente transborda
        // por baixo da barra.
        val rect = com.sun.jna.platform.win32.WinDef.RECT()
        Win32.user32.GetClientRect(parent, rect)
        val width = rect.right - rect.left
        val height = (rect.bottom - rect.top - topInset).coerceAtLeast(1)
        current.setBounds(0, topInset, width, height)
        current.setVisible(true)
    }

    /**
     * Decide o que fazer com uma navegação que está começando.
     *
     * @return `true` para cancelar a navegação.
     */
    private fun handleNavigation(url: String): Boolean {
        WebTVLog.d("Main", "onPageStarted: $url")
        onPageStarted(url)

        // O player cross-origin do rdcanais é servido pelo proxy local, onde o
        // script roda no document-start do HTML. (Com o WebView2 o script
        // também roda no iframe original - o proxy é o fallback.)
        val proxied = playerProxyRedirect(url)
        if (proxied != null && proxied != url) {
            WebTVLog.d("Main", "Player redirecionado para o proxy local: $url")
            engine?.navigate(proxied)
            return true
        }

        if (urlBlocker(url)) {
            WebTVLog.d("Main", "Navegação bloqueada (ad domain): $url")
            return true
        }
        return false
    }

    /** Trata uma mensagem enviada pela página (`postMessage`). */
    private fun handleWebMessage(json: String) {
        val controller = controller ?: return
        try {
            val message = decodeEnvelope(json)
            if (message == null) {
                WebTVLog.w("Bridge", "Mensagem da pagina nao e JSON: ${json.take(160)}")
                return
            }
            val method = message.optString("method")
            val payload = message.optString("payload", "")

            // --- Pareamento (resposta assincrona por Promise) --------
            // O shim manda `pairXxx|<id>|<argsJson>`. A resposta volta
            // para a pagina por `__webtvPairResolve`.
            if (method.startsWith("pair")) {
                handlePairMessage(method)
                return
            }

            WebTVLog.d("Bridge", "Mensagem da pagina: $method")
            when (method) {
                "onAppLoaded" -> controller.onAppLoaded(payload)
                "onAppReloaded" -> controller.onAppLoaded(payload)
                "onChannelClicked" -> controller.onChannelClicked(payload)
                "onPlayerOpened" -> controller.onPlayerOpened(payload)
                "onPlayerClosed" -> controller.onPlayerClosed(payload)
                "onPlayerError" -> controller.onPlayerError(payload)
                "onChannelClosed" -> controller.onChannelClosed(payload)
                "onScriptsPreloaded" -> controller.onScriptsPreloaded(payload)
                "onScriptsLoaded" -> controller.onScriptsLoaded(payload)
                "onScriptRetrieved" -> controller.onScriptRetrieved(payload)
                "onSearchChanged" -> controller.onSearchChanged(payload)
                "onCategoryChanged" -> controller.onCategoryChanged(payload)
                "onFocusChanged" -> controller.onFocusChanged(payload)
                "onNavigatedHome" -> controller.onNavigatedHome(payload)
                "onListenersReady" -> controller.onListenersReady()
                else -> WebTVLog.w("Bridge", "Mensagem desconhecida: $method")
            }
        } catch (e: Throwable) {
            WebTVLog.e("Bridge", "Falha ao tratar mensagem: ${e.message}")
        }
    }

    /**
     * Roteia uma chamada de pareamento para o servidor local.
     *
     * Roda em thread propria: as chamadas de rede (parear, transmitir)
     * podem levar segundos e a thread do WebMessage nao pode travar.
     * A Promise da pagina e resolvida pelo `__webtvPairResolve`.
     */
    private fun handlePairMessage(encoded: String) {
        val parts = encoded.split("|", limit = 3)
        val pairMethod = parts.getOrNull(0) ?: return
        val callId = parts.getOrNull(1) ?: return
        val argsJson = parts.getOrNull(2) ?: "[]"

        Thread({
            val result = runCatching {
                DesktopPairBridge.invoke(pairMethod, argsJson)
            }.getOrElse { error ->
                com.webtv.WebTVLog.e("Pair", "Falha no bridge: ${error.message}", error)
                org.json.JSONObject()
                    .put("ok", false)
                    .put("error", "Falha no app: ${error.message}")
                    .toString()
            }
            runCatching {
                engine?.executeScript(
                    "window.__webtvPairResolve('$callId', $result)",
                ) { }
            }
        }, "pair-bridge").apply { isDaemon = true }.start()
    }

    /**
     * Desembrulha o envelope `{method, payload}`.
     *
     * ## Por que precisa desembrulhar
     *
     * O `WebMessageAsJson` do WebView2 devolve **o JSON do que a pagina
     * enviou**. Com `postMessageAsJson` isso e o objeto `{method, payload}`
     * direto. Com `postMessage(string)` (o fallback) o runtime devolve a
     * string codificada: `"{\"method\":\"...\"}"` - ou seja, o JSON duas
     * vezes. Nos dois casos o host precisa do mesmo objeto.
     */
    private fun decodeEnvelope(json: String): JSONObject? {
        val text = json.trim()
        if (text.isEmpty()) return null
        val value = try {
            JSONTokener(text).nextValue()
        } catch (e: Throwable) {
            null
        }
        if (value is JSONObject) return value
        if (value is String) {
            return try {
                JSONObject(value)
            } catch (e: Throwable) {
                null
            }
        }
        return null
    }

    override fun setNavigationBlocker(blocker: (String) -> Boolean) {
        urlBlocker = blocker
    }

    /** Redireciona o player cross-origin para o proxy local. */
    fun setPlayerProxyRedirect(redirect: (String) -> String?) {
        playerProxyRedirect = redirect
    }

    override fun evaluateJavascript(script: String, callback: ((String?) -> Unit)?) {
        val current = engine
        if (current == null) {
            WebTVLog.w("Inject", "evaluateJavascript ignorado (WebView2 ainda nao pronto)")
            callback?.invoke(null)
            return
        }
        current.executeScript(script) { result ->
            callback?.invoke(result)
        }
    }

    override fun loadUrl(url: String) {
        val current = engine
        if (current == null) {
            pendingUrl = url
            return
        }
        // Diagnóstico: permite testar o WebView2 sem carregar a grade.
        val override = System.getProperty("webtv.startUrl")
        if (override != null) {
            WebTVLog.d("Main", "URL de teste: $override")
            current.navigate(override)
            return
        }
        // A grade de canais vem do servidor local: ele entrega o HTML da v2
        // com os shims inline (document-start) e na mesma origem do bundle.
        val target = if (DesktopAppServer.isAppUrl(url)) {
            WebTVLog.d("Main", "Grade servida pelo servidor local: $url")
            DesktopAppServer.baseUrl()
        } else {
            url
        }
        current.navigate(target)
    }

    override fun currentUrl(): String? = engine?.currentUrl

    // ------------------------------------------------------------------
    // Navegacao (voltar / recarregar)
    // ------------------------------------------------------------------

    /** true se existe historico para voltar no webview. */
    fun canGoBack(): Boolean = engine?.canGoBack() == true

    /**
     * Volta no historico do webview.
     *
     * Se nao houver historico, delega ao controller (fecha o canal ou
     * volta para a grade) - o mesmo comportamento do botao "voltar".
     */
    fun goBackOrClose() {
        if (canGoBack()) {
            WebTVLog.d("Main", "Voltando no historico do webview")
            engine?.goBack()
        } else {
            controller?.onBackPressed()
        }
    }

    /**
     * Recarrega a pagina atual.
     *
     * O controller e avisado antes do reload: o `onPageFinished` so
     * reinjeta o bridge e os scripts quando a URL **muda** - e num reload
     * a URL e a mesma, entao sem esse aviso os eventos do Events API
     * morreriam (o documento novo nasce sem os listeners).
     */
    fun reloadPage() {
        val current = engine ?: return
        WebTVLog.d("Main", "Recarregando a pagina")
        controller?.prepareForReload()
        current.reload()
    }

    /** true se a tecla ALT esta pressionada. */
    private fun isAltPressed(): Boolean {
        val state = Win32.user32.GetKeyState(VK_MENU).toInt()
        return (state and 0x8000) != 0
    }

    override fun addDocumentStartScript(
        scriptId: String,
        code: String,
        origins: Set<String>,
    ): DocumentStartHandler {
        if (documentStartScripts.containsKey(scriptId)) {
            return object : DocumentStartHandler { override fun remove() = Unit }
        }
        documentStartScripts[scriptId] = code
        documentStartOrigins[scriptId] = origins
        registerDocumentStart(scriptId)
        return object : DocumentStartHandler {
            override fun remove() {
                documentStartScripts.remove(scriptId)
                documentStartOrigins.remove(scriptId)
                documentStartRegistered.remove(scriptId)
                engine?.removeDocumentStartScript(scriptId)
            }
        }
    }

    /**
     * Registra um script de document-start no motor.
     *
     * ## Por que pode ser adiado
     *
     * O shim do bridge é registrado no `init` do wrapper - **antes** do
     * WebView2 existir. O `AddScriptToExecuteOnDocumentCreated` do motor
     * só pode ser chamado depois que o controller é criado, então o
     * script fica na fila e é registrado assim que o motor fica pronto
     * (ver `attach`). Sem isso, `window.WebTVBridge` nunca existiria na
     * página e **nenhum evento do Events API chegaria ao Kotlin**.
     */
    private fun registerDocumentStart(scriptId: String) {
        val code = documentStartScripts[scriptId] ?: return
        if (!documentStartRegistered.add(scriptId)) return
        val current = engine ?: run {
            // Sem motor ainda: desfaz a marca para registrar quando ele existir.
            documentStartRegistered.remove(scriptId)
            return
        }
        val origins = documentStartOrigins[scriptId] ?: emptySet()
        val wrapped = wrapWithOriginFilter(code, origins)
        current.addDocumentStartScript(scriptId, wrapped) { nativeId ->
            if (nativeId != null) {
                documentStartIds[scriptId] = nativeId
                WebTVLog.d("Main", "Document-start registrado (WebView2): $scriptId -> $origins")
            }
        }
    }

    override fun injectScriptIntoFrames(code: String, urlFilter: (String) -> Boolean) {
        // O WebView2 injeta em **todos** os frames (inclusive cross-origin),
        // então basta registrar o script como document-start.
        val id = "__webtv_frames_${System.nanoTime()}"
        addDocumentStartScript(id, code, emptySet())
    }

    override fun clearCache() = Unit

    override fun destroy() {
        try {
            engine?.close()
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Falha ao fechar o WebView2: ${e.message}")
        }
    }

    override fun onPause() = Unit
    override fun onResume() = Unit
    override fun pauseTimers() = Unit
    override fun resumeTimers() = Unit
    override fun saveState(): Any? = null
    override fun restoreState(state: Any?) = Unit

    /**
     * Envolve o script com um filtro de origem.
     *
     * O `AddScriptToExecuteOnDocumentCreated` do WebView2 não aceita filtro
     * de origem (ao contrário do `addDocumentStartJavaScript` do Android), então
     * o filtro é feito em JS - cada frame avalia o seu próprio `location.origin`.
     */
    private fun wrapWithOriginFilter(code: String, origins: Set<String>): String {
        if (origins.isEmpty()) return code
        val list = origins.joinToString(",") { "'" + it.replace("'", "\\'") + "'" }
        return """
            (function () {
              try {
                var __webtvOrigins = [$list];
                var __webtvOrigin = (location.origin || '').replace(/\/$/, '');
                var __webtvAllowed = false;
                for (var i = 0; i < __webtvOrigins.length; i++) {
                  var candidate = String(__webtvOrigins[i]).replace(/\/$/, '');
                  if (__webtvOrigin === candidate || __webtvOrigin.indexOf(candidate) === 0) {
                    __webtvAllowed = true;
                    break;
                  }
                }
                if (__webtvAllowed) {
            $code
                }
              } catch (e) {}
            })();
        """.trimIndent()
    }

    companion object {
        /** User-Agent do desktop (o CDN do rdcanais não aceita suffix custom). */
        const val USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

        /**
         * Argumentos extras do Chromium.
         *
         * O `--user-agent` precisa de aspas: o Chromium quebra a linha de
         * comando por espaços e, sem aspas, o resto do UA vira argumento
         * invalido (o WebView2 responde `E_INVALIDARG`).
         */
        const val BROWSER_ARGUMENTS =
            "--autoplay-policy=no-user-gesture-required " +
                "--disable-features=MediaEngagementBypassAutoplayPolicies " +
                "--user-agent=\"$USER_AGENT\""

        private const val BRIDGE_SCRIPT_ID = "__webtv_webview2_bridge"

        private const val VK_ESCAPE = 0x1B
        private const val VK_F5 = 0x74
        private const val VK_LEFT = 0x25
        private const val VK_MENU = 0x12

        /** Conteúdo do shim do bridge (carregado do classpath). */
        private val bridgeShim: String by lazy {
            WebView2Wrapper::class.java
                .getResourceAsStream("/scripts/desktop-webview2-bridge.js")
                ?.bufferedReader(Charsets.UTF_8)
                ?.use { it.readText() }
                ?: "/* shim do bridge ausente */"
        }
    }
}
