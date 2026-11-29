package com.webtv

import com.sun.net.httpserver.HttpServer
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.InetSocketAddress
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import javax.imageio.ImageIO

/**
 * Servidor local de imagens do WebTV Desktop.
 *
 * ## Por que existe
 *
 * O WebKit do JavaFX **não decodifica WebP nem AVIF**. Medido em runtime:
 *
 * ```
 * PNG  https://logocanais.pics/imagens/history.png  -> loaded nw=360
 * WebP https://logocanais.pics/imagens/history.webp -> error  nw=0
 * ```
 *
 * O catálogo atual serve 9 logos em `.webp` e 3 em `.avif` (esses últimos
 * ainda retornam 404 no servidor). No navegador normal tudo aparece; no
 * desktop as imagens "somem" — exatamente o sintoma reportado.
 *
 * ## Por que um servidor HTTP local
 *
 * O JavaFX não expõe interceptação de requests (`shouldInterceptRequest`
 * só existe no Android). Duas alternativas foram testadas e **rejeitadas**
 * por medição de runtime:
 *
 *  - **Esquema URL customizado** (`webtvimg://` via `URLStreamHandler`):
 *    o handler era chamado, mas o WebKit congelava esperando o stream —
 *    e enquanto isso, toda a rede da página ficava bloqueada (inclusive
 *    XHR para domínios externos). Sub-recursos via esquema customizado
 *    são inviáveis neste motor.
 *
 *  - **Data URI gerado no browser**: os servidores de imagem não enviam
 *    headers CORS, então `fetch` + canvas falha.
 *
 * Um servidor HTTP em `127.0.0.1` funciona: o WebKit faz a requisição
 * normalmente, decodifica o PNG e o *mixed content* (https -> http local)
 * **não** é bloqueado (verificado: `complete=true nw=120`).
 *
 * ## Fluxo
 *
 *  1. Um shim JS no document-start reescreve `src` de `<img>` com extensão
 *     WebP/AVIF para `http://127.0.0.1:<porta>/img/<hash>.png`.
 *  2. O servidor recebe o pedido, procura a imagem original no cache de
 *     disco; se ainda não estiver, agenda o download/transcodificação.
 *  3. O shim re-tenta a carga até o servidor ter a imagem pronta.
 *
 * O cache em disco sobrevive entre execuções, então a segunda abertura do
 * app já serve tudo do disco.
 */
object LocalImageServer {

    private const val CACHE_MAX_ENTRIES = 160

    @Volatile
    private var server: HttpServer? = null
    private var port: Int = 0

    /** URL original -> PNG convertido (em memória). */
    private val memoryCache = ConcurrentHashMap<String, ByteArray>()

    /** Hash da URL -> URL original (para resolver o path do pedido). */
    private val hashToUrl = ConcurrentHashMap<String, String>()

    /** URL original -> PNG convertido (em disco). */
    private val cacheDir: java.io.File by lazy {
        val base = System.getProperty("java.io.tmpdir") ?: "."
        java.io.File(base, "webtv-desktop-imgcache").apply { mkdirs() }
    }

    /** URLs com download em andamento. */
    private val pending = ConcurrentHashMap.newKeySet<String>()

    /** Bytes de imagem prontos para entrega. */
    private val ready = ConcurrentHashMap<String, ByteArray>()

    /**
     * Inicia o servidor (idempotente) e retorna a porta.
     */
    @Synchronized
    fun start(): Int {
        server?.let { return port }

        val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        http.createContext("/img") { exchange ->
            handleImage(exchange)
        }
        http.executor = Executors.newFixedThreadPool(4) { runnable ->
            Thread(runnable, "webtv-img-http").apply { isDaemon = true }
        }
        http.start()

        server = http
        port = http.address.port
        WebTVLog.d("Main", "Servidor local de imagens iniciado em http://127.0.0.1:$port")
        return port
    }

    /**
     * Para o servidor de imagens.
     *
     * Mesmo motivo do [DesktopAppServer.stop]: o `ServerImpl$Dispatcher`
     * do JDK e um thread nao-daemon e segura a JVM viva.
     */
    @Synchronized
    fun stop() {
        val running = server ?: return
        server = null
        try {
            running.stop(0)
            WebTVLog.d("Main", "Servidor local de imagens parado")
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Falha ao parar o servidor de imagens: ${e.message}")
        }
    }

