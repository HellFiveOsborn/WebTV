package com.webtv.pair

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URL

/**
 * Servidor local de pareamento.
 *
 * Roda em TRES threads:
 *
 *   1. **beacon** - anuncia `webtv-here` em broadcast a cada 2s
 *      (com o canal aberto, quando ha um);
 *   2. **listen** - ouve a porta UDP: beacons dos outros alimentam a
 *      tabela de presenca (codigo -> ip/canal), e um `webtv-find` com o
 *      nosso codigo e respondido na hora;
 *   3. **http** - `POST /pair` (parear), `POST /play` (transmitir
 *      canal) e `GET /ping` (diagnostico).
 *
 * ## Por que o par nao guarda IP
 *
 * A lista guarda so o CODIGO. Toda acao (parear, transmitir) resolve
 * o IP pela tabela de presenca (ou por um `webtv-find` sob demanda).
 * Roteador que troca o IP por DHCP nao quebra nada, e o ponto
 * verde/vermelho da lista e exatamente esta tabela.
 *
 * ## Limites conhecidos (de proposito)
 *
 * - A descoberta depende de BROADCAST na sub-rede: roteador com
 *   "isolamento de clientes"/AP isolation bloqueia. Nao ha saida sem
 *   servidor externo, e a decisao do projeto foi nao ter servidor
 *   externo.
 * - Comunicação em texto puro (HTTP): e uma rede local, entre
 *   aparelhos que se parearam com um codigo de 6 digitos.
 */
