package app.duoscroll

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject

/**
 * The Duoscroll room, as a real Android app. It shows the web room and adds one thing a browser can't:
 * sharing this phone's screen and sound, so friends watch your own Instagram or YouTube feed with you.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var pending: JSONObject? = null   // the room we're about to go live in
    private val askProjection = 41
    private val askPerms = 42
    private var askedOverlay = false

    private val onState: (LiveBus.State) -> Unit = { s ->
        if (::web.isInitialized) web.evaluateJavascript("window.__duoNative&&window.__duoNative.onLive(${s.on},${s.viewers})", null)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.parseColor("#0B0B0D")
        window.navigationBarColor = Color.parseColor("#0B0B0D")
        web = WebView(this)
        web.setBackgroundColor(Color.parseColor("#0B0B0D"))
        setContentView(web)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            userAgentString = "$userAgentString DuoscrollApp/${BuildConfig.VERSION_NAME}"
        }
        web.addJavascriptInterface(Bridge(), "DuoNative")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                val u = r.url
                if (u.toString().startsWith(Config.SITE)) return false
                if (u.scheme == "duoscroll") { handle(Intent(Intent.ACTION_VIEW, u)); return true }
                // Reels, Shorts and other links open in their own app.
                try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: ActivityNotFoundException) {}
                return true
            }
            override fun onPageFinished(v: WebView, url: String) { onState(LiveBus.state) }
        }
        web.webChromeClient = object : WebChromeClient() {
            // Voice chat in the room uses the mic.
            override fun onPermissionRequest(req: PermissionRequest) {
                if (req.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
                        req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                    else { requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 43); req.deny() }
                } else req.deny()
            }
        }
        LiveBus.listen(onState)
        if (savedInstanceState == null) web.loadUrl(urlFor(intent)) else web.restoreState(savedInstanceState)
    }

    override fun onSaveInstanceState(out: Bundle) { super.onSaveInstanceState(out); web.saveState(out) }

    override fun onNewIntent(i: Intent) { super.onNewIntent(i); handle(i) }

    private fun handle(i: Intent) {
        if (i.action == Intent.ACTION_VIEW && i.data?.scheme == "duoscroll") web.loadUrl(urlFor(i))
        if (i.action == Intent.ACTION_SEND) i.getStringExtra(Intent.EXTRA_TEXT)?.let { t ->
            web.evaluateJavascript("window.__duoShare&&window.__duoShare(" + JSONObject.quote(t.take(600)) + ")", null)
        }
    }

    // duoscroll://join?room=ABCD opens that room; a link shared from Instagram or YouTube goes into the room as a reel.
    private fun urlFor(i: Intent?): String {
        val b = Uri.parse(Config.SITE).buildUpon().appendQueryParameter("native", "1")
        val d = i?.data
        if (i?.action == Intent.ACTION_VIEW && d?.scheme == "duoscroll") {
            d.getQueryParameter("room")?.takeIf { it.matches(Regex("[A-Za-z0-9]{3,12}")) }?.let { b.appendQueryParameter("room", it) }
        }
        if (i?.action == Intent.ACTION_SEND) {
            i.getStringExtra(Intent.EXTRA_TEXT)?.let { t ->
                Regex("https?://\\S+").find(t)?.value?.let { b.appendQueryParameter("sharedtext", it.take(400)) }
            }
        }
        return b.build().toString()
    }

    override fun onDestroy() { LiveBus.unlisten(onState); web.destroy(); super.onDestroy() }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() { if (web.canGoBack()) web.goBack() else moveTaskToBack(true) }

    inner class Bridge {
        @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
        @JavascriptInterface fun isLive(): Boolean = LiveBus.state.on
        @JavascriptInterface fun goLive(json: String) {
            val o = try { JSONObject(json) } catch (_: Exception) { return }
            if (!o.optString("room").matches(Regex("[A-Za-z0-9]{3,12}"))) return
            runOnUiThread {
                if (LiveBus.state.on) { openApp("instagram"); return@runOnUiThread }
                pending = o; stepPermissions()
            }
        }
        @JavascriptInterface fun stopLive() { runOnUiThread { LiveService.stop(this@MainActivity) } }
        @JavascriptInterface fun setMic(on: Boolean) { runOnUiThread { LiveService.talk(this@MainActivity, on) } }
        @JavascriptInterface fun openApp(app: String) { runOnUiThread { this@MainActivity.openApp(app) } }
    }

    // 1. mic and notifications  2. the bubble over other apps (asked once)  3. Android's own "start sharing" screen
    private fun stepPermissions() {
        val need = mutableListOf<String>()
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need += Manifest.permission.RECORD_AUDIO
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) need += Manifest.permission.POST_NOTIFICATIONS
        if (need.isNotEmpty()) { requestPermissions(need.toTypedArray(), askPerms); return }
        val prefs = getSharedPreferences("duo", MODE_PRIVATE)
        if (!Settings.canDrawOverlays(this) && !askedOverlay && !prefs.getBoolean("overlayAsked", false)) {
            askedOverlay = true
            prefs.edit().putBoolean("overlayAsked", true).apply()
            Toast.makeText(this, "Turn on \u201cAllow display over other apps\u201d to see friends\u2019 reactions over Instagram", Toast.LENGTH_LONG).show()
            try { startActivityForResult(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")), 44) } catch (_: Exception) { stepPermissions() }
            return
        }
        val mpm = getSystemService(MediaProjectionManager::class.java)
        startActivityForResult(mpm.createScreenCaptureIntent(), askProjection)
    }

    override fun onRequestPermissionsResult(code: Int, perms: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, perms, results)
        if (code != askPerms) return
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Toast.makeText(this, "Duoscroll needs the mic permission to share your phone\u2019s sound", Toast.LENGTH_LONG).show()
            pending = null; return
        }
        stepPermissions()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        when (code) {
            44 -> if (pending != null) stepPermissions()
            askProjection -> {
                val p = pending; pending = null
                if (result != RESULT_OK || data == null || p == null) return
                LiveService.start(this, data, p.getString("room"), p.optString("id"), p.optString("name").take(24))
                web.postDelayed({ openApp("instagram") }, 600)
            }
        }
    }

    private fun openApp(app: String) {
        val (pkg, url) = when (app) {
            "youtube" -> "com.google.android.youtube" to "https://www.youtube.com/shorts"
            "tiktok" -> "com.zhiliaoapp.musically" to "https://www.tiktok.com/foryou"
            else -> "com.instagram.android" to "https://www.instagram.com/reels/"
        }
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(pkg).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            packageManager.getLaunchIntentForPackage(pkg)?.let { startActivity(it) }
                ?: Toast.makeText(this, "That app isn\u2019t on this phone", Toast.LENGTH_SHORT).show()
        }
    }
}
