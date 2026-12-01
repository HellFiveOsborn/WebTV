package com.webtv.pair

import org.json.JSONObject

/**
 * Ponte de pareamento do desktop: o que o JavaScript chama.
 *
 * ## Por que aqui e nao na `WebTVBridge` do Android
 *
 * O WebView2 NAO injeta objetos Java na pagina (ao contrario do
 * `addJavascriptInterface` do Android). O canal oficial e o
 * `window.chrome.webview.postMessage`, que e ASSINCRONO e sem retorno.
 *
 * A pagina (frontend v2) chama `window.WebTVBridge.pairGetCode()` e
 * espera o JSON de volta. No Android isso volta na hora (retorno da
 * chamada); no desktop volta por Promise (o shim registra a Promise e
 * o host a resolve por `window.__webtvPairResolve(id, json)`).
 *
 * O frontend aguenta os dois porque FAZ `await` do resultado - e
 * `await` de um valor que ja e string resolve imediatamente.
 *
 * Este objeto e a implementacao dos 5 metodos; quem resolve a Promise
 * e a `WebView2Wrapper` (que tem o motor para executar o JS).
 */
object DesktopPairBridge {

    /** Store do desktop (arquivo JSON na pasta do usuario). */
    val store: PairStore = DesktopPairStore()

    /** O servidor local (mesmo codigo do Android). */
    val server: PairServer = PairServer(
        store = store,
        deviceName = { store.ownName },
        // O canal aberto vem do controller (quem tem a sessao); com a
        // janela sem canal, null - grade.
        channelName = { PairRuntime.currentChannel },
        log = { source, message -> com.webtv.WebTVLog.d(source, message) },
        onDevicesChanged = { PairRuntime.events?.onDevices?.invoke() },
        onPlay = { from, channel -> deliverPlay(from, channel) },
    )

    fun start() {
        server.start()
        com.webtv.WebTVLog.d("Pair", "Servidor desktop iniciado (codigo ${store.ownCode})")
    }

    fun stop() {
        server.stop()
    }

    /**
     * Executa um metodo e devolve o JSON da resposta.
     *
     * @param method nome do metodo (pairGetCode, pairConnect, ...)
     * @param argsJson argumentos em JSON (ex.: `["123456"]`)
     */
    fun invoke(method: String, argsJson: String): String {
        val args = runCatching {
            val array = org.json.JSONArray(argsJson)
            (0 until array.length()).map { array.getString(it) }
        }.getOrDefault(emptyList())

        return try {
            when (method) {
                "pairGetCode" ->
                    PairJson.identity(store.ownCode, store.ownName).toString()

                "pairGetDevices" ->
                    server.devicesPayload().toString()

                "pairConnect" -> {
                    val code = normalize(args.firstOrNull())
                    when {
                        code.length != 6 ->
                            PairJson.error("O código tem 6 dígitos.").toString()
                        code == store.ownCode ->
                            PairJson.error("Esse é o código deste dispositivo.").toString()
                        else -> server.connectByCode(code).first.toString()
                    }
                }

                "pairRemove" -> {
                    val code = normalize(args.firstOrNull())
                    store.removePeer(code)
                    server.notifyDevices()
                    PairJson.ok(server.devicesPayload()).toString()
                }

                "pairTransmit" -> {
                    val code = normalize(args.firstOrNull())
                    val channel = JSONObject(args.getOrNull(1) ?: "")
                    server.transmit(code, channel).toString()
                }

                else -> PairJson.error("método desconhecido: $method").toString()
            }
        } catch (e: Exception) {
            com.webtv.WebTVLog.e("Pair", "Falha no bridge: ${e.message}", e)
            PairJson.error("Falha no app: ${e.message}").toString()
        }
    }

    private fun normalize(raw: String?): String = raw?.filter { it.isDigit() } ?: ""

    /**
     * Play recebido (canal de outro dispositivo).
     *
     * Com a janela aberta, entrega para o controller emitir na pagina.
     * Com a janela fechada... o desktop nao tem servico: o app precisa
     * estar aberto para receber (decisao do projeto para o desktop).
     */
    private fun deliverPlay(from: JSONObject, channel: JSONObject) {
        PairRuntime.events?.onPlay?.invoke(from, channel)
    }
}