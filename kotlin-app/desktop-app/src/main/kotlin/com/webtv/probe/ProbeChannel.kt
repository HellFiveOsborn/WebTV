package com.webtv.probe

import com.webtv.DesktopController
import com.webtv.WebTVLog
import com.webtv.WebView2Wrapper
import com.webtv.win32.NativeWindow
import com.webtv.win32.UiDispatcher
import com.webtv.win32.Win32
import com.sun.jna.platform.win32.WinUser
import java.util.Timer
import kotlin.concurrent.schedule

/**
 * Probe de diagnostico: reproduz o fluxo real de abertura de canal no app
 * desktop (grade -> clique no card -> pagina do canal -> injecao do script
 * do player) e coleta o estado do DOM para descobrir por que a tela fica
 * escura.
 *
 * Usa as classes de producao (WebView2Wrapper + DesktopController), de modo
 * que o caminho exercitado e o mesmo do app.
 *
 * ## O que este probe verifica (ordem)
 *
 *  1. A grade carrega o catalogo do **rdcanais** (112 canais com
 *     `href` em `rdcanais.cc` / `embedzaum.st`).
 *  2. Os logos carregam (WebP/AVIF normalizados pelo servidor local).
 *  3. O clique no card chega ao Kotlin como `channel:clicked`.
 *  4. O player toca: `currentTime` avancando, sem `error.code === 4`.
 */
class ProbeChannelApp {

    private var wrapper: WebView2Wrapper? = null
    private var controller: DesktopController? = null

    fun start() {
        Win32.ole32.CoInitializeEx(null, Win32.COINIT_APARTMENTTHREADED)

        // A grade vem do servidor local (mesmo caminho do app real).
        com.webtv.DesktopAppServer.start()
        com.webtv.LocalImageServer.start()
        com.webtv.PlayerProxyServer.start()

        val wrapper = WebView2Wrapper()
        val controller = DesktopController(wrapper)
        this.wrapper = wrapper
        this.controller = controller
        wrapper.bindController(controller)

        val window = NativeWindow(
            title = "WebTV - Probe",
            width = 1280,
            height = 720,
            style = Win32.WS_OVERLAPPEDWINDOW,
            className = "WebTVProbeWindow",
        )
        UiDispatcher.install(window)
        window.onResize = { width, height -> wrapper.resize(width, height) }
        window.show()

        wrapper.attach(window.hwnd) {
            WebTVLog.d("Probe", "WebView2 pronto")
            controller.initialize()
        }

        scheduleChecks()
        messageLoop()
    }

    private fun scheduleChecks() {
        // Tentativas em etapas: abrir a busca -> digitar -> clicar no card.
        // A grade e filtrada pelo React, entao cada etapa precisa de tempo.
        for (delay in listOf(12000L, 17000L, 22000L, 27000L)) {
            Timer("probe-$delay", true).schedule(delay) {
                UiDispatcher.post { clickChannel() }
            }
        }

        var ticks = 0
        // `schedule(delay, period)` = repetido (com apenas `delay` seria one-shot).
        Timer("probe-poll", true).schedule(1000, 1000) {
            ticks++
            val t = ticks
            UiDispatcher.post { snapshot(t) }
            if (t > 90) {
                WebTVLog.d("Probe", "Probe encerrado")
                Win32.user32.PostQuitMessage(0)
            }
        }
    }

    private fun clickChannel() {
        val wrapper = wrapper ?: return
        // Canal alvo: o `record` usa o player legado (`#player[data-c]`),
        // que e o caminho que depende do script rdcanais v2 (o `band` usa
        // o JWPlayer do proprio site e nao exercita o script).
        val target = System.getProperty("webtv.probe.channel") ?: "record"
        val script = """
            (function(){
                window.__probeClick = 'none';
                var want = '$target';
                var links = document.querySelectorAll('a[href*="rdcanais"], a[href*="embedzaum"]');
                window.__probeTotal = document.querySelectorAll('a').length;
                window.__probeRd = links.length;
                if (!links.length) {
                    var all = document.querySelectorAll('a');
                    window.__probeClick = 'no-links total=' + all.length;
                    for (var i = 0; i < Math.min(8, all.length); i++) {
                        window.__probeClick += ' | ' + all[i].getAttribute('href');
                    }
                    return window.__probeClick;
                }
                // 1) procura o canal na grade ja renderizada
                for (var i = 0; i < links.length; i++) {
                    var h = links[i].getAttribute('href') || '';
                    if (h.replace(/\/$/, '').endsWith('/' + want)) {
                        window.__probeClick = 'clicking ' + h;
                        links[i].click();
                        return window.__probeClick;
                    }
                }
                // 2) abre a busca da grade (o campo so existe depois do clique)
                var btn = document.querySelector('[aria-label="Pesquisar"]');
                if (btn && !window.__probeSearchOpen) {
                    window.__probeSearchOpen = true;
                    btn.click();
                    window.__probeClick = 'abrindo busca';
                    return window.__probeClick;
                }
                // 3) digita no campo de busca
                var input = document.querySelector('input[type="search"]');
                if (input) {
                    if (input.value !== want) {
                        var setter = Object.getOwnPropertyDescriptor(
                            window.HTMLInputElement.prototype, 'value'
                        );
                        if (setter && setter.set) setter.set.call(input, want);
                        else input.value = want;
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        window.__probeClick = 'buscando ' + want;
                        return window.__probeClick;
                    }
                }
                window.__probeClick = 'sem busca e sem ' + want + ' na grade';
                return window.__probeClick;
            })();
        """.trimIndent()
        wrapper.evaluateJavascript(script) { result ->
            println("PROBE_CHAN click: $result")
        }
        wrapper.evaluateJavascript(
            "String(JSON.stringify({total: window.__probeTotal, rd: window.__probeRd," +
                " imgs: document.images.length," +
                " imgsQuebradas: Array.prototype.filter.call(document.images, function(i){return i.complete && i.naturalWidth===0;}).length," +
                " locais: Array.prototype.filter.call(document.images, function(i){return (i.currentSrc||i.src||'').indexOf('127.0.0.1')!==-1;}).length," +
                " texto: (document.body ? document.body.innerText : '').slice(0,260)}))"
        ) { result -> println("PROBE_CHAN GRADE: $result") }
    }

