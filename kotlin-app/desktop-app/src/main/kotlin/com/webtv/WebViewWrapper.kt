package com.webtv

/**
 * Abstração do motor WebView desktop. Espelha as operações usadas pelo
 * BaseWebTVController no Android (evaluateJavascript, loadUrl, ciclo de vida,
 * deduplicação de scripts injetados).
 */
interface WebViewWrapper {
    /** IDs dos scripts já injetados (deduplicação, como no Android). */
    val injectedScriptIds: MutableSet<String>

    /** Executa JS no frame principal e devolve o resultado (string JSON). */
    fun evaluateJavascript(script: String, callback: ((String?) -> Unit)? = null)

    /** Navega para a URL. */
    fun loadUrl(url: String)

    /** URL atual do frame principal. */
    fun currentUrl(): String?

    /** Bloqueia/permita navegação. Mesma semântica do shouldOverrideUrlLoading. */
    fun setNavigationBlocker(blocker: (String) -> Boolean)

    /** Registra um script para rodar no document-start de certas origens. */
    fun addDocumentStartScript(
        scriptId: String,
        code: String,
        origins: Set<String>
    ): DocumentStartHandler

    /** Injeta script em todos os frames (inclusive cross-origin) cuja URL casa. */
    fun injectScriptIntoFrames(code: String, urlFilter: (String) -> Boolean)

    fun clearCache()
    fun destroy()
    fun onPause()
    fun onResume()
    fun pauseTimers()
    fun resumeTimers()
    fun saveState(): Any?
    fun restoreState(state: Any?)
}

/** Script indexado vindo do Events API (scripts:loaded). */
data class ScriptInfo(
    val id: String,
    val name: String,
    val code: String,
    val channelIds: List<String> = emptyList(),
    val urls: List<String> = emptyList(),
    val domains: List<String> = emptyList()
)
