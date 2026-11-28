package com.webtv

/**
 * Log centralizado (equivalente ao WebTVLog.kt do app Android).
 * No desktop escreve no stdout/stderr com o mesmo formato [Source] mensagem.
 */
object WebTVLog {
    private const val TAG = "WebTV"

    fun d(source: String, message: String) = println("$TAG [$source] $message")
    fun i(source: String, message: String) = println("$TAG [$source] $message")
    fun w(source: String, message: String) = println("$TAG [$source] WARN: $message")
    fun e(source: String, message: String, throwable: Throwable? = null) {
        if (throwable != null) {
            System.err.println("$TAG [$source] ERROR: $message")
            throwable.printStackTrace()
        } else {
            System.err.println("$TAG [$source] ERROR: $message")
        }
    }
}
