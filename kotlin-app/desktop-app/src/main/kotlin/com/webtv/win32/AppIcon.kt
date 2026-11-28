package com.webtv.win32

import com.sun.jna.WString
import com.sun.jna.platform.win32.WinDef.HICON
import java.io.File

/**
 * Icone do app (janela, barra de titulo e barra de tarefas).
 *
 * O `.ico` viaja como recurso do jar (`/images/webtv.ico`) e e extraido
 * para a pasta temporaria porque o `LoadImage` so aceita um **arquivo** -
 * nao da para carregar um recurso embutido direto da memoria.
 *
 * O icone e carregado uma vez e mantido vivo ate o fim do processo (o
 * Windows nao destroi handle de `LoadImage` sozinho).
 */
object AppIcon {

    /** `IMAGE_ICON` - carrega um icone (nao um cursor). */
    private const val IMAGE_ICON = 1

    /** `LR_LOADFROMFILE` - o nome e um caminho de arquivo. */
    private const val LR_LOADFROMFILE = 0x00000010

    /** Tamanhos usados: o grande (barra de titulo) e o pequeno (taskbar). */
    private const val SIZE_BIG = 32
    private const val SIZE_SMALL = 16

    private var big: HICON? = null
    private var small: HICON? = null

    /** Icone grande (32x32) ou `null` se o recurso nao existir. */
    fun big(): HICON? {
        ensureLoaded()
        return big
    }

    /** Icone pequeno (16x16) ou `null` se o recurso nao existir. */
    fun small(): HICON? {
        ensureLoaded()
        return small
    }

    @Synchronized
    private fun ensureLoaded() {
        if (big != null) return
        val file = extract() ?: return
        big = Win32.user32.LoadImageW(
            null,
            WString(file.absolutePath),
            IMAGE_ICON,
            SIZE_BIG,
            SIZE_BIG,
            LR_LOADFROMFILE,
        )
        small = Win32.user32.LoadImageW(
            null,
            WString(file.absolutePath),
            IMAGE_ICON,
            SIZE_SMALL,
            SIZE_SMALL,
            LR_LOADFROMFILE,
        )
    }

    /** Extrai o `.ico` do classpath para a pasta temporaria. */
    private fun extract(): File? {
        return try {
            val stream = AppIcon::class.java.getResourceAsStream("/images/webtv.ico") ?: return null
            val dir = File(System.getProperty("java.io.tmpdir"), "webtv-webview2")
            dir.mkdirs()
            val target = File(dir, "webtv.ico")
            stream.use { input -> target.outputStream().use { input.copyTo(it) } }
            target
        } catch (_: Throwable) {
            null
        }
    }
}
