package com.webtv

import com.sun.jna.platform.win32.WinUser
import com.webtv.win32.CaptionNav
import com.webtv.win32.NativeWindow
import com.webtv.win32.NavButton
import com.webtv.win32.NavIcon
import com.webtv.win32.UiDispatcher
import com.webtv.win32.Win32
import com.webtv.win32.WindowAction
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
    private var backButton: NavButton? = null
    private var handCursor: com.sun.jna.Pointer? = null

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
        wrapper.onPageStarted = { url ->
            controller.onPageStarted(url)
            refreshNavButtons()
        }
        wrapper.onPageFinished = { url ->
            controller.onPageFinished(url)
            refreshNavButtons()
        }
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
            // Barra de titulo desenhada pelo app (o DWM ignora o WM_NCPAINT
            // no Windows 11 - ver `CaptionNav`).
            customFrame = true,
            // A barra propria precisa de espaco para os botoes.
            minWidth = 900,
            minHeight = 560,
        )
        UiDispatcher.install(mainWindow)

        // Botoes de navegacao (voltar / recarregar) **na barra de titulo**,
        // ao lado do titulo da janela.
        val backButton = NavButton(NavIcon.BACK) {
            UiDispatcher.run { wrapper.goBackOrClose() }
            refreshNavButtons()
        }
        val reloadButton = NavButton(NavIcon.RELOAD) {
            WebTVLog.d("Main", "Botao recarregar clicado")
            UiDispatcher.run { wrapper.reloadPage() }
        }
        val captionNav = CaptionNav(mainWindow.hwnd, listOf(backButton, reloadButton)) { action ->
            when (action) {
                WindowAction.MINIMIZE -> {
                    WebTVLog.d("Main", "Botao minimizar clicado")
                    Win32.user32.ShowWindow(mainWindow.hwnd, Win32.SW_MINIMIZE)
                }

                WindowAction.TOGGLE_MAXIMIZE -> {
                    if (Win32.user32.IsZoomed(mainWindow.hwnd)) {
                        WebTVLog.d("Main", "Botao restaurar clicado")
                        Win32.user32.ShowWindow(mainWindow.hwnd, Win32.SW_RESTORE)
                    } else {
                        WebTVLog.d("Main", "Botao maximizar clicado")
                        Win32.user32.ShowWindow(mainWindow.hwnd, Win32.SW_MAXIMIZE)
                    }
                }

                WindowAction.CLOSE -> {
                    WebTVLog.d("Main", "Botao fechar clicado")
                    Win32.user32.PostMessageW(
                        mainWindow.hwnd,
                        Win32.WM_CLOSE,
                        null,
                        null,
                    )
                }
            }
        }
        this.backButton = backButton

        mainWindow.onPaint = { hdc -> captionNav.paint(hdc) }
        mainWindow.onHitTest = { screenX, screenY ->
            hitTest(mainWindow.hwnd, captionNav, screenX, screenY)
        }
        mainWindow.onClientMouse = { message, x, y -> captionNav.onMouse(message, x, y) }
        mainWindow.onNcMouseMove = { x, y -> captionNav.onNcMouseMove(x, y) }
        mainWindow.onNcMouseLeave = { captionNav.onNcMouseLeave() }
        mainWindow.onNcButton = { message, _, x, y ->
            captionNav.onNcButton(message, x, y)
        }
        mainWindow.onSetCursor = {
            if (captionNav.isOverButton()) {
                Win32.user32.SetCursor(handCursor())
                true
            } else {
                false
            }
        }

        mainWindow.onResize = { width, height ->
            captionNav.layout()
            wrapper.topInset = captionNav.captionHeight
            wrapper.resize(width, height)
        }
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
        // Os botoes da caption so podem ser posicionados depois que a janela
        // tem posicao real na tela (a altura da caption depende do tema).
        captionNav.layout()
        wrapper.topInset = captionNav.captionHeight
        showSplash(mainWindow)

        // Cria o WebView2 (assíncrono: o callback chega no loop de mensagens).
        wrapper.attach(mainWindow.hwnd) {
            WebTVLog.d("Main", "WebView2 pronto - carregando a grade")
            controller.initialize()
        }

        messageLoop()
    }

    /**
     * Hit-test da janela inteira.
     *
     * Como a area cliente cobre a janela toda (`customFrame`), o Windows nao
     * sabe mais onde ficam as bordas de redimensionamento nem a caption -
     * tudo isso e respondido aqui:
     *
     *  - bordas -> `HTLEFT`/`HTTOP`/... (redimensionar);
     *  - botoes da janela -> `HTMINBUTTON`/`HTMAXBUTTON`/`HTCLOSE` (o
     *    Windows executa a acao e mostra os snap layouts);
     *  - botoes de navegacao -> `HTCLIENT` (o clique chega em `onMouse`);
     *  - resto da barra -> `HTCAPTION` (arrastar, duplo clique maximiza).
     */
    private fun hitTest(
        hwnd: com.sun.jna.platform.win32.WinDef.HWND,
        captionNav: CaptionNav,
        screenX: Int,
        screenY: Int,
    ): Int? {
        val point = com.webtv.win32.POINT().apply { x = screenX; y = screenY }
        if (!Win32.user32.ScreenToClient(hwnd, point)) return null

        if (!Win32.user32.IsZoomed(hwnd)) {
            val frameX = Win32.user32.GetSystemMetrics(Win32.SM_CXSIZEFRAME) +
                Win32.user32.GetSystemMetrics(Win32.SM_CXPADDEDBORDER)
            val frameY = Win32.user32.GetSystemMetrics(Win32.SM_CYSIZEFRAME) +
                Win32.user32.GetSystemMetrics(Win32.SM_CXPADDEDBORDER)
            val rect = com.sun.jna.platform.win32.WinDef.RECT()
            if (Win32.user32.GetClientRect(hwnd, rect)) {
                val width = rect.right - rect.left
                val height = rect.bottom - rect.top
                val left = point.x < frameX
                val right = point.x >= width - frameX
                val top = point.y < frameY
                val bottom = point.y >= height - frameY
                if (left || right || top || bottom) {
                    return when {
                        top && left -> Win32.HTTOPLEFT
                        top && right -> Win32.HTTOPRIGHT
                        bottom && left -> Win32.HTBOTTOMLEFT
                        bottom && right -> Win32.HTBOTTOMRIGHT
                        left -> Win32.HTLEFT
                        right -> Win32.HTRIGHT
                        top -> Win32.HTTOP
                        else -> Win32.HTBOTTOM
                    }
                }
            }
        }

        return captionNav.hitTest(point.x, point.y)
    }

    /**
     * Atualiza o estado do botao "voltar".
     *
     * Ele so fica ativo quando ha **algo para voltar**: um canal aberto
     * (o botao fecha o player) ou historico no webview.
     */
    private fun refreshNavButtons() {
        val button = backButton ?: return
        val controller = controller
        val hasChannel = controller?.activeChannelId != null
        val hasHistory = wrapper?.canGoBack() == true
        button.enabled = hasChannel || hasHistory
    }

    /** Cursor de mao (IDC_HAND) para os botoes da caption. */
    private fun handCursor(): com.sun.jna.Pointer? {
        if (handCursor == null) {
            handCursor = Win32.user32.LoadCursorW(
                null,
                com.sun.jna.Pointer.createConstant(Win32.IDC_HAND.toLong()),
            )
        }
        return handCursor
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

        // Encerra o processo: se sobrar qualquer thread nao-daemon, o
        // `exit` trava (e o launcher nunca libera o mutex de instancia
        // unica, fazendo a proxima abertura acusar "ja esta aberto").
        // O watchdog da o `halt` nesse caso.
        WebTVLog.d("Main", "Loop de mensagens encerrado - finalizando o processo")
        System.out.flush()
        System.err.flush()
        val watchdog = Thread({
            try {
                Thread.sleep(3_000)
                Runtime.getRuntime().halt(0)
            } catch (_: Throwable) {
            }
        }, "webtv-exit-watchdog")
        watchdog.isDaemon = true
        watchdog.start()
        System.exit(0)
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
