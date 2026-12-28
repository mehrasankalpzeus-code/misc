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
        private const val PASS = "app.duoscroll.PASS"
        private const val NO = "app.duoscroll.NO"
        @Volatile var session: LiveSession? = null
            private set

        fun start(ctx: Context, data: Intent, room: String, id: String, name: String) {
            val i = Intent(ctx, LiveService::class.java).setAction(START)
                .putExtra("data", data).putExtra("room", room).putExtra("id", id).putExtra("name", name)
            ctx.startForegroundService(i)
        }
        fun stop(ctx: Context) { ctx.startService(Intent(ctx, LiveService::class.java).setAction(STOP)) }
        fun pass(ctx: Context, to: String) { ctx.startService(Intent(ctx, LiveService::class.java).setAction(PASS).putExtra("to", to)) }
        fun decline(ctx: Context, to: String) { ctx.startService(Intent(ctx, LiveService::class.java).setAction(NO).putExtra("to", to)) }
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
                else LiveBus.onAsk { id, name -> askNotice(id, name) }
            }
            STOP -> { val s = session; if (s != null) s.stop() else stopNow() }
            TALK -> session?.setTalk(intent.getBooleanExtra("on", false))
            PASS -> {
                getSystemService(NotificationManager::class.java).cancel(2)
                intent.getStringExtra("to")?.let { session?.pass(it) }
                // Back to the room, to watch the friend's feed now.
                try { startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)) } catch (_: Exception) {}
            }
            NO -> { getSystemService(NotificationManager::class.java).cancel(2); intent.getStringExtra("to")?.let { session?.decline(it) } }
        }
        return START_NOT_STICKY
    }

    private fun stopNow(): Int { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return START_NOT_STICKY }

    override fun onDestroy() {
        bubble?.hide(); bubble = null
        session?.stop(); session = null
        super.onDestroy()
    }

    // Without the bubble, a friend's ask for the remote shows as a notification with a Pass button.
    private fun askNotice(id: String, name: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("asks", "Friends asking for the remote", NotificationManager.IMPORTANCE_HIGH))
        val pass = PendingIntent.getService(this, 2, Intent(this, LiveService::class.java).setAction(PASS).putExtra("to", id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val no = PendingIntent.getService(this, 3, Intent(this, LiveService::class.java).setAction(NO).putExtra("to", id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = Notification.Builder(this, "asks")
            .setSmallIcon(android.R.drawable.ic_menu_rotate)
            .setContentTitle((if (name.isBlank()) "A friend" else name) + " wants the remote")
            .setContentText("Pass it and they go live instead of you")
            .setAutoCancel(true)
            .addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "Pass the remote", pass).build())
            .addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "Not now", no).build())
            .build()
        nm.notify(2, n)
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
