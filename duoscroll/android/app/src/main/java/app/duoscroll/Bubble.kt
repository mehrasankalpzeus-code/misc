package app.duoscroll

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.abs
import kotlin.random.Random

/**
 * The small Duoscroll pill that floats over Instagram while you're live:
 * who's watching, Talk, Stop, and your friends' reactions and messages popping up above it.
 * The pill can be dragged anywhere. The reactions layer never takes your taps, so scrolling stays normal.
 */
class Bubble(private val ctx: Context) {
    private val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private fun dp(v: Int) = (v * ctx.resources.displayMetrics.density).toInt()
    private val hot = Color.parseColor("#FF5A4E")
    private val gold = Color.parseColor("#FFC861")
    private val ink = Color.parseColor("#F5F2EC")

    private val pill = LinearLayout(ctx)
    private val count = TextView(ctx)
    private val talk = TextView(ctx)
    private val stop = TextView(ctx)
    private val fx = FrameLayout(ctx)
    private val chats = LinearLayout(ctx)
    private val fxW = 240; private val fxH = 320
    private val askCard = LinearLayout(ctx)
    private val askText = TextView(ctx)
    private var askId = ""
    private var askShown = false
    private val askLp = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START }
    private val hideAsk = Runnable { dropAsk() }

    private val type = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    private val pillLp = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, type,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START; x = dp(12); y = dp(140) }
    private val fxLp = WindowManager.LayoutParams(
        dp(fxW), dp(fxH), type,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START }

    private val onState: (LiveBus.State) -> Unit = { s ->
        count.text = if (s.viewers > 0) "LIVE \u00b7 ${s.viewers}" else "LIVE"
        talk.text = if (s.talking) "\uD83C\uDF99 On" else "\uD83C\uDF99"
        talk.background = round(if (s.talking) hot else Color.argb(40, 255, 255, 255), 99)
        talk.setTextColor(if (s.talking) Color.parseColor("#160604") else ink)
    }

    private fun round(c: Int, r: Int, stroke: Int = 0) = GradientDrawable().apply {
        setColor(c); cornerRadius = dp(r).toFloat()
        if (stroke != 0) setStroke(dp(1), stroke)
    }

    @SuppressLint("ClickableViewAccessibility")
    fun show() {
        pill.orientation = LinearLayout.HORIZONTAL
        pill.gravity = Gravity.CENTER_VERTICAL
        pill.setPadding(dp(10), dp(6), dp(6), dp(6))
        pill.background = round(Color.argb(235, 20, 20, 24), 99, Color.argb(40, 255, 255, 255))
        pill.elevation = dp(6).toFloat()

        val dot = View(ctx).apply { background = round(hot, 99) }
        pill.addView(dot, LinearLayout.LayoutParams(dp(9), dp(9)).apply { marginEnd = dp(8) })
        count.setTextColor(ink); count.textSize = 13f; count.typeface = Typeface.DEFAULT_BOLD
        pill.addView(count, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(8) })
        for (b in listOf(talk, stop)) {
            b.textSize = 13f; b.gravity = Gravity.CENTER; b.setPadding(dp(10), dp(6), dp(10), dp(6)); b.typeface = Typeface.DEFAULT_BOLD
            pill.addView(b, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(32)).apply { marginStart = dp(4) })
        }
        stop.text = "Stop"; stop.setTextColor(ink); stop.background = round(Color.argb(40, 255, 255, 255), 99)
        talk.contentDescription = "Talk to your friends"; stop.contentDescription = "Stop sharing your screen"

        talk.setOnClickListener { LiveService.talk(ctx, !LiveBus.state.talking) }
        stop.setOnClickListener { LiveService.stop(ctx) }
        // Drag anywhere; a tap on LIVE opens the room.
        var sx = 0f; var sy = 0f; var ox = 0; var oy = 0; var moved = false
        count.setOnTouchListener { _, e ->
            when (e.action) {
                MotionEvent.ACTION_DOWN -> { sx = e.rawX; sy = e.rawY; ox = pillLp.x; oy = pillLp.y; moved = false }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.rawX - sx; val dy = e.rawY - sy
                    if (abs(dx) + abs(dy) > dp(6)) moved = true
                    if (moved) { pillLp.x = ox + dx.toInt(); pillLp.y = oy + dy.toInt(); wm.updateViewLayout(pill, pillLp); placeFx() }
                }
                MotionEvent.ACTION_UP -> if (!moved) ctx.startActivity(Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            }
            true
        }

        chats.orientation = LinearLayout.VERTICAL
        chats.gravity = Gravity.BOTTOM or Gravity.START
        fx.addView(chats, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        placeFx()
        wm.addView(fx, fxLp)
        wm.addView(pill, pillLp)
        LiveBus.listen(onState)
        LiveBus.onReact { e -> pop(e) }
        LiveBus.onChat { n, t -> say(n, t) }
        buildAsk()
        LiveBus.onAsk { id, name -> showAsk(id, name) }
    }

    // "Riya wants the remote  [Pass] [Not now]" under the pill.
    private fun buildAsk() {
        askCard.orientation = LinearLayout.VERTICAL
        askCard.setPadding(dp(14), dp(12), dp(12), dp(12))
        askCard.background = round(Color.argb(240, 26, 22, 16), 18, Color.argb(120, 255, 200, 97))
        askCard.elevation = dp(8).toFloat()
        askText.setTextColor(ink); askText.textSize = 14f; askText.typeface = Typeface.DEFAULT_BOLD
        askCard.addView(askText)
        val row = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
        val pass = TextView(ctx).apply {
            text = "Pass the remote"; textSize = 13f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#1A1206")); background = round(gold, 99); setPadding(dp(14), dp(7), dp(14), dp(7))
            setOnClickListener { val id = askId; dropAsk(); if (id.isNotEmpty()) LiveService.pass(ctx, id) }
        }
        val no = TextView(ctx).apply {
            text = "Not now"; textSize = 13f; gravity = Gravity.CENTER
            setTextColor(ink); background = round(Color.argb(40, 255, 255, 255), 99); setPadding(dp(14), dp(7), dp(14), dp(7))
            setOnClickListener { val id = askId; dropAsk(); if (id.isNotEmpty()) LiveService.decline(ctx, id) }
        }
        row.addView(pass, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10) })
        row.addView(no, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10); marginStart = dp(8) })
        askCard.addView(row)
    }

    private fun showAsk(id: String, name: String) {
        askId = id
        askText.text = (if (name.isBlank()) "A friend" else name) + " wants the remote"
        askLp.x = pillLp.x; askLp.y = pillLp.y + dp(52)
        if (!askShown) { wm.addView(askCard, askLp); askShown = true } else wm.updateViewLayout(askCard, askLp)
        askCard.alpha = 0f; askCard.animate().alpha(1f).setDuration(200).start()
        pill.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        askCard.removeCallbacks(hideAsk); askCard.postDelayed(hideAsk, 30000)
    }

    private fun dropAsk() {
        askCard.removeCallbacks(hideAsk)
        if (askShown) { try { wm.removeView(askCard) } catch (_: Exception) {}; askShown = false }
    }

    private fun placeFx() {
        if (askShown) { askLp.x = pillLp.x; askLp.y = pillLp.y + dp(52); wm.updateViewLayout(askCard, askLp) }
        fxLp.x = pillLp.x
        fxLp.y = pillLp.y - dp(fxH) - dp(4)
        if (fx.isAttachedToWindow) wm.updateViewLayout(fx, fxLp)
    }

    private fun pop(e: String) {
        val t = TextView(ctx).apply { text = e; textSize = 30f }
        val lp = FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START)
        lp.leftMargin = dp(8 + Random.nextInt(60)); lp.bottomMargin = dp(4)
        fx.addView(t, lp)
        t.animate().translationY(-dp(200 + Random.nextInt(80)).toFloat()).translationX(dp(Random.nextInt(-20, 40)).toFloat())
            .alpha(0f).scaleX(1.3f).scaleY(1.3f).setDuration(1900).withEndAction { fx.removeView(t) }.start()
        pill.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    }

    private fun say(name: String, text: String) {
        val t = TextView(ctx).apply {
            this.text = if (name.isBlank()) text else "$name  $text"
            setTextColor(ink); textSize = 13f; maxLines = 2
            setPadding(dp(10), dp(6), dp(10), dp(6))
            background = round(Color.argb(215, 20, 20, 24), 14)
        }
        if (chats.childCount >= 3) chats.removeViewAt(0)
        chats.addView(t, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) })
        t.alpha = 0f
        t.animate().alpha(1f).setDuration(180).start()
        t.postDelayed({ t.animate().alpha(0f).setDuration(400).withEndAction { chats.removeView(t) }.start() }, 4500)
        count.setTextColor(gold); count.postDelayed({ count.setTextColor(ink) }, 600)
    }

    fun hide() {
        LiveBus.unlisten(onState)
        LiveBus.clearFeeds()
        dropAsk()
        try { wm.removeView(pill) } catch (_: Exception) {}
        try { wm.removeView(fx) } catch (_: Exception) {}
    }
}
