package com.webtv.pair

import android.content.Context
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.security.SecureRandom

/**
 * O que o pareamento precisa lembrar entre sessoes.
 *
 * A interface e o que permite ao MESMO servidor rodar no app e no
 * desktop (a implementacao de baixo e a do Android).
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
 * Implementacao Android (SharedPreferences).
 *
 * O codigo proprio e o nome ficam no aparelho: o servico em segundo
 * plano precisa dos dois com o app FECHADO.
 */
class SharedPrefsPairStore(private val appContext: Context) : PairStore {

    private val prefs = appContext.getSharedPreferences("webtv_pair", Context.MODE_PRIVATE)

    override var ownCode: String
        get() {
            val saved = prefs.getString(KEY_CODE, null)
            if (saved != null && saved.matches(Regex("\\d{6}"))) return saved
            val fresh = generateCode()
            ownCode = fresh
            return fresh
        }
        set(value) {
            prefs.edit().putString(KEY_CODE, value).apply()
        }

    override var ownName: String
        get() = prefs.getString(KEY_NAME, null) ?: detectDeviceName()
        set(value) {
            prefs.edit().putString(KEY_NAME, value).apply()
        }

    override val peers: LinkedHashMap<String, String>
        get() {
            val out = LinkedHashMap<String, String>()
            val raw = prefs.getString(KEY_PEERS, null) ?: return out
            try {
                val array = JSONArray(raw)
                for (i in 0 until array.length()) {
                    val entry = array.optJSONObject(i) ?: continue
                    val code = entry.optString("code")
                    if (code.matches(Regex("\\d{6}"))) {
                        out[code] = entry.optString("name")
                    }
                }
            } catch (_: Exception) {
                // Preferencia corrompida: comeca vazia (nao trava o app).
            }
            return out
        }

    override fun addPeer(code: String, name: String) {
        val current = peers
        current[code] = name
        savePeers(current)
    }

    override fun removePeer(code: String) {
        val current = peers
        current.remove(code)
        savePeers(current)
    }

    override var batteryExemptionAsked: Boolean
        get() = prefs.getBoolean(KEY_BATTERY, false)
        set(value) {
            prefs.edit().putBoolean(KEY_BATTERY, value).apply()
        }

    private fun savePeers(map: LinkedHashMap<String, String>) {
        val array = JSONArray()
        map.forEach { (code, name) ->
            array.put(JSONObject().put("code", code).put("name", name))
        }
        prefs.edit().putString(KEY_PEERS, array.toString()).apply()
    }

    /**
     * Nome do aparelho como o usuario o batizou.
     *
     * Ordem: nome do dispositivo (Configuracoes > Sobre) -> modelo ->
     * "Dispositivo". Sem BluetoothAdapter: o nome dele exige permissao
     * nova no Android 12+ e o ganho seria inches.
     */
    private fun detectDeviceName(): String {
        val named = try {
            Settings.Global.getString(appContext.contentResolver, "device_name")
        } catch (_: Exception) {
            null
        }
        return when {
            !named.isNullOrBlank() -> named
            !android.os.Build.MODEL.isNullOrBlank() -> android.os.Build.MODEL
            else -> "Dispositivo"
        }
    }

    companion object {
        private const val KEY_CODE = "own_code"
        private const val KEY_NAME = "own_name"
        private const val KEY_PEERS = "peers"
        private const val KEY_BATTERY = "battery_asked"

        /** 6 digitos, comecando em 1 (nunca comeca com zero). */
        fun generateCode(): String = PairProtocol.newCode()
    }
}