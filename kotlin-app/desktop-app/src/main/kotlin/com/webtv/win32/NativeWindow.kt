package com.webtv.win32

import com.sun.jna.Pointer
import com.sun.jna.WString
import com.sun.jna.platform.win32.WinDef.HWND
import com.sun.jna.platform.win32.WinDef.LPARAM
import com.sun.jna.platform.win32.WinDef.RECT
import com.sun.jna.platform.win32.WinDef.WPARAM
import com.webtv.WebTVLog

/**
 * Janela Win32 mínima (decorada, como uma janela normal do Windows).
 *
 * Existe porque o WebView2 precisa de uma thread STA com loop de mensagens:
 * a janela criada aqui **é** a janela do app, e o webview entra como filho
 * dela (o WebView2 cria o seu próprio HWND filho dentro deste).
 */
class NativeWindow(
    title: String,
    width: Int,
    height: Int,
    private val style: Int = Win32.WS_OVERLAPPEDWINDOW,
    private val exStyle: Int = 0,
    private val className: String = "WebTVWindow",
    private val showCommand: Int = Win32.SW_SHOW,
    private val centered: Boolean = true,

    /** Largura minima da janela (0 = liberado). */
    private val minWidth: Int = 0,

    /** Altura minima da janela (0 = liberada). */
    private val minHeight: Int = 0,
    /**
     * Barra de titulo **desenhada pelo app** (como Chrome/Edge fazem).
     *
     * O DWM ignora o que o app pinta no `WM_NCPAINT` (testado nesta maquina:
     * a pintura acontece, mas nao aparece na tela). Para ter botoes proprios
     * na barra de titulo, a area cliente passa a cobrir a janela inteira
     * (`WM_NCCALCSIZE`) e a caption e desenhada no `WM_PAINT`.
     */
    private val customFrame: Boolean = false,
    /**
     * Encerra o loop de mensagens quando a janela e destruida.
     *
     * O **splash** precisa de `false`: `PostQuitMessage` encerra a fila de
     * mensagens da *thread*, ou seja, derrubaria o app inteiro quando o
     * splash se fechasse sozinho.
     */
    private val quitOnDestroy: Boolean = true,
) {

    /** Handle da janela. */
    lateinit var hwnd: HWND
        private set

    /** Redimensionamento: `(largura, altura)` da área cliente. */
    var onResize: ((Int, Int) -> Unit)? = null

    /** Fechamento pedido pelo usuário (botão X). */
    var onClose: (() -> Unit)? = null

    /** Destruição da janela. */
    var onDestroy: (() -> Unit)? = null

    /** Mensagem customizada: devolve `true` para tratar. */
    var onCustomMessage: ((Int, WPARAM, LPARAM) -> Boolean)? = null

    /**
     * Desenho da **barra de titulo** (modo `customFrame`, em `WM_PAINT`).
     *
     * Recebe o DC da area cliente: o topo da janela e `y = 0` e a caption
     * ocupa de `0` ate a altura configurada pelo app.
     */
    var onPaint: ((com.sun.jna.platform.win32.WinDef.HDC) -> Unit)? = null

    /**
     * Hit-test da janela (`WM_NCHITTEST`), em **coordenadas de tela**.
     *
     * @return codigo `HT*` ou `null` para o comportamento padrao.
     */
    var onHitTest: ((Int, Int) -> Int?)? = null

    /**
     * Mouse na area cliente: `(mensagem, x, y)`.
     *
     * @return `true` quando o evento foi consumido.
     */
    var onClientMouse: ((Int, Int, Int) -> Boolean)? = null

    /** Mouse sobre a parte nao-cliente (`WM_NCMOUSEMOVE`), coords de tela. */
    var onNcMouseMove: ((Int, Int) -> Unit)? = null

    /** Mouse saiu da parte nao-cliente (`WM_NCMOUSELEAVE`). */
    var onNcMouseLeave: (() -> Unit)? = null

    /** Botao pressionado/solto na parte nao-cliente: `(mensagem, wParam, x, y)`; `true` consome. */
    var onNcButton: ((Int, Int, Int, Int) -> Boolean)? = null

    /** Cursor: devolve `true` quando o app definiu o cursor. */
    var onSetCursor: (() -> Boolean)? = null

    /** Texto do controle filho estático (usado no splash). */
    var staticLabel: String? = null

    private val wndProc = object : WndProcCallback {
        override fun wndProc(hwnd: HWND?, message: Int, wParam: WPARAM, lParam: LPARAM): LPARAM {
            val target = hwnd ?: this@NativeWindow.hwnd
            when (message) {
                Win32.WM_SIZE -> {
                    val (w, h) = clientSize(target)
                    onResize?.invoke(w, h)
                }

                Win32.WM_CLOSE -> {
                    onClose?.invoke()
                }

                Win32.WM_DESTROY -> {
                    onDestroy?.invoke()
                    if (quitOnDestroy) {
                        Win32.user32.PostQuitMessage(0)
                    }
                }

                // Barra de titulo propria: a area cliente cobre a janela
                // inteira. Maximizada, o retangulo e reduzido pelo frame
                // invisivel (senao o conteudo fica cortado nas bordas).
                Win32.WM_NCCALCSIZE -> {
                    if (customFrame) {
                        // `wParam` TRUE: `lParam` e `NCCALCSIZE_PARAMS`
                        // (`rgrc[0]` no inicio). FALSE: `lParam` e o `RECT` do
                        // cliente. A escrita e a mesma - e precisa acontecer
                        // nas **duas** chamadas, senao a segunda desfaz o
                        // ajuste da primeira e o conteudo fica cortado.
                        if (Win32.user32.IsZoomed(target)) {
                            // `Pointer(addr)` (e nao `createConstant`): o
                            // ponteiro opaco do JNA nao pode ser lido/escrito.
                            val params = Pointer(lParam.toLong())
                            val frameX = Win32.user32.GetSystemMetrics(Win32.SM_CXSIZEFRAME) +
                                Win32.user32.GetSystemMetrics(Win32.SM_CXPADDEDBORDER)
                            val frameY = Win32.user32.GetSystemMetrics(Win32.SM_CYSIZEFRAME) +
                                Win32.user32.GetSystemMetrics(Win32.SM_CXPADDEDBORDER)
                            params.setInt(0, params.getInt(0) + frameX) // left
                            params.setInt(4, params.getInt(4) + frameY) // top
                            params.setInt(8, params.getInt(8) - frameX) // right
                            params.setInt(12, params.getInt(12) - frameY) // bottom
                        }
                        return LPARAM(0)
                    }
                }

                // Tamanho minimo da janela (a barra própria nao pode ficar espremida).
                Win32.WM_GETMINMAXINFO -> {
                    if (minWidth > 0 && minHeight > 0) {
                        // `ptMinTrackSize` fica no offset 24 da estrutura.
                        val info = Pointer(lParam.toLong())
                        info.setInt(24, minWidth)
                        info.setInt(28, minHeight)
                        return LPARAM(0)
                    }
                }

                // Mudanca de DPI (arrastar para outro monitor): re-calcula a
                // barra com a nova escala.
                Win32.WM_DPICHANGED -> {
                    val (w, h) = clientSize(target)
                    onResize?.invoke(w, h)
                }

                Win32.WM_PAINT -> {
                    val painter = onPaint
                    if (painter != null) {
                        val paint = PAINTSTRUCT()
                        val hdc = Win32.user32.BeginPaint(target, paint)
                        if (hdc != null) {
                            try {
                                painter(hdc)
                            } finally {
                                Win32.user32.EndPaint(target, paint)
                            }
                        }
                        return LPARAM(0)
                    }
                }

                Win32.WM_ERASEBKGND -> {
                    if (onPaint != null) return LPARAM(1)
                }

                // Ativacao/inativacao muda a cor do titulo.
                Win32.WM_ACTIVATE -> {
                    if (customFrame) {
                        Win32.user32.InvalidateRect(target, null, false)
                    }
                }

                Win32.WM_NCHITTEST -> {
                    val hitTest = onHitTest
                    if (hitTest != null) {
                        val x = signedLowWord(lParam)
                        val y = signedHighWord(lParam)
                        val code = hitTest(x, y)
                        if (code != null) return LPARAM(code.toLong())
                    }
                }

                Win32.WM_NCMOUSEMOVE -> {
                    onNcMouseMove?.invoke(signedLowWord(lParam), signedHighWord(lParam))
                }

                Win32.WM_NCMOUSELEAVE -> {
                    onNcMouseLeave?.invoke()
                }

                Win32.WM_NCLBUTTONDOWN,
                Win32.WM_NCLBUTTONUP,
                -> {
                    val handler = onNcButton
                    if (handler != null &&
                        handler(message, wParam.toInt(), signedLowWord(lParam), signedHighWord(lParam))
                    ) {
                        return LPARAM(0)
                    }
                }

                Win32.WM_MOUSEMOVE,
                Win32.WM_LBUTTONDOWN,
                Win32.WM_LBUTTONUP,
                Win32.WM_LBUTTONDBLCLK,
                Win32.WM_MOUSELEAVE,
                -> {
                    val handler = onClientMouse
                    if (handler != null) {
                        val x = signedLowWord(lParam)
                        val y = signedHighWord(lParam)
                        if (handler(message, x, y)) return LPARAM(0)
                    }
                }

                Win32.WM_SETCURSOR -> {
                    if (onSetCursor?.invoke() == true) return LPARAM(1)
                }

                else -> {
                    if (message >= WM_APP) {
                        if (onCustomMessage?.invoke(message, wParam, lParam) == true) {
                            return LPARAM(0)
                        }
                    }
                }
            }
            return Win32.user32.DefWindowProcW(target, message, wParam, lParam)
        }
    }

    init {
        val instance = Win32.kernel32.GetModuleHandleW(null)
            ?: throw IllegalStateException("GetModuleHandleW falhou")

        val windowClass = WNDCLASSEX().apply {
            cbSize = WNDCLASSEX().size()
            style = 0x0003 // CS_HREDRAW | CS_VREDRAW
            lpfnWndProc = com.sun.jna.CallbackReference.getFunctionPointer(wndProc)
            hInstance = instance
            hbrBackground = Win32.gdi32.GetStockObject(Win32.BLACK_BRUSH)
            lpszClassName = WString(className)
            // Icone do app (o padrao seria o icone do Java, porque o processo
            // e o `javaw.exe` do runtime embutido).
            hIcon = AppIcon.big()
            hIconSm = AppIcon.small()
        }
        Win32.user32.RegisterClassExW(windowClass)

        val screenWidth = Win32.user32.GetSystemMetrics(Win32.SM_CXSCREEN)
        val screenHeight = Win32.user32.GetSystemMetrics(Win32.SM_CYSCREEN)
        val x = if (centered) (screenWidth - width) / 2 else 0
        val y = if (centered) (screenHeight - height) / 2 else 0

        val created = Win32.user32.CreateWindowExW(
            exStyle,
            WString(className),
            WString(title),
            style,
            x,
            y,
            width,
            height,
            null,
            null,
            instance,
            null,
        ) ?: throw IllegalStateException("CreateWindowExW falhou para a classe $className")

        hwnd = created

        if (customFrame) {
            // Forca o recalculo da area cliente (WM_NCCALCSIZE com TRUE):
            // na criacao o Windows manda apenas wParam = FALSE.
            Win32.user32.SetWindowPos(
                created,
                null,
                0,
                0,
                0,
                0,
                Win32.SWP_FRAMECHANGED or Win32.SWP_NOMOVE or Win32.SWP_NOSIZE or
                    Win32.SWP_NOZORDER or Win32.SWP_NOACTIVATE,
            )

            // Cantos arredondados do Windows 11 e tema escuro no DWM (borda
            // e sombra acompanham o tema do sistema).
            val round = com.sun.jna.ptr.IntByReference(Win32.DWMWCP_ROUND)
            Win32.dwmapi.DwmSetWindowAttribute(
                created,
                Win32.DWMWA_WINDOW_CORNER_PREFERENCE,
                round,
                4,
            )
            if (!Palette.isLight()) {
                val dark = com.sun.jna.ptr.IntByReference(1)
                Win32.dwmapi.DwmSetWindowAttribute(
                    created,
                    Win32.DWMWA_USE_IMMERSIVE_DARK_MODE,
                    dark,
                    4,
                )
            }
        }

        Win32.user32.UpdateWindow(created)
    }

    /** Mostra a janela. */
    fun show() {
        Win32.user32.ShowWindow(hwnd, showCommand)
        Win32.user32.SetForegroundWindow(hwnd)
    }

    /** Esconde a janela. */
    fun hide() {
        Win32.user32.ShowWindow(hwnd, Win32.SW_HIDE)
    }

    /** Destroi a janela. */
    fun destroy() {
        Win32.user32.DestroyWindow(hwnd)
    }

    /** Define o texto do controle estático (splash). */
    fun setStaticText(text: String) {
        staticLabel = text
        val child = Win32.user32.GetWindow(hwnd, GW_CHILD)
        if (child != null) {
            Win32.user32.SetWindowTextW(child, WString(text))
        }
    }

    /** Cria um controle estático (texto centralizado). */
    fun createStaticLabel(text: String, width: Int, height: Int) {
        val child = Win32.user32.CreateWindowExW(
            0,
            WString("STATIC"),
            WString(text),
            Win32.WS_CHILD or Win32.WS_VISIBLE or 0x00000001, // SS_CENTER
            0,
            0,
            width,
            height,
            hwnd,
            null,
            Win32.kernel32.GetModuleHandleW(null),
            null,
        )
        if (child != null) {
            Win32.user32.SetWindowTextW(child, WString(text))
        }
    }

    /** Tamanho da área cliente. */
    fun clientSize(): Pair<Int, Int> = clientSize(hwnd)

    /**
     * Tamanho da área cliente de uma janela específica.
     *
     * O `WM_SIZE` chega **durante** o `CreateWindowExW` (antes de a propriedade
     * `hwnd` existir), então o handler usa o HWND recebido no callback.
     */
    private fun clientSize(target: HWND?): Pair<Int, Int> {
        val window = target ?: return 0 to 0
        val rect = RECT()
        Win32.user32.GetClientRect(window, rect)
        return rect.right - rect.left to rect.bottom - rect.top
    }

    companion object {
        /** Primeira mensagem privada da aplicação (`WM_APP`). */
        const val WM_APP = 0x8000

        /** Mensagem usada para fechar o splash e mostrar a janela principal. */
        const val WM_SPLASH_DONE = WM_APP + 1

        /** `GW_CHILD` - primeiro filho da janela. */
        const val GW_CHILD = 5

        /** Palavra baixa do `lParam` (com sinal). */
        private fun signedLowWord(lParam: LPARAM): Int =
            (lParam.toInt() and 0xFFFF).toShort().toInt()

        /** Palavra alta do `lParam` (com sinal). */
        private fun signedHighWord(lParam: LPARAM): Int =
            ((lParam.toInt() shr 16) and 0xFFFF).toShort().toInt()
    }
}