    /** URL base para as imagens convertidas. */
    fun baseUrl(): String = "http://127.0.0.1:$port/img/"

    /**
     * Registra uma URL original e devolve a URL local equivalente.
     * O download/transcodificação é agendado para uma thread dedicada.
     */
    fun register(originalUrl: String): String {
        val hash = hashOf(originalUrl)
        hashToUrl[hash] = originalUrl
        ready[originalUrl]?.let { return baseUrl() + hash + ".png" }
        scheduleDownload(originalUrl)
        return baseUrl() + hash + ".png"
    }

    private fun handleImage(exchange: com.sun.net.httpserver.HttpExchange) {
        try {
            val path = exchange.requestURI.path ?: ""
            val hash = path.substringAfterLast('/').removeSuffix(".png")

            // Duas formas de pedir a imagem:
            //   /img/<hash>.png  -> URL original resolvida pelo hash (bridge)
            //   /img?u=<url>     -> URL original na propria query (shim inline)
            //
            // A segunda existe porque o shim roda em document-start, antes do
            // bridge Java estar registrado na pagina - e o shim inline nao
            // pode depender do bridge para montar a URL local.
            val fromQuery = queryParam(exchange.requestURI.query, "u")
            val original = fromQuery ?: hashToUrl[hash]

            if (fromQuery != null && hash.isNotEmpty()) {
                hashToUrl[hash] = fromQuery
            }

            val bytes: ByteArray? = when {
                original == null -> null
                else -> {
                    ready[original] ?: diskCache.read(original) ?: failedPlaceholders[original] ?: run {
                        if (!failedUrls.contains(original)) scheduleDownload(original)
                        null
                    }
                }
            }

            exchange.responseHeaders.add("Access-Control-Allow-Origin", "*")
            exchange.responseHeaders.add("Cache-Control", "public, max-age=86400")

            if (bytes == null) {
                // Ainda não pronto: devolve um PNG 1x1. O shim JS re-tenta.
                exchange.responseHeaders.add("Content-Type", "image/png")
                exchange.sendResponseHeaders(200, PLACEHOLDER_PNG.size.toLong())
                exchange.responseBody.use { it.write(PLACEHOLDER_PNG) }
            } else {
                exchange.responseHeaders.add("Content-Type", "image/png")
                exchange.sendResponseHeaders(200, bytes.size.toLong())
                exchange.responseBody.use { it.write(bytes) }
            }
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Erro ao servir imagem: ${e.message}")
            try {
                exchange.sendResponseHeaders(500, -1)
            } catch (_: Throwable) {
            }
        } finally {
            exchange.close()
        }
    }

    /**
     * Baixa a imagem original em thread dedicada e converte para PNG.
     *
     * IMPORTANTE: o download roda fora da thread do WebKit. O WebKit segura
     * um lock de rede do processo enquanto aguarda sub-recursos, e um
     * download iniciado nesse intervalo trava (medido: um download
     * independente que levava 96ms não concluía).
     */
    private fun scheduleDownload(originalUrl: String) {
        if (!pending.add(originalUrl)) return
        if (failedUrls.contains(originalUrl)) {
            pending.remove(originalUrl)
            return
        }

        Thread({
            try {
                val image = ImageIO.read(URL(originalUrl))
                if (image == null) {
                    // Formato que o ImageIO nao decodifica (AVIF, por exemplo).
                    WebTVLog.w("Main", "Formato não suportado por ImageIO: $originalUrl")
                    failedUrls.add(originalUrl)
                    failedPlaceholders[originalUrl] = placeholderFor(originalUrl)
                    return@Thread
                }
                val out = ByteArrayOutputStream()
                ImageIO.write(image, "png", out)
                val bytes = out.toByteArray()
                ready[originalUrl] = bytes
                diskCache.write(originalUrl, bytes)
                evictIfNeeded()
                WebTVLog.d("Main", "Imagem convertida ($originalUrl): ${bytes.size} bytes")
            } catch (e: Throwable) {
                // 404 (arquivo inexistente no CDN) ou rede: serve placeholder.
                WebTVLog.w("Main", "Falha ao carregar imagem $originalUrl: ${e.message}")
                failedUrls.add(originalUrl)
                failedPlaceholders[originalUrl] = placeholderFor(originalUrl)
            } finally {
                pending.remove(originalUrl)
            }
        }, "webtv-img-dl").apply { isDaemon = true }.start()
    }

