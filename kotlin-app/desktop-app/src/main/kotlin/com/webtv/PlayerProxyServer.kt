package com.webtv

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Proxy local do player rdcanais (e do HLS) para o WebTV Desktop.
 *
 * ## Por que existe
 *
 * O player rdcanais vive num **iframe cross-origin**
 * (`temperosdatia.site` / `mastruzcomleite.site`) dentro da página pai
 * (`rdcanais.cc` / `embedzaum.st`). O script `rdcanais-v2-replace-content.js`
 * precisa rodar **dentro** desse iframe para capturar o `data-c` antes do
 * script deferred do player removê-lo.
 *
 * No Android isso é resolvido com
 * `WebViewCompat.addDocumentStartJavaScript(origins)`, que o JavaFX não
 * expõe — o `document-start` simulado do desktop só alcança o frame
 * principal. Resultado: o player original (Clappr + P2P, ambos baseados em
 * MSE) fica rodando e falha, deixando a tela preta.
 *
 * ## Por que o MSE é um problema
 *
 * O WebKit do JavaFX não implementa Media Source Extensions:
 *
 * ```
 * typeof MediaSource === 'undefined'
 * Hls.isSupported() === false
 * ```
 *
 * O Clappr/P2P dependem de MSE (`blob:` URLs) → falham com
 * `Unsupported protocol "blob"`.
 *
 * Mas o WebKit **reproduz HLS nativo** (`video.src = "<m3u8>"` → `playing`),
 * que é exatamente o fallback do script rdcanais v2 quando
 * `Hls.isSupported()` é falso. Então o caminho viável é: servir uma cópia
 * local do HTML do player, com o script rdcanais v2 inline.
 *
 * ## Por que o HLS também precisa passar por aqui
 *
 * Três bloqueios independentes do stream rdcanais:
 *
 *  1. **Referer**: o CDN (`livestream.st`) aceita o manifesto sem Referer
 *     ou com o Referer do player (`https://temperosdatia.site/`), mas
 *     devolve 403 para qualquer outro (inclusive `http://127.0.0.1:...`).
 *  2. **Content-Type mentiroso**: os segmentos são MPEG-TS de verdade
 *     (magic `47 40 11 10`), mas servidos como `image/png` / `.webp` /
 *     `application/javascript` em domínios aleatórios. O WebKit decide o
 *     demuxer pelo tipo/extensão → precisa de `video/mp2t`.
 *  3. **Token curto**: o path do manifesto carrega um timestamp que expira
 *     em ~10 minutos. Um stream ao vivo precisa renovar o token.
 *
 * Por isso o proxy também serve o HLS:
 *  - `/hls/playlist.m3u8?u=<url>` → busca o manifesto upstream (com o
 *    Referer aceito) e reescreve todas as URIs para o proxy local;
 *  - `/hls/segment.ts?u=<url>` → busca o segmento e o serve como
 *    `video/mp2t` (o tipo real dos bytes).
 *
 * Quando o token expira, o proxy re-resolve o stream: reabre a página do
 * player, decodifica o `data-c` de novo e passa a servir o manifesto novo.
 */
object PlayerProxyServer {

    private val PLAYER_SCRIPT_PATTERN = Regex(
        """<script[^>]*src=[^>]*(?:clappr|p2p-media-loader|/tv/assets/|cast_sender)[^>]*>\s*</script>""",
        RegexOption.IGNORE_CASE
    )

    private const val DEFAULT_PARENT_REFERER = "https://rdcanais.cc/"

    /**
     * User-Agent usado nas requisições ao upstream. O do WebView (`USER_AGENT`)
     * carrega o sufixo `WebTV-Desktop/1.0`, que o CDN não reconhece.
     */
    private const val UPSTREAM_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    /** Hosts do player (iframe cross-origin). */
    private val PLAYER_HOSTS = listOf("temperosdatia.site", "mastruzcomleite.site")

    /** Hosts da página pai do canal. */
    private val PARENT_HOSTS = listOf("rdcanais.cc", "embedzaum.st")

    /** TTL do cache da página do player (o token do stream é curto). */
    private const val PLAYER_CACHE_TTL_MS = 20_000L

    @Volatile
    private var server: HttpServer? = null
    private var port: Int = 0

    private data class CachedPage(val html: String, val savedAt: Long)

    /** playerUrl -> HTML bruto (com o `data-c` original). */
    private val playerPageCache = ConcurrentHashMap<String, CachedPage>()

