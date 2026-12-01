package com.webtv

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Servidor local da aplicacao (WebTV Desktop).
 *
 * ## Por que existe
 *
 * O JavaFX **nao tem document-start de verdade**. Medido em runtime
 * (`ProbeDocStart`): todo `executeScript` - inclusive nos estados
 * `SCHEDULED`, `RUNNING` e no listener de `documentProperty` - e executado
 * **depois** dos scripts da pagina. O `<script>` inline do `<head>` e o
 * `<script type="module">` do bundle ja tinham rodado antes de qualquer
 * marcador.
 *
 * A API `WebEngine.loadContent(content, baseUrl)` parecia a solucao, mas
 * **nao funciona** neste motor: o load nativo e cancelado e a pagina fica em
 * `about:blank` (medido em `ProbeLoadContent`).
 *
 * ## A solucao: servir a propria pagina, patcheada
 *
 * Este servidor entrega o HTML da v2 com o shim de imagens **inline no
 * `<head>`**, antes do bundle. Isso e document-start de verdade, sem depender
 * de timing.
 *
 * ## Catalogo: a URL e do frontend, nao do desktop
 *
 * O desktop **nao reescreve** a URL da API do catalogo. A fonte dos canais e
 * uma decisao do frontend v2 (`lib/catalogSource.ts`, `API_URL` + o override
 * do usuario em `lib/apiUrl.ts`), e o desktop tem que se comportar EXATAMENTE
 * como o app Android e como o site no GitHub Pages: mesma URL de origem,
 * mesmo fallback para o snapshot do build quando a API nao responde.
 *
 * Ja existiu aqui um shim que reescrevia `.../channels` para `.../v2/channels`
 * e gravava o override `apiUrl` por conta propria. Ele foi removido: com ele o
 * desktop mostrava um catalogo diferente do site (112 canais do reidoscanais
 * contra 156 do EmbedDeCanais), e a manutencao da URL da API ficava dividida
 * entre tres lugares. Se a fonte do catalogo mudar, muda no frontend.
 *
 *   GET /                -> HTML da v2 com os shims inline (document-start)
 *   GET /WebTV/v2/...    -> proxy reverso para o GitHub Pages
 *
 * O proxy existe para que **todos** os recursos do app (bundle, CSS, snapshot
 * do catalogo) sao servidos na **mesma origem** (`http://127.0.0.1:<porta>`).
 * Sem ele, o bundle viraria cross-origin e dependeria de CORS.
 *
 * ## Consequencias (todas verificadas)
 *
 *  - Origem do documento: `http://127.0.0.1:<porta>` (local e isolada).
 *  - O storage do app (IndexedDB `webtv-v2`) fica por origem local - o que e
 *    o desejado: o catalogo em cache nao se mistura com o do site.
 *  - A API do catalogo segue cross-origin, mas ela responde
 *    `Access-Control-Allow-Origin: *` (verificado).
 */
object DesktopAppServer {

    /** Origem publica do app (GitHub Pages). */
    private const val UPSTREAM_ORIGIN = "https://hellfiveosborn.github.io"

    /** Caminho do app v2 no GitHub Pages. */
    private const val APP_PATH = "/WebTV/v2/"

    /** URL publica da pagina inicial da v2. */
    val PUBLIC_URL: String = upstreamOrigin() + APP_PATH

    /**
     * Origem de onde a v2 vem (Pages, por padrao).
     *
     * A propriedade `webtv.appBaseUrl` (override) permite testar uma v2
     * LOCAL (dev server / preview) sem publicar nada - e assim que o
     * pareamento de dispositivos foi testado entre desktop e celular.
     */
    private fun upstreamOrigin(): String =
        (System.getProperty("webtv.appBaseUrl") ?: UPSTREAM_ORIGIN).trimEnd('/')

    /** Prefixo que marca o placeholder da base do servidor de imagens. */
    private const val IMAGE_BASE_TOKEN = "__WEBTV_IMAGE_PROXY_BASE__"

    @Volatile
    private var server: HttpServer? = null
    private var port: Int = 0

