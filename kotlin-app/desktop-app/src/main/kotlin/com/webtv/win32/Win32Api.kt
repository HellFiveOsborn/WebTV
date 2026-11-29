package com.webtv.win32

import com.sun.jna.Callback
import com.sun.jna.Native
import com.sun.jna.Pointer
import com.sun.jna.Structure
import com.sun.jna.WString
import com.sun.jna.platform.win32.WinDef.HBRUSH
import com.sun.jna.platform.win32.WinDef.HCURSOR
import com.sun.jna.platform.win32.WinDef.HDC
import com.sun.jna.platform.win32.WinDef.HICON
import com.sun.jna.platform.win32.WinDef.HINSTANCE
import com.sun.jna.platform.win32.WinDef.HMENU
import com.sun.jna.platform.win32.WinDef.HWND
import com.sun.jna.platform.win32.WinDef.LPARAM
import com.sun.jna.platform.win32.WinDef.RECT
import com.sun.jna.platform.win32.WinDef.WPARAM
import com.sun.jna.platform.win32.WinUser
import com.sun.jna.win32.StdCallLibrary

/**
 * Camada Win32 mínima (JNA) usada pelo shell do WebTV Desktop.
 *
 * ## Por que Win32 puro (e não AWT/Swing/JavaFX)
 *
 * O WebView2 (Edge/Chromium embutido) exige que o **controller** seja criado
 * numa thread COM STA que tenha um **loop de mensagens** ativo. A EDT do AWT
 * e a thread do JavaFX não bombear mensagens nativas de forma confiável:
 * não podemos travar o event loop Java para fazer isso.
 *
 * Criando a janela com Win32 puro, a thread principal do app é a própria
 * thread STA com `GetMessage`/`DispatchMessage` - exatamente o que o WebView2
 * precisa. A janela continua sendo uma janela normal do Windows, decorada
 * (barra de título com minimizar/maximizar/fechar).
 */

/** `WNDCLASSEXW` (estrutura da classe de janela). */
class WNDCLASSEX : Structure() {
    @JvmField
    var cbSize: Int = 0

    @JvmField
    var style: Int = 0

    @JvmField
    var lpfnWndProc: Pointer? = null

    @JvmField
    var cbClsExtra: Int = 0

    @JvmField
    var cbWndExtra: Int = 0

    @JvmField
    var hInstance: HINSTANCE? = null

    @JvmField
    var hIcon: HICON? = null

    @JvmField
    var hCursor: HCURSOR? = null

    @JvmField
    var hbrBackground: Pointer? = null

    @JvmField
    var lpszMenuName: WString? = null

    @JvmField
    var lpszClassName: WString? = null

    @JvmField
    var hIconSm: HICON? = null

    override fun getFieldOrder(): List<String> = listOf(
        "cbSize", "style", "lpfnWndProc", "cbClsExtra", "cbWndExtra", "hInstance",
        "hIcon", "hCursor", "hbrBackground", "lpszMenuName", "lpszClassName", "hIconSm"
    )
}

/**
 * `RECT` passado **por valor** (a API `put_Bounds` do WebView2 recebe a
 * estrutura inline). O JNA só passa estrutura por valor quando ela implementa
 * `Structure.ByValue`.
 */
class RectByValue : Structure(), Structure.ByValue {
    @JvmField
    var left: Int = 0

    @JvmField
    var top: Int = 0

    @JvmField
    var right: Int = 0

    @JvmField
    var bottom: Int = 0

    override fun getFieldOrder(): List<String> = listOf("left", "top", "right", "bottom")
}

/** Assinatura do `WndProc` (LRESULT CALLBACK). */
interface WndProcCallback : Callback {
    fun wndProc(hwnd: HWND?, message: Int, wParam: WPARAM, lParam: LPARAM): LPARAM
}

/** `POINT` - ponto de tela (usado em `ClientToScreen`/`GetTextExtentPoint32`). */
class POINT : Structure() {
    @JvmField
    var x: Int = 0

    @JvmField
    var y: Int = 0

    override fun getFieldOrder(): List<String> = listOf("x", "y")
}

/**
 * `TRACKMOUSEEVENT` - pede a notificacao de `WM_MOUSELEAVE`.
 *
 * O layout importa: `cbSize` (4) + `dwFlags` (4) + `hwndTrack` (8, alinhado)
 * + `dwHoverTime` (4). O JNA calcula o tamanho da estrutura, entao basta
 * escrever `cbSize` corretamente (via `size()`).
 */