    /** upstream URL -> Referer aceito pelo CDN (origem do player). */
    private val refererByUpstream = ConcurrentHashMap<String, String>()

    /** master URL -> página do player (para renovar token expirado). */
    private val playerByMaster = ConcurrentHashMap<String, String>()

    /** variant URL -> master URL que a originou. */
    private val masterByVariant = ConcurrentHashMap<String, String>()

    @Volatile
    private var serverRef: HttpServer? = null

    /**
     * Inicia o proxy (idempotente) e retorna a porta.
     */
    @Synchronized
    fun start(): Int {
        serverRef?.let { return port }

        val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        http.createContext("/player") { exchange -> handlePlayer(exchange) }
        http.createContext("/hls") { exchange -> handleHls(exchange) }
        http.createContext("/hls/health") { exchange -> handleHealth(exchange) }
        http.executor = Executors.newCachedThreadPool { runnable ->
            Thread(runnable, "webtv-proxy").apply { isDaemon = true }
        }
        http.start()

        serverRef = http
        server = http
        port = http.address.port
        WebTVLog.d("Main", "Proxy de player/HLS iniciado em http://127.0.0.1:$port")
        return port
    }

    /**
     * Para o proxy de player/HLS (mesmo motivo de [DesktopAppServer.stop]:
     * o dispatcher do JDK nao e daemon e segura a JVM).
     */
    @Synchronized
    fun stop() {
        val running = serverRef ?: return
        serverRef = null
        server = null
        try {
            running.stop(0)
            WebTVLog.d("Main", "Proxy de player/HLS parado")
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Falha ao parar o proxy: ${e.message}")
        }
    }

    /** URL local equivalente à URL original (player ou página pai). */
    fun localUrlFor(url: String): String {
        start()
        val encoded = URLEncoder.encode(url, StandardCharsets.UTF_8)
        return "http://127.0.0.1:$port/player?u=$encoded"
    }

    /** URL base do proxy local (mesma origem do player servido). */
    fun baseUrl(): String = "http://127.0.0.1:$port/"

    /** true se a URL é a página do player servida pelo proxy local. */
    fun isLocalPlayerPage(url: String): Boolean = url.startsWith(baseUrl() + "player")

    /** True se a URL pertence ao player ou à página pai do rdcanais. */
    fun needsProxy(url: String): Boolean = isPlayerHost(url) || isParentHost(url)

    /** True se a URL é a página do player (iframe cross-origin). */
    fun isPlayerHost(url: String): Boolean = hostOf(url) in PLAYER_HOSTS

    /** True se a URL é a página pai do canal. */
    fun isParentHost(url: String): Boolean = hostOf(url) in PARENT_HOSTS

    // ------------------------------------------------------------------
    // Player
    // ------------------------------------------------------------------

    private fun handlePlayer(exchange: HttpExchange) {
        var target = queryParam(exchange.requestURI.query, "u")
        if (target.isNullOrBlank()) {
            send(exchange, 404, "text/plain; charset=utf-8", "URL ausente".toByteArray())
            return
        }
        try {
            val playerUrl = if (isPlayerHost(target)) {
                target
            } else {
                resolvePlayerUrl(target)
            }

            if (playerUrl == null) {
                // Não achou o player: devolve a página original (fallback).
                WebTVLog.w("Main", "Proxy: player não resolvido para $target")
                exchange.responseHeaders.add("Location", target)
                exchange.sendResponseHeaders(302, -1)
                return
            }

            val html = fetchPlayerPage(playerUrl)
            if (html == null) {
                exchange.responseHeaders.add("Location", target)
                exchange.sendResponseHeaders(302, -1)
                return
            }

            val patched = rewritePlayerHtml(html, playerUrl)
            WebTVLog.d("Main", "Proxy: player servido ($playerUrl, ${patched.length} chars)")
            send(exchange, 200, "text/html; charset=utf-8", patched.toByteArray(Charsets.UTF_8))
        } catch (e: Throwable) {
            WebTVLog.e("Main", "Erro no proxy de player: ${e.message}")
            send(
                exchange, 502, "text/html; charset=utf-8",
                errorPage(target, e.message ?: "erro").toByteArray(Charsets.UTF_8)
            )
        } finally {
            exchange.close()
        }
    }

