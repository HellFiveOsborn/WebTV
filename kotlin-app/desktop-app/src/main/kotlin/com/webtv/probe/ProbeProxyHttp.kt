package com.webtv.probe

import com.webtv.PlayerProxyServer
import java.net.HttpURLConnection
import java.net.URL

/**
 * Probe HTTP do proxy local (sem JavaFX).
 *
 * Verifica, passo a passo:
 *  1. `/player?u=<pagina pai>` devolve o HTML do player com o script
 *     rdcanais v2 inline e o `data-c` apontando para o proxy HLS local;
 *  2. `/hls/playlist.m3u8` devolve o manifesto com as URIs reescritas;
 *  3. `/hls/segment.ts` devolve os bytes MPEG-TS com `video/mp2t`.
 */
object ProbeProxyHttp {

    @JvmStatic
    fun main(args: Array<String>) {
        val parent = args.firstOrNull() ?: "https://rdcanais.cc/globosp"
        val port = PlayerProxyServer.start()
        val base = "http://127.0.0.1:$port"

        println("PROBE_HTTP base=$base parent=$parent")

        // --- passo 0: busca direta (sem proxy) para comparar ---
        val directPlayer = fetch("https://temperosdatia.site/tv/globosp.html")
        val directUrls = decodeDataCUrls(directPlayer.text)
        println("PROBE_HTTP direto player status=${directPlayer.status} urls=${directUrls.size}")
        if (directUrls.isNotEmpty()) {
            val directManifest = fetch(directUrls[0])
            println("PROBE_HTTP direto manifesto status=${directManifest.status} type=${directManifest.type}")
            if (directManifest.status >= 400) {
                println("PROBE_HTTP direto body=${directManifest.text.take(200)}")
            }
        }

        val playerUrl = "$base/player?u=" + java.net.URLEncoder.encode(parent, Charsets.UTF_8)
        val player = fetch(playerUrl)
        println("PROBE_HTTP player status=${player.status} type=${player.type} bytes=${player.bytes.size}")
        val html = player.text
        val dump = java.io.File(
            "C:\\Users\\canal\\AppData\\Local\\Temp\\opencode\\player-proxy.html"
        )
        dump.writeText(html)
        println("PROBE_HTTP player dump: ${dump.absolutePath} (${html.length} chars)")
        println("PROBE_HTTP player tem script rdcanais: ${html.contains("__webtv_rdcanais_v2")}")
        println("PROBE_HTTP player tem forwarder: ${html.contains("__webtvDesktopForwarder")}")
        println("PROBE_HTTP player tem data-c: ${html.contains("data-c=")}")
        println("PROBE_HTTP player tem scripts do clappr: ${html.contains("clappr")}")

        val localHls = Regex("http://127\\.0\\.0\\.1:\\d+/hls/[^\"'\\\\ ]+")
            .find(decodeDataCUrls(html).joinToString(" "))?.value
        if (localHls == null) {
            println("PROBE_HTTP FALHOU: nenhuma URL HLS local no data-c")
            println("PROBE_HTTP data-c decodificado: ${decodeDataCUrls(html)}")
            return
        }
        println("PROBE_HTTP hls local: $localHls")

        // Reconstroi a URL upstream a partir da local e busca direto, para
        // comparar com o caminho do proxy.
        val upstream = java.net.URLDecoder.decode(
            localHls.substringAfter("u="),
            Charsets.UTF_8
        )
        println("PROBE_HTTP upstream reconstruido: $upstream")
        val directManifest = fetch(upstream)
        println(
            "PROBE_HTTP manifesto direto status=${directManifest.status} type=${directManifest.type} server=${directManifest.server} bytes=${directManifest.bytes.size}"
        )
        println("PROBE_HTTP manifesto direto body=[${directManifest.text.take(200)}]")
        if (directManifest.status >= 400) {
            println("PROBE_HTTP manifesto direto body=${directManifest.text.take(160)}")
        }

        val playlist = fetch(localHls)
        println("PROBE_HTTP playlist status=${playlist.status} type=${playlist.type}")
        println("PROBE_HTTP playlist:\n${playlist.text.take(600)}")

        // O master aponta para a variante; os segmentos ficam nela.
        var playlistText = playlist.text
        val variant = Regex("http://127\\.0\\.0\\.1:\\d+/hls/playlist\\.m3u8\\?u=[^\"\\s]+")
            .find(playlistText)?.value
        if (variant != null) {
            val variantResp = fetch(variant)
            println("PROBE_HTTP variante status=${variantResp.status} type=${variantResp.type}")
            playlistText = variantResp.text
            println("PROBE_HTTP variante:\n${playlistText.take(700)}")
        }

        val segment = Regex("http://127\\.0\\.0\\.1:\\d+/hls/segment\\.ts\\?u=[^\"\\s]+")
            .find(playlistText)?.value
        if (segment == null) {
            println("PROBE_HTTP FALHOU: nenhum segmento local no manifesto")
            return
        }
        val seg = fetch(segment)
        val magic = seg.bytes.take(4).joinToString(" ") { "%02x".format(it) }
        println(
            "PROBE_HTTP segmento status=${seg.status} type=${seg.type} bytes=${seg.bytes.size} magic=$magic"
        )

        // O HttpServer do JDK usa thread dispatcher nao-daemon: sem exit a
        // JVM nao encerra.
        System.exit(0)
    }

    /** Decodifica o `data-c` (base64 invertido -> JSON) e devolve as URLs. */
    private fun decodeDataCUrls(html: String): List<String> {
        val raw = Regex("""data-c\s*=\s*(["'])([^"']*)\1""").find(html)?.groupValues?.get(2) ?: return emptyList()
        val reversed = raw.reversed()
        for (offset in 0..8) {
            if (reversed.length <= offset) break
            try {
                val chunk = reversed.substring(offset)
                val padded = when (chunk.length % 4) {
                    2 -> chunk + "=="
                    3 -> chunk + "="
                    else -> chunk
                }
                val text = String(java.util.Base64.getDecoder().decode(padded), Charsets.UTF_8)
                val start = text.indexOf('{')
                val end = text.lastIndexOf('}')
                if (start < 0 || end <= start) continue
                val json = org.json.JSONObject(text.substring(start, end + 1))
                val urls = json.optJSONArray("u") ?: continue
                return (0 until urls.length()).map { urls.getString(it) }
            } catch (_: Throwable) {
            }
        }
        return emptyList()
    }

    private data class Response(
        val status: Int,
        val type: String?,
        val bytes: ByteArray,
        val text: String,
        val server: String? = null,
    )

    private fun fetch(url: String): Response {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 20_000
        conn.readTimeout = 40_000
        conn.instanceFollowRedirects = false
        conn.setRequestProperty(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36"
        )
        val status = conn.responseCode
        val stream = if (status in 200..299) conn.inputStream else conn.errorStream
        val bytes = stream?.use { it.readBytes() } ?: ByteArray(0)
        return Response(
            status = status,
            type = conn.contentType,
            bytes = bytes,
            text = String(bytes, Charsets.UTF_8),
            server = conn.getHeaderField("Server"),
        )
    }
}
