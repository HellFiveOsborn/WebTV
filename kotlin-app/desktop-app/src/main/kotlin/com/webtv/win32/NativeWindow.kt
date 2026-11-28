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
    }
}