class TRACKMOUSEEVENT : Structure() {
    @JvmField
    var cbSize: Int = 0

    @JvmField
    var dwFlags: Int = 0

    @JvmField
    var hwndTrack: HWND? = null

    @JvmField
    var dwHoverTime: Int = 0

    override fun getFieldOrder(): List<String> = listOf("cbSize", "dwFlags", "hwndTrack", "dwHoverTime")
}

/** `PAINTSTRUCT` - estado de um `WM_PAINT`. */
class PAINTSTRUCT : Structure() {
    @JvmField
    var hdc: HDC? = null

    @JvmField
    var fErase: Int = 0

    @JvmField
    var rcPaint: RECT = RECT()

    @JvmField
    var fRestore: Int = 0

    @JvmField
    var fIncUpdate: Int = 0

    @JvmField
    var rgbReserved: ByteArray = ByteArray(32)

    override fun getFieldOrder(): List<String> =
        listOf("hdc", "fErase", "rcPaint", "fRestore", "fIncUpdate", "rgbReserved")
}

/**
 * Subconjunto de `user32` usado pelo app.
 */
interface User32Api : StdCallLibrary {
    fun RegisterClassExW(windowClass: WNDCLASSEX): Short
    fun CreateWindowExW(
        dwExStyle: Int,
        lpClassName: WString?,
        lpWindowName: WString?,
        dwStyle: Int,
        x: Int,
        y: Int,
        nWidth: Int,
        nHeight: Int,
        hWndParent: HWND?,
        hMenu: HMENU?,
        hInstance: HINSTANCE?,
        lpParam: Any?,
    ): HWND?

    fun DefWindowProcW(hwnd: HWND?, message: Int, wParam: WPARAM, lParam: LPARAM): LPARAM
    fun ShowWindow(hwnd: HWND, command: Int): Boolean
    fun UpdateWindow(hwnd: HWND): Boolean
    fun GetMessageW(message: WinUser.MSG?, hwnd: HWND?, min: Int, max: Int): Int
    fun TranslateMessage(message: WinUser.MSG?): Boolean
    fun DispatchMessageW(message: WinUser.MSG?): LPARAM
    fun PostQuitMessage(exitCode: Int)
    fun MessageBoxW(hwnd: HWND?, text: WString?, caption: WString?, type: Int): Int
    fun GetClientRect(hwnd: HWND, rect: RECT?): Boolean
    fun DestroyWindow(hwnd: HWND): Boolean
    fun SetWindowTextW(hwnd: HWND, text: WString?): Boolean
    fun SetWindowPos(
        hwnd: HWND,
        insertAfter: HWND?,
        x: Int,
        y: Int,
        width: Int,
        height: Int,
        flags: Int,
    ): Boolean

    fun GetSystemMetrics(index: Int): Int
    fun SetForegroundWindow(hwnd: HWND): Boolean
    fun IsWindow(hwnd: HWND): Boolean
    fun LoadIconW(instance: HINSTANCE?, name: WString?): HICON?

    /**
     * Carrega um icone de um arquivo (`LR_LOADFROMFILE`).
     *
     * O handle e devolvido como `HICON` (PointerType no JNA) - devolve-lo
     * como `Int` trunca o handle em 64 bits e a janela fica sem icone.
     */
    fun LoadImageW(
        instance: HINSTANCE?,
        name: WString?,
        type: Int,
        cx: Int,
        cy: Int,
        flags: Int,
    ): HICON?
    fun GetWindow(hwnd: HWND, command: Int): HWND?
    fun PostMessageW(hwnd: HWND, message: Int, wParam: Pointer?, lParam: Pointer?): Boolean

    // --- Desenho (botoes de icone da barra de navegacao) ----------------
    fun GetDC(hwnd: HWND): HDC?
    fun ReleaseDC(hwnd: HWND, hdc: HDC): Int

