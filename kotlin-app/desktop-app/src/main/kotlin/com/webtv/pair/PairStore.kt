package com.webtv.pair

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom

/**
 * O que o pareamento precisa lembrar entre sessoes.
 *
 * A interface e a mesma do app Android - o servidor (`PairServer`) e
 * identico nos dois. So a implementacao muda.
 */
interface PairStore {

    /** Codigo proprio (6 digitos, gerado uma vez e estavel). */
    var ownCode: String

    /** Nome deste dispositivo (ex.: "TV da sala"). */
    var ownName: String

    /** Pares: codigo -> nome, na ordem em que foram pareados. */
    val peers: LinkedHashMap<String, String>

    fun addPeer(code: String, name: String)

    fun removePeer(code: String)

    /** true se ja pedimos a saida da lista de otimizacao de bateria. */
    var batteryExemptionAsked: Boolean
}

/**
 * Implementacao desktop: um arquivo JSON na pasta do usuario.
 *
 * Fica em `~/.webtv/pair/pair.json` - sobrevive ao fechamento do app e
 * nao depende de registro do Windows.
 */
class DesktopPairStore(
    private val file: File = defaultFile(),
) : PairStore {

    private val lock = Any()

    @Volatile private var cached: JSONObject? = null

    override var ownCode: String
        get() {
            load().let { json ->
                val saved = json.optString("ownCode", "")
                if (saved.matches(Regex("\\d{6}"))) return saved
            }
            val fresh = generateCode()
            ownCode = fresh
            return fresh
        }
        set(value) = synchronized(lock) {
            val json = load()
            json.put("ownCode", value)
            save(json)
        }

    override var ownName: String
        get() {
            val saved = load().optString("ownName", "")
            return saved.ifBlank { detectDeviceName() }
        }
        set(value) = synchronized(lock) {
            val json = load()
            json.put("ownName", value)
            save(json)
        }

    override val peers: LinkedHashMap<String, String>
        get() = synchronized(lock) {
            val out = LinkedHashMap<String, String>()
            val array = load().optJSONArray("peers") ?: return out
            for (i in 0 until array.length()) {
                val entry = array.optJSONObject(i) ?: continue
                val code = entry.optString("code")
                if (code.matches(Regex("\\d{6}"))) {
                    out[code] = entry.optString("name")
                }
            }
            out
        }

    override fun addPeer(code: String, name: String) = synchronized(lock) {
        val json = load()
        val array = json.optJSONArray("peers") ?: JSONArray().also { json.put("peers", it) }
        // Sem duplicata: o codigo e a chave.
        val kept = JSONArray()
        for (i in 0 until array.length()) {
            val entry = array.optJSONObject(i) ?: continue
            if (entry.optString("code") != code) kept.put(entry)
        }
        kept.put(JSONObject().put("code", code).put("name", name))
        json.put("peers", kept)
        save(json)
    }

    override fun removePeer(code: String) = synchronized(lock) {
        val json = load()
        val array = json.optJSONArray("peers") ?: return
        val kept = JSONArray()
        for (i in 0 until array.length()) {
            val entry = array.optJSONObject(i) ?: continue
            if (entry.optString("code") != code) kept.put(entry)
        }
        json.put("peers", kept)
        save(json)
    }

    override var batteryExemptionAsked: Boolean
        get() = load().optBoolean("batteryAsked", false)
        set(value) = synchronized(lock) {
            val json = load()
            json.put("batteryAsked", value)
            save(json)
        }

    private fun load(): JSONObject {
        cached?.let { return it }
        val json = runCatching {
            if (file.exists()) JSONObject(file.readText()) else JSONObject()
        }.getOrElse { JSONObject() }
        cached = json
        return json
    }

    private fun save(json: JSONObject) {
        cached = json
        runCatching {
            file.parentFile?.mkdirs()
            // Arquivo temporario + rename: uma queda de energia no meio
            // da escrita nao pode corromper a lista de pares.
            val tmp = File(file.parentFile, "${file.name}.tmp")
            tmp.writeText(json.toString())
            tmp.renameTo(file)
        }
    }

    companion object {
        fun defaultFile(): File {
            val home = System.getProperty("user.home")
                ?: System.getProperty("java.io.tmpdir")
            return File(home, ".webtv/pair/pair.json")
        }

        /** Nome da maquina como o usuario a batizou. */
        fun detectDeviceName(): String {
            val env = System.getenv("COMPUTERNAME")
            if (!env.isNullOrBlank()) return env
            val host = runCatching { java.net.InetAddress.getLocalHost().hostName }
                .getOrNull()
            return host?.takeIf { it.isNotBlank() } ?: "Desktop"
        }

        /** 6 digitos, comecando em 1 (nunca comeca com zero). */
        fun generateCode(): String {
            val random = SecureRandom()
            return (100000 + random.nextInt(900000)).toString()
        }
    }
}