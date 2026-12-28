package app.duoscroll

object Config {
    // The Duoscroll web app. The Android app shows it and adds the screen share on top.
    const val SITE = "https://mehrasankalpzeus-code.github.io/misc/duoscroll/"
    // Same public Supabase Realtime project the web app uses (broadcast only, no tables).
    const val SUPABASE_URL = "https://czagxjrldmngplbxitas.supabase.co"
    const val SUPABASE_KEY = "sb_publishable_s4sf0ue3Qr-E3EUZI7elKw_xajR1H7a"
    val STUN = listOf("stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302")
    const val MAX_VIEWERS = 8
}