    /**
     * Descobre a URL do player a partir da página pai.
     *
     * A página pai (`rdcanais.cc/<slug>`) monta o iframe via JavaScript
     * ofuscado — não dá para extrair a URL do HTML. Mas o padrão é estável:
     * `https://<player-host>/tv/<slug>.html`. Testamos os hosts até um
     * responder com o `data-c`.
     */
    private fun resolvePlayerUrl(parentUrl: String): String? {
        val slug = parentUrl.substringBefore('?').substringBefore('#').trimEnd('/').substringAfterLast('/')
        if (slug.isBlank()) return null
        for (host in PLAYER_HOSTS) {
            val candidate = "https://$host/tv/$slug.html"
            if (fetchPlayerPage(candidate) != null) {
                WebTVLog.d("Main", "Proxy: player resolvido $parentUrl -> $candidate")
                return candidate
            }
        }
        return null
    }

    /** Baixa o HTML do player (com cache curto). */
    private fun fetchPlayerPage(playerUrl: String, force: Boolean = false): String? {
        val cached = playerPageCache[playerUrl]
        if (!force && cached != null &&
            System.currentTimeMillis() - cached.savedAt < PLAYER_CACHE_TTL_MS
        ) {
            return cached.html
        }
        return try {
            val conn = openUpstream(playerUrl, DEFAULT_PARENT_REFERER)
            conn.setRequestProperty("Sec-Fetch-Dest", "iframe")
            conn.setRequestProperty("Sec-Fetch-Mode", "navigate")
            conn.setRequestProperty("Sec-Fetch-Site", "cross-site")
            val status = conn.responseCode
            if (status !in 200..299) {
                WebTVLog.w("Main", "Proxy: player $playerUrl respondeu HTTP $status")
                null
            } else {
                val html = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                if (!html.contains("data-c")) {
                    WebTVLog.w("Main", "Proxy: player $playerUrl sem data-c")
                    null
                } else {
                    playerPageCache[playerUrl] = CachedPage(html, System.currentTimeMillis())
                    html
                }
            }
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Proxy: falha ao baixar player $playerUrl: ${e.message}")
            null
        }
    }

    /**
     * Reescreve o HTML do player para o ambiente local:
     *  - remove os scripts do Clappr/P2P (leem e apagam o `data-c`);
     *  - aponta o `data-c` para o proxy HLS local;
     *  - injeta o script rdcanais v2 e o forwarder de eventos;
     *  - fixa o host no bootstrap (o script decide o branch pelo hostname).
     */
    private fun rewritePlayerHtml(html: String, playerUrl: String): String {
        var out = PLAYER_SCRIPT_PATTERN.replace(html, "")
        out = rewriteDataC(out, playerUrl)

        val playerHost = hostOf(playerUrl)

        val head = buildString {
            append("<meta name=\"referrer\" content=\"no-referrer\">\n")
            append("<script>\n").append(ERROR_CAPTURE).append("\n</script>\n")
            append("<script>\n").append(forcePlayerHost(rdcanaisScript(), playerHost)).append("\n</script>\n")
            append("<script>\n").append(BRIDGE_FORWARDER).append("\n</script>\n")
        }

        val headRegex = Regex("(?i)(<head[^>]*>)")
        val match = headRegex.find(out)
        out = if (match != null) {
            val cut = match.range.last + 1
            out.substring(0, cut) + "\n" + head + out.substring(cut)
        } else {
            "<head>$head</head>\n$out"
        }

        // Patch legado (apenas para a versão legível do script): o script
        // injetado decide o branch (player x parent) pelo hostname — e aqui o
        // hostname é 127.0.0.1, então forçamos o host real do player.
        out = out.replace(Regex("""hostOf\(location\.href\)"""), jsString(playerHost))
        return out
    }

    /**
     * Força o script rdcanais a enxergar o host real do player.
     *
     * ## Por que precisa disso
     *
     * O script decide o branch (PLAYER ou PARENT) pelo hostname da página.
     * No proxy, a página é servida em `127.0.0.1` — então o script cairia no
     * "NO MATCH" e o player nunca nasceria.
     *
     * ## Por que não dá para patchar por nome
     *
     * O script do catálogo vem **minificado**: a função que extrai o host é
     * `function c(e){...new URL(e,location.href).hostname...}`. A versão
     * legível usa `hostOf(url)`. O que as duas têm em comum é a extração do
     * hostname via `new URL(...).hostname` — então é isso que o patch
     * substitui, pela constante do host real.
     *
     * O patch é aplicado **só no script**, nunca no HTML inteiro: assim não
     * há risco de alterar o código da própria página do player.
     */
    private fun forcePlayerHost(script: String, host: String): String {
        if (host.isBlank()) return script
        val patched = script.replace(
            Regex("""new URL\([^()]*\)\.hostname"""),
            jsString(host)
        )
        // Fallback: versão legível com a chamada explícita.
        return patched.replace(Regex("""hostOf\(location\.href\)"""), jsString(host))
    }

