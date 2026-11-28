package com.webtv.win32

import java.util.concurrent.ConcurrentLinkedQueue

/**
 * Despacha ações para a thread de UI (a thread do app, que roda o loop de
 * mensagens Win32 e hospeda o WebView2).
 */
object UiDispatcher {

    /** Mensagem usada para acordar o loop e executar a fila. */
    private const val WM_RUN_ACTION = 0x8002

    private val queue = ConcurrentLinkedQueue<() -> Unit>()

    @Volatile
    private var window: NativeWindow? = null

    @Volatile
    private var uiThread: Thread? = null

    /** Instala o despachante (chamado na thread de UI). */
    fun install(window: NativeWindow) {
        this.window = window
        this.uiThread = Thread.currentThread()
        window.onCustomMessage = { message, _, _ ->
            if (message == WM_RUN_ACTION) {
                drain()
                true
            } else {
                false
            }
        }
    }

    /** true se a thread atual é a thread de UI. */
    fun isUiThread(): Boolean = Thread.currentThread() === uiThread

    /**
     * Executa a ação agora (se já estamos na thread de UI) ou agenda para a
     * thread de UI.
     */
    fun run(action: () -> Unit) {
        if (isUiThread()) {
            action()
            return
        }
        post(action)
    }

    /** Agenda a ação para a thread de UI. */
    fun post(action: () -> Unit) {
        queue.add(action)
        val target = window ?: return
        Win32.user32.PostMessageW(target.hwnd, WM_RUN_ACTION, null, null)
    }

    /** Executa as ações pendentes. */
    fun drain() {
        while (true) {
            val action = queue.poll() ?: return
            try {
                action()
            } catch (e: Throwable) {
                com.webtv.WebTVLog.e("Main", "Falha ao executar ação da UI: ${e.message}")
            }
        }
    }
}