    /** DC da janela inteira (inclui a area nao-cliente / barra de titulo). */
    fun GetWindowDC(hwnd: HWND): HDC?
    fun RedrawWindow(hwnd: HWND, rect: RECT?, region: Pointer?, flags: Int): Boolean
    fun InvalidateRect(hwnd: HWND, rect: RECT?, erase: Boolean): Boolean
    fun FillRect(hdc: HDC, rect: RECT?, brush: HBRUSH?): Int
    fun DrawTextW(hdc: HDC, text: WString?, count: Int, rect: RECT?, flags: Int): Int
    fun SetCursor(cursor: Pointer?): Pointer?
    fun LoadCursorW(instance: HINSTANCE?, name: Pointer?): Pointer?
    fun TrackMouseEvent(event: TRACKMOUSEEVENT?): Boolean
    fun GetSysColor(index: Int): Int

    // --- Teclado ---------------------------------------------------------
    fun GetKeyState(vKey: Int): Short

    // --- Medidas da janela ----------------------------------------------
    fun GetWindowRect(hwnd: HWND, rect: RECT?): Boolean
    fun ClientToScreen(hwnd: HWND, point: POINT?): Boolean
    fun ScreenToClient(hwnd: HWND, point: POINT?): Boolean
    fun GetWindowTextW(hwnd: HWND, buffer: Pointer?, maxCount: Int): Int

    // --- Barra de titulo propria ----------------------------------------
    fun BeginPaint(hwnd: HWND, paint: PAINTSTRUCT?): HDC?
    fun EndPaint(hwnd: HWND, paint: PAINTSTRUCT?): Boolean
    fun IsZoomed(hwnd: HWND): Boolean
    fun GetDpiForWindow(hwnd: HWND): Int
    fun GetActiveWindow(): HWND?
    fun DrawIconEx(
        hdc: HDC,
        x: Int,
        y: Int,
        icon: HICON?,
        cx: Int,
        cy: Int,
        istep: Int,
        hbrFlickerFree: HBRUSH?,
        flags: Int,
    ): Boolean
}

/** Subconjunto de `gdi32`. */
interface Gdi32Api : StdCallLibrary {
    fun GetStockObject(index: Int): Pointer
    fun CreateSolidBrush(color: Int): HBRUSH
    fun DeleteObject(handle: Pointer): Boolean

    /**
     * Cria a fonte do sistema.
     *
     * ## Por que vive no `gdi32`
     *
     * `CreateFontW`, `SelectObject`, `SetTextColor` e `SetBkMode` sao
     * exportadas pelo **gdi32** - declarar no `user32` faria o JNA falhar
     * com `UnsatisfiedLinkError` na primeira chamada.
     */
    fun CreateFontW(
        height: Int,
        width: Int,
        escapement: Int,
        orientation: Int,
        weight: Int,
        italic: Int,
        underline: Int,
        strikeOut: Int,
        charset: Int,
        outputPrecision: Int,
        clipPrecision: Int,
        quality: Int,
        pitchAndFamily: Int,
        faceName: WString?,
    ): Pointer?

    fun SelectObject(hdc: HDC, obj: Pointer?): Pointer?
    fun SetTextColor(hdc: HDC, color: Int): Int
    fun SetBkMode(hdc: HDC, mode: Int): Int

    /** Cria uma caneta (`PS_SOLID`) para desenhar linhas/arcos. */
    fun CreatePen(style: Int, width: Int, color: Int): Pointer?

    fun MoveToEx(hdc: HDC, x: Int, y: Int, point: Pointer?): Boolean
    fun LineTo(hdc: HDC, x: Int, y: Int): Boolean
    fun Arc(hdc: HDC, left: Int, top: Int, right: Int, bottom: Int, start: Int, end: Int): Boolean

    /**
     * Mede o texto.
     *
     * `GetTextExtentPoint32W` e uma funcao **GDI** (esta no gdi32, nao no
     * user32) - declarar no user32 faria o JNA falhar com
     * `UnsatisfiedLinkError` na primeira chamada.
     */
    fun GetTextExtentPoint32W(hdc: HDC, text: WString?, count: Int, size: POINT?): Boolean

    /** Retangulo com cantos arredondados (fundo dos botoes no hover). */
    fun RoundRect(
        hdc: HDC,
        left: Int,
        top: Int,
        right: Int,
        bottom: Int,
        width: Int,
        height: Int,
    ): Boolean
}

/** Subconjunto de `dwmapi` (corner/dark mode/cor de destaque). */
interface DwmApiApi : StdCallLibrary {
    fun DwmSetWindowAttribute(
        hwnd: HWND,
        attribute: Int,
        value: com.sun.jna.ptr.IntByReference?,
        size: Int,
    ): Int