class PairServer(
    private val store: PairStore,
    private val deviceName: () -> String,
    /**
     * Canal aberto neste dispositivo (null = nenhum).
     *
     * Vai no beacon: e o que os OUTROS aparelhos mostram na lista de
     * destinos ("assistindo X"). Quem sabe o canal aberto e quem tem
     * a sessao (a Activity/controller), nao o servidor - por isso um
     * lambda e nao um campo.
     */
    private val channelName: () -> String?,
    private val log: (String, String) -> Unit,
    /** A lista de pareados/o estado de presenca mudou: a tela rele. */
    private val onDevicesChanged: () -> Unit,
    /** Chegou um "transmitir para" (canal de outro dispositivo). */
    private val onPlay: (from: JSONObject, channel: JSONObject) -> Unit,
) {

    @Volatile private var running = false

    private var beaconSocket: DatagramSocket? = null
    private var listenSocket: DatagramSocket? = null
    private var httpSocket: ServerSocket? = null

    /** codigo -> ultima presenca vista. */
    private val presence = LinkedHashMap<String, Presence>()

    /**
     * Assinatura do que a lista mostra, na ultima notificacao:
     * codigo -> canal (so dos PARES online).
     *
     * Guardar a assinatura inteira (e nao so o conjunto de online)
     * faz a tela atualizar tambem quando um aparelho TROCA de canal:
     * sem isso, o nome do canal so apareceria quando outro dispositivo
     * entrasse ou saisse da rede.
     */
    private var lastDevicesSignature: Map<String, String?> = emptyMap()

    fun isRunning(): Boolean = running

    fun start() {
        if (running) return
        running = true

        Thread({ beaconLoop() }, "pair-beacon").apply { isDaemon = true }.start()
        Thread({ listenLoop() }, "pair-listen").apply { isDaemon = true }.start()
        Thread({ httpLoop() }, "pair-http").apply { isDaemon = true }.start()

        log("Pair", "Servidor iniciado (udp ${PairProtocol.DISCOVERY_PORT}, http ${PairProtocol.HTTP_PORT}, codigo ${store.ownCode})")
    }

    fun stop() {
        running = false
        runCatching { beaconSocket?.close() }
        runCatching { listenSocket?.close() }
        runCatching { httpSocket?.close() }
        log("Pair", "Servidor parado")
    }

    /* ------------------------------------------------------------------ *
     * Presenca
     * ------------------------------------------------------------------ */

    /** Presenca de um codigo, se o beacon estiver em dia. */
    @Synchronized
    fun presenceOf(code: String): Presence? {
        val seen = presence[code] ?: return null
        val age = System.currentTimeMillis() - seen.lastSeen
        if (age > PairProtocol.PRESENCE_TIMEOUT_MS) return null
        return seen
    }

    @Synchronized
    private fun rememberSeen(code: String, entry: Presence) {
        presence[code] = entry
        val stale = System.currentTimeMillis() - PairProtocol.PRESENCE_TIMEOUT_MS
        presence.values.removeAll { it.lastSeen < stale }
        notifyIfDevicesChanged()
    }

    /**
     * Notifica a tela quando muda o que a LISTA mostra.
     *
     * Duas coisas fazem a lista mudar: um par entrou/saiu da rede e
     * um par trocou de canal. As duas estao na assinatura.
     */
    @Synchronized
    private fun notifyIfDevicesChanged() {
        val signature = store.peers.keys.mapNotNull { code ->
            presenceOf(code)?.let { code to it.channel }
        }.toMap()
        if (signature != lastDevicesSignature) {
            lastDevicesSignature = signature
            onDevicesChanged()
        }
    }

    /* ------------------------------------------------------------------ *
     * 1) beacon
     * ------------------------------------------------------------------ */

    private fun beaconLoop() {
        while (running) {
            try {
                val socket = beaconSocket ?: DatagramSocket().apply {
                    broadcast = true
                    beaconSocket = this
                }
                val payload = PairJson.here(store.ownCode, deviceName(), channelName())
                    .toString()
                    .toByteArray()
                for (target in broadcastTargets()) {
                    val packet = DatagramPacket(
                        payload,
                        payload.size,
                        InetAddress.getByName(target),
                        PairProtocol.DISCOVERY_PORT,
                    )
                    runCatching { socket.send(packet) }
                }
            } catch (e: Exception) {
                if (running) log("Pair", "beacon falhou: ${e.message}")
                runCatching { beaconSocket?.close() }
                beaconSocket = null
            }
            Thread.sleep(PairProtocol.BEACON_INTERVAL_MS)
        }
    }

    /**
     * Destinos do beacon: o broadcast geral + o de cada sub-rede local.
     *
     * O endereco de broadcast da sub-rede (ex.: 192.168.0.255) passa por
     * filtros que 255.255.255.255 as vezes nao passa - mandar nos dois
     * custa um pacote.
     */
    private fun broadcastTargets(): List<String> {
        val targets = mutableListOf("255.255.255.255")
        runCatching {
            NetworkInterface.getNetworkInterfaces()?.toList()?.forEach { nif ->
                if (nif.isLoopback || !nif.isUp) return@forEach
                nif.interfaceAddresses?.forEach { addr ->
                    val broadcast = addr.broadcast ?: return@forEach
                    val text = broadcast.hostAddress ?: return@forEach
                    if (!targets.contains(text)) targets.add(text)
                }
            }
        }
        return targets
    }

    /* ------------------------------------------------------------------ *
     * 2) listen (UDP)
     * ------------------------------------------------------------------ */

    private fun listenLoop() {
        while (running) {
            try {
                val socket = listenSocket ?: DatagramSocket(
                    InetSocketAddress(PairProtocol.DISCOVERY_PORT),
                ).apply { listenSocket = this }

                val buffer = ByteArray(2048)
                val packet = DatagramPacket(buffer, buffer.size)
                socket.receive(packet)

                val text = String(packet.data, 0, packet.length)
                val json = runCatching { JSONObject(text) }.getOrNull() ?: continue
                val type = json.optString("t")
                val code = json.optString("code")
                val sender = packet.address.hostAddress ?: continue

                when (type) {
                    PairProtocol.TYPE_HERE -> {
                        // Colisao de codigo: dois aparelhos com o mesmo
                        // numero dariam destino errado. Regenera.
                        if (code == store.ownCode && !isLocalAddress(sender)) {
                            val fresh = PairProtocol.newCode()
                            log("Pair", "Codigo $code em colisao com $sender; novo codigo $fresh")
                            store.ownCode = fresh
                            onDevicesChanged()
                        }
                        rememberSeen(
                            code,
                            Presence(
                                ip = sender,
                                port = json.optInt("port", PairProtocol.HTTP_PORT),
                                name = json.optString("name", ""),
                                lastSeen = System.currentTimeMillis(),
                                // `ch` ausente = dispositivo na grade.
                                channel = PairProtocol.truncateChannel(json.optString("ch")),
                            ),
                        )
                    }

                    PairProtocol.TYPE_FIND -> {
                        if (code != store.ownCode) continue
                        val reply = PairJson.here(store.ownCode, deviceName(), channelName())
                            .toString().toByteArray()
                        val answer = DatagramPacket(
                            reply,
                            reply.size,
                            packet.address,
                            packet.port,
                        )
                        runCatching { socket.send(answer) }
                        log("Pair", "webtv-find de $sender respondido")
                    }
                }
            } catch (e: Exception) {
                if (running && e !is SocketTimeoutException) {
                    log("Pair", "listen falhou: ${e.message}")
                }
                runCatching { listenSocket?.close() }
                listenSocket = null
                Thread.sleep(500)
            }
        }
    }

    private fun isLocalAddress(ip: String): Boolean {
        return runCatching {
            NetworkInterface.getNetworkInterfaces()?.toList()?.any { nif ->
                nif.inetAddresses?.toList()?.any { it.hostAddress == ip } == true
            }
        }.getOrDefault(false) == true
    }

    /* ------------------------------------------------------------------ *
     * 3) HTTP
     * ------------------------------------------------------------------ */

    private fun httpLoop() {
        while (running) {
            try {
                val server = httpSocket ?: ServerSocket().apply {
                    reuseAddress = true
                    bind(InetSocketAddress(PairProtocol.HTTP_PORT))
                    httpSocket = this
                }
                val client = server.accept()
                Thread({ handleHttp(client) }, "pair-http-conn").apply { isDaemon = true }.start()
            } catch (e: Exception) {
                if (running) log("Pair", "http falhou: ${e.message}")
                runCatching { httpSocket?.close() }
                httpSocket = null
                Thread.sleep(500)
            }
        }
    }

    private fun handleHttp(client: Socket) {
        try {
            client.soTimeout = PairProtocol.READ_TIMEOUT_MS
            val reader = BufferedReader(InputStreamReader(client.getInputStream()))
            val requestLine = reader.readLine() ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0]
            val path = parts[1]

            var contentLength = 0
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                if (line.lowercase().startsWith("content-length:")) {
                    contentLength = line.substringAfter(":").trim().toIntOrNull() ?: 0
                }
            }

            val body = if (contentLength > 0) {
                val chars = CharArray(contentLength)
                var read = 0
                while (read < contentLength) {
                    val count = reader.read(chars, read, contentLength - read)
                    if (count < 0) break
                    read += count
                }
                String(chars, 0, read)
            } else {
                ""
            }

            val response = route(method, path, body)
            respond(client, response)
        } catch (e: Exception) {
            log("Pair", "conexao http tratada com erro: ${e.message}")
            runCatching { respond(client, PairJson.error("bad request")) }
        } finally {
            runCatching { client.close() }
        }
    }

    private fun route(method: String, path: String, body: String): JSONObject {
        return when {
            method == "GET" && path == "/ping" ->
                PairJson.here(store.ownCode, deviceName(), channelName())

            method == "POST" && path == "/pair" -> handlePair(body)

            method == "POST" && path == "/play" -> handlePlay(body)

            else -> PairJson.error("not found")
        }
    }

    /**
     * `POST /pair` - o outro dispositivo quer parear comigo.
     *
     * O par entra na minha lista com o nome que ELE declarou (e o nome
     * que aparece para mim). A resposta devolve a minha identidade e a
     * lista atualizada - quem chamou ja sai com os dois lados feitos.
     */
    private fun handlePair(body: String): JSONObject {
        val json = runCatching { JSONObject(body) }.getOrNull()
            ?: return PairJson.error("json invalido")
        val code = json.optString("code")
        val name = json.optString("name", "Dispositivo")

        if (!code.matches(Regex("\\d{6}"))) {
            return PairJson.error("codigo invalido")
        }
        if (code == store.ownCode) {
            return PairJson.error("codigo proprio")
        }

        store.addPeer(code, name)
        log("Pair", "Pareado com $name ($code)")
        notifyDevices()

        val reply = PairJson.here(store.ownCode, deviceName(), channelName())
        reply.put("ok", true)
        reply.put("devices", devicesPayload())
        return reply
    }

    /** `POST /play` - tocar um canal aqui (pedido de outro dispositivo). */
    private fun handlePlay(body: String): JSONObject {
        val json = runCatching { JSONObject(body) }.getOrNull()
            ?: return PairJson.error("json invalido")
        val from = json.optJSONObject("from") ?: JSONObject()
        val channel = json.optJSONObject("channel")
            ?: return PairJson.error("canal ausente")

        log("Pair", "Play recebido de ${from.optString("name")}: ${channel.optString("name")}")

        // A resposta sai antes de abrir: quem enviou nao pode ficar
        // esperando ainterface do destino aparecer.
        onPlay(from, channel)
        return PairJson.ok()
    }

    /* ------------------------------------------------------------------ *
     * Acoes de saida (quem chama e o app local)
     * ------------------------------------------------------------------ */

    /** Lista de pareados com presenca (formato do frontend). */
    @Synchronized
    fun devicesPayload(): org.json.JSONArray {
        val entries = store.peers.map { (code, name) ->
            // OFF (beacon atrasado): `presenceOf` devolve null e a
            // linha fica sem canal - nao ha como saber o que um
            // aparelho fora da rede estava tocando.
            val seen = presenceOf(code)
            DeviceEntry(
                code = code,
                name = name,
                online = seen != null,
                channel = seen?.channel,
            )
        }
        return PairJson.devices(entries)
    }

    /** Empurra a lista para a tela (fora do caminho de rede). */
    fun notifyDevices() {
        onDevicesChanged()
    }

    /**
     * Pareia com um codigo: resolve o destino e chama `POST /pair` la.
     *
     * @return par (ok, lista de pareados) ou (erro) com a mensagem.
     */
    fun connectByCode(code: String): Pair<JSONObject, org.json.JSONArray?> {
        val target = resolve(code)
            ?: return Pair(PairJson.error("Código não encontrado na rede."), null)

        val payload = JSONObject()
            .put("code", store.ownCode)
            .put("name", deviceName())

        return try {
            val response = postJson("http://${target.ip}:${target.port}/pair", payload)
                ?: return Pair(PairJson.error("Sem resposta do dispositivo."), null)

            if (response.optBoolean("ok")) {
                val peerName = response.optString("name", "Dispositivo")
                val peerCode = response.optString("code", code)
                store.addPeer(peerCode, peerName)
                log("Pair", "Pareado com $peerName ($peerCode)")
                Pair(PairJson.ok(devicesPayload()), devicesPayload())
            } else {
                Pair(PairJson.error(response.optString("error", "recusado")), null)
            }
        } catch (e: Exception) {
            log("Pair", "connect falhou: ${e.message}")
            Pair(PairJson.error("Não foi possível conectar: ${e.message}"), null)
        }
    }

    /**
     * Transmite um canal para o destino.
     *
     * @param channelJson canal (id/name/url/type)
     */
    fun transmit(code: String, channelJson: JSONObject): JSONObject {
        val target = resolve(code)
            ?: return PairJson.error("Dispositivo não encontrado na rede.")

        val payload = JSONObject()
            .put(
                "from",
                PairJson.identity(store.ownCode, deviceName()),
            )
            .put("channel", channelJson)

        return try {
            val response = postJson("http://${target.ip}:${target.port}/play", payload)
                ?: return PairJson.error("Sem resposta do dispositivo.")
            if (response.optBoolean("ok") || response.has("t")) {
                PairJson.ok()
            } else {
                PairJson.error(response.optString("error", "recusado"))
            }
        } catch (e: Exception) {
            log("Pair", "transmit falhou: ${e.message}")
            PairJson.error("Não foi possível enviar: ${e.message}")
        }
    }

    /* ------------------------------------------------------------------ *
     * Rede: resolve + POST
     * ------------------------------------------------------------------ */

    /**
     * Resolve o IP de um codigo: primeiro a tabela de presenca, e se o
     * codigo for desconhecido (ou sumiu), pergunta em broadcast.
     *
     * ATENCAO: este metodo nao pode SEGURAR o lock enquanto espera - e
     * justamente o listener (outra thread) que recebe a resposta do
     * `webtv-find` e escreve na tabela. Segurar o lock aqui seria
     * esperar por quem esta preso esperando por mim.
     */
    private fun resolve(code: String): Presence? {
        presenceOf(code)?.let { return it }

        val query = PairJson.find(code).toString().toByteArray()
        val socket = DatagramSocket().apply { broadcast = true }
        try {
            for (target in broadcastTargets()) {
                val packet = DatagramPacket(
                    query,
                    query.size,
                    InetAddress.getByName(target),
                    PairProtocol.DISCOVERY_PORT,
                )
                runCatching { socket.send(packet) }
            }
        } catch (_: Exception) {
            // Sem rede: a resposta e "nao encontrado".
        } finally {
            runCatching { socket.close() }
        }

        val deadline = System.currentTimeMillis() + PairProtocol.FIND_TIMEOUT_MS
        while (System.currentTimeMillis() < deadline) {
            // A resposta chega pelo listener e cai na tabela.
            presenceOf(code)?.let { return it }
            Thread.sleep(100)
        }
        log("Pair", "Codigo $code nao encontrado na rede")
        return null
    }

    /** POST JSON simples (sem dependencia externa). */
    private fun postJson(url: String, payload: JSONObject): JSONObject? {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = PairProtocol.CONNECT_TIMEOUT_MS
            readTimeout = PairProtocol.READ_TIMEOUT_MS
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
        }
        return try {
            connection.outputStream.use { it.write(payload.toString().toByteArray()) }
            val status = connection.responseCode
            val stream = if (status in 200..299) {
                connection.inputStream
            } else {
                connection.errorStream
            }
            val text = stream?.bufferedReader()?.use { it.readText() }
            runCatching { JSONObject(text ?: "") }.getOrNull()
        } finally {
            connection.disconnect()
        }
    }

    private fun respond(client: Socket, payload: JSONObject) {
        val body = payload.toString().toByteArray()
        val head = (
            "HTTP/1.1 200 OK\r\n" +
                "Content-Type: application/json\r\n" +
                "Content-Length: ${body.size}\r\n" +
                "Connection: close\r\n\r\n"
            ).toByteArray()
        val out = client.getOutputStream()
        out.write(head)
        out.write(body)
        out.flush()
    }
}