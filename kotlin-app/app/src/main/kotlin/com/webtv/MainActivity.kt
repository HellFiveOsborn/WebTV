package com.webtv

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import android.graphics.Color
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.widget.TextView
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.webtv.pair.PairJson
import com.webtv.pair.PairRuntime
import com.webtv.pair.PairService
import com.webtv.pair.SharedPrefsPairStore
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    @Volatile private var bridge: WebTVBridge? = null
    @Volatile private var scriptInjector: ScriptInjector? = null
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var uploadMessage: ValueCallback<Array<Uri>>? = null
    private var listenerGuardInstalled = false
    private var currentPageUrl: String? = null
    private var pendingScriptInjection: Pair<String, String>? = null
    private var preloadedScriptsPayload: String? = null
    private var activeChannelId: String? = null
    private var activeChannelName: String? = null
    private var closedChannelPayload: String? = null
    private var assetLoader: WebViewAssetLoader? = null
    private var pendingMicPermissionRequest: PermissionRequest? = null
    private var ramOverlay: TextView? = null
    private var ramHandler: Handler? = null
    private var ramUpdateRunnable: Runnable? = null
    private val channelScripts = createLruMap<String, MutableList<Triple<String, String, String>>>(50)
    private val urlScripts = createLruMap<String, MutableList<Triple<String, String, String>>>(50)
    private val domainScripts = createLruMap<String, MutableList<Triple<String, String, String>>>(50)
    // Handlers de document-start (rdcanais v2). O script do player precisa
    // rodar DENTRO do iframe cross-origin antes do Clappr/P2P carregarem.
    private val documentStartHandlers = mutableMapOf<String, ScriptHandler>()
    private var closeNavigationScheduled = false
    private var widgetChannelData: String? = null

    fun storeWidgetData(channelsPayload: String) {
        widgetChannelData = channelsPayload
        WebTVLog.d("Main", "Widget channel data stored")
    }

    private val requestMicPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { isGranted ->
        if (isGranted) {
            WebTVLog.d("Main", "Mic permission granted by system dialog")
            grantPendingMicPermission()
        } else {
            WebTVLog.d("Main", "Mic permission denied by system dialog")
            denyPendingMicPermission()
        }
    }

    companion object {
        private const val FILE_CHOOSER_RESULT_CODE = 1001
        /*
         * A v2 e o app: ela e publicada em /WebTV/v2/ (ver
         * `frontend-v2/vite.config.ts`, `base`). A v1 segue no ar para
         * a web, mas o app carrega a v2 - que e onde estao o mosaico, o
         * pareamento de dispositivos e a navegacao por D-pad.
         */
        private const val START_URL = "https://hellfiveosborn.github.io/WebTV/v2/"
        private const val ASSET_DOMAIN = "appassets.androidplatform.net"
        private const val LRU_CAPACITY = 50

        // rdcanais.cc / embedzaum.st: o stream vive num iframe cross-origin
        // (temperosdatia.site / mastruzcomleite.site) que só entrega o HTML
        // quando o request vem do parent. O script do player é registrado
        // em document-start para esses dois hosts.
        private const val RDCANAIS_SCRIPT_MARKER = "__webtv_rdcanais_v2"
        private val RDCANAIS_PARENT_HOSTS = setOf("rdcanais.cc", "embedzaum.st")
        private val RDCANAIS_PLAYER_DOMAINS = setOf("temperosdatia.site", "mastruzcomleite.site")
        private val RDCANAIS_PLAYER_ORIGINS = setOf(
            "https://temperosdatia.site",
            "https://mastruzcomleite.site"
        )

        private fun <K, V> createLruMap(capacity: Int): MutableMap<K, V> {
            return object : LinkedHashMap<K, V>(capacity, 0.75f, true) {
                override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?): Boolean {
                    return size > capacity
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }

        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webview)
        webView.alpha = 0f
        setupWebView()
        initRamOverlay()

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(START_URL)
        }

        /*
         * Pareamento: o servico (beacon + HTTP) sobe AGORA e continua
         * depois que esta Activity morrer - e o que permite receber um
         * canal de outro aparelho com o app fechado.
         */
        startPairing()
        consumePendingPairPlay()
    }

    /**
     * A Activity ja existia e o servico a trouxe para frente (play
     * recebido com o app fechado, ou a Activity apenas escondida).
     */
    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        consumePendingPairPlay()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        bridge = WebTVBridge(this)
        scriptInjector = ScriptInjector(webView)

        assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/scripts/", WebViewAssetLoader.AssetsPathHandler(this))
            .setDomain(ASSET_DOMAIN)
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(true)
            mediaPlaybackRequiresUserGesture = false
            loadWithOverviewMode = true
            useWideViewPort = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            userAgentString = buildUserAgent()
        }

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.addJavascriptInterface(bridge!!, "WebTVBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (url == null) return
                // Pagina nova = barramento novo: os eventos de
                // pareamento voltam a esperar os listeners.
                pairPageReady = false
                val host = hostOfUrl(url) ?: return
                if (RDCANAIS_PARENT_HOSTS.contains(host)) {
                    // Registra antes do iframe do player começar a carregar.
                    WebTVLog.d("Main", "rdcanais parent page started: $url")
                    ensureRdcanaisDocumentStartScripts()
                }
            }

            private val AD_BLOCK_HOSTS = setOf(
        "ay267.com", "www.ay267.com",
        "pyppo.com", "www.pyppo.com",
        "gfdkgdfkg.space", "www.gfdkgdfkg.space",
        "deo.shopeemobile.com",
        "shopee.com.br", "www.shopee.com.br",
        "llvpn.com", "dtscout.com", "histats.com",
        "afu.php"
    )

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val url = request?.url?.toString() ?: return false
                val host = Uri.parse(url).host?.lowercase() ?: return false
                WebTVLog.d("Main", "shouldOverrideUrlLoading: $url (host=$host)")
                if (AD_BLOCK_HOSTS.any { host.contains(it) || host == it }) {
                    WebTVLog.d("Main", "BLOCKED navigation to ad domain: $url")
                    return true // bloqueia a navegação
                }
                // Permite intent:// para apps externos (mas bloqueia pyppo)
                if (url.startsWith("intent://") && host.contains("pyppo")) {
                    WebTVLog.d("Main", "BLOCKED intent to pyppo: $url")
                    return true
                }
                return false
            }

            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader?.shouldInterceptRequest(request.url)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                WebTVLog.d("Main", "onPageFinished: url=$url, currentPageUrl=$currentPageUrl, activeChannel=$activeChannelId")

                if (webView.alpha == 0f) {
                    webView.animate().alpha(1f).setDuration(200).start()
                }

                if (url != null && url != currentPageUrl) {
                    val previousUrl = currentPageUrl
                    currentPageUrl = url

                    listenerGuardInstalled = false
                    WebTVLog.d("Main", "Page changed: $previousUrl -> $url")

                    injectAppBridgeScript()
                    // Instala os listeners do Kotlin ANTES de injetar o script
                    // do player: o parent branch emite player:opened assim que
                    // encontra o iframe, e o guard precisa estar ativo.
                    injectEventListenerGuard()

                    if (activeChannelId != null) {
                        WebTVLog.d("Main", "Channel active ($activeChannelId), injecting into new page")
                        scriptInjector?.clearInjectedScripts()
                        resetScriptFlags()
                        injectControlScript()
                        injectChannelScripts(url)

                        if (preloadedScriptsPayload != null) {
                            injectPreloadedScripts()
                        }
                    }
                }

                // Garante document-start scripts para rdcanais (player iframe)
                // O cache é limpo na navegação anterior, re-registra aqui também
                // para cobrir casos onde onPageStarted não dispara.
                val host = url?.let { hostOfUrl(it) } ?: ""
                if (RDCANAIS_PARENT_HOSTS.contains(host)) {
                    WebTVLog.d("Main", "rdcanais parent page finished: $url, re-registrando document-start")
                    ensureRdcanaisDocumentStartScripts()
                }
                injectEventListenerGuard()
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: android.webkit.RenderProcessGoneDetail?
            ): Boolean {
                WebTVLog.e("Render", "Renderer killed. Did crash: ${detail?.didCrash() ?: "unknown"}")
                val currentUrl = view?.url ?: currentPageUrl
                recreateWebView(currentUrl)
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: android.webkit.ConsoleMessage): Boolean {
                WebTVLog.d("Console", "[${consoleMessage.messageLevel()}] ${consoleMessage.message()} (${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})")
                return true
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: android.os.Message?
            ): Boolean {
                val newWebView = WebView(this@MainActivity)
                newWebView.settings.javaScriptEnabled = true
                newWebView.settings.domStorageEnabled = true
                newWebView.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): Boolean {
                        val url = request?.url?.toString() ?: return false
                        WebTVLog.d("Main", "Popup redirecting to main WebView: $url")
                        webView.loadUrl(url)
                        view?.post { view.destroy() }
                        return true
                    }
                }
                val transport = resultMsg?.obj as WebView.WebViewTransport
                transport.webView = newWebView
                resultMsg.sendToTarget()
                return true
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                val decorView = window.decorView as FrameLayout
                decorView.addView(
                    customView,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                customView?.visibility = View.VISIBLE
                hideSystemBars()
            }

            override fun onHideCustomView() {
                if (customView == null) return
                val decorView = window.decorView as FrameLayout
                decorView.removeView(customView)
                customView?.visibility = View.GONE
                customView = null
                customViewCallback?.onCustomViewHidden()
                customViewCallback = null
                hideSystemBars()
            }

            override fun onJsAlert(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                MaterialAlertDialogBuilder(this@MainActivity)
                    .setTitle("WebTV")
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ ->
                        result?.confirm()
                    }
                    .setCancelable(false)
                    .show()
                return true
            }

            override fun onJsConfirm(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                MaterialAlertDialogBuilder(this@MainActivity)
                    .setTitle("WebTV")
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ ->
                        result?.confirm()
                    }
                    .setNegativeButton("Cancelar") { _, _ ->
                        result?.cancel()
                    }
                    .setCancelable(false)
                    .show()
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val resources = request.resources
                if (resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(resources)
                        WebTVLog.d("Main", "Mic permission granted to WebView (already have it)")
                    } else {
                        pendingMicPermissionRequest = request
                        requestMicrophonePermission()
                    }
                } else {
                    super.onPermissionRequest(request)
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                super.onPermissionRequestCanceled(request)
                if (request == pendingMicPermissionRequest) {
                    pendingMicPermissionRequest = null
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                if (uploadMessage != null) {
                    uploadMessage?.onReceiveValue(null)
                }
                uploadMessage = filePathCallback
                val intent = fileChooserParams?.createIntent()
                if (intent == null) {
                    uploadMessage?.onReceiveValue(null)
                    uploadMessage = null
                    return false
                }
                try {
                    startActivityForResult(intent, FILE_CHOOSER_RESULT_CODE)
                } catch (e: Exception) {
                    uploadMessage = null
                    return false
                }
                return true
            }
        }
    }

    private fun recreateWebView(fallbackUrl: String?) {
        WebTVLog.w("Render", "Recreating WebView after renderer crash")
        val parent = webView.parent as? ViewGroup ?: run {
            WebTVLog.e("Render", "No parent ViewGroup, cannot recreate WebView")
            finishAffinity()
            return
        }

        parent.removeView(webView)
        try { webView.destroy() } catch (_: Exception) {}

        bridge = null
        scriptInjector = null

        webView = WebView(this)
        webView.id = R.id.webview
        webView.alpha = 0f
        parent.addView(webView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ))

        setupWebView()
        listenerGuardInstalled = false
        scriptInjector?.injectedScriptIds?.clear()
        channelScripts.clear()
        urlScripts.clear()
        domainScripts.clear()

        val loadUrl = fallbackUrl ?: START_URL
        WebTVLog.d("Render", "Loading $loadUrl after WebView recreation")
        webView.loadUrl(loadUrl)
    }

    fun buildUserAgent(): String {
        return "WebTV/1.0 (Android)"
    }

    private fun requestMicrophonePermission() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            grantPendingMicPermission()
            return
        }
        requestMicPermission.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun grantPendingMicPermission() {
        pendingMicPermissionRequest?.grant(pendingMicPermissionRequest!!.resources)
        WebTVLog.d("Main", "Mic permission granted to WebView after user prompt")
        pendingMicPermissionRequest = null
    }

    private fun denyPendingMicPermission() {
        pendingMicPermissionRequest?.deny()
        WebTVLog.d("Main", "Mic permission denied for WebView")
        pendingMicPermissionRequest = null
    }

    private fun hideSystemBars() {
        WindowInsetsControllerCompat(window, window.decorView).hide(WindowInsetsCompat.Type.systemBars())
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        if (requestCode == FILE_CHOOSER_RESULT_CODE) {
            if (uploadMessage != null) {
                val result = if (resultCode == RESULT_OK) WebChromeClient.FileChooserParams.parseResult(resultCode, data) else null
                uploadMessage?.onReceiveValue(result)
                uploadMessage = null
            }
        } else {
            super.onActivityResult(requestCode, resultCode, data)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        webView.resumeTimers()
        hideSystemBars()
        startRamMonitor()
        // O servico de pareamento sobe com a activity VISIVEL: criado
        // no onCreate, o Android 12+ pode recusar (o app ainda nao
        // conta como "em foreground" para o sistema).
        ensurePairService()
    }

    /**
     * Garante o servidor de pareamento no ar.
     *
     * Tenta agora e, se o sistema recusar (MIUI/Xiaomi costuma), mais
     *uma vez daqui a 2s - quando a activity ja esta totalmente
     * visivel e interativa.
     */
    private fun ensurePairService() {
        if (PairRuntime.server?.isRunning() == true) return
        PairService.start(this)
        if (PairRuntime.server?.isRunning() == true) return
        Handler(Looper.getMainLooper()).postDelayed({
            if (isFinishing || isDestroyed) return@postDelayed
            if (PairRuntime.server?.isRunning() == true) return@postDelayed
            PairService.start(this)
        }, 2000)
    }

    override fun onPause() {
        super.onPause()
        stopRamMonitor()
        webView.pauseTimers()
        webView.onPause()
    }

    override fun onDestroy() {
        stopRamMonitor()
        removeDocumentStartScripts()
        // O servico de pareamento continua (ele e independente da tela);
        // sai apenas quem aponta os eventos para esta Activity.
        if (PairRuntime.events === pairEvents) {
            PairRuntime.events = null
        }
        try {
            webView.stopLoading()
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.removeAllViews()
            webView.loadUrl("about:blank")
            webView.clearHistory()
            webView.clearCache(true)
            webView.destroy()
        } catch (_: Exception) {}

        bridge = null
        scriptInjector = null
        customView = null
        customViewCallback = null
        uploadMessage = null
        currentPageUrl = null
        pendingScriptInjection = null
        preloadedScriptsPayload = null
        clearActiveChannel()
        closedChannelPayload = null
        assetLoader = null
        pendingMicPermissionRequest = null
        channelScripts.clear()
        urlScripts.clear()
        domainScripts.clear()
        scriptInjector?.injectedScriptIds?.clear()

        super.onDestroy()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        when (level) {
            android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW -> {
                WebTVLog.d("Main", "onTrimMemory: RUNNING_LOW – clearing WebView cache")
                webView.clearCache(true)
            }
            android.content.ComponentCallbacks2.TRIM_MEMORY_MODERATE,
            android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> {
                WebTVLog.d("Main", "onTrimMemory: MODERATE/CRITICAL – full cache flush")
                webView.clearCache(true)
                CookieManager.getInstance().flush()
                channelScripts.clear()
                urlScripts.clear()
                domainScripts.clear()
            }
            android.content.ComponentCallbacks2.TRIM_MEMORY_COMPLETE,
            android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND -> {
                WebTVLog.d("Main", "onTrimMemory: COMPLETE/BACKGROUND – aggressive cleanup")
                webView.clearCache(true)
                CookieManager.getInstance().flush()
                channelScripts.clear()
                urlScripts.clear()
                domainScripts.clear()
                removeDocumentStartScripts()
                scriptInjector?.injectedScriptIds?.clear()
                assetLoader = null
                preloadedScriptsPayload = null
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (activeChannelId != null) {
            val closingChannelId = activeChannelId ?: "unknown"
            val closingChannelName = activeChannelName ?: "Unknown"
            val isOnGrid = currentPageUrl != null && currentPageUrl!!.startsWith(START_URL)

            WebTVLog.d("WebTV", "BACK: active channel=$closingChannelId, onGrid=$isOnGrid, url=$currentPageUrl")

            val script = """
                javascript:(function() {
                    if (window.WebTVBridge && window.WebTVBridge.onPlayerClosed) {
                        var payload = JSON.stringify({
                            channelId: '$closingChannelId',
                            channelName: '${closingChannelName.replace("'", "\\'")}',
                            timestamp: Date.now()
                        });
                        window.WebTVBridge.onPlayerClosed(payload);
                    } else if (window.WebTV && window.WebTV.channel && window.WebTV.channel.close) {
                        window.WebTV.channel.close();
                    } else if (window.WebTVBridge && window.WebTVBridge.onChannelClosed) {
                        var payload = JSON.stringify({
                            channelId: '$closingChannelId',
                            channelName: '${closingChannelName.replace("'", "\\'")}',
                            timestamp: Date.now()
                        });
                        window.WebTVBridge.onChannelClosed(payload);
                    }
                })();
            """.trimIndent()
            webView.evaluateJavascript(script, null)
            clearActiveChannel()
            scriptInjector?.injectedScriptIds?.clear()

            if (!isOnGrid) {
                playCloseAndNavigateWith(closingChannelId, closingChannelName)
            }
            return
        }

        val onGrid = currentPageUrl != null && currentPageUrl!!.startsWith(START_URL) &&
            !currentPageUrl!!.contains("/channel/")

        if (!onGrid) {
            WebTVLog.d("WebTV", "BACK: not on grid (url=$currentPageUrl), returning to $START_URL")
            playCloseAndNavigate()
        } else {
            showExitDialog()
        }
    }

    private fun showExitDialog() {
        android.app.AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("Sair do WebTV")
            .setMessage("Deseja realmente fechar o aplicativo?")
            .setPositiveButton("Sair") { _, _ ->
                finishAffinity()
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun injectEventListenerGuard() {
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

window.WebTV.events.on('app:loaded', (event) => {
                        WebTVBridge.onAppLoaded(JSON.stringify(event));
                    });

                    window.WebTV.events.on('channel:clicked', (event) => {
                        const channelId = event.id;
                        const now = Date.now();
                        const cached = window.__webtvChannelCache[channelId];

                        if (cached && (now - cached) < 500) {
                            console.log('Ignored duplicate channel:clicked for ' + channelId);
                            return;
                        }

                        window.__webtvChannelCache[channelId] = now;
                        console.log('Dispatching channel:clicked for ' + channelId);
                        WebTVBridge.onChannelClicked(JSON.stringify(event));
                    });

                    window.WebTV.events.on('player:opened', (event) => {
                        WebTVBridge.onPlayerOpened(JSON.stringify(event));
                    });

                    window.WebTV.events.on('player:closed', (event) => {
                        WebTVBridge.onPlayerClosed(JSON.stringify(event));
                    });

                    window.WebTV.events.on('script:retrieved', (event) => {
                        WebTVBridge.onScriptRetrieved(JSON.stringify(event));
                    });

                    window.WebTV.events.on('search:changed', (event) => {
                        WebTVBridge.onSearchChanged(JSON.stringify(event));
                    });

                    window.WebTV.events.on('category:changed', (event) => {
                        WebTVBridge.onCategoryChanged(JSON.stringify(event));
                    });

                    window.WebTV.events.on('navigated:home', (event) => {
                        WebTVBridge.onNavigatedHome(JSON.stringify(event));
                    });

window.WebTV.events.on('scripts:preloaded', (event) => {
                        WebTVBridge.onScriptsPreloaded(JSON.stringify(event));
                    });

                    window.WebTV.events.on('scripts:loaded', (event) => {
                        WebTVBridge.onScriptsLoaded(JSON.stringify(event));
                    });

                    window.__webtvListenersActive = true;
                    WebTVBridge.onListenersReady();
                    console.log('[WebTV] Listeners installed successfully');
                }

                tryInstall();
            })();
        """.trimIndent()

        webView.evaluateJavascript(guardScript) { value ->
            WebTVLog.d("Main", "Guard script injected: $value")
            listenerGuardInstalled = true
        }
    }

    fun injectScriptsForChannel(channelId: String, url: String) {
        WebTVLog.d("Main", "Player opened for channel $channelId, URL: $url")
        if (preloadedScriptsPayload != null) {
            injectPreloadedScripts()
        } else {
            WebTVLog.d("Main", "No preloaded scripts available for channel: $channelId")
        }
    }

    fun cachePreloadedScriptsForUrl(url: String, payload: String) {
        preloadedScriptsPayload = payload
        WebTVLog.d("Main", "Preloaded scripts cached for pending injection: $url")
    }

    private fun injectControlScript() {
        if (activeChannelId == null) {
            WebTVLog.d("Main", "No active channel to inject control script")
            return
        }

        val script = """
            (function() {
                window.__webtvActiveChannelId = '$activeChannelId';
                window.__webtvActiveChannelName = '$activeChannelName';
                window.__webtvBaseUrl = '$START_URL';
                console.log('[WebTV] Active channel set:', window.__webtvActiveChannelId, window.__webtvActiveChannelName);
            })()
        """.trimIndent()

        WebTVLog.d("Main", "Injecting control script for channel: $activeChannelId")
        scriptInjector?.injectScriptRaw(script, "ControlScript") { success ->
            if (success) {
                WebTVLog.d("Main", "Control script injected successfully")
                injectWidgetData()
                injectWidgetBundle()
            } else {
                WebTVLog.e("Main", "Failed to inject control script")
            }
        }
    }

    private fun injectWidgetBundle() {
        if (activeChannelId == null) return
        try {
            val code = assets.open("scripts/webtv-widget.js").bufferedReader().use { it.readText() }
            webView.evaluateJavascript(code, null)
            WebTVLog.d("Main", "Widget bundle injected")
        } catch (e: Exception) {
            WebTVLog.e("Main", "Failed to load widget bundle: ${e.message}")
        }
    }

    private fun injectWidgetData() {
        if (widgetChannelData == null) return
        try {
            val json = JSONObject(widgetChannelData!!)
            val channelsJson = json.getJSONArray("channels").toString()
            webView.evaluateJavascript(
                "window.__webtvWidgetData = {activeChannelId:'$activeChannelId',activeChannelName:'${activeChannelName?.replace("'", "\\'")}',channels:$channelsJson};",
                null
            )
            WebTVLog.d("Main", "Widget data injected")
        } catch (e: Exception) {
            WebTVLog.e("Main", "Failed to inject widget data: ${e.message}")
        }
    }

    private fun injectPreloadedScripts() {
        if (preloadedScriptsPayload == null) {
            WebTVLog.d("Main", "No preloaded scripts to inject")
            return
        }

        WebTVLog.d("Main", "Injecting preloaded scripts")
        scriptInjector?.injectPreloadedScripts(preloadedScriptsPayload!!) { count ->
            WebTVLog.d("Main", "Injected $count preloaded scripts")
            runOnUiThread {
                Toast.makeText(this, "Scripts injetados com sucesso", Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun handleNavigatedHome() {
        val pendingClose = closedChannelPayload
        closedChannelPayload = null

        pendingScriptInjection = null
        clearActiveChannel()
        listenerGuardInstalled = false
        scriptInjector?.clearInjectedScripts()
        preloadedScriptsPayload = null
        scriptInjector?.injectedScriptIds?.clear()
        removeDocumentStartScripts()
        closeNavigationScheduled = false
        WebTVLog.d("Main", "Navigated to home, reset injection state")

        if (pendingClose != null) {
            webView.post { injectChannelCloseEvent(pendingClose) }
        }
    }

    /* ------------------------------------------------------------------ *
     * Pareamento de dispositivos
     * ------------------------------------------------------------------ */

    /** Estado de emparelhamento (eventos apontam para esta Activity). */
    private val pairEvents: PairRuntime.Events = PairRuntime.Events(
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
    private fun onFrontendPage(): Boolean {
        val url = currentPageUrl ?: return false
        return url.startsWith(START_URL)
    }

    /** true quando a pagina ja instalou os listeners do barramento. */
    @Volatile private var pairPageReady: Boolean = false

    private fun startPairing() {
        PairRuntime.events = pairEvents
        PairService.start(this)
        WebTVLog.d("Pair", "Servico de pareamento iniciado com a Activity")
    }

    /** Pagina pronta: identidade, lista e (se houve) o play pendente. */
    fun handlePairListenersReady() {
        pairPageReady = true
        emitPairIdentity()
        emitPairDevices()
        // Na pagina do canal nao ha quem escute `pair:play` - o
        // `consumePendingPairPlay` so entrega na grade (URL da v2).
        consumePendingPairPlay()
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

    /** Empurra a lista de pareados para a pagina. */
    fun emitPairDevices() {
        if (!pairPageReady) return
        val devices = PairRuntime.server?.devicesPayload() ?: JSONArray()
        evalPairEvent("pair:devices", JSONObject().put("devices", devices))
    }

    fun emitPairIdentity() {
        if (!pairPageReady) return
        val store = SharedPrefsPairStore(this)
        evalPairEvent(
            "pair:identity",
            PairJson.identity(store.ownCode, store.ownName),
        )
    }

    fun emitPairPlay(from: org.json.JSONObject, channel: org.json.JSONObject) {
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
        WebTVLog.d("Pair", "Play com canal aberto: voltando para a grade")
        clearActiveChannel()
        webView.loadUrl(START_URL)
    }

    fun emitPairError(message: String) {
        if (!pairPageReady) return
        evalPairEvent("pair:error", JSONObject().put("message", message))
    }

    /**
     * Emite um evento de pareamento no barramento da pagina.
     *
     * O caminho e o MESMO dos outros eventos Kotlin -> JS:
     * `window.WebTV.events.emit(tipo, payload)`.
     */
    private fun evalPairEvent(type: String, payload: JSONObject) {
        runCatching {
            val script = (
                "(function(){try{" +
                    "window.WebTV&&window.WebTV.events&&" +
                    "window.WebTV.events.emit('$type', $payload)" +
                    "}catch(e){}})();"
                )
            webView.evaluateJavascript(script, null)
        }
    }

    fun clearInjectedScriptsCache() {
        scriptInjector?.clearInjectedScripts()
        removeDocumentStartScripts()
        preloadedScriptsPayload = null
        WebTVLog.d("Main", "Script injection cache cleared")
    }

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
    private fun clearActiveChannel() {
        activeChannelId = null
        activeChannelName = null
        PairRuntime.currentChannel = null
    }

    fun handlePlayerClosed(channelId: String, channelName: String) {
        WebTVLog.d("WebTV", "Player closed via frontend: $channelName (ID: $channelId)")

        val payload = """
            {
                "channelId": "$channelId",
                "channelName": "$channelName",
                "timestamp": ${System.currentTimeMillis()}
            }
        """.trimIndent()

        closedChannelPayload = payload

        clearActiveChannel()

        playCloseAndNavigate()
    }

    fun handleChannelClosed(channelId: String, channelName: String) {
        WebTVLog.d("WebTV", "Canal fechado: $channelName (ID: $channelId)")

        val payload = """
            {
                "channelId": "$channelId",
                "channelName": "$channelName",
                "timestamp": ${System.currentTimeMillis()}
            }
        """.trimIndent()

        closedChannelPayload = payload

        clearActiveChannel()

        playCloseAndNavigate()
    }

    private fun playCloseAndNavigate() {
        playCloseAndNavigateWith(null, null)
    }

    private fun playCloseAndNavigateWith(channelId: String?, channelName: String?) {
        if (closeNavigationScheduled) {
            WebTVLog.d("Main", "Close navigation already scheduled, ignoring duplicate")
            return
        }
        closeNavigationScheduled = true
        val idJson = if (channelId != null) "'${channelId.replace("'", "\\'")}'" else "null"
        val nameJson = if (channelName != null) "'${channelName.replace("'", "\\'")}'" else "null"
        val script = """
            (function(){
                if(window.WebTV&&window.WebTV.events&&typeof window.WebTV.events.emit==='function'){
                    window.WebTV.events.emit('channel:closing',{});
                    window.WebTV.events.emit('player:closed', {
                        channelId: $idJson,
                        channelName: $nameJson,
                        timestamp: Date.now()
                    });
                    console.log('[WebTV] channel:closing + player:closed emitted');
                } else {
                    console.log('[WebTV] WebTV not ready, cannot emit close events');
                }
            })();
        """.trimIndent()
        webView.evaluateJavascript(script, null)
        webView.postDelayed({
            webView.loadUrl(START_URL)
        }, 300)
    }

    private fun resetScriptFlags() {
        val resetScript = """
            (function() {
                window.__webtvScriptAlreadyInjected = false;
                window.__webtvAppBridgeInjected = false;
                window.WebTV = window.WebTV || {};
                window.WebTV.injectedScripts = {};
                console.log('[WebTV] Script flags reset');
            })()
        """.trimIndent()

        webView.evaluateJavascript(resetScript, null)
        WebTVLog.d("WebTV", "Script flags reset before injection")
    }

    private fun injectAppBridgeScript() {
        try {
            val code = assets.open("scripts/appBridge.js").bufferedReader().use { it.readText() }
            webView.evaluateJavascript(code, null)
            WebTVLog.d("WebTV", "AppBridge script injected inline")
        } catch (e: Exception) {
            WebTVLog.e("WebTV", "Failed to load AppBridge script: ${e.message}")
        }
    }

    private fun injectChannelCloseEvent(payload: String) {
        val closeScript = """
            (function() {
                function tryDispatch() {
                    if (typeof window.WebTV === 'undefined' || typeof window.WebTV.events === 'undefined') {
                        setTimeout(tryDispatch, 100);
                        return;
                    }
                    window.WebTV.events.emit('channel:close', $payload);
                    console.log('[WebTV] Emi channel:close on grid:', $payload);
                }
                tryDispatch();
            })();
        """.trimIndent()

        webView.evaluateJavascript(closeScript, null)
        WebTVLog.d("WebTV", "channel:close event injected into grid")
    }

    fun setPendingScriptInjection(channelId: String, channelName: String) {
        pendingScriptInjection = Pair(channelId, channelName)
        WebTVLog.d("Main", "Pending script injection set for: $channelName ($channelId)")
    }

    fun storeChannelScript(channelId: String, scriptId: String, name: String, code: String) {
        channelScripts.getOrPut(channelId) { mutableListOf() }.add(Triple(scriptId, name, code))
    }

    fun storeUrlScript(url: String, scriptId: String, name: String, code: String) {
        urlScripts.getOrPut(url) { mutableListOf() }.add(Triple(scriptId, name, code))
    }

    private fun hostOfUrl(url: String): String? {
        return try {
            java.net.URI(url).host?.lowercase()?.removePrefix("www.")
        } catch (e: Exception) {
            null
        }
    }

    fun storeDomainScript(domain: String, scriptId: String, name: String, code: String) {
        domainScripts.getOrPut(domain) { mutableListOf() }.add(Triple(scriptId, name, code))

        val normalized = domain.lowercase().removePrefix("www.")
        if (RDCANAIS_PLAYER_DOMAINS.contains(normalized) && code.contains(RDCANAIS_SCRIPT_MARKER)) {
            // Registra já no recebimento do gist: o clique no canal navega
            // em seguida e o onPageStarted do parent pode vir depois.
            registerRdcanaisDocumentStartScript(scriptId, name, code)
        }
    }

    /**
     * Procura o script do rdcanais v2 entre os scripts indexados por
     * domínio e registra em document-start para os hosts do player.
     *
     * Sem isso o script injetado no parent não alcança o iframe
     * cross-origin: `evaluateJavascript` só atinge o frame principal.
     */
    private fun ensureRdcanaisDocumentStartScripts() {
        for (domain in RDCANAIS_PLAYER_DOMAINS) {
            val scripts = domainScripts[domain] ?: continue
            for ((scriptId, name, code) in scripts) {
                if (code.contains(RDCANAIS_SCRIPT_MARKER)) {
                    registerRdcanaisDocumentStartScript(scriptId, name, code)
                }
            }
        }
    }

    private fun registerRdcanaisDocumentStartScript(scriptId: String, name: String, code: String) {
        if (documentStartHandlers.containsKey(scriptId)) return

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebTVLog.w("Main", "DOCUMENT_START_SCRIPT indisponível; iframe do rdcanais não receberá o script")
            return
        }

        try {
            val handler = WebViewCompat.addDocumentStartJavaScript(
                webView,
                code,
                RDCANAIS_PLAYER_ORIGINS
            )
            documentStartHandlers[scriptId] = handler
            WebTVLog.d("Main", "Document-start registrado: '$name' ($scriptId) -> $RDCANAIS_PLAYER_ORIGINS")
        } catch (e: Exception) {
            WebTVLog.e("Main", "Falha ao registrar document-start '$name'", e)
        }
    }

    private fun removeDocumentStartScripts() {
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

    private fun injectChannelScripts(url: String) {
        if (activeChannelId == null) return

        val scriptsToInject = mutableListOf<Triple<String, String, String>>()

        channelScripts[activeChannelId]?.let { scriptsToInject.addAll(it) }

        val domain = try {
            java.net.URI(url).host ?: ""
        } catch (e: Exception) { "" }
        if (domain.isNotEmpty()) {
            domainScripts[domain]?.let { scriptsToInject.addAll(it) }
        }

        urlScripts[url]?.let { scriptsToInject.addAll(it) }

        if (scriptsToInject.isEmpty()) {
            WebTVLog.d("Main", "No scripts found for channel=$activeChannelId, url=$url")
            return
        }

        WebTVLog.d("Main", "Injecting ${scriptsToInject.size} scripts for channel=$activeChannelId on $url")
        for ((scriptId, name, code) in scriptsToInject) {
            if (scriptInjector?.injectedScriptIds?.contains(scriptId) == true) {
                WebTVLog.d("Main", "Script already injected: $name, skipping")
                continue
            }
            scriptInjector?.injectedScriptIds?.add(scriptId)

            val escapedCode = code.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n").replace("\r", "")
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

            webView.evaluateJavascript(injectJs) { result ->
                if (result != null && result.contains("success")) {
                    WebTVLog.d("Main", "Script injected: $name")
                } else {
                    WebTVLog.e("Main", "Failed to inject script: $name, result=$result")
                }
            }
        }
    }

    private fun initRamOverlay() {
        val parent = window.decorView.findViewById<ViewGroup>(android.R.id.content)
        if (parent !is FrameLayout) {
            WebTVLog.e("Main", "RAM overlay: root content is not FrameLayout, skipping")
            return
        }

        ramOverlay = TextView(this).apply {
            text = ""
            setTextColor(Color.argb(180, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
            setBackgroundColor(Color.TRANSPARENT)
            val pad = TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 4f, resources.displayMetrics
            ).toInt()
            setPadding(pad, pad, pad, pad)
            isFocusable = false
            isClickable = false
            isLongClickable = false
        }

        val params = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.START
            bottomMargin = TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 8f, resources.displayMetrics
            ).toInt()
            leftMargin = TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 8f, resources.displayMetrics
            ).toInt()
        }

        parent.addView(ramOverlay, params)
        WebTVLog.d("Main", "RAM overlay initialized")
    }

    private fun startRamMonitor() {
        if (ramHandler != null) return
        val rt = Runtime.getRuntime()
        val handler = Handler(Looper.getMainLooper())
        val overlay = ramOverlay ?: return

        val runnable = object : Runnable {
            override fun run() {
                val used = (rt.totalMemory() - rt.freeMemory()) / (1024 * 1024)
                overlay.text = "${used}MB"
                handler.postDelayed(this, 500)
            }
        }

        ramHandler = handler
        ramUpdateRunnable = runnable
        handler.post(runnable)
        WebTVLog.d("Main", "RAM monitor started")
    }

    private fun stopRamMonitor() {
        val r = ramUpdateRunnable
        if (r != null) {
            ramHandler?.removeCallbacks(r)
            ramUpdateRunnable = null
        }
        ramHandler = null
        if (ramOverlay != null) {
            ramOverlay!!.text = ""
        }
        WebTVLog.d("Main", "RAM monitor stopped")
    }
}
