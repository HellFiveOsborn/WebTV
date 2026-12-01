package com.webtv.pair

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import com.webtv.MainActivity
import com.webtv.R
import com.webtv.WebTVLog

/**
 * Servico em segundo plano do pareamento.
 *
 * ## Por que existe
 *
 * O destino de uma transmissao precisa poder receber com o app
 * FECHADO - e o pedido do projeto ("estilo WhatsApp"). O servidor
 * (beacon + HTTP) vive aqui, nao na Activity: a Activity morre, o
 * servico nao.
 *
 * ## Sobre a notificacao
 *
 * O Android EXIGE notificacao para servico em primeiro plano - nao ha
 * API para rodar sem. O que da para fazer (e foi feito) e deixar ela
 * invisivel na pratica: canal com importancia MINIMA, sem som, sem
 * vibracao, sem badge. Ela so aparece se o usuario abrir a cortina de
 * notificacoies e nao faz barulho. (No Android 13+ o sistema mostra
 * por conta propria um aviso de "app rodando em segundo plano" - esse
 * nao tem como desligar por app.)
 *
 * ## Bateria
 *
 * Sem a isencao de otimizacao, o Doze pode atrasar os beacons e o
 * destino parecer OFF para os outros. Por isso pedimos a saida da
 * lista de otimizacao uma vez (o dialogo do sistema, na primeira
 * abertura).
 */
class PairService : android.app.Service() {

    companion object {
        private const val CHANNEL_ID = "webtv_pair"
        private const val NOTIFICATION_ID = 4701

        /** Canal recebido de outro dispositivo (JSON: {from, channel}). */
        const val EXTRA_PLAY = "webtv_pair_play"

        fun start(context: Context) {
            val intent = Intent(context, PairService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        /**
         * Pede a saida da lista de otimizacao de bateria (uma vez).
         *
         * O dialogo e do sistema: a decisao final e do usuario.
         */
        fun requestBatteryExemption(context: Context) {
            val store = SharedPrefsPairStore(context)
            if (store.batteryExemptionAsked) return
            store.batteryExemptionAsked = true

            val power = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
                ?: return
            val packageName = context.packageName
            if (power.isIgnoringBatteryOptimizations(packageName)) return

            runCatching {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        createChannel()

        // Android 12+ proibe startForegroundService com o app em
        // segundo plano. Se barrar, o servico nao serve para nada
        // (nao ha como escutar a rede) - morre quieto em vez de
        // derrubar o app.
        val started = runCatching { startForegroundCompat() }
        if (started.isFailure) {
            WebTVLog.e(
                "Pair",
                "startForeground recusado: ${started.exceptionOrNull()?.javaClass?.simpleName} " +
                    "- ${started.exceptionOrNull()?.message}",
            )
            stopSelf()
            return
        }

        startServer()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Play com a Activity fechada: o servidor cuida (PairRuntime).
        return START_STICKY
    }

    override fun onDestroy() {
        PairRuntime.server?.stop()
        PairRuntime.server = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?) = null

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return

        val channel = NotificationChannel(
            CHANNEL_ID,
            "Pareamento de dispositivos",
            // MINIMA: nao faz som, nao vibra, nao aparece como heads-up.
            NotificationManager.IMPORTANCE_MIN,
        ).apply {
            description = "Permite receber canais de outros aparelhos com o app fechado"
            setShowBadge(false)
            enableVibration(false)
            enableLights(false)
            lockscreenVisibility = Notification.VISIBILITY_SECRET
        }
        manager.createNotificationChannel(channel)
    }

    private fun startForegroundCompat() {
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("WebTV")
            .setContentText("Pronto para receber de outros aparelhos")
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setContentIntent(
                PendingIntent.getActivity(
                    this,
                    0,
                    Intent(this, MainActivity::class.java),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // API 34+: o tipo do servico precisa ser declarado.
            // `dataSync`: sincroniza dados entre aparelhos da rede
            // (ver o comentario no manifest - por que nao
            // connectedDevice).
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun startServer() {
        if (PairRuntime.server?.isRunning() == true) return

        val store = SharedPrefsPairStore(this)
        val server = PairServer(
            store = store,
            deviceName = { store.ownName },
            // O canal aberto vem da Activity (o servico nao tem
            // WebView); com o app fechado, null - grade.
            channelName = { PairRuntime.currentChannel },
            log = { source, message -> WebTVLog.d(source, message) },
            onDevicesChanged = { PairRuntime.events?.onDevices?.invoke() },
            onPlay = { from, channel -> deliverPlay(from, channel) },
        )
        PairRuntime.server = server
        server.start()

        requestBatteryExemption(this)
    }

    /**
     * Um canal chegou de outro dispositivo.
     *
     * Duas situacoes:
     *   - app ABERTO: entrega direto para a Activity emitir na pagina;
     *   - app FECHADO: guarda em `PairRuntime.pendingPlay` e abre a
     *     MainActivity, que consome o pendente quando a pagina estiver
     *     pronta.
     */
    private fun deliverPlay(from: org.json.JSONObject, channel: org.json.JSONObject) {
        val events = PairRuntime.events
        if (events != null) {
            events.onPlay(from, channel)
            return
        }

        PairRuntime.pendingPlay = Pair(from, channel)
        runCatching {
            val intent = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                putExtra(EXTRA_PLAY, org.json.JSONObject().apply {
                    put("from", from)
                    put("channel", channel)
                }.toString())
            }
            startActivity(intent)
        }
    }
}