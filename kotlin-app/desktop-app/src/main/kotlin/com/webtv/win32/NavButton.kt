package com.webtv.win32

import com.sun.jna.Pointer
import com.sun.jna.WString
import com.sun.jna.platform.win32.WinDef.HDC
import com.sun.jna.platform.win32.WinDef.HWND
import com.sun.jna.platform.win32.WinDef.RECT
import kotlin.math.roundToInt

/**
 * Icones de navegacao da barra de titulo (voltar / recarregar).
 *
 * O desenho usa a fonte de icones do Windows (**Segoe MDL2 Assets**), a
 * mesma que o Explorador de Arquivos usa. Se a fonte nao existir, o botao
 * cai no desenho feito com primitivas GDI.
 */
enum class NavIcon(
    /** Glifo da Segoe MDL2 Assets. */
    internal val glyph: String,
) {
    /** `Back` - voltar. */
    BACK("\uE72A"),

    /** `Refresh` - recarregar. */
    RELOAD("\uE72C"),
}

/**
 * Botao de icone da barra de titulo (voltar / recarregar).
 *
 * A caption e **desenhada pelo app** (ver [CaptionNav]): o retangulo usa
 * coordenadas de cliente, com `top = 0` no topo da janela.
 */
class NavButton(
    private val icon: NavIcon,
    private val onClick: () -> Unit,
) {

    /** Retangulo do botao (coordenadas de cliente). */
    var rect: RECT = RECT()
        private set

    /** Habilitado/desabilitado (o "voltar" fica apagado sem historico). */
    var enabled: Boolean = true
        set(value) {
            if (field == value) return
            field = value
            hovered = false
            pressed = false
        }

    /** Mouse sobre o botao. */
    var hovered: Boolean = false
        internal set

    /** Botao pressionado. */
    var pressed: Boolean = false
        internal set

    /** true se o ponto (coordenadas de cliente) esta sobre o botao. */
    fun hitTest(x: Int, y: Int): Boolean =
        x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom

    /** Define o retangulo do botao (coordenadas de cliente). */
    fun setRect(left: Int, top: Int, right: Int, bottom: Int) {
        rect.left = left
        rect.top = top
        rect.right = right
        rect.bottom = bottom
    }

    /** Desenha o botao. */
    fun paint(hdc: HDC) {
        if (hovered || pressed) {
            val color = if (pressed) Palette.navPressed() else Palette.navHover()
            val brush = Win32.gdi32.CreateSolidBrush(color)
            val nullPen = Win32.gdi32.GetStockObject(Win32.NULL_PEN)
            val previousPen = Win32.gdi32.SelectObject(hdc, nullPen)
            try {
                Win32.gdi32.RoundRect(
                    hdc,
                    rect.left + 2,
                    rect.top + 2,
                    rect.right - 2,
                    rect.bottom - 2,
                    6,
                    6,
                )
            } finally {
                Win32.gdi32.SelectObject(hdc, previousPen)
                Win32.gdi32.DeleteObject(brush.pointer)
            }
        }

        val color = if (enabled) Palette.navIcon() else Palette.navIconDisabled()
        Win32.gdi32.SetBkMode(hdc, Win32.TRANSPARENT)
        Win32.gdi32.SetTextColor(hdc, color)

        val font = CaptionFonts.navIcon()
        if (font != null) {
            val previous = Win32.gdi32.SelectObject(hdc, font)
            try {
                Win32.user32.DrawTextW(
                    hdc,
                    WString(icon.glyph),
                    -1,
                    rect,
                    Win32.DT_CENTER or Win32.DT_VCENTER or
                        Win32.DT_SINGLELINE or Win32.DT_NOPREFIX,
                )
            } finally {
                Win32.gdi32.SelectObject(hdc, previous)
            }
        } else {
            drawFallback(hdc, color)
        }
    }

    /**
     * Desenho alternativo (sem a fonte de icones do Windows).
     *
     * Voltar = seta para a esquerda; recarregar = arco com seta.
     */
    private fun drawFallback(hdc: HDC, color: Int) {
        val pen = Win32.gdi32.CreatePen(Win32.PS_SOLID, 1, color) ?: return
        val previous = Win32.gdi32.SelectObject(hdc, pen)
        try {
            val cx = (rect.left + rect.right) / 2
            val cy = (rect.top + rect.bottom) / 2
            when (icon) {
                NavIcon.BACK -> {
                    Win32.gdi32.MoveToEx(hdc, cx + 4, cy - 5, null)
                    Win32.gdi32.LineTo(hdc, cx - 2, cy)
                    Win32.gdi32.LineTo(hdc, cx + 4, cy + 5)
                    Win32.gdi32.MoveToEx(hdc, cx - 2, cy, null)
                    Win32.gdi32.LineTo(hdc, cx + 4, cy)
                }

                NavIcon.RELOAD -> {
                    val radius = 5
                    // Arco de ~280 graus (angulos em 1/1000 de grau).
                    Win32.gdi32.Arc(
                        hdc,
                        cx - radius,
                        cy - radius,
                        cx + radius,
                        cy + radius,
                        40 * 1000,
                        320 * 1000,
                    )
                    // Setinha na ponta do arco.
                    Win32.gdi32.MoveToEx(hdc, cx + radius, cy - 2, null)
                    Win32.gdi32.LineTo(hdc, cx + radius - 1, cy - 6)
                    Win32.gdi32.LineTo(hdc, cx + radius - 5, cy - 4)
                }
            }
        } finally {
            Win32.gdi32.SelectObject(hdc, previous)
            Win32.gdi32.DeleteObject(pen)
        }
    }

    /** Dispara o clique. */
    fun click() {
        if (enabled) onClick()
    }
}