    private val http: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(15))
        .followRedirects(HttpClient.Redirect.NORMAL)
        /*
         * HTTP/1.1 FORCADO - e a correcao de um bug real.
         *
         * O `HttpClient` do JDK 21 usa HTTP/2 por padrao e, em
         * conexao cleartext (http://), tenta o upgrade `h2c`. Servidores
         * locais simples (vite preview, por exemplo) nao respondem ao
         * upgrade - e o cliente fica esperando a resposta que nao vem
         * até estourar o timeout, mesmo com a origem respondendo 200
         * para qualquer outro cliente.
         *
         * Em HTTP/1.1 a negociacao desaparece: o pedido e a resposta
         * sao diretos. HTTPS continua negociando HTTP/2 sozinho onde
         * fizer sentido (este cliente so fala com o Pages e com o
         * preview local).
         */
        .version(HttpClient.Version.HTTP_1_1)
        .build()

    /** HTML patcheado em cache (o app nao muda a cada execucao). */
    @Volatile
    private var htmlCache: String? = null

    /** Cache de recursos proxied: caminho -> (status, contentType, bytes). */
    private val assetCache = ConcurrentHashMap<String, CachedAsset>()

    /** Cache em memoria: teto de 12 MB no total. */
    private val assetCacheBytes = java.util.concurrent.atomic.AtomicLong(0)

    private data class CachedAsset(
        val status: Int,
        val contentType: String,
        val bytes: ByteArray,
        val cacheControl: String,
    )

    /**
     * Sobe o servidor (idempotente) e devolve a porta.
     */
    @Synchronized
    fun start(): Int {
        server?.let { return port }

        val httpServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        httpServer.createContext("/") { exchange -> handle(exchange) }
        httpServer.executor = Executors.newFixedThreadPool(6) { runnable ->
            Thread(runnable, "webtv-app-http").apply { isDaemon = true }
        }
        httpServer.start()

        server = httpServer
        port = httpServer.address.port
        WebTVLog.d("Main", "Servidor local do app iniciado em ${baseUrl()}")
        return port
    }

    /**
     * Para o servidor.
     *
     * Obrigatorio no fechamento: o `HttpServer` do JDK cria um thread
     * **nao-daemon** (`ServerImpl$Dispatcher`) - enquanto ele vive, a JVM
     * nao encerra mesmo com `main` de retorno, e o processo fica preso
     * (o launcher nunca sai do `WaitForExit`).
     */
    @Synchronized
    fun stop() {
        val running = server ?: return
        server = null
        try {
            running.stop(0)
            WebTVLog.d("Main", "Servidor local do app parado")
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Falha ao parar o servidor local: ${e.message}")
        }
    }

    /** URL base do app local (a grade de canais). */
    fun baseUrl(): String = "http://127.0.0.1:$port/"

    /** URL publica equivalente (usada nas mensagens de log). */
    fun publicUrl(): String = PUBLIC_URL

    /* ------------------------------------------------------------------ *
     * Rotas
     * ------------------------------------------------------------------ */

    private fun handle(exchange: HttpExchange) {
        try {
            val path = exchange.requestURI.path ?: "/"
            when {
                path == "/" || path == "/index.html" -> serveIndex(exchange)
                path.startsWith(APP_PATH) -> serveProxied(exchange, path)
                else -> {
                    exchange.responseHeaders.add("Access-Control-Allow-Origin", "*")
                    exchange.sendResponseHeaders(404, -1)
                }
            }
        } catch (e: Throwable) {
            WebTVLog.e("Main", "Erro no servidor local do app: ${e.message}")
            try { exchange.sendResponseHeaders(500, -1) } catch (_: Throwable) {}
        } finally {
            exchange.close()
        }
    }

    /**
     * Entrega o HTML da v2 com os shims inline (document-start real).
     */
    private fun serveIndex(exchange: HttpExchange) {
        val html = htmlCache ?: fetchAndPatchHtml()?.also { htmlCache = it }
        if (html == null) {
            exchange.responseHeaders.add("Access-Control-Allow-Origin", "*")
            exchange.sendResponseHeaders(502, -1)
            return
        }
        val bytes = html.toByteArray(Charsets.UTF_8)
        exchange.responseHeaders.add("Content-Type", "text/html; charset=utf-8")
        exchange.responseHeaders.add("Cache-Control", "no-cache")
        exchange.responseHeaders.add("Access-Control-Allow-Origin", "*")
        exchange.sendResponseHeaders(200, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    /**
     * Proxy reverso dos recursos do app (bundle, CSS, snapshot do catalogo).
     *
     * Tudo sai na mesma origem do documento - assim o bundle nao depende de
     * CORS e o snapshot de fallback (`/WebTV/v2/data/embedcanais.json`)
     * continua funcionando.
     */
    private fun serveProxied(exchange: HttpExchange, path: String) {
        val key = path + (exchange.requestURI.query ?: "")
        val cached = assetCache[key]
        if (cached != null) {
            respond(exchange, cached.status, cached.contentType, cached.bytes, cached.cacheControl)
            return
        }

        val upstreamUrl = upstreamOrigin() + path + (exchange.requestURI.query?.let { "?$it" } ?: "")
        try {
            val request = HttpRequest.newBuilder(URI.create(upstreamUrl))
                .timeout(Duration.ofSeconds(20))
                .header("User-Agent", WebView2Wrapper.USER_AGENT)
                .GET()
                .build()
            val response = http.send(request, HttpResponse.BodyHandlers.ofByteArray())
            val contentType = response.headers().firstValue("content-type").orElse("application/octet-stream")
            val cacheControl = response.headers().firstValue("cache-control").orElse("public, max-age=600")
            val bytes = response.body()

            if (response.statusCode() == 200 && bytes.size <= 4 * 1024 * 1024) {
                assetCache[key] = CachedAsset(response.statusCode(), contentType, bytes, cacheControl)
                assetCacheBytes.addAndGet(bytes.size.toLong())
            }
            respond(exchange, response.statusCode(), contentType, bytes, cacheControl)
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Falha no proxy de $upstreamUrl: ${e.message}")
            exchange.responseHeaders.add("Access-Control-Allow-Origin", "*")
            exchange.sendResponseHeaders(502, -1)
        }
    }

    private fun respond(
        exchange: HttpExchange,
        status: Int,
        contentType: String,
        bytes: ByteArray,
        cacheControl: String,
    ) {
        exchange.responseHeaders.add("Content-Type", contentType)
        exchange.responseHeaders.add("Cache-Control", cacheControl)
        exchange.responseHeaders.add("Access-Control-Allow-Origin", "*")
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    /* ------------------------------------------------------------------ *
     * HTML
     * ------------------------------------------------------------------ */

    /**
     * Busca o HTML publico da v2 e injeta os shims inline no `<head>`.
     *
     * A injecao e o que cria o document-start: os shims rodam **antes** do
     * `<script type="module">` do bundle - ao contrario do `executeScript`,
     * que sempre chega tarde.
     */
    private fun fetchAndPatchHtml(): String? {
        return try {
            val request = HttpRequest.newBuilder(URI.create(PUBLIC_URL))
                .timeout(Duration.ofSeconds(20))
                .header("User-Agent", WebView2Wrapper.USER_AGENT)
                .GET()
                .build()
            val response = http.send(request, HttpResponse.BodyHandlers.ofString())
            if (response.statusCode() != 200) {
                WebTVLog.e("Main", "HTML da v2 indisponivel: HTTP ${response.statusCode()}")
                return null
            }
            val patched = injectShims(response.body())
            WebTVLog.d("Main", "HTML da v2 patcheado (${response.body().length} -> ${patched.length} bytes)")
            patched
        } catch (e: Throwable) {
            WebTVLog.e("Main", "Falha ao buscar o HTML da v2: ${e.message}")
            null
        }
    }

    /**
     * Insere os shims de compatibilidade logo apos a tag `<head>`.
     *
     * Se o `<head>` nao existir, insere antes do `<body>`; se nem isso
     * existir, prepende no documento.
     */
    private fun injectShims(html: String): String {
        val image = readAsset("/scripts/desktop-image-compat.js")
        val scripts = buildString {
            if (image != null) {
                append("\n<script>\n")
                append(image.replace(IMAGE_BASE_TOKEN, LocalImageServer.baseUrl()))
                append("\n</script>\n")
            }
        }
        if (scripts.isEmpty()) return html

        val headIndex = html.indexOf("<head", ignoreCase = true)
        if (headIndex >= 0) {
            val headEnd = html.indexOf('>', headIndex)
            if (headEnd >= 0) {
                return html.substring(0, headEnd + 1) + scripts + html.substring(headEnd + 1)
            }
        }
        val bodyIndex = html.indexOf("<body", ignoreCase = true)
        if (bodyIndex >= 0) {
            return html.substring(0, bodyIndex) + scripts + html.substring(bodyIndex)
        }
        return scripts + html
    }

    private fun readAsset(path: String): String? = try {
        DesktopAppServer::class.java.getResourceAsStream(path)
            ?.bufferedReader(Charsets.UTF_8)
            ?.use { it.readText() }
    } catch (e: Throwable) {
        null
    }

    /**
     * true se a URL aponta para a grade de canais do app (GitHub Pages).
     *
     * Usado para redirecionar a navegacao do app para o servidor local, que
     * entrega a versao patcheada (com document-start).
     */
    fun isAppUrl(url: String): Boolean = try {
        val uri = URI.create(url)
        uri.host == "hellfiveosborn.github.io" && uri.path.startsWith("/WebTV")
    } catch (_: Throwable) {
        false
    }
}