    /**
     * Troca as URLs de stream dentro do `data-c` pelas URLs locais do proxy
     * HLS. O `data-c` é `base64 invertido -> JSON`; o script rdcanais v2 faz
     * o caminho inverso, então basta reescrever e re-encriptar.
     */
    private fun rewriteDataC(html: String, playerUrl: String): String {
        val regex = Regex("""data-c\s*=\s*(["'])([^"']*)\1""")
        val match = regex.find(html) ?: return html
        val decoded = decodeDataC(match.groupValues[2]) ?: run {
            WebTVLog.w("Main", "Proxy: data-c não decodificou")
            return html
        }
        val json = JSONObject(decoded)
        val urls = json.optJSONArray("u") ?: return html
        val referer = originOf(playerUrl)
        for (i in 0 until urls.length()) {
            val upstream = urls.optString(i)
            if (!upstream.startsWith("http")) continue
            refererByUpstream[upstream] = referer
            playerByMaster[upstream] = playerUrl
            urls.put(i, hlsLocalUrl(upstream))
        }
        val encoded = encodeDataC(json.toString())
        return html.substring(0, match.range.first) +
            "data-c=\"" + encoded + "\"" +
            html.substring(match.range.last + 1)
    }

    /** Decodifica o `data-c`: base64 invertido -> JSON. */
    private fun decodeDataC(raw: String): String? {
        val reversed = raw.reversed()
        for (offset in 0..8) {
            if (reversed.length <= offset) break
            val chunk = reversed.substring(offset)
            val bytes = decodeBase64(chunk) ?: continue
            val text = String(bytes, StandardCharsets.UTF_8)
            val start = text.indexOf('{')
            val end = text.lastIndexOf('}')
            if (start < 0 || end <= start) continue
            try {
                val json = JSONObject(text.substring(start, end + 1))
                val urls = json.optJSONArray("u")
                if (urls != null && urls.length() > 0) return json.toString()
            } catch (_: Throwable) {
            }
        }
        return null
    }

    /** Re-cripta o `data-c` do jeito que o script espera (base64 invertido). */
    private fun encodeDataC(json: String): String =
        Base64.getEncoder().encodeToString(json.toByteArray(StandardCharsets.UTF_8)).reversed()

    private fun decodeBase64(value: String): ByteArray? {
        val clean = value.filterNot { it.isWhitespace() }
        val padded = when (clean.length % 4) {
            2 -> clean + "=="
            3 -> clean + "="
            else -> clean
        }
        for (decoder in listOf(
            { s: String -> Base64.getDecoder().decode(s) },
            { s: String -> Base64.getUrlDecoder().decode(s) },
            { s: String -> Base64.getMimeDecoder().decode(s) },
        )) {
            try {
                return decoder(padded)
            } catch (_: Throwable) {
            }
        }
        return null
    }

    // ------------------------------------------------------------------
    // HLS
    // ------------------------------------------------------------------

    private fun handleHls(exchange: HttpExchange) {
        try {
            val path = exchange.requestURI.path ?: ""
            val upstream = queryParam(exchange.requestURI.query, "u")
            if (upstream.isNullOrBlank()) {
                send(exchange, 404, "text/plain; charset=utf-8", "URL ausente".toByteArray())
                return
            }
            if (path.endsWith(".m3u8", ignoreCase = true)) {
                servePlaylist(exchange, upstream)
            } else {
                serveSegment(exchange, upstream)
            }
        } catch (e: Throwable) {
            WebTVLog.e("Main", "Erro no proxy HLS: ${e.message}")
            send(exchange, 502, "text/plain; charset=utf-8", "erro HLS".toByteArray())
        } finally {
            exchange.close()
        }
    }

    /**
     * Estado da última tentativa de carregar o manifesto HLS.
     *
     * O WebKit antigo (JavaFX) **não dispara o evento `error`** do `<video>`
     * quando o HLS nativo falha: ele fica em loop tentando recarregar o
     * manifesto. Resultado: a tela fica preta e o usuário não sabe se o
     * app quebrou ou se o canal está fora do ar.
     *
     * Por isso o proxy publica esse estado e o script inline da página do
     * player o consulta (`/hls/health`) para mostrar uma mensagem clara.
     */
    @Volatile
    private var lastManifestError: String? = null