/** Botoes da janela (minimizar / maximizar / fechar), desenhados pelo app. */
private enum class WindowButton(val glyph: String) {
    MINIMIZE("\uE921"),
    MAXIMIZE("\uE922"),
    RESTORE("\uE923"),
    CLOSE("\uE8BB"),
}

/** Acao de um botao da janela. */
enum class WindowAction {
    MINIMIZE,
    TOGGLE_MAXIMIZE,
    CLOSE,
}

/**
 * Barra de titulo **desenhada pelo app**.
 *
 * ## Por que nao usar a caption do sistema
 *
 * No Windows 11 o DWM desenha a caption por cima de tudo e **descarta** o
 * que o app pinta no `WM_NCPAINT` (testado nesta maquina: a pintura
 * acontece, o `FillRect` devolve sucesso, mas nada aparece na tela).
 *
 * A solucao e a mesma de Chrome/Edge: a area cliente cobre a janela inteira
 * (`WM_NCCALCSIZE`) e a barra de titulo e desenhada no `WM_PAINT`, com os
 * botoes de janela respondendo via `WM_NCHITTEST` (`HTMINBUTTON`,
 * `HTMAXBUTTON`, `HTCLOSE`) - o comportamento nativo (arrastar, duplo
 * clique, snap layouts) continua valendo.
 */
class CaptionNav(
    private val parent: HWND,
    private val buttons: List<NavButton>,
    /** Acao pedida pelo usuario em minimizar/maximizar/fechar. */
    private val onWindowAction: (WindowAction) -> Unit,
) {

    /** Altura da barra de titulo (px). */
    var captionHeight: Int = 0
        private set

    /** Escala do DPI atual (1.0 = 96 DPI). */
    private var scale = 1.0

    /** Largura da area cliente na ultima medicao. */
    private var clientWidth = 0

    private val minRect = RECT()
    private val maxRect = RECT()
    private val closeRect = RECT()

    private var hover: WindowButton? = null
    private var pressed: WindowButton? = null

    /** Reposiciona os botoes (chamar no `WM_SIZE` e ao criar a janela). */
    fun layout() {
        val dpi = Win32.user32.GetDpiForWindow(parent)
        scale = if (dpi in 48..480) dpi / 96.0 else 1.0
        CaptionFonts.updateScale(scale)

        val caption = Win32.user32.GetSystemMetrics(Win32.SM_CYCAPTION) +
            Win32.user32.GetSystemMetrics(Win32.SM_CYSIZEFRAME) +
            Win32.user32.GetSystemMetrics(Win32.SM_CXPADDEDBORDER)
        captionHeight = if (caption > 0) caption else 31

        val rect = RECT()
        if (Win32.user32.GetClientRect(parent, rect)) {
            clientWidth = rect.right - rect.left
        }

        // Botoes de janela: encostados no canto superior direito, como na
        // caption nativa (46px de largura, altura inteira da barra).
        val buttonWidth = (46 * scale).roundToInt()
        setRect(closeRect, clientWidth - buttonWidth, 0, clientWidth, captionHeight)
        setRect(maxRect, clientWidth - 2 * buttonWidth, 0, clientWidth - buttonWidth, captionHeight)
        setRect(minRect, clientWidth - 3 * buttonWidth, 0, clientWidth - 2 * buttonWidth, captionHeight)

        // Botoes de navegacao: depois do titulo, centralizados na vertical.
        val size = (26 * scale).roundToInt()
        val top = (captionHeight - size) / 2
        var x = titleStartX() + titleWidth() + (12 * scale).roundToInt()
        buttons.forEach { button ->
            button.setRect(x, top, x + size, top + size)
            x += size + (2 * scale).roundToInt()
        }
        invalidate()
    }

    /** Pinta a barra de titulo (`WM_PAINT`). */
    fun paint(hdc: HDC) {
        if (captionHeight <= 0) return
        val active = Win32.user32.GetActiveWindow() == parent
        val width = clientWidth.coerceAtLeast(1)

        // Fundo da caption.
        val background = RECT().apply { right = width; bottom = captionHeight }
        val brush = Win32.gdi32.CreateSolidBrush(Palette.captionBackground())
        Win32.user32.FillRect(hdc, background, brush)
        Win32.gdi32.DeleteObject(brush.pointer)

        // Icone do app.
        val iconSize = (16 * scale).roundToInt()
        val iconX = (8 * scale).roundToInt()
        val icon = AppIcon.small()
        if (icon != null) {
            Win32.user32.DrawIconEx(
                hdc,
                iconX,
                (captionHeight - iconSize) / 2,
                icon,
                iconSize,
                iconSize,
                0,
                null,
                Win32.DI_NORMAL,
            )
        }

        // Titulo.
        val titleFont = CaptionFonts.title()
        if (titleFont != null) {
            val titleRect = RECT().apply {
                left = titleStartX()
                top = 0
                right = minRect.left - (12 * scale).roundToInt()
                bottom = captionHeight
            }
            Win32.gdi32.SetBkMode(hdc, Win32.TRANSPARENT)
            Win32.gdi32.SetTextColor(hdc, Palette.title(active))
            val previous = Win32.gdi32.SelectObject(hdc, titleFont)
            try {
                Win32.user32.DrawTextW(
                    hdc,
                    WString(windowTitle()),
                    -1,
                    titleRect,
                    Win32.DT_LEFT or Win32.DT_VCENTER or Win32.DT_SINGLELINE or
                        Win32.DT_NOPREFIX or Win32.DT_END_ELLIPSIS,
                )
            } finally {
                Win32.gdi32.SelectObject(hdc, previous)
            }
        }

        // Botoes de navegacao.
        buttons.forEach { it.paint(hdc) }

        // Botoes da janela.
        val maximized = Win32.user32.IsZoomed(parent)
        paintWindowButton(hdc, minRect, WindowButton.MINIMIZE, active)
        paintWindowButton(hdc, maxRect, if (maximized) WindowButton.RESTORE else WindowButton.MAXIMIZE, active)
        paintWindowButton(hdc, closeRect, WindowButton.CLOSE, active)
    }

    /** Desenha um botao da janela (minimizar/maximizar/fechar). */
    private fun paintWindowButton(hdc: HDC, rect: RECT, button: WindowButton, active: Boolean) {
        val highlighted = hover == button || pressed == button
        if (highlighted) {
            val color = when (button) {
                WindowButton.CLOSE -> if (pressed == button) Palette.closePressed() else Palette.closeHover()
                else -> if (pressed == button) Palette.windowButtonPressed() else Palette.windowButtonHover()
            }
            val brush = Win32.gdi32.CreateSolidBrush(color)
            Win32.user32.FillRect(hdc, rect, brush)
            Win32.gdi32.DeleteObject(brush.pointer)
        }

        val color = if (button == WindowButton.CLOSE && highlighted) {
            Palette.closeGlyph()
        } else {
            Palette.windowGlyph(active)
        }
        Win32.gdi32.SetBkMode(hdc, Win32.TRANSPARENT)
        Win32.gdi32.SetTextColor(hdc, color)
        val font = CaptionFonts.windowIcon()
        if (font != null) {
            val previous = Win32.gdi32.SelectObject(hdc, font)
            try {
                Win32.user32.DrawTextW(
                    hdc,
                    WString(button.glyph),
                    -1,
                    rect,
                    Win32.DT_CENTER or Win32.DT_VCENTER or
                        Win32.DT_SINGLELINE or Win32.DT_NOPREFIX,
                )
            } finally {
                Win32.gdi32.SelectObject(hdc, previous)
            }
        }
    }

    /**
     * Hit-test (`WM_NCHITTEST`), em **coordenadas de cliente**.
     *
     * @return codigo `HT*` ou `null` para deixar o Windows decidir.
     */
    fun hitTest(clientX: Int, clientY: Int): Int? {
        if (captionHeight <= 0) return null
        if (clientY < 0 || clientY >= captionHeight) return null
        if (clientX >= 0 && clientX < clientWidth) {
            if (contains(closeRect, clientX, clientY)) return Win32.HTCLOSE
            if (contains(maxRect, clientX, clientY)) return Win32.HTMAXBUTTON
            if (contains(minRect, clientX, clientY)) return Win32.HTMINBUTTON
        }
        if (buttons.any { it.hitTest(clientX, clientY) }) return Win32.HTCLIENT
        return Win32.HTCAPTION
    }

    /**
     * Mouse sobre os botoes da janela (`WM_NCMOUSEMOVE`, coords de tela).
     */
    fun onNcMouseMove(screenX: Int, screenY: Int) {
        val point = POINT().apply { x = screenX; y = screenY }
        if (!Win32.user32.ScreenToClient(parent, point)) return
        val target = when {
            contains(closeRect, point.x, point.y) -> WindowButton.CLOSE
            contains(maxRect, point.x, point.y) -> WindowButton.MAXIMIZE
            contains(minRect, point.x, point.y) -> WindowButton.MINIMIZE
            else -> null
        }
        if (target != hover) {
            hover = target
            invalidate()
        }
        // Pede o WM_NCMOUSELEAVE para limpar o hover quando o mouse sair.
        val track = TRACKMOUSEEVENT().apply {
            cbSize = size()
            dwFlags = Win32.TME_LEAVE or Win32.TME_NONCLIENT
            hwndTrack = parent
        }
        Win32.user32.TrackMouseEvent(track)
    }

    /** Mouse saiu da caption (`WM_NCMOUSELEAVE`). */
    fun onNcMouseLeave() {
        if (hover != null || pressed != null) {
            hover = null
            pressed = null
            invalidate()
        }
    }

    /**
     * Botao da janela pressionado/solto (`WM_NCLBUTTONDOWN`/`UP`).
     *
     * O `DefWindowProc` nao executa a acao quando a area cliente cobre a
     * janela inteira - por isso o clique e tratado aqui.
     *
     * @return `true` quando o evento foi consumido.
     */
    fun onNcButton(message: Int, screenX: Int, screenY: Int): Boolean {
        val point = POINT().apply { x = screenX; y = screenY }
        if (!Win32.user32.ScreenToClient(parent, point)) return false
        val target = when {
            contains(closeRect, point.x, point.y) -> WindowButton.CLOSE
            contains(maxRect, point.x, point.y) -> WindowButton.MAXIMIZE
            contains(minRect, point.x, point.y) -> WindowButton.MINIMIZE
            else -> null
        }

        if (message == Win32.WM_NCLBUTTONDOWN) {
            if (target == null) return false
            pressed = target
            invalidate()
            return true
        }

        val wasPressed = pressed
        pressed = null
        invalidate()
        if (message != Win32.WM_NCLBUTTONUP || target == null || target != wasPressed) return true
        val action = when (target) {
            WindowButton.MINIMIZE -> WindowAction.MINIMIZE
            WindowButton.MAXIMIZE, WindowButton.RESTORE -> WindowAction.TOGGLE_MAXIMIZE
            WindowButton.CLOSE -> WindowAction.CLOSE
        }
        onWindowAction(action)
        return true
    }

    /**
     * Mouse na area cliente (`WM_MOUSEMOVE`, `WM_LBUTTONDOWN`, ...).
     *
     * @return `true` quando o evento foi consumido pelos botoes.
     */
    fun onMouse(message: Int, x: Int, y: Int): Boolean {
        var changed = false
        when (message) {
            Win32.WM_MOUSEMOVE -> {
                buttons.forEach { button ->
                    val hover = button.enabled && button.hitTest(x, y)
                    if (button.hovered != hover) {
                        button.hovered = hover
                        changed = true
                    }
                }
                // Pede o WM_MOUSELEAVE para limpar o hover.
                val track = TRACKMOUSEEVENT().apply {
                    cbSize = size()
                    dwFlags = Win32.TME_LEAVE
                    hwndTrack = parent
                }
                Win32.user32.TrackMouseEvent(track)
            }

            Win32.WM_LBUTTONDOWN -> {
                buttons.forEach { button ->
                    val press = button.enabled && button.hitTest(x, y)
                    if (button.pressed != press) {
                        button.pressed = press
                        changed = true
                    }
                }
            }

            Win32.WM_LBUTTONUP -> {
                val clicked = buttons.firstOrNull { it.pressed && it.hitTest(x, y) }
                buttons.forEach { button ->
                    if (button.pressed) {
                        button.pressed = false
                        changed = true
                    }
                }
                clicked?.click()
            }

            Win32.WM_MOUSELEAVE -> {
                buttons.forEach { button ->
                    if (button.hovered) {
                        button.hovered = false
                        changed = true
                    }
                }
            }
        }
        if (changed) invalidate()
        // Consome o evento quando ele foi sobre um botao (o webview nao deve
        // receber o clique).
        return buttons.any { it.hovered || it.pressed }
    }

    /** true se o mouse esta sobre um botao de navegacao (cursor de mao). */
    fun isOverButton(): Boolean = buttons.any { it.hovered }

    /** Repinta a barra de titulo. */
    fun invalidate() {
        val rect = RECT().apply {
            right = clientWidth.coerceAtLeast(1)
            bottom = captionHeight.coerceAtLeast(1)
        }
        Win32.user32.InvalidateRect(parent, rect, false)
    }

    /** X onde o titulo comeca (depois do icone da janela). */
    private fun titleStartX(): Int {
        val icon = (16 * scale).roundToInt()
        return (8 * scale).roundToInt() + icon + (8 * scale).roundToInt()
    }

    /** Largura do titulo da janela. */
    private fun titleWidth(): Int {
        val text = windowTitle()
        if (text.isEmpty()) return 0
        val font = CaptionFonts.title() ?: return 0
        val hdc = Win32.user32.GetDC(parent) ?: return 0
        return try {
            val previous = Win32.gdi32.SelectObject(hdc, font)
            try {
                val size = POINT()
                if (Win32.gdi32.GetTextExtentPoint32W(hdc, WString(text), text.length, size)) {
                    size.x
                } else {
                    0
                }
            } finally {
                Win32.gdi32.SelectObject(hdc, previous)
            }
        } finally {
            Win32.user32.ReleaseDC(parent, hdc)
        }
    }

    /** Texto do titulo da janela. */
    private fun windowTitle(): String {
        val buffer = com.sun.jna.Memory(512)
        val length = Win32.user32.GetWindowTextW(parent, buffer, 256)
        if (length <= 0) return ""
        return try {
            buffer.getWideString(0)
        } catch (_: Throwable) {
            ""
        }
    }

    private fun contains(rect: RECT, x: Int, y: Int): Boolean =
        x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom

    private fun setRect(rect: RECT, left: Int, top: Int, right: Int, bottom: Int) {
        rect.left = left
        rect.top = top
        rect.right = right
        rect.bottom = bottom
    }
}

/** Fontes da barra de titulo (recriadas quando o DPI muda). */
private object CaptionFonts {

    private const val TITLE = "Segoe UI"
    private const val ICONS = "Segoe MDL2 Assets"

    /** Escala pedida pelo `layout`. */
    private var desiredScale = 1.0

    /** Escala com que as fontes foram criadas. */
    private var builtScale = -1.0

    private var titleHandle: Pointer? = null
    private var navHandle: Pointer? = null
    private var windowHandle: Pointer? = null

    /** Atualiza a escala do DPI (chamado no `layout`). */
    fun updateScale(value: Double) {
        if (value > 0) desiredScale = value
    }

    /** Fonte do titulo (Segoe UI 9pt). */
    fun title(): Pointer? {
        ensure()
        return titleHandle
    }

    /** Fonte dos icones de navegacao (voltar/recarregar). */
    fun navIcon(): Pointer? {
        ensure()
        return navHandle
    }

    /** Fonte dos glifos dos botoes da janela. */
    fun windowIcon(): Pointer? {
        ensure()
        return windowHandle
    }

    private fun ensure() {
        if (desiredScale == builtScale) return
        release()
        builtScale = desiredScale
        val current = desiredScale
        titleHandle = create(-(12 * current).roundToInt(), Win32.FW_NORMAL, TITLE)
        navHandle = create(-(14 * current).roundToInt(), Win32.FW_NORMAL, ICONS)
        windowHandle = create(-(10 * current).roundToInt(), Win32.FW_NORMAL, ICONS)
    }

    private fun create(height: Int, weight: Int, face: String): Pointer? =
        Win32.gdi32.CreateFontW(
            height, 0, 0, 0, weight, 0, 0, 0,
            Win32.DEFAULT_CHARSET, 0, 0, Win32.DEFAULT_QUALITY, 0,
            WString(face),
        )

    private fun release() {
        titleHandle?.let { Win32.gdi32.DeleteObject(it) }
        navHandle?.let { Win32.gdi32.DeleteObject(it) }
        windowHandle?.let { Win32.gdi32.DeleteObject(it) }
        titleHandle = null
        navHandle = null
        windowHandle = null
    }
}

/**
 * Cores da barra de titulo.
 *
 * O Windows 11 usa `#F3F3F3` na caption clara e `#202020` na escura. A cor
 * de destaque (quando o usuario liga "mostrar cor de destaque nas barras de
 * titulo") e lida do DWM.
 */
object Palette {

    /** true se o Windows esta no modo claro. */
    fun isLight(): Boolean = CaptionTheme.isLight()

    /** Fundo da caption. */
    fun captionBackground(): Int = CaptionTheme.captionBackground()

    /** Cor do titulo (ativo/inativo). */
    fun title(active: Boolean): Int =
        if (active) CaptionTheme.foreground() else CaptionTheme.foregroundInactive()

    /** Glifos dos botoes da janela. */
    fun windowGlyph(active: Boolean): Int =
        if (active) CaptionTheme.foreground() else CaptionTheme.foregroundInactive()

    /** Icones de navegacao (normal). */
    fun navIcon(): Int = CaptionTheme.foreground()

    /** Icones de navegacao (desabilitado). */
    fun navIconDisabled(): Int = CaptionTheme.foregroundDisabled()

    /** Fundo do botao de navegacao no hover. */
    fun navHover(): Int = if (CaptionTheme.isLight()) rgb(229, 229, 229) else rgb(51, 51, 51)

    /** Fundo do botao de navegacao pressionado. */
    fun navPressed(): Int = if (CaptionTheme.isLight()) rgb(218, 218, 218) else rgb(61, 61, 61)

    /** Fundo dos botoes minimizar/maximizar no hover. */
    fun windowButtonHover(): Int = if (CaptionTheme.isLight()) rgb(229, 229, 229) else rgb(51, 51, 51)

    /** Fundo dos botoes minimizar/maximizar pressionados. */
    fun windowButtonPressed(): Int = if (CaptionTheme.isLight()) rgb(218, 218, 218) else rgb(61, 61, 61)

    /** Fundo do botao fechar no hover (vermelho do Windows 11). */
    fun closeHover(): Int = rgb(196, 43, 28)

    /** Fundo do botao fechar pressionado. */
    fun closePressed(): Int = rgb(176, 38, 25)

    /** Glifo do botao fechar no hover (branco). */
    fun closeGlyph(): Int = rgb(255, 255, 255)

    /** `rgb(r,g,b)` */
    private fun rgb(red: Int, green: Int, blue: Int): Int =
        (red and 0xFF) or ((green and 0xFF) shl 8) or ((blue and 0xFF) shl 16)
}

/**
 * Tema do Windows (claro/escuro e cor de destaque).
 *
 * Lido do registro (`SystemUsesLightTheme`/`ColorPrevalence`) e do DWM
 * (`DwmGetColorizationColor`). O resultado fica em cache: mudar o tema com o
 * app aberto so vale no proximo inicio.
 */
private object CaptionTheme {

    private const val PERSONALIZE = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"
    private const val DWM_KEY = "Software\\Microsoft\\Windows\\DWM"

    /** `RRF_RT_REG_DWORD` - le um DWORD. */
    private const val RRF_RT_REG_DWORD = 0x00000010

    private val light: Boolean by lazy { readDword(PERSONALIZE, "SystemUsesLightTheme") != 0 }

    private val accent: Int? by lazy {
        if (readDword(DWM_KEY, "ColorPrevalence") == 0) null else readAccent()
    }

    fun isLight(): Boolean = light

    /** Fundo da caption (cor de destaque ou o cinza padrao do Windows 11). */
    fun captionBackground(): Int {
        val accentColor = accent
        if (accentColor != null) return accentColor
        return if (light) rgb(243, 243, 243) else rgb(32, 32, 32)
    }

    /** Texto/icones com a janela ativa. */
    fun foreground(): Int {
        val accentColor = accent
        if (accentColor != null) {
            // Texto branco ou preto conforme a luminancia do destaque.
            val red = accentColor and 0xFF
            val green = (accentColor shr 8) and 0xFF
            val blue = (accentColor shr 16) and 0xFF
            return if (0.299 * red + 0.587 * green + 0.114 * blue > 150) rgb(0, 0, 0) else rgb(255, 255, 255)
        }
        return if (light) rgb(26, 26, 26) else rgb(255, 255, 255)
    }

    /** Texto/icones com a janela inativa. */
    fun foregroundInactive(): Int = if (light) rgb(145, 145, 145) else rgb(160, 160, 160)

    /** Icones desabilitados. */
    fun foregroundDisabled(): Int = if (light) rgb(180, 180, 180) else rgb(120, 120, 120)

    private fun readDword(subKey: String, name: String): Int {
        return try {
            val buffer = com.sun.jna.Memory(4)
            buffer.setInt(0, 0)
            val size = com.sun.jna.Memory(4)
            size.setInt(0, 4)
            val result = Win32.advapi32.RegGetValueW(
                com.sun.jna.platform.win32.WinReg.HKEY_CURRENT_USER,
                WString(subKey),
                WString(name),
                RRF_RT_REG_DWORD,
                null,
                buffer,
                size,
            )
            if (result == 0) buffer.getInt(0) else 1
        } catch (_: Throwable) {
            1
        }
    }

    private fun readAccent(): Int? {
        return try {
            val color = com.sun.jna.ptr.IntByReference()
            val opaque = com.sun.jna.ptr.IntByReference()
            if (Win32.dwmapi.DwmGetColorizationColor(color, opaque) != 0) return null
            val argb = color.value
            val red = (argb shr 16) and 0xFF
            val green = (argb shr 8) and 0xFF
            val blue = argb and 0xFF
            rgb(red, green, blue)
        } catch (_: Throwable) {
            null
        }
    }

    private fun rgb(red: Int, green: Int, blue: Int): Int =
        (red and 0xFF) or ((green and 0xFF) shl 8) or ((blue and 0xFF) shl 16)
}
