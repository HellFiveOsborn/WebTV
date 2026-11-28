package com.webtv

import com.webtv.win32.UiDispatcher
import org.json.JSONArray
import org.json.JSONObject
import java.util.Timer
import kotlin.concurrent.schedule

/**
 * Controlador concreto do desktop. Implementa as pontas plataforma-específicas do
 * BaseWebTVController e faz a ponte com o bridge JS (via `postMessage` do
 * WebView2 - ver `WebView2Wrapper`).
 */
class DesktopController(webView: WebView2Wrapper) : BaseWebTVController(webView) {

    private val desktopView = webView

    init {
        // Liga os callbacks de ciclo de vida do WebView ao controller.
        desktopView.onPageStarted = { url -> onPageStarted(url) }
        desktopView.onPageFinished = { url -> onPageFinished(url) }
        desktopView.setNavigationBlocker { url -> onUrlOverrideLoading(url) }
    }

    override fun runOnUiThread(action: () -> Unit) {
        UiDispatcher.run(action)
    }

    override fun postDelayed(action: () -> Unit, delayMillis: Long) {
        Timer("webtv-delay", true).schedule(delayMillis) {
            UiDispatcher.post(action)
        }
    }

    override fun showExitDialog() {
        // Confirmação de saída (equivalente ao "double back" do Android).
        runOnUiThread {
            val answer = com.webtv.win32.Win32.user32.MessageBoxW(
                null,
                com.sun.jna.WString("Sair do WebTV?"),
                com.sun.jna.WString("WebTV"),
                com.webtv.win32.Win32.MB_YESNO or com.webtv.win32.Win32.MB_ICONQUESTION,
            )
            if (answer == com.webtv.win32.Win32.IDYES) {
                WebTVLog.d("Main", "Saída confirmada")
                com.webtv.win32.Win32.user32.PostQuitMessage(0)
            }
        }
    }

    override fun loadAsset(path: String): String {
        val stream = javaClass.getResourceAsStream("/$path")
            ?: throw IllegalStateException("Asset não encontrado: $path")
        return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    }

    override fun loadUrl(url: String) {
        desktopView.loadUrl(url)
    }

    override fun injectPreloadedScriptsInternal(payload: String, callback: ((Int) -> Unit)?) {
        runOnUiThread {
            var injected = 0
            try {
                val scripts = JSONObject(payload).getJSONArray("scripts")
                WebTVLog.d("Inject", "Found ${scripts.length()} preloaded scripts")
                for (i in 0 until scripts.length()) {
                    val s = scripts.getJSONObject(i)
                    val id = s.getString("id")
                    val name = s.optString("name", "unnamed")
                    val code = s.getString("code")
                    if (desktopView.injectedScriptIds.contains(id)) {
                        WebTVLog.d("Inject", "Preloaded script already injected: $name ($id), skipping")
                        continue
                    }
                    // O rdcanais v2 **nao** entra por aqui: no desktop ele e
                    // injetado no document-start (todos os frames) com a
                    // versao embarcada, que e a unica que conhece a
                    // deteccao por DOM (#player[data-c]) necessaria para os
                    // hosts rotativos. Injetar a versao do catalogo depois
                    // apagaria o marcador da nossa e o player ficaria
                    // sem o tratamento de host rotativo.
                    if (isRdcanaisV2(id, code)) {
                        WebTVLog.d("Inject", "Preloaded rdcanais v2 ignorado (injetado no document-start): $name")
                        desktopView.injectedScriptIds.add(id)
                        continue
                    }
                    injectScriptRaw(code, name)
                    desktopView.injectedScriptIds.add(id)
                    injected++
                }
                WebTVLog.d("Inject", "Injected $injected preloaded scripts")
            } catch (e: Exception) {
                WebTVLog.e("Inject", "Error injecting preloaded scripts", e)
            }
            callback?.invoke(injected)
        }
    }

    /** true se o script e o rdcanais v2 (qualquer versao). */
    private fun isRdcanaisV2(scriptId: String, code: String): Boolean =
        scriptId == RDCANAIS_V2_SCRIPT_ID || code.contains(RDCANAIS_V2_MARKER)

    private fun injectScriptRaw(code: String, name: String) {
        val escaped = code.replace("\\", "\\\\").replace("'", "\\'")
            .replace("\n", "\\n").replace("\r", "")
        val js = """
            (function() {
                try {
                    if (typeof window.WebTV === 'undefined') window.WebTV = {};
                    if (!window.WebTV.injectedScripts) window.WebTV.injectedScripts = {};
                    var s = document.createElement('script');
                    s.textContent = '$escaped';
                    (document.body || document.documentElement).appendChild(s);
                    console.log('[ScriptInjector] Main page - script injected: $name');
                    return 'success';
                } catch (e) {
                    console.error('[ScriptInjector] Error injecting $name: ' + e.message);
                    return 'error: ' + e.message;
                }
            })();
        """.trimIndent()
        evaluateJavascript(js) { result ->
            WebTVLog.d("Inject", "Injection result for $name: $result")
        }
    }