    /** Responde o estado do manifesto para a página do player. */
    private fun handleHealth(exchange: HttpExchange) {
        try {
            val error = lastManifestError
            val json = if (error == null) {
                """{"ok":true,"message":""}"""
            } else {
                """{"ok":false,"message":${jsString(error)}}"""
            }
            send(exchange, 200, "application/json; charset=utf-8", json.toByteArray(StandardCharsets.UTF_8))
        } catch (e: Throwable) {
            WebTVLog.e("Main", "Erro no /hls/health: ${e.message}")
            send(exchange, 500, "text/plain; charset=utf-8", "erro".toByteArray())
        } finally {
            exchange.close()
        }
    }

    private fun servePlaylist(exchange: HttpExchange, upstream: String) {
        val referer = refererByUpstream[upstream] ?: DEFAULT_PARENT_REFERER
        WebTVLog.d("Main", "Proxy: manifesto $upstream referer=$referer")
        var target = upstream
        var response = fetchText(target, referer)
        if (response.body == null && response.status == 403) {
            // Token expirado (403): renova o stream a partir da página do player.
            val renewed = renewStream(upstream)
            if (renewed != null) {
                target = renewed
                response = fetchText(target, refererByUpstream[renewed] ?: referer)
            }
        }
        val body = response.body
        if (body == null) {
            // 404/410: o canal nao existe no origin do CDN - renovar o token
            // nao resolve (e o Android sofre o mesmo). 403 sem renovacao:
            // token invalido por outro motivo.
            val reason = if (response.status == 404 || response.status == 410) {
                "canal indisponivel no servidor de origem (HTTP ${response.status})"
            } else {
                "manifesto indisponivel (HTTP ${response.status})"
            }
            WebTVLog.w("Main", "Proxy: $reason -> $upstream")
            lastManifestError = reason
            send(exchange, 502, "application/vnd.apple.mpegurl", "#EXTM3U\n".toByteArray())
            return
        }
        lastManifestError = null
        val rewritten = rewritePlaylist(body, target, refererByUpstream[target] ?: referer)
        send(
            exchange, 200, "application/vnd.apple.mpegurl",
            rewritten.toByteArray(StandardCharsets.UTF_8)
        )
    }

    /**
     * Reescreve o manifesto: toda URI passa a apontar para o proxy local,
     * que sabe servir o byte como `video/mp2t` (o upstream mente o tipo).
     */
    private fun rewritePlaylist(body: String, baseUrl: String, referer: String): String {
        val out = StringBuilder()
        for (rawLine in body.split('\n')) {
            val line = rawLine.trim()
            if (line.isEmpty()) {
                out.append('\n')
                continue
            }
            if (line.startsWith("#")) {
                out.append(rewriteTagUris(line, baseUrl, referer)).append('\n')
                continue
            }
            val absolute = resolveUrl(baseUrl, line)
            refererByUpstream[absolute] = referer
            if (isPlaylistUrl(absolute)) {
                masterByVariant[absolute] = baseUrl
            }
            out.append(hlsLocalUrl(absolute)).append('\n')
        }
        return out.toString()
    }

    /** Reescreve os atributos `URI="..."` das tags do manifesto. */
    private fun rewriteTagUris(tag: String, baseUrl: String, referer: String): String {
        val regex = Regex("""URI="([^"]*)"""")
        return regex.replace(tag) { match ->
            val absolute = resolveUrl(baseUrl, match.groupValues[1])
            refererByUpstream[absolute] = referer
            "URI=\"${hlsLocalUrl(absolute)}\""
        }
    }

    private fun serveSegment(exchange: HttpExchange, upstream: String) {
        val referer = refererByUpstream[upstream]
        val conn = openUpstream(upstream, referer)
        val range = exchange.requestHeaders.getFirst("Range")
        if (!range.isNullOrBlank()) conn.setRequestProperty("Range", range)
        val status = conn.responseCode
        if (status !in 200..299 && status != 206) {
            WebTVLog.w("Main", "Proxy: segmento $upstream respondeu HTTP $status")
            send(exchange, 502, "text/plain; charset=utf-8", "segmento $status".toByteArray())
            return
        }
        // Os bytes são MPEG-TS, mas o upstream serve como image/png /
        // application/javascript. O WebKit escolhe o demuxer pelo tipo.
        exchange.responseHeaders.add("Content-Type", "video/mp2t")
        exchange.responseHeaders.add("Accept-Ranges", "bytes")
        conn.getHeaderField("Content-Range")?.let { exchange.responseHeaders.add("Content-Range", it) }
        val length = conn.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L
        if (length > 0) exchange.sendResponseHeaders(status, length) else exchange.sendResponseHeaders(status, 0)
        conn.inputStream.use { input -> input.copyTo(exchange.responseBody) }
    }

    /**
     * Renova o stream: reabre a página do player, decodifica o `data-c` e
     * devolve a URL nova do manifesto (ou da variante equivalente).
     */
    private fun renewStream(upstream: String): String? {
        val master = masterByVariant[upstream] ?: upstream
        val playerUrl = playerByMaster[master] ?: return null
        val html = fetchPlayerPage(playerUrl, force = true) ?: return null
        val freshMaster = firstStreamUrl(html) ?: return null
        if (freshMaster == master) return null

        val referer = refererByUpstream[master] ?: originOf(playerUrl)
        refererByUpstream[freshMaster] = referer
        playerByMaster[freshMaster] = playerUrl
        WebTVLog.d("Main", "Proxy: token renewado ($master -> $freshMaster)")

        if (master == upstream) return freshMaster

        // Era uma variante: resolve o mesmo caminho relativo na master nova.
        val relative = upstream.removePrefix(master)
        val freshVariant = resolveUrl(freshMaster, relative)
        refererByUpstream[freshVariant] = referer
        masterByVariant[freshVariant] = freshMaster
        return freshVariant
    }

    /** Primeira URL de stream declarada no `data-c` da página do player. */
    private fun firstStreamUrl(html: String): String? {
        val match = Regex("""data-c\s*=\s*(["'])([^"']*)\1""").find(html) ?: return null
        val decoded = decodeDataC(match.groupValues[2]) ?: return null
        val urls = JSONObject(decoded).optJSONArray("u") ?: return null
        for (i in 0 until urls.length()) {
            val value = urls.optString(i)
            if (value.startsWith("http")) return value
        }
        return null
    }

    /** URL local do proxy HLS para uma URL upstream. */
    private fun hlsLocalUrl(upstream: String): String {
        start()
        val encoded = URLEncoder.encode(upstream, StandardCharsets.UTF_8)
        val name = if (isPlaylistUrl(upstream)) "playlist.m3u8" else "segment.ts"
        return "http://127.0.0.1:$port/hls/$name?u=$encoded"
    }

    private fun isPlaylistUrl(url: String): Boolean =
        url.substringBefore('?').substringBefore('#').endsWith(".m3u8", ignoreCase = true)

    // ------------------------------------------------------------------
    // HTTP
    // ------------------------------------------------------------------

    private fun openUpstream(url: String, referer: String?): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = 15_000
        conn.readTimeout = 30_000
        conn.instanceFollowRedirects = true
        conn.setRequestProperty("User-Agent", UPSTREAM_UA)
        conn.setRequestProperty("Accept", "*/*")
        if (!referer.isNullOrBlank()) conn.setRequestProperty("Referer", referer)
        return conn
    }

    /**
     * Resposta do upstream (status + corpo).
     *
     * O status importa: **403** significa token expirado (renovável pela
     * página do player), enquanto **404** significa que o canal **não
     * existe no origin** do CDN - nesse caso renovar o token não resolve
     * e o canal simplesmente não está disponível.
     */
    private data class UpstreamResponse(val status: Int, val body: String?)

    private fun fetchText(url: String, referer: String?): UpstreamResponse = try {
        val conn = openUpstream(url, referer)
        val status = conn.responseCode
        if (status !in 200..299) {
            val body = conn.errorStream?.use { String(it.readBytes(), Charsets.UTF_8).take(120) }
            WebTVLog.w(
                "Main",
                "Proxy: upstream $url respondeu HTTP $status (server=${conn.getHeaderField("Server")}) $body"
            )
            UpstreamResponse(status, null)
        } else {
            val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            WebTVLog.d(
                "Main",
                "Proxy: manifesto upstream ok (${text.length} chars, cl=${conn.getHeaderField("Content-Length")}, enc=${conn.getHeaderField("Content-Encoding")})"
            )
            UpstreamResponse(status, text)
        }
    } catch (e: Throwable) {
        WebTVLog.w("Main", "Proxy: falha ao buscar $url: ${e.message}")
        UpstreamResponse(-1, null)
    }

