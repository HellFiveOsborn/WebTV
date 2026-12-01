package com.webtv.pair

import org.json.JSONObject

/**
 * Cola entre o servico (que possui o servidor), a Activity (que tem o
 * WebView) e a bridge (que o JavaScript chama).
 *
 * Um `object` de proposito: o servico sobrevive a Activity, e a bridge
 * precisa falar com o MESMO servidor enquanto ele existir.
 */
object PairRuntime {

    /** O servidor em execucao (null = servico parado). */
    @Volatile
    var server: PairServer? = null

    /**
     * Ouvintes de saida para a pagina (a Activity preenche).
     *
     * @param onDevices lista/presenca mudou
     * @param onIdentity identidade deste dispositivo
     * @param onPlay chegou um "transmitir para" (canal)
     * @param onError falha de pareamento/transmissao
     */
    class Events(
        val onDevices: () -> Unit,
        val onIdentity: () -> Unit,
        val onPlay: (from: JSONObject, channel: JSONObject) -> Unit,
        val onError: (String) -> Unit,
    )

    @Volatile
    var events: Events? = null

    /**
     * Play recebido com a Activity morta (app fechado).
     *
     * O servico guarda aqui e a Activity consome quando abrir - ver
     * `MainActivity.consumePendingPairPlay`.
     */
    @Volatile
    var pendingPlay: Pair<JSONObject, JSONObject>? = null

    /**
     * Nome do canal ABERTO neste dispositivo (null = nenhum).
     *
     * Quem preenche e quem tem a sessao do canal (a Activity no
     * Android, o controller no desktop) - o servidor so le, no beacon.
     * E o que permite aos outros aparelhos mostrar "assistindo X" na
     * lista de destinos do menu "Transmitir para".
     */
    @Volatile
    var currentChannel: String? = null
}