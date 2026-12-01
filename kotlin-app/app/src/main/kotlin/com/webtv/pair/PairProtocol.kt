package com.webtv.pair

import org.json.JSONArray
import org.json.JSONObject
import java.security.SecureRandom

/**
 * Contrato do pareamento (comunicacao LAN, sem servidor externo).
 *
 * Duas pecas de rede, ambas LOCAIS:
 *
 *   1. **UDP 47821 (descoberta)**: cada dispositivo anuncia sua
 *      presenca em broadcast a cada 2s (`webtv-here`). Quem digita um
 *      codigo desconhecido pergunta em broadcast (`webtv-find`) e o
 *      dono do codigo responde.
 *   2. **HTTP 47822 (acoes)**: parear (`POST /pair`) e transmitir um
 *      canal (`POST /play`). Texto puro: a API do Android TV nao tem
 *      `com.sun.net.httpserver` publico, e um servidor de tres rotas
 *      nao justifica dependencia.
 *
 * O CODIGO (6 digitos) e a chave de tudo: o par guarda o codigo, nao
 * o IP. O IP e resolvido na hora de agir - assim o pareamento
 * sobrevive a DHCP (roteador que troca o IP) e funciona igual nas
 * faixas de 2.4 GHz e 5 GHz (mesma sub-rede).
 */
object PairProtocol {
    /** Porta UDP dos beacons. */
    const val DISCOVERY_PORT = 47821

    /** Porta HTTP do servidor local. */
    const val HTTP_PORT = 47822

    /** Intervalo entre beacons (ms). */
    const val BEACON_INTERVAL_MS = 2000L

    /**
     * Tempo sem beacon para considerar o dispositivo OFF (ms).
     *
     * 4 beacons perdidos. E o que alimenta o ponto verde/vermelho da
     * lista - e a unica verdade possivel: um aparelho desligado nao
     * pode avisar que desligou.
     */
    const val PRESENCE_TIMEOUT_MS = 8000L

    /** Quanto esperar a resposta de um `webtv-find` (ms). */
    const val FIND_TIMEOUT_MS = 1500L

    /** Time das conexoes HTTP ( Parear / transmitir ). */
    const val CONNECT_TIMEOUT_MS = 2500
    const val READ_TIMEOUT_MS = 3000

    const val TYPE_HERE = "webtv-here"
    const val TYPE_FIND = "webtv-find"

    /**
     * Codigo proprio novo: 6 digitos, comecando em 1.
     *
     * Fica no PROTOCOLO (e nao no store) porque os dois lados precisam
     * dele: o store do Android e o do desktop.
     */
    fun newCode(): String {
        val random = SecureRandom()
        return (100000 + random.nextInt(900000)).toString()
    }

    /**
     * Tamanho maximo do nome do canal no beacon.
     *
     * O beacon e um pacote UDP por dispositivo a cada 2s: um nome
     * gigante viraria lixo na rede. O que cabe aqui e o suficiente
     * para a interface mostrar - e ela corta o resto com CSS.
     */
    const val MAX_CHANNEL_NAME = 40

    /**
     * Nome do canal pronto para o beacon (null = nenhum canal).
     *
     * Aceita o que vier: vazio, espacos, nome maior que o limite.
     */
    fun truncateChannel(name: String?): String? {
        val clean = name?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (clean.length <= MAX_CHANNEL_NAME) return clean
        return clean.take(MAX_CHANNEL_NAME - 1).trimEnd() + "…"
    }
}

/** Um dispositivo visto na rede (pelo beacon). */
data class Presence(
    val ip: String,
    val port: Int,
    val name: String,
    val lastSeen: Long,
    /**
     * Nome do canal ABERTO no dispositivo (null = nenhum).
     *
     * Vem do beacon (campo `ch`): e o que permite aos outros
     * aparelhos mostrar "assistindo X" na lista de destinos.
     */
    val channel: String? = null,
)

/**
 * Uma linha da lista de pareados, no formato que o frontend le.
 *
 * @param channel canal aberto no dispositivo (null = nenhum)
 */
data class DeviceEntry(
    val code: String,
    val name: String,
    val online: Boolean,
    val channel: String? = null,
)

/**
 * Payloads JSON do protocolo, num lugar so.
 *
 * O frontend (`lib/pairing.ts`) le os MESMOS campos - a docs/EVENTS_API.md
 * e o contrato entre os dois lados.
 */
object PairJson {

    /**
     * Beacon `webtv-here`: "estou aqui, e este e o canal que toco".
     *
     * O campo `ch` (canal) e OPCIONAL: so entra quando ha um canal
     * aberto. Um beacon sem `ch` quer dizer "dispositivo na grade" -
     * e a lista de destinos mostra a linha sem canal.
     */
    fun here(
        code: String,
        name: String,
        channel: String? = null,
        port: Int = PairProtocol.HTTP_PORT,
    ): JSONObject =
        JSONObject()
            .put("t", PairProtocol.TYPE_HERE)
            .put("code", code)
            .put("name", name)
            .put("port", port)
            .also { json ->
                val truncated = PairProtocol.truncateChannel(channel)
                if (truncated != null) json.put("ch", truncated)
            }

    fun find(code: String): JSONObject =
        JSONObject()
            .put("t", PairProtocol.TYPE_FIND)
            .put("code", code)

    /** Identidade deste dispositivo. */
    fun identity(code: String, name: String): JSONObject =
        JSONObject().put("code", code).put("name", name)

    /**
     * Lista de pareados com presenca (e o canal que cada um toca).
     *
     * `channel` sai sempre no payload: `null` quando o dispositivo
     * esta na grade. O frontend le `null` como "sem canal".
     */
    fun devices(entries: List<DeviceEntry>): JSONArray {
        val array = JSONArray()
        entries.forEach { entry ->
            array.put(
                JSONObject()
                    .put("code", entry.code)
                    .put("name", entry.name)
                    .put("online", entry.online)
                    .put("channel", entry.channel ?: JSONObject.NULL),
            )
        }
        return array
    }

    fun error(message: String): JSONObject =
        JSONObject().put("ok", false).put("error", message)

    /** Sucesso, com a lista atualizada de pareados (quando houver). */
    fun ok(devices: JSONArray? = null): JSONObject {
        val json = JSONObject().put("ok", true)
        if (devices != null) json.put("devices", devices)
        return json
    }
}