    private fun send(exchange: HttpExchange, status: Int, contentType: String, bytes: ByteArray) {
        exchange.responseHeaders.add("Content-Type", contentType)
        exchange.responseHeaders.add("Cache-Control", "no-store")
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private fun queryParam(query: String?, name: String): String? {
        if (query.isNullOrBlank()) return null
        for (part in query.split('&')) {
            val index = part.indexOf('=')
            if (index <= 0) continue
            if (part.substring(0, index) != name) continue
            return try {
                URLDecoder.decode(part.substring(index + 1), StandardCharsets.UTF_8)
            } catch (_: Throwable) {
                part.substring(index + 1)
            }
        }
        return null
    }

    private fun hostOf(url: String): String = try {
        URL(url).host.lowercase().removePrefix("www.")
    } catch (_: Throwable) {
        ""
    }

    /**
     * Origem do player, com barra final.
     *
     * O CDN compara o Referer por prefixo (`valid_referers` do nginx): sem a
     * barra final o `https://temperosdatia.site` não casa com
     * `https://temperosdatia.site/` e o manifesto volta 403.
     */
    private fun originOf(url: String): String = try {
        val parsed = URL(url)
        "${parsed.protocol}://${parsed.host}/"
    } catch (_: Throwable) {
        DEFAULT_PARENT_REFERER
    }

    private fun resolveUrl(base: String, relative: String): String = try {
        URL(URL(base), relative).toString()
    } catch (_: Throwable) {
        relative
    }

    /** Escapa um valor para uso como literal JavaScript. */
    private fun jsString(value: String): String {
        val sb = StringBuilder("'")
        for (ch in value) {
            when (ch) {
                '\\' -> sb.append("\\\\")
                '\'' -> sb.append("\\'")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                else -> sb.append(ch)
            }
        }
        return sb.append("'").toString()
    }

    private fun errorPage(url: String, reason: String): String =
        "<!doctype html><html><head><meta charset=\"utf-8\"></head><body style=\"background:#000;color:#fff;font:16px sans-serif;padding:24px\">" +
            "<p>Não foi possível carregar o player.</p>" +
            "<p>$reason — $url</p>" +
            "</body></html>"

    // ------------------------------------------------------------------
    // Script rdcanais v2
    // ------------------------------------------------------------------

    @Volatile
    private var cachedRdcanaisScript: String? = null

    /** Registra o script rdcanais v2 (vindo do catálogo) para o proxy injetar. */
    fun setRdcanaisScript(code: String) {
        if (code.isNotBlank()) cachedRdcanaisScript = code
    }

    /**
     * Script rdcanais v2 usado pelo proxy: o do catálogo, se houver; senão
     * a cópia embarcada no jar (o desktop não pode depender do catálogo para
     * reproduzir o canal).
     */
    private fun rdcanaisScript(): String {
        cachedRdcanaisScript?.let { return it }
        return bundledScript() ?: ""
    }

    private fun bundledScript(): String? = try {
        val stream = PlayerProxyServer::class.java.getResourceAsStream("/scripts/rdcanais-v2-replace-content.js")
        stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
    } catch (_: Throwable) {
        null
    }

    /**
     * Captura de erros e logs da página do player.
     *
     * O script rdcanais roda **inline** no HTML (document-start), então um
     * erro dele acontece antes de qualquer `executeScript` - e some sem
     * deixar rastro. Esta sonda grava os erros e os `console.log` em
     * `window.__webtvProxyErrors` / `window.__webtvProxyLog`, que o probe
     * (e o diagnóstico manual) leem.
     *
     * Além disso, ela mostra uma mensagem na tela quando o `<video>` falha
     * (código 2/3/4). Sem isso o desktop fica com uma **tela preta** e o
     * usuário não sabe se o app quebrou ou se o canal está fora do ar -
     * no upstream, vários canais respondem 404 no manifesto.
     *
     * Não altera o comportamento: o console original continua recebendo
     * tudo, só que em cópia.
     */
    private val ERROR_CAPTURE = """
        (function () {
          'use strict';
          window.__webtvProxyErrors = [];
          window.__webtvProxyLog = [];

          function push(list, text) {
            try {
              if (list.length < 200) list.push(String(text));
            } catch (e) {}
          }

          window.addEventListener('error', function (event) {
            push(
              window.__webtvProxyErrors,
              'error: ' + (event && event.message) + ' @' +
                (event && event.filename) + ':' + (event && event.lineno)
            );
          });

          window.addEventListener('unhandledrejection', function (event) {
            push(window.__webtvProxyErrors, 'rejection: ' + (event && event.reason));
          });

          try {
            var originalLog = console.log;
            console.log = function () {
              var text = Array.prototype.map.call(arguments, function (a) {
                try { return typeof a === 'string' ? a : JSON.stringify(a); }
                catch (e) { return String(a); }
              }).join(' ');
              push(window.__webtvProxyLog, text);
              return originalLog.apply(console, arguments);
            };
          } catch (e) {}

          try {
            var originalError = console.error;
            console.error = function () {
              var text = Array.prototype.map.call(arguments, function (a) {
                try { return typeof a === 'string' ? a : JSON.stringify(a); }
                catch (e) { return String(a); }
              }).join(' ');
              push(window.__webtvProxyErrors, 'console.error: ' + text);
              return originalError.apply(console, arguments);
            };
          } catch (e) {}

          // Aviso na tela quando o video falha (stream indisponivel).
          var avisoExibido = false;
          function mostrarAviso(texto) {
            if (avisoExibido) return;
            avisoExibido = true;
            var overlay = document.getElementById('webtv-rdcanais-error');
            var msg = document.getElementById('webtv-rdcanais-error-msg');
            if (msg) {
              msg.textContent = texto ||
                'Stream indisponivel no servidor de origem. ' +
                'Este canal pode estar fora do ar - tente outro canal.';
            }
            if (overlay) overlay.style.display = 'flex';
          }

          function observarVideo(tentativas) {
            var video = document.getElementById('webtv-rdcanais-video')
              || document.querySelector('video');
            if (!video) {
              if (tentativas > 40) return;
              setTimeout(function () { observarVideo(tentativas + 1); }, 250);
              return;
            }
            video.addEventListener('error', function () {
              var code = video.error ? video.error.code : 0;
              push(window.__webtvProxyErrors, 'video error code=' + code);
              if (code === 2 || code === 3 || code === 4) mostrarAviso();
            });
          }
          observarVideo(0);

          // O WebKit antigo nao dispara 'error' quando o HLS nativo falha:
          // ele fica recarregando o manifesto em loop e a tela fica preta.
          // Por isso consultamos o proxy, que sabe o que o upstream respondeu.
          function consultarSaude(tentativas) {
            if (avisoExibido) return;
            var req = new XMLHttpRequest();
            req.open('GET', '/hls/health', true);
            req.onreadystatechange = function () {
              if (req.readyState !== 4) return;
              if (req.status === 200) {
                try {
                  var data = JSON.parse(req.responseText);
                  if (data && data.ok === false) {
                    push(window.__webtvProxyErrors, 'health: ' + data.message);
                    mostrarAviso(
                      'Canal indisponivel no servidor de origem (' +
                      (data.message || 'sem manifesto HLS') + '). ' +
                      'Tente outro canal.'
                    );
                    return;
                  }
                } catch (e) {}
              }
              if (tentativas < 40) {
                setTimeout(function () { consultarSaude(tentativas + 1); }, 1500);
              }
            };
            req.send();
          }
          setTimeout(function () { consultarSaude(0); }, 1200);
        })();
    """.trimIndent()

    /**
     * Forwarder de eventos: o player proxied é o frame principal, então o
     * script rdcanais v2 dispara `webtv:event` na própria window. Este shim
     * leva esses eventos até o bridge Kotlin.
     */
    private val BRIDGE_FORWARDER = """
        (function () {
          'use strict';
          if (window.__webtvDesktopForwarder) return;
          window.__webtvDesktopForwarder = true;

          var pending = [];

          function deliver(name, payload) {
            var bridge = null;
            try { bridge = window.WebTVBridge || null; } catch (e) { bridge = null; }
            if (!bridge) {
              if (pending.length < 30) {
                pending.push([name, payload]);
                setTimeout(function () {
                  var item = pending.shift();
                  if (item) deliver(item[0], item[1]);
                }, 150);
              }
              return;
            }
            try {
              var json = JSON.stringify(payload || {});
              if (name === 'player:error' && bridge.onPlayerError) bridge.onPlayerError(json);
              else if (name === 'player:opened' && bridge.onPlayerOpened) bridge.onPlayerOpened(json);
              else if (name === 'player:closed' && bridge.onPlayerClosed) bridge.onPlayerClosed(json);
              else if (name === 'channel:close' && bridge.onChannelClosed) bridge.onChannelClosed(json);
            } catch (e) {}
          }

          window.addEventListener('webtv:event', function (event) {
            var detail = event && event.detail;
            if (!detail || detail.source !== 'webtv' || !detail.name) return;
            deliver(detail.name, detail.payload);
          });
        })();
    """.trimIndent()
}
