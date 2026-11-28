package com.webtv.webview2

import com.sun.jna.Pointer
import com.sun.jna.WString
import com.sun.jna.platform.win32.WinReg
import com.webtv.win32.Win32
import java.util.concurrent.atomic.AtomicReference

/**
 * Descobre a versao do **WebView2 Runtime** instalada no Windows.
 *
 * ## Por que isso e necessario
 *
 * Quando o app passa um `ICoreWebView2EnvironmentOptions`, o loader do
 * WebView2 valida a propriedade `TargetCompatibleBrowserVersion`. Com a
 * string **vazia** (que seria o "default" na documentacao) o loader responde
 * `E_INVALIDARG` (0x80070057) e o ambiente nunca e criado.
 *
 * A versao instalada e lida do registro do Edge Update:
 * `HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-...}`
 * (chave `pv`).
 */
object WebView2Runtime {

    /** Client ID do WebView2 Runtime no Edge Update. */
    private const val CLIENT_ID = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

    /** `RRF_RT_REG_SZ` - o valor e uma string. */
    private const val RRF_RT_REG_SZ = 0x00000002

    /** Subchaves onde o Edge Update registra o runtime (64/32 bits e por usuario). */
    private val SUB_KEYS = listOf(
        "SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\$CLIENT_ID",
        "SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\$CLIENT_ID",
    )

    /** Cache do resultado (o registro nao muda enquanto o app roda). */
    private val cached = AtomicReference<String?>(null)

    /**
     * Versao do runtime instalada (ex.: `158.0.4370.45`) ou `null` se nao
     * for encontrada.
     */
    fun detectVersion(): String? {
        cached.get()?.let { return it.ifEmpty { null } }
        val version = readVersion()
        cached.set(version ?: "")
        return version
    }

    private fun readVersion(): String? {
        for (key in SUB_KEYS) {
            val value = readStringValue(WinReg.HKEY_LOCAL_MACHINE, key, "pv")
            if (!value.isNullOrBlank()) return value
        }
        // Instalacao por usuario (rare, mas existe).
        for (key in SUB_KEYS) {
            val value = readStringValue(WinReg.HKEY_CURRENT_USER, key, "pv")
            if (!value.isNullOrBlank()) return value
        }
        return null
    }

    /** Le um valor de string do registro. */
    private fun readStringValue(root: WinReg.HKEY, subKey: String, valueName: String): String? {
        return try {
            val size = com.sun.jna.Memory(4L).also { it.setInt(0, 0) }
            // Primeiro: descobre o tamanho do valor.
            val first = Win32.advapi32.RegGetValueW(
                root,
                WString(subKey),
                WString(valueName),
                RRF_RT_REG_SZ,
                null,
                null,
                size,
            )
            if (first != 0 || size.getInt(0) <= 0) return null
            val buffer = com.sun.jna.Memory(size.getInt(0).toLong())
            val size2 = com.sun.jna.Memory(4L).also { it.setInt(0, size.getInt(0)) }
            val second = Win32.advapi32.RegGetValueW(
                root,
                WString(subKey),
                WString(valueName),
                RRF_RT_REG_SZ,
                null,
                buffer,
                size2,
            )
            if (second != 0) {
                null
            } else {
                buffer.getWideString(0).trim().ifEmpty { null }
            }
        } catch (_: Throwable) {
            null
        }
    }
}