    fun DwmGetColorizationColor(
        color: com.sun.jna.ptr.IntByReference?,
        opaque: com.sun.jna.ptr.IntByReference?,
    ): Int
}

/** Subconjunto de `ole32` (COM). */
interface Ole32Api : StdCallLibrary {
    fun CoInitializeEx(reserved: Pointer?, coInit: Int): Int
    fun CoUninitialize()
    fun CoTaskMemAlloc(bytes: Int): Pointer?
    fun CoTaskMemFree(ptr: Pointer?)
}

/** Subconjunto de `kernel32`. */
interface Kernel32Api : StdCallLibrary {
    fun GetModuleHandleW(moduleName: WString?): HINSTANCE?
}

/**
 * Subconjunto de `advapi32` (registro do Windows).
 *
 * Usado para descobrir a versao do **WebView2 Runtime** instalada - o
 * WebView2 exige um `TargetCompatibleBrowserVersion` valido quando recebe um
 * `ICoreWebView2EnvironmentOptions` (com string vazia ele devolve
 * `E_INVALIDARG`).
 */
interface Advapi32Api : StdCallLibrary {
    fun RegGetValueW(
        hkey: com.sun.jna.platform.win32.WinReg.HKEY?,
        subKey: WString?,
        value: WString?,
        flags: Int,
        type: com.sun.jna.Pointer?,
        data: com.sun.jna.Pointer?,
        size: com.sun.jna.Pointer?,
    ): Int
}

/**ponteiros para as DLLs do sistema. */
object Win32 {
    val user32: User32Api = Native.load("user32", User32Api::class.java)
    val gdi32: Gdi32Api = Native.load("gdi32", Gdi32Api::class.java)
    val ole32: Ole32Api = Native.load("ole32", Ole32Api::class.java)
    val kernel32: Kernel32Api = Native.load("kernel32", Kernel32Api::class.java)
    val advapi32: Advapi32Api = Native.load("advapi32", Advapi32Api::class.java)
    val dwmapi: DwmApiApi = Native.load("dwmapi", DwmApiApi::class.java)

    /** `COINIT_APARTMENTTHREADED` - COM STA (obrigatório para o WebView2). */
    const val COINIT_APARTMENTTHREADED = 0x2

    /** `S_OK` do COM. */
    const val S_OK = 0

    // `GetWindowLongPtrW`
    const val GWL_STYLE = -16

    // Estilos de janela
    const val WS_OVERLAPPEDWINDOW = 0x00CF0000
    const val WS_POPUP = 0x80000000.toInt()
    const val WS_VISIBLE = 0x10000000
    const val WS_CHILD = 0x40000000
    const val WS_CAPTION = 0x00C00000
    const val WS_SYSMENU = 0x00080000
    const val WS_THICKFRAME = 0x00040000
    const val WS_MINIMIZEBOX = 0x00020000
    const val WS_MAXIMIZEBOX = 0x00010000

    // `ShowWindow`
    const val SW_SHOW = 5
    const val SW_HIDE = 0
    const val SW_MINIMIZE = 6
    const val SW_MAXIMIZE = 3
    const val SW_RESTORE = 9

    // `SetWindowPos`
    const val SWP_NOSIZE = 0x0001
    const val SWP_NOMOVE = 0x0002
    const val SWP_NOZORDER = 0x0004
    const val SWP_NOACTIVATE = 0x0010
    const val SWP_FRAMECHANGED = 0x0020

    // `MessageBoxW`
    const val MB_OK = 0x00000000
    const val MB_YESNO = 0x00000004
    const val MB_ICONQUESTION = 0x00000020
    const val MB_ICONERROR = 0x00000010
    const val IDYES = 6
    const val IDNO = 7

    // `GetStockObject`
    const val BLACK_BRUSH = 4
    const val NULL_BRUSH = 5
    const val WHITE_BRUSH = 6
    const val NULL_PEN = 8

    // `GetSystemMetrics`
    const val SM_CXSCREEN = 0
    const val SM_CYSCREEN = 1

