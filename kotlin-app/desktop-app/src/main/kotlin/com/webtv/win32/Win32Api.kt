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

/** Subconjunto de `user32` usado pelo app. */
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
}

/** Subconjunto de `gdi32`. */
interface Gdi32Api : StdCallLibrary {
    fun GetStockObject(index: Int): Pointer
    fun CreateSolidBrush(color: Int): HBRUSH
    fun DeleteObject(handle: Pointer): Boolean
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

    /** `COINIT_APARTMENTTHREADED` - COM STA (obrigatório para o WebView2). */
    const val COINIT_APARTMENTTHREADED = 0x2

    /** `S_OK` do COM. */
    const val S_OK = 0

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

    // `MessageBoxW`
    const val MB_OK = 0x00000000
    const val MB_YESNO = 0x00000004
    const val MB_ICONQUESTION = 0x00000020
    const val MB_ICONERROR = 0x00000010
    const val IDYES = 6
    const val IDNO = 7

    // `GetStockObject`
    const val BLACK_BRUSH = 4
    const val WHITE_BRUSH = 6

    // `GetSystemMetrics`
    const val SM_CXSCREEN = 0
    const val SM_CYSCREEN = 1

    // Mensagens de janela
    const val WM_DESTROY = 0x0002
    const val WM_SIZE = 0x0005
    const val WM_CLOSE = 0x0010
    const val WM_QUIT = 0x0012
    const val WM_ERASEBKGND = 0x0014
    const val WM_GETMINMAXINFO = 0x0024
}
