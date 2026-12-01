package com.webtv

import android.webkit.JavascriptInterface
import com.webtv.pair.DeviceEntry
import com.webtv.pair.PairJson
import com.webtv.pair.PairRuntime
import com.webtv.pair.PairService
import com.webtv.pair.SharedPrefsPairStore
import org.json.JSONArray
import org.json.JSONObject

class WebTVBridge(private val activity: MainActivity) {

    @JavascriptInterface
    fun onAppLoaded(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val channels = json.optInt("channels", 0)
                val categories = json.optInt("categories", 0)
                WebTVLog.d("Bridge", "App loaded: $channels channels, $categories categories")
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing app:loaded payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onListenersReady() {
        activity.runOnUiThread {
            WebTVLog.d("Bridge", "Event listeners injected and ready")
            // Pagina pronta: o pareamento entrega a identidade e a
            // lista (e o play que chegou com o app fechado).
            activity.handlePairListenersReady()
        }
    }

    @JavascriptInterface
    fun onChannelClicked(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val id = json.getString("id")
                val name = json.getString("name")
                val type = json.getString("type")
                WebTVLog.d("Bridge", "Channel clicked: $name (ID: $id, type: $type)")
                activity.setCurrentChannel(id, name)
                if (type == "redirect" || type == "mixed") {
                    WebTVLog.d("Bridge", "Redirect/mixed channel detected, will inject scripts when URL loads")
                    activity.setPendingScriptInjection(id, name)
                }
                if (json.has("channels")) {
                    activity.storeWidgetData(payload)
                }
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing channel:clicked payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onPlayerOpened(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val channelId = json.getString("channelId")
                val channelName = json.getString("channelName")
                val url = json.getString("url")
                WebTVLog.d("Bridge", "Player opened: $channelName - $url")
                activity.injectScriptsForChannel(channelId, url)
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing player:opened payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onPlayerError(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                WebTVLog.e("Bridge", "Player error: ${json.optString("message", "Unknown")}")
                activity.clearInjectedScriptsCache()
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing player:error payload", e)
                activity.clearInjectedScriptsCache()
            }
        }
    }

    @JavascriptInterface
    fun onScriptsPreloaded(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val url = json.getString("url")
                val scriptsArray = json.getJSONArray("scripts")
                WebTVLog.d("Bridge", "Scripts preloaded for URL: $url, count: ${scriptsArray.length()}")
                activity.cachePreloadedScriptsForUrl(url, payload)
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing scripts:preloaded payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onScriptsLoaded(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val scriptsArray = json.getJSONArray("scripts")
                val count = scriptsArray.length()
                WebTVLog.d("Bridge", "Scripts loaded: $count scripts received")

                for (i in 0 until count) {
                    val scriptObj = scriptsArray.getJSONObject(i)
                    val scriptId = scriptObj.getString("id")
                    val name = scriptObj.optString("name", "unnamed")
                    val code = scriptObj.getString("code")
                    val channelIds = scriptObj.optJSONArray("channelIds")

                    if (channelIds != null) {
                        for (j in 0 until channelIds.length()) {
                            val channelId = channelIds.getString(j)
                            activity.storeChannelScript(channelId, scriptId, name, code)
                        }
                    }

                    val urls = scriptObj.optJSONArray("urls")
                    if (urls != null) {
                        for (j in 0 until urls.length()) {
                            val url = urls.getString(j)
                            activity.storeUrlScript(url, scriptId, name, code)
                        }
                    }

                    val domains = scriptObj.optJSONArray("domains")
                    if (domains != null) {
                        for (j in 0 until domains.length()) {
                            val domain = domains.getString(j)
                            activity.storeDomainScript(domain, scriptId, name, code)
                        }
                    }
                }

                WebTVLog.d("Bridge", "Scripts loaded: indexed $count scripts by channel/url/domain")
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing scripts:loaded payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onScriptRetrieved(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val url = json.getString("url")
                val count = json.optInt("count", 0)
                WebTVLog.d("Bridge", "Scripts retrieved for $url: $count scripts")
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing script:retrieved payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onNavigatedHome(payload: String) {
        activity.runOnUiThread {
            WebTVLog.d("Bridge", "Navigated to home")
            activity.handleNavigatedHome()
        }
    }

    @JavascriptInterface
    fun onSearchChanged(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val query = json.getString("query")
                WebTVLog.d("Bridge", "Search changed: $query")
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing search:changed payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onCategoryChanged(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val categoryId = json.optString("categoryId", "null")
                val categoryName = json.getString("categoryName")
                WebTVLog.d("Bridge", "Category changed: $categoryName ($categoryId)")
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing category:changed payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onFocusChanged(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                WebTVLog.d("Bridge", "Focus changed: $json")
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing focus:changed payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onPlayerClosed(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val channelId = json.getString("channelId")
                val channelName = json.getString("channelName")
                WebTVLog.d("Bridge", "Player closed: $channelName (ID: $channelId)")
                activity.handlePlayerClosed(channelId, channelName)
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing player:closed payload", e)
            }
        }
    }

    @JavascriptInterface
    fun onChannelClosed(payload: String) {
        activity.runOnUiThread {
            try {
                val json = JSONObject(payload)
                val channelId = json.getString("channelId")
                val channelName = json.getString("channelName")
                WebTVLog.d("Bridge", "Channel closed: $channelName (ID: $channelId)")
                activity.handleChannelClosed(channelId, channelName)
            } catch (e: Exception) {
                WebTVLog.e("Bridge", "Error parsing channel:close payload", e)
            }
        }
    }

    /* ------------------------------------------------------------------ *
     * Pareamento de dispositivos (comunicacao LAN).
     *
     * Diferente dos `onXxx` acima (eventos do barramento), estes sao
     * PERGUNTAS: o JavaScript chama e recebe JSON na hora. Rodam em
     * thread de background (a do JavaScript) - o que permite esperar
     * a rede sem travar a interface.
     *
     * A logica que os consome esta no frontend (`lib/pairing.ts`).
     * ------------------------------------------------------------------ */

    /** `{code, name}` deste dispositivo. */
    @JavascriptInterface
    fun pairGetCode(): String = pairCall {
        val store = SharedPrefsPairStore(activity)
        PairJson.identity(store.ownCode, store.ownName).toString()
    }

    /**
     * Lista de pareados, ja com `online` (presenca).
     *
     * Sem o servico no ar a lista sai da store, com `online: false` -
     * a presenca e informacao do servidor, nao do armazenamento.
     */
    @JavascriptInterface
    fun pairGetDevices(): String = pairCall {
        val server = PairRuntime.server
        if (server != null) {
            server.devicesPayload().toString()
        } else {
            val store = SharedPrefsPairStore(activity)
            val entries = store.peers.map { (code, name) ->
                DeviceEntry(code = code, name = name, online = false)
            }
            PairJson.devices(entries).toString()
        }
    }

    /**
     * Pareia com o codigo digitado.
     *
     * Sem servidor no ar, inicia o servico e explica o que houve: a
     * proxima tentativa (um toque) ja encontra o servidor de pe.
     */
    @JavascriptInterface
    fun pairConnect(code: String): String = pairCall {
        val normalized = normalizeCode(code)
        if (normalized.length != 6) {
            return@pairCall PairJson.error("O código tem 6 dígitos.").toString()
        }

        val server = PairRuntime.server
        if (server == null) {
            PairService.start(activity)
            return@pairCall PairJson.error(
                "O servidor de pareamento está iniciando. Toque em Parear novamente.",
            ).toString()
        }

        if (normalized == SharedPrefsPairStore(activity).ownCode) {
            return@pairCall PairJson.error("Esse é o código deste dispositivo.").toString()
        }

        val (result, _) = server.connectByCode(normalized)
        result.toString()
    }

    /** Remove um pareado (so deste lado - o outro lado se souber). */
    @JavascriptInterface
    fun pairRemove(code: String): String = pairCall {
        val normalized = normalizeCode(code)
        val store = SharedPrefsPairStore(activity)
        store.removePeer(normalized)
        PairRuntime.server?.notifyDevices()
        val server = PairRuntime.server
        if (server != null) {
            PairJson.ok(server.devicesPayload()).toString()
        } else {
            val entries = store.peers.map { (code, name) ->
                DeviceEntry(code = code, name = name, online = false)
            }
            PairJson.ok(PairJson.devices(entries)).toString()
        }
    }

    /**
     * Transmite um canal para o destino.
     *
     * @param channelJson canal (id/name/url/type)
     */
    @JavascriptInterface
    fun pairTransmit(code: String, channelJson: String): String = pairCall {
        val normalized = normalizeCode(code)
        val channel = runCatching { JSONObject(channelJson) }.getOrNull()
            ?: return@pairCall PairJson.error("Canal inválido.").toString()

        val server = PairRuntime.server
        if (server == null) {
            PairService.start(activity)
            return@pairCall PairJson.error(
                "O servidor de pareamento está iniciando. Tente novamente.",
            ).toString()
        }

        val result = server.transmit(normalized, channel)
        result.toString()
    }

    /** Codigo -> digitos (a defesa precisa existir dos dois lados). */
    private fun normalizeCode(raw: String): String =
        raw.filter { it.isDigit() }

    /** Nenhum metodo de pareamento pode derrubar a pagina com excecao. */
    private fun pairCall(block: () -> String): String =
        try {
            block()
        } catch (e: Exception) {
            WebTVLog.e("Pair", "Falha no bridge: ${e.message}", e)
            PairJson.error("Falha no app: ${e.message}").toString()
        }
}