    private val failedUrls = ConcurrentHashMap.newKeySet<String>()

    /** Placeholder gerado para as URLs que falharam (404 no origem, AVIF, ...). */
    private val failedPlaceholders = ConcurrentHashMap<String, ByteArray>()

    /**
     * Gera um PNG de placeholder com as iniciais do canal.
     *
     * ## Por que
     *
     * Algumas imagens do catálogo **não existem no servidor de origem**
     * (ex.: `sportynet.avif` responde 404). Sem isso, o `<img>` ficaria
     * quebrado (naturalWidth=0) e o shim JS cairia no fallback do
     * placehold.co — que leva ~22 s para aparecer (10 tentativas com
     * backoff). Servindo o placeholder direto do servidor local, o card
     * já mostra o logo sintético na primeira pintura.
     */
    private fun placeholderFor(originalUrl: String): ByteArray {
        val fileName = originalUrl.substringAfterLast('/').substringBefore('?')
            .substringBeforeLast('.')
        val parts = fileName.split(Regex("[^A-Za-z0-9]+")).filter { it.isNotEmpty() }
        val initials = parts.take(2).joinToString("") { it.first().uppercase() }
            .ifEmpty { "TV" }
        return try {
            val image = BufferedImage(300, 200, BufferedImage.TYPE_INT_RGB)
            val g = image.createGraphics()
            try {
                g.color = java.awt.Color(0x1E, 0x1E, 0x1E)
                g.fillRect(0, 0, 300, 200)
                g.color = java.awt.Color(0x3B, 0x82, 0xF6)
                g.font = java.awt.Font("SansSerif", java.awt.Font.BOLD, 84)
                val metrics = g.fontMetrics
                val x = (300 - metrics.stringWidth(initials)) / 2
                val y = (200 - metrics.height) / 2 + metrics.ascent
                g.drawString(initials, x, y)
            } finally {
                g.dispose()
            }
            val out = ByteArrayOutputStream()
            ImageIO.write(image, "png", out)
            out.toByteArray()
        } catch (_: Throwable) {
            PLACEHOLDER_PNG
        }
    }

    private fun evictIfNeeded() {
        if (ready.size <= CACHE_MAX_ENTRIES) return
        val oldest = ready.keys.firstOrNull()
        if (oldest != null) ready.remove(oldest)
    }

    /**
     * Le um parametro da query string.
     *
     * Usado no modo `/img?u=<url original>`: o shim inline manda a URL
     * original direto na query, sem depender do bridge Java (que so existe
     * depois que a pagina carregou).
     */
    private fun queryParam(query: String?, name: String): String? {
        if (query.isNullOrEmpty()) return null
        for (part in query.split('&')) {
            val eq = part.indexOf('=')
            if (eq <= 0) continue
            if (part.substring(0, eq) != name) continue
            return try {
                java.net.URLDecoder.decode(part.substring(eq + 1), "UTF-8")
            } catch (_: Throwable) {
                part.substring(eq + 1)
            }
        }
        return null
    }

    private fun hashOf(url: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(url.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }.take(32)
    }

    private object diskCache {
        fun fileFor(url: String): java.io.File =
            java.io.File(cacheDir, hashOf(url) + ".png")

        fun read(url: String): ByteArray? {
            val file = fileFor(url)
            if (!file.isFile) return null
            return try {
                file.readBytes()
            } catch (_: Throwable) {
                null
            }
        }

        fun write(url: String, bytes: ByteArray) {
            try {
                fileFor(url).writeBytes(bytes)
            } catch (_: Throwable) {
            }
        }
    }

    /** PNG 1x1 transparente — resposta provisória enquanto o download roda. */
    private val PLACEHOLDER_PNG = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4.toByte(),
        0x89.toByte(), 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41,
        0x54, 0x78, 0x9C.toByte(), 0x63, 0x00, 0x01, 0x00, 0x00,
        0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4.toByte(), 0x00,
        0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE.toByte(),
        0x42, 0x60, 0x82.toByte()
    )
}