    override fun registerRdcanaisDocumentStartScript(scriptId: String, name: String, code: String) {
        if (documentStartHandlers.containsKey(scriptId)) return
        // O desktop embarca a **versão testada** do script (o mesmo arquivo
        // que roda no proxy local). O catálogo (Gist) pode estar defasado -
        // e o rdcanais rotaciona o domínio do player, o que exige a
        // detecção por DOM que o script embarcado já tem.
        val effective = bundledRdcanaisScript() ?: code
        // No WebView2 o document-start é **real**: o script roda antes de
        // qualquer script da página e vale para todos os frames - inclusive
        // o iframe cross-origin do player.
        //
        // E vale para **todos** os frames porque o host do player rotaciona
        // (`temperosdatia.site`, `mastruzcomleite.site`,
        // `queijoquente.click`, ...): filtrar por origem faria o script
        // nunca entrar no player. Quem decide o branch é o próprio script,
        // pelo hostname e pela assinatura do DOM (`#player[data-c]`).
        val handler = desktopView.addDocumentStartScript(scriptId, effective, ALL_ORIGINS)
        documentStartHandlers[scriptId] = handler
        WebTVLog.d("Main", "Document-start registrado (desktop): '$name' ($scriptId) -> todos os frames")
        // O proxy do player precisa do mesmo script para injetar na cópia
        // local do HTML do player (fallback quando o proxy está ativo).
        PlayerProxyServer.setRdcanaisScript(effective)
    }

    /** Cópia embarcada do script rdcanais v2 (recurso do jar). */
    private fun bundledRdcanaisScript(): String? = try {
        javaClass.getResourceAsStream("/scripts/rdcanais-v2-replace-content.js")
            ?.bufferedReader(Charsets.UTF_8)
            ?.use { it.readText() }
            ?.takeIf { it.isNotBlank() }
    } catch (e: Throwable) {
        null
    }

    /**
     * Barra os scripts da v2 que são do player do **EmbedDeCanais** na
     * página do player servida pelo proxy local.
     *
     * ## Por que
     *
     * O "Player Simples (EmbedDeCanais)" da v2 faz
     * `document.documentElement.innerHTML = ...`: ele substitui o documento
     * inteiro pelo player dele. Na página do proxy local isso sequestra o
     * player do rdcanais e a tela fica preta.
     *
     * No Android isso não acontece: lá o script é injetado na **página pai**
     * (`rdcanais.cc/<slug>`), onde o player vive num iframe cross-origin -
     * o script não encontra `<video>` e não sequestra nada.
     *
     * No desktop a página do player pode ser o **top frame** (servida pelo
     * proxy), então o conflito é real. O player correto ali é o script
     * rdcanais v2, que o proxy já injeta inline no HTML.
     */
    override fun shouldInjectScript(
        scriptId: String,
        name: String,
        code: String,
        url: String,
    ): Boolean {
        // Mesmo motivo do `injectPreloadedScriptsInternal`: o rdcanais v2 do
        // catalogo nao pode ser injetado no desktop - a versao embarcada ja
        // roda no document-start de todos os frames.
        if (isRdcanaisV2(scriptId, code)) {
            WebTVLog.d("Main", "Script rdcanais v2 do catalogo ignorado (usa a versao embarcada): $name")
            return false
        }
        if (!PlayerProxyServer.isLocalPlayerPage(url)) return super.shouldInjectScript(scriptId, name, code, url)
        if (EMBEDCANAIS_MARKERS.any { code.contains(it) }) {
            WebTVLog.d("Main", "Script do EmbedDeCanais barrado no player local: $name")
            return false
        }
        return super.shouldInjectScript(scriptId, name, code, url)
    }

    private companion object {
        /**
         * "Todos os frames" - o WebView2 não aceita filtro de origem no
         * `AddScriptToExecuteOnDocumentCreated`, e o host do player
         * rdcanais rotaciona. O script decide sozinho o que fazer em cada
         * frame (pai x player), então não há risco de rodar onde não deve.
         */
        val ALL_ORIGINS: Set<String> = emptySet()

        /** Id do script rdcanais v2 no catalogo. */
        const val RDCANAIS_V2_SCRIPT_ID = "rdcanais-v2"

        /** Marcador global do script rdcanais v2. */
        const val RDCANAIS_V2_MARKER = "__webtv_rdcanais_v2"

        /** Marcadores dos scripts da v2 que reescrevem o player do EmbedDeCanais. */
        val EMBEDCANAIS_MARKERS = listOf(
            "__webtv_embedcanais_simple",
            "__webtvVipBannerRemoved",
        )
    }
}
