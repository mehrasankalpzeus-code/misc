package app.duoscroll

import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Room messages over Supabase Realtime, speaking the Phoenix protocol (vsn 1.0.0) directly.
 * Joins the same channel as the web app ("duoscroll-<ROOM>"), broadcast only, no presence,
 * so the streamer doesn't show up twice in the room.
 */
class Signal(private val room: String, private val onMsg: (JSONObject) -> Unit, private val onJoined: () -> Unit) {
    private val tag = "DuoSignal"
    private val thread = HandlerThread("duo-signal").apply { start() }
    private val h = Handler(thread.looper)
    private val http = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build()
    private val topic = "realtime:duoscroll-$room"
    private var ws: WebSocket? = null
    private var ref = 0
    private var joinRef = ""
    @Volatile private var joined = false
    @Volatile private var closed = false

    private fun next(): String { ref += 1; return ref.toString() }

    fun connect() = h.post { open() }

    private fun open() {
        if (closed) return
        val url = Config.SUPABASE_URL.replaceFirst("https", "wss") +
            "/realtime/v1/websocket?apikey=" + Config.SUPABASE_KEY + "&vsn=1.0.0"
        ws = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                h.post {
                    joinRef = next()
                    val config = JSONObject()
                        .put("broadcast", JSONObject().put("ack", false).put("self", false))
                        .put("presence", JSONObject().put("key", "").put("enabled", false))
                        .put("postgres_changes", JSONArray())
                        .put("private", false)
                    webSocket.send(JSONObject().put("topic", topic).put("event", "phx_join").put("ref", joinRef)
                        .put("join_ref", joinRef).put("payload", JSONObject().put("config", config)).toString())
                    beat()
                }
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                val m = try { JSONObject(text) } catch (e: Exception) { return }
                when (m.optString("event")) {
                    "phx_reply" -> if (m.optString("ref") == joinRef) {
                        joined = m.optJSONObject("payload")?.optString("status") == "ok"
                        Log.i(tag, "join " + m.optJSONObject("payload"))
                        if (joined) onJoined()
                    }
                    "broadcast" -> {
                        val p = m.optJSONObject("payload") ?: return
                        if (p.optString("event") == "m") p.optJSONObject("payload")?.let { onMsg(it) }
                    }
                    "phx_error", "phx_close" -> { Log.w(tag, "channel " + m.optString("event")); webSocket.close(1000, null) }
                }
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.w(tag, "socket failed", t); retry()
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { retry() }
        })
    }

    private fun retry() {
        joined = false
        if (closed) return
        h.removeCallbacksAndMessages(null)
        h.postDelayed({ open() }, 2000)
    }

    private fun beat() {
        h.postDelayed({
            if (closed) return@postDelayed
            ws?.send(JSONObject().put("topic", "phoenix").put("event", "heartbeat").put("payload", JSONObject()).put("ref", next()).toString())
            beat()
        }, 25000)
    }

    fun send(data: JSONObject) = h.post {
        if (!joined) return@post
        val payload = JSONObject().put("type", "broadcast").put("event", "m").put("payload", data)
        ws?.send(JSONObject().put("topic", topic).put("event", "broadcast").put("ref", next())
            .put("join_ref", joinRef).put("payload", payload).toString())
    }

    val isJoined get() = joined

    fun close() {
        h.post {
            closed = true
            joined = false
            try {
                ws?.send(JSONObject().put("topic", topic).put("event", "phx_leave").put("ref", next()).put("join_ref", joinRef).put("payload", JSONObject()).toString())
            } catch (_: Exception) {}
            ws?.close(1000, null)
            h.removeCallbacksAndMessages(null)
            thread.quitSafely()
        }
    }
}
