package app.duoscroll

import android.os.Handler
import android.os.Looper

/** What the stream is doing right now, shared by the service, the bubble and the room screen. */
object LiveBus {
    data class State(val on: Boolean = false, val viewers: Int = 0, val talking: Boolean = false, val room: String = "")

    @Volatile var state = State()
        private set
    private val main = Handler(Looper.getMainLooper())
    private val listeners = mutableSetOf<(State) -> Unit>()
    private val reactListeners = mutableSetOf<(String) -> Unit>()
    private val chatListeners = mutableSetOf<(String, String) -> Unit>()
    private val askListeners = mutableSetOf<(String, String) -> Unit>()

    fun update(f: (State) -> State) {
        state = f(state)
        val s = state
        main.post { listeners.toList().forEach { it(s) } }
    }
    fun listen(l: (State) -> Unit) { main.post { listeners.add(l); l(state) } }
    fun unlisten(l: (State) -> Unit) { main.post { listeners.remove(l) } }

    fun react(e: String) = main.post { reactListeners.toList().forEach { it(e) } }
    fun chat(name: String, text: String) = main.post { chatListeners.toList().forEach { it(name, text) } }
    fun onReact(l: (String) -> Unit) { main.post { reactListeners.add(l) } }
    fun onChat(l: (String, String) -> Unit) { main.post { chatListeners.add(l) } }
    // A friend asked for the remote: (their id, their name)
    fun ask(id: String, name: String) = main.post { askListeners.toList().forEach { it(id, name) } }
    fun onAsk(l: (String, String) -> Unit) { main.post { askListeners.add(l) } }
    fun clearFeeds() { main.post { reactListeners.clear(); chatListeners.clear(); askListeners.clear() } }
}