    private fun snapshot(tick: Int) {
        val wrapper = wrapper ?: return
        val snap = """
            (function(){
                function q(id){ return document.getElementById(id); }
                var v = q('webtv-rdcanais-video')
                    || q('webtv-player-video')
                    || document.querySelector('video');
                var err = q('webtv-rdcanais-error-msg') || q('webtv-error-msg');
                var iframes = [];
                var fs = document.querySelectorAll('iframe');
                for (var i = 0; i < fs.length; i++) {
                    iframes.push((fs[i].getAttribute('src') || '').substring(0, 120));
                }
                var out = {
                    loc: String(location.href).substring(0, 160),
                    title: document.title,
                    video: v ? {
                        src: String(v.src || '').substring(0, 160),
                        currentSrc: String(v.currentSrc || '').substring(0, 160),
                        readyState: v.readyState,
                        networkState: v.networkState,
                        currentTime: v.currentTime,
                        paused: v.paused,
                        muted: v.muted,
                        error: v.error ? (v.error.code + ':' + v.error.message) : null,
                        w: v.offsetWidth, h: v.offsetHeight
                    } : null,
                    errorMsg: err ? err.textContent : null,
                    hlsSupported: (function(){
                        try { return window.Hls ? String(window.Hls.isSupported()) : 'no-hlsjs'; }
                        catch(e){ return 'err'; }
                    })(),
                    playerApi: (function(){
                        try {
                            if (window.WebTV && window.WebTV.player && window.WebTV.player.getStatus) {
                                return window.WebTV.player.getStatus();
                            }
                            return null;
                        } catch(e){ return 'err:' + e.message; }
                    })(),
                    iframes: iframes,
                    bridge: {
                        shim: !!window.__webtvWebView2Bridge,
                        tipo: typeof window.WebTVBridge,
                        metodos: window.WebTVBridge ? Object.keys(window.WebTVBridge).length : 0
                    },
                    chrome: {
                        tipo: typeof window.chrome,
                        webview: typeof (window.chrome && window.chrome.webview),
                        post: typeof (window.chrome && window.chrome.webview && window.chrome.webview.postMessage)
                    },
                    guard: {
                        appBridge: !!window.__webtvAppBridgeInjected,
                        eventos: typeof (window.WebTV && window.WebTV.events),
                        ativo: window.__webtvListenersActive === true
                    },
                    bodyText: (document.body ? (document.body.innerText || '') : '').substring(0, 200)
                };
                return JSON.stringify(out);
            })();
        """.trimIndent()
        wrapper.evaluateJavascript(snap) { result ->
            val text = result ?: ""
            println("PROBE_CHAN[$tick]: $text")
            val playing = text.contains("\"currentTime\":") &&
                !text.contains("\"currentTime\":0") &&
                !text.contains("\"paused\":true")
            if (playing || text.contains("\"error\":\"4")) {
                println("PROBE_CHAN RESULTADO: $text")
                Win32.user32.PostQuitMessage(0)
            }
        }
    }

    private fun messageLoop() {
        val message = WinUser.MSG()
        while (true) {
            val result = Win32.user32.GetMessageW(message, null, 0, 0)
            if (result == 0 || result == -1) break
            UiDispatcher.drain()
            Win32.user32.TranslateMessage(message)
            Win32.user32.DispatchMessageW(message)
        }
        controller?.destroy()
        Win32.ole32.CoUninitialize()
    }
}

class ProbeChannelLauncher {
    companion object {
        @JvmStatic
        fun main(args: Array<String>) {
            ProbeChannelApp().start()
        }
    }
}
