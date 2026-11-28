package com.webtv

import com.sun.jna.platform.win32.WinUser
import com.webtv.win32.NativeWindow
import com.webtv.win32.UiDispatcher
import com.webtv.win32.Win32
import java.util.Timer
import kotlin.concurrent.schedule

/**
 * WebTV Desktop - ponto de entrada (shell Win32 + WebView2).
 *
 * ## Arquitetura
 *
 * ```
 *  thread principal (COM STA + loop de mensagens Win32)
 *   ├── NativeWindow (janela decorada: barra de título do Windows)
 *   │     └── WebView2 (Edge/Chromium embutido, filho da janela)
 *   ├── DesktopAppServer   -> grade de canais (HTML da v2 + shims inline)
 *   ├── LocalImageServer   -> logos WebP/AVIF normalizados
 *   └── PlayerProxyServer  -> player/HLS rdcanais (fallback)
 * ```
 *
 * O loop de mensagens Win32 é obrigatório: o WebView2 exige que a thread que
 * criou o controller bombeie mensagens, senão o webview trava.
 *
 * O comportamento é o mesmo do app Android:
 *  - grade vinda do servidor local (mesma origem do bundle);
 *  - `channel:clicked` -> `player:opened` -> injeção de scripts;
 *  - document-start **real** (inclusive no iframe cross-origin do player);
 *  - bloqueio de navegação para domínios de anúncio;
 *  - ESC (ou Alt+<-) volta/fecha o canal.
 */
class WebTVDesktopApp {

    private var controller: DesktopController? = null
    private var wrapper: WebView2Wrapper? = null
    private var splash: NativeWindow? = null

    fun run() {
        val comHr = Win32.ole32.CoInitializeEx(null, Win32.COINIT_APARTMENTTHREADED)
        if (comHr != 0 && comHr != RPC_E_CHANGED_MODE) {
            WebTVLog.e("Main", "CoInitializeEx falhou (hr=0x${comHr.toUInt().toString(16)})")
        }

        // Servidores locais (grade, imagens e player).
        DesktopAppServer.start()
        LocalImageServer.start()
        PlayerProxyServer.start()

        val wrapper = WebView2Wrapper()
        val controller = DesktopController(wrapper)
        this.wrapper = wrapper
        this.controller = controller

        wrapper.bindController(controller)
        wrapper.onPageStarted = { url -> controller.onPageStarted(url) }
        wrapper.onPageFinished = { url -> controller.onPageFinished(url) }
        wrapper.setNavigationBlocker { url -> controller.onUrlOverrideLoading(url) }
        wrapper.setPlayerProxyRedirect { url ->
            // O WebView2 injeta document-start em **todos** os frames, então o
            // player original (iframe cross-origin) já recebe o script. O proxy
            // local continua disponível como fallback (`-Dwebtv.proxyPlayer=true`).
            val useProxy = System.getProperty("webtv.proxyPlayer") == "true"
            if (useProxy && PlayerProxyServer.needsProxy(url)) {
                PlayerProxyServer.localUrlFor(url)
            } else {
                null
            }
        }

        val mainWindow = NativeWindow(
            title = "WebTV",
            width = 1280,
            height = 720,
            style = Win32.WS_OVERLAPPEDWINDOW,
            className = "WebTVMainWindow",
            showCommand = Win32.SW_SHOW,
        )
        UiDispatcher.install(mainWindow)

        mainWindow.onResize = { width, height -> wrapper.resize(width, height) }
        mainWindow.onClose = {
            WebTVLog.d("Main", "Fechando o WebTV Desktop")
            controller.destroy()
            mainWindow.destroy()
        }
        mainWindow.onDestroy = {
            controller.destroy()
        }

        // A janela principal precisa existir (e estar visível) para o WebView2
        // criar o controller; o splash fica por cima durante 2s.
        mainWindow.show()
        showSplash(mainWindow)

        // Cria o WebView2 (assíncrono: o callback chega no loop de mensagens).
        wrapper.attach(mainWindow.hwnd) {
            WebTVLog.d("Main", "WebView2 pronto - carregando a grade")
            controller.initialize()
        }

        messageLoop()
    }

    /** Splash de 2s (espelha o SplashActivity do Android). */
    private fun showSplash(mainWindow: NativeWindow) {
        val splashWindow = NativeWindow(
            title = "WebTV",
            width = 480,
            height = 260,
            style = Win32.WS_POPUP or Win32.WS_VISIBLE,
            className = "WebTVSplashWindow",
            showCommand = Win32.SW_SHOW,
            // O splash nao pode encerrar o app quando se fecha sozinho.
            quitOnDestroy = false,
        )
        splashWindow.createStaticLabel("WebTV", 480, 260)
        splashWindow.show()
        splash = splashWindow

        Timer("webtv-splash", true).schedule(SPLASH_MILLIS) {
            UiDispatcher.post {
                splashWindow.destroy()
                splash = null
                mainWindow.show()
            }
        }
    }

    /** Loop de mensagens Win32 (obrigatório para o WebView2). */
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

    private companion object {
        const val SPLASH_MILLIS = 2000L

        /** `RPC_E_CHANGED_MODE` - a thread já era COM de outro tipo. */
        const val RPC_E_CHANGED_MODE = -2147417850
    }
}

/** Alias de entrada (compatibilidade com `MainKt.class`). */
object MainKt {
    @JvmStatic
    fun main(args: Array<String>) {
        WebTVDesktopApp().run()
    }
}