    // `GetSystemMetrics` - medidas do frame/caption
    const val SM_CYCAPTION = 4
    const val SM_CXICON = 11
    const val SM_CYICON = 12
    const val SM_CXCURSOR = 13
    const val SM_CXSIZEFRAME = 32
    const val SM_CYSIZEFRAME = 33
    const val SM_CXSMICON = 49
    const val SM_CYSMICON = 50
    const val SM_CXPADDEDBORDER = 92

    // `GetSysColor`
    const val COLOR_ACTIVECAPTION = 2
    const val COLOR_WINDOWTEXT = 8
    const val COLOR_CAPTIONTEXT = 9
    const val COLOR_HIGHLIGHT = 12
    const val COLOR_BTNHIGHLIGHT = 14
    const val COLOR_GRAYTEXT = 17

    // `SetBkMode`
    const val TRANSPARENT = 1

    // `CreatePen`
    const val PS_SOLID = 0

    // `DrawTextW`
    const val DT_LEFT = 0x00000000
    const val DT_CENTER = 0x00000001
    const val DT_END_ELLIPSIS = 0x00008000
    const val DT_VCENTER = 0x00000004
    const val DT_SINGLELINE = 0x00000020
    const val DT_CALCRECT = 0x00000400
    const val DT_NOPREFIX = 0x00000800

    // `CreateFontW`
    const val DEFAULT_CHARSET = 1
    const val DEFAULT_QUALITY = 0
    const val FW_NORMAL = 400

    // `IDC_HAND` (MAKEINTRESOURCE)
    const val IDC_HAND = 32649

    // Mensagens de janela
    const val WM_DESTROY = 0x0002
    const val WM_SIZE = 0x0005
    const val WM_CLOSE = 0x0010
    const val WM_QUIT = 0x0012
    const val WM_ERASEBKGND = 0x0014
    const val WM_GETMINMAXINFO = 0x0024
    const val WM_SETFONT = 0x0030
    const val WM_PAINT = 0x000F
    const val WM_ACTIVATE = 0x0006
    const val WM_NCCALCSIZE = 0x0083
    const val WM_NCHITTEST = 0x0084
    const val WM_NCPAINT = 0x0085
    const val WM_NCACTIVATE = 0x0086
    const val WM_NCMOUSEMOVE = 0x00A0
    const val WM_NCLBUTTONDOWN = 0x00A1
    const val WM_NCLBUTTONUP = 0x00A2
    const val WM_NCMOUSELEAVE = 0x02A2
    const val WM_DPICHANGED = 0x02E0
    const val WM_MOUSEMOVE = 0x0200
    const val WM_LBUTTONDOWN = 0x0201
    const val WM_LBUTTONUP = 0x0202
    const val WM_LBUTTONDBLCLK = 0x0203
    const val WM_MOUSELEAVE = 0x02A3
    const val WM_SETCURSOR = 0x0020

    // Codigos de `WM_NCHITTEST`
    const val HTCAPTION = 2
    const val HTMINBUTTON = 8
    const val HTMAXBUTTON = 9
    const val HTLEFT = 10
    const val HTRIGHT = 11
    const val HTTOP = 12
    const val HTTOPLEFT = 13
    const val HTTOPRIGHT = 14
    const val HTBOTTOM = 15
    const val HTBOTTOMLEFT = 16
    const val HTBOTTOMRIGHT = 17
    const val HTCLOSE = 20

    // `HTCLIENT` - o ponto e tratado como area cliente.
    const val HTCLIENT = 0x0001

    // `TrackMouseEvent`
    const val TME_LEAVE = 0x00000002
    const val TME_NONCLIENT = 0x00000010

    // `DrawIconEx`
    const val DI_NORMAL = 0x0003

    // `DwmSetWindowAttribute`
    const val DWMWA_USE_IMMERSIVE_DARK_MODE = 20
    const val DWMWA_WINDOW_CORNER_PREFERENCE = 33
    const val DWMWCP_ROUND = 2

    // `RedrawWindow`
    const val RDW_INVALIDATE = 0x0001
    const val RDW_UPDATENOW = 0x0100
    const val RDW_FRAME = 0x0400

    // `WS_CLIPCHILDREN` - removido para os botoes poderem pintar sobre a caption
    const val WS_CLIPCHILDREN = 0x02000000

    // `WS_EX_*`
    const val WS_EX_NOACTIVATE = 0x08000000
    const val WS_EX_TOOLWINDOW = 0x00000080
}
