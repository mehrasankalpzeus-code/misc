package app.duoscroll

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The "microphone" WebRTC reads from while you're live. It is a real mic recorder (so WebRTC keeps
 * its timing), but every chunk gets the phone's own sound mixed in: whatever Instagram, YouTube or
 * TikTok is playing, captured with Android's AudioPlaybackCapture. Your voice is only added while
 * Talk is on, so friends hear the reel cleanly by default.
 */
@SuppressLint("MissingPermission")
class MixRecord(
    sampleRate: Int,
    channelConfig: Int,
    bufferSize: Int,
    projection: MediaProjection,
) : AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, sampleRate, channelConfig, AudioFormat.ENCODING_PCM_16BIT, bufferSize) {

    @Volatile var talk = false
    private val phone: AudioRecord? = try {
        val cfg = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()
        AudioRecord.Builder()
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(sampleRate).setChannelMask(channelConfig).build())
            .setBufferSizeInBytes(bufferSize * 4)
            .setAudioPlaybackCaptureConfig(cfg)
            .build().also { it.startRecording() }
    } catch (e: Exception) {
        Log.w("DuoMix", "phone sound capture unavailable", e); null
    }
    val hasPhoneSound get() = phone != null && phone.recordingState == RECORDSTATE_RECORDING
    private var tmp = ShortArray(0)

    override fun read(audioBuffer: ByteBuffer, sizeInBytes: Int): Int {
        val n = super.read(audioBuffer, sizeInBytes)
        if (n <= 0) return n
        val samples = n / 2
        val buf = audioBuffer.duplicate().order(ByteOrder.nativeOrder())
        val p = phone
        var got = 0
        if (p != null) {
            if (tmp.size < samples * 4) tmp = ShortArray(samples * 4)
            // Take what's ready without waiting. If it piled up, keep only the newest chunk so the delay can't grow.
            got = p.read(tmp, 0, samples * 4, READ_NON_BLOCKING).coerceAtLeast(0)
        }
        val start = if (got > samples) got - samples else 0
        val pad = if (got < samples) samples - got else 0
        val mic = talk
        for (i in 0 until samples) {
            val m = if (mic) buf.getShort(i * 2).toInt() else 0
            val s = if (i >= pad && got > 0) tmp[start + i - pad].toInt() else 0
            buf.putShort(i * 2, (m + s).coerceIn(-32768, 32767).toShort())
        }
        return n
    }

    override fun stop() {
        try { phone?.stop() } catch (_: Exception) {}
        super.stop()
    }

    override fun release() {
        try { phone?.release() } catch (_: Exception) {}
        super.release()
    }
}
