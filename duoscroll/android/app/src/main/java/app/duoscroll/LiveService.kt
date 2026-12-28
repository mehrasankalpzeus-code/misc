package app.duoscroll

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.util.Log

/** Keeps the stream running while you're in Instagram, and shows the bubble on top of it. */
class LiveService : Service() {
    companion object {
        private const val START = "app.duoscroll.START"
        private const val STOP = "app.duoscroll.STOP"
        private const val TALK = "app.duoscroll.TALK"
        @Volatile var session: LiveSession? = null
            private set

        fun start(ctx: Context, data: Intent, room: String, id: String, name: String) {
            val i = Intent(ctx, LiveService::class.java).setAction(START)
                .putExtra("data", data).putExtra("room", room).putExtra("id", id).putExtra("name", name)
            ctx.startForegroundService(i)
        }
        fun stop(ctx: Context) { ctx.startService(Intent(ctx, LiveService::class.java).setAction(STOP)) }
        fun talk(ctx: Context, on: Boolean) { ctx.startService(Intent(ctx, LiveService::class.java).setAction(TALK).putExtra("on", on)) }
    }

    private var bubble: Bubble? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            START -> {
                if (session != null) return START_NOT_STICKY
                val room = intent.getStringExtra("room") ?: return stopNow()
                val data: Intent = (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra("data", Intent::class.java)
                    else @Suppress("DEPRECATION") intent.getParcelableExtra("data")) ?: return stopNow()
                val type = if (Build.VERSION.SDK_INT >= 30)
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                else ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                startForeground(1, notification(room), type)
                try {
                    session = LiveSession(this, data, room, intent.getStringExtra("id") ?: "", intent.getStringExtra("name") ?: "") {
                        session = null; stopForeground(STOP_FOREGROUND_REMOVE); stopSelf()
                    }
                } catch (e: Exception) {
                    Log.e("DuoLive", "could not start", e)
                    LiveBus.update { it.copy(on = false) }
                    return stopNow()
                }
                if (Settings.canDrawOverlays(this)) bubble = Bubble(this).also { it.show() }
            }
            STOP -> { val s = session; if (s != null) s.stop() else stopNow() }
            TALK -> session?.setTalk(intent.getBooleanExtra("on", false))
        }
        return START_NOT_STICKY
    }

    private fun stopNow(): Int { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return START_NOT_STICKY }

    override fun onDestroy() {
        bubble?.hide(); bubble = null
        session?.stop(); session = null
        super.onDestroy()
    }

    private fun notification(room: String): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("live", "Live screen", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, LiveService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, "live")
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setContentTitle("You\u2019re live in room $room")
            .setContentText("Friends in the room see your screen")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "Stop", stop).build())
            .build()
    }
}
