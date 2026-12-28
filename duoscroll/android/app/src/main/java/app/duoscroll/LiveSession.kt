package app.duoscroll

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.util.DisplayMetrics
import android.util.Log
import android.view.WindowManager
import org.json.JSONObject
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.RtpTransceiver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.util.concurrent.Executors

/**
 * One live stream: the phone screen and its sound go to every friend in the room who asks.
 * The streamer makes each offer; friends answer and can send their voice back on the same line.
 * Messages match duoscroll/live.js exactly.
 */
class LiveSession(
    private val ctx: Context,
    projectionData: Intent,
    private val room: String,
    private val myId: String,
    private val myName: String,
    private val onEnded: () -> Unit,
) {
    private val tag = "DuoLive"
    private val exec = Executors.newSingleThreadExecutor()
    private val egl = EglBase.create()
    private val peers = HashMap<String, PeerConnection>()
    private var mix: MixRecord? = null
    @Volatile private var ended = false

    private val adm: JavaAudioDeviceModule
    private val factory: PeerConnectionFactory
    private val capturer: ScreenCapturerAndroid
    private val textures: SurfaceTextureHelper
    private val videoSource: VideoSource
    private val video: VideoTrack
    private val audioSource: AudioSource
    private val audio: AudioTrack
    private val signal: Signal
    private var beat: Runnable? = null
    private val ui = android.os.Handler(android.os.Looper.getMainLooper())

    init {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(ctx.applicationContext).createInitializationOptions())
        adm = JavaAudioDeviceModule.builder(ctx)
            .setUseHardwareAcousticEchoCanceler(true)
            .setUseHardwareNoiseSuppressor(false)
            .setAudioRecordStateCallback(object : JavaAudioDeviceModule.AudioRecordStateCallback {
                override fun onWebRtcAudioRecordStart() { swapInMix() }   // runs on the record thread, before its first read
                override fun onWebRtcAudioRecordStop() {}
            })
            .createAudioDeviceModule()
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(adm)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()

        capturer = ScreenCapturerAndroid(projectionData, object : MediaProjection.Callback() {
            override fun onStop() { Log.i(tag, "projection stopped"); stop() }
        })
        textures = SurfaceTextureHelper.create("duo-screen", egl.eglBaseContext)
        videoSource = factory.createVideoSource(true)
        capturer.initialize(textures, ctx, videoSource.capturerObserver)
        val (w, h) = size()
        capturer.startCapture(w, h, 30)
        video = factory.createVideoTrack("screen", videoSource)

        // Music and reels shouldn't be "cleaned up" like a phone call.
        val c = MediaConstraints().apply {
            listOf("googEchoCancellation", "googAutoGainControl", "googNoiseSuppression", "googHighpassFilter")
                .forEach { mandatory.add(MediaConstraints.KeyValuePair(it, "false")) }
        }
        audioSource = factory.createAudioSource(c)
        audio = factory.createAudioTrack("sound", audioSource)

        signal = Signal(room, { m -> exec.execute { onMessage(m) } }, { exec.execute { heartbeat() } })
        signal.connect()
        LiveBus.update { it.copy(on = true, viewers = 0, room = room) }
    }

    private fun size(): Pair<Int, Int> {
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val (sw, sh) = if (android.os.Build.VERSION.SDK_INT >= 30) {
            val b = wm.maximumWindowMetrics.bounds; b.width() to b.height()
        } else {
            val dm = DisplayMetrics(); @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(dm); dm.widthPixels to dm.heightPixels
        }
        // Half resolution, at most 720 wide: sharp enough for reels and light on the phone.
        val scale = minOf(0.5, 720.0 / sw)
        val w = ((sw * scale).toInt() / 2) * 2
        val h = ((sh * scale).toInt() / 2) * 2
        return w to h
    }

    // Replace WebRTC's own mic recorder with one that also carries the phone's sound.
    private fun swapInMix() {
        try {
            val projection = capturer.mediaProjection ?: return
            val input = adm.javaClass.getField("audioInput").get(adm) ?: return
            val f = input.javaClass.getDeclaredField("audioRecord").apply { isAccessible = true }
            val orig = f.get(input) as? AudioRecord ?: return
            val rate = orig.sampleRate
            val chCfg = if (orig.channelCount == 2) AudioFormat.CHANNEL_IN_STEREO else AudioFormat.CHANNEL_IN_MONO
            val min = AudioRecord.getMinBufferSize(rate, chCfg, AudioFormat.ENCODING_PCM_16BIT)
            orig.stop(); orig.release()
            val m = MixRecord(rate, chCfg, maxOf(min * 2, rate / 50 * 2 * orig.channelCount), projection)
            m.talk = LiveBus.state.talking
            m.startRecording()
            f.set(input, m)
            mix = m
            Log.i(tag, "phone sound on: " + m.hasPhoneSound + " rate " + rate)
        } catch (e: Exception) {
            Log.w(tag, "could not add phone sound, mic only", e)
        }
    }

    // Hand the remote to a friend: they go live next, and this stream ends.
    fun pass(to: String) {
        exec.execute {
            signal.send(JSONObject().put("k", "remote").put("pass", 1).put("from", myId).put("to", to))
            ui.postDelayed({ stop() }, 300)
        }
    }
    fun decline(to: String) { exec.execute { signal.send(JSONObject().put("k", "remote").put("no", 1).put("from", myId).put("to", to)) } }

    fun setTalk(on: Boolean) {
        mix?.talk = on
        LiveBus.update { it.copy(talking = on) }
    }

    private fun heartbeat() {
        if (ended) return
        val n = peers.values.count { it.connectionState() == PeerConnection.PeerConnectionState.CONNECTED }
        signal.send(JSONObject().put("k", "live").put("from", myId).put("on", true).put("name", myName).put("n", n))
        if (LiveBus.state.viewers != n) LiveBus.update { it.copy(viewers = n) }
        beat?.let { ui.removeCallbacks(it) }
        beat = Runnable { exec.execute { heartbeat() } }.also { ui.postDelayed(it, 3000) }
    }

    private fun onMessage(m: JSONObject) {
        if (ended) return
        val from = m.optString("from")
        when (m.optString("k")) {
            "react" -> m.optString("e").takeIf { it.isNotEmpty() && it.length <= 8 }?.let { LiveBus.react(it) }
            "chat" -> {
                val text = m.optString("text").take(140)
                if (text.isNotBlank() && from != myId) LiveBus.chat(m.optString("name").take(24), text)
            }
            "scr" -> {
                if (m.optString("to") != myId || from.isEmpty()) return
                when {
                    m.has("hi") -> offerTo(from)
                    m.has("bye") -> drop(from)
                    m.has("desc") -> {
                        val d = m.getJSONObject("desc")
                        if (d.optString("type") == "answer")
                            peers[from]?.setRemoteDescription(Sdp("answer"), SessionDescription(SessionDescription.Type.ANSWER, d.getString("sdp")))
                    }
                    m.has("cand") -> {
                        val c = m.getJSONObject("cand")
                        peers[from]?.addIceCandidate(IceCandidate(c.optString("sdpMid"), c.optInt("sdpMLineIndex"), c.getString("candidate")))
                    }
                }
            }
            "remote" -> {
                if (m.optString("to") == myId && m.has("ask") && from.isNotEmpty()) LiveBus.ask(from, m.optString("name").take(24))
            }
        }
    }

    private fun offerTo(id: String) {
        drop(id)
        if (peers.size >= Config.MAX_VIEWERS) {
            signal.send(JSONObject().put("k", "scr").put("from", myId).put("to", id).put("full", 1)); return
        }
        val cfg = PeerConnection.RTCConfiguration(Config.STUN.map { PeerConnection.IceServer.builder(it).createIceServer() }).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        val pc = factory.createPeerConnection(cfg, object : PeerConnection.Observer {
            override fun onIceCandidate(c: IceCandidate) {
                signal.send(JSONObject().put("k", "scr").put("from", myId).put("to", id)
                    .put("cand", JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex)))
            }
            override fun onConnectionChange(s: PeerConnection.PeerConnectionState) {
                exec.execute {
                    Log.i(tag, "viewer $id $s")
                    if (s == PeerConnection.PeerConnectionState.FAILED) drop(id)
                    heartbeat()
                }
            }
            override fun onSignalingChange(s: PeerConnection.SignalingState) {}
            override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) {}
            override fun onIceConnectionReceivingChange(b: Boolean) {}
            override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) {}
            override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) {}
            override fun onAddStream(s: MediaStream) {}
            override fun onRemoveStream(s: MediaStream) {}
            override fun onDataChannel(d: DataChannel) {}
            override fun onRenegotiationNeeded() {}
            override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) {}   // a friend's voice plays by itself
        }) ?: return
        peers[id] = pc
        pc.addTrack(video, listOf("live"))
        pc.addTransceiver(audio, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_RECV, listOf("live")))
        pc.senders.firstOrNull { it.track()?.kind() == "video" }?.let { s ->
            val p = s.parameters
            p.encodings.forEach { e -> e.maxBitrateBps = 1_800_000; e.maxFramerate = 30 }
            p.degradationPreference = org.webrtc.RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE
            s.parameters = p
        }
        pc.createOffer(object : Sdp("offer") {
            override fun onCreateSuccess(d: SessionDescription) {
                val sdp = SessionDescription(d.type, richerAudio(d.description))
                pc.setLocalDescription(object : Sdp("local") {
                    override fun onSetSuccess() {
                        signal.send(JSONObject().put("k", "scr").put("from", myId).put("to", id)
                            .put("desc", JSONObject().put("type", "offer").put("sdp", sdp.description)))
                    }
                }, sdp)
            }
        }, MediaConstraints())
    }

    // Opus at a music-friendly bitrate instead of phone-call quality.
    private fun richerAudio(sdp: String): String {
        val pt = Regex("a=rtpmap:(\\d+) opus/48000").find(sdp)?.groupValues?.get(1) ?: return sdp
        return sdp.replace(Regex("(a=fmtp:$pt [^\\r\\n]*)")) { it.value + ";maxaveragebitrate=96000;usedtx=0" }
    }

    private fun drop(id: String) {
        peers.remove(id)?.let { try { it.dispose() } catch (_: Exception) {} }
    }

    fun stop() {
        if (ended) return
        ended = true
        beat?.let { ui.removeCallbacks(it) }
        exec.execute {
            signal.send(JSONObject().put("k", "live").put("from", myId).put("on", false))
            ui.postDelayed({ exec.execute { teardown() } }, 400)
        }
    }

    private fun teardown() {
        peers.keys.toList().forEach { drop(it) }
        try { capturer.stopCapture() } catch (_: Exception) {}
        try { capturer.dispose() } catch (_: Exception) {}
        try { video.dispose(); videoSource.dispose(); audio.dispose(); audioSource.dispose() } catch (_: Exception) {}
        try { textures.dispose() } catch (_: Exception) {}
        try { factory.dispose(); adm.release() } catch (_: Exception) {}
        try { egl.release() } catch (_: Exception) {}
        signal.close()
        LiveBus.update { it.copy(on = false, viewers = 0, talking = false) }
        ui.post { onEnded() }
        exec.shutdown()
    }

    private open class Sdp(val what: String) : SdpObserver {
        override fun onCreateSuccess(d: SessionDescription) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(e: String) { Log.w("DuoLive", "$what create failed: $e") }
        override fun onSetFailure(e: String) { Log.w("DuoLive", "$what set failed: $e") }
    }
}
