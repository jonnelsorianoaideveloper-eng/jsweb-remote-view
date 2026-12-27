package com.jsweb.remoteview

import android.app.Activity
import android.os.Bundle
import android.os.CountDownTimer
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import io.socket.client.Ack
import io.socket.client.IO
import io.socket.client.Socket
import org.json.JSONObject

private enum class Screen { OFFLINE, READY, WAITING, REQUEST, PAIRED }

class MainActivity : Activity() {
    private var socket: Socket? = null
    private var timer: CountDownTimer? = null

    private lateinit var serverInput: EditText
    private lateinit var statusText: TextView
    private lateinit var codeText: TextView
    private lateinit var timerText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        serverInput = findViewById(R.id.serverInput)
        statusText = findViewById(R.id.statusText)
        codeText = findViewById(R.id.codeText)
        timerText = findViewById(R.id.timerText)

        val prefs = getPreferences(MODE_PRIVATE)
        serverInput.setText(prefs.getString("server", ""))

        onClick(R.id.connectButton) {
            val url = serverInput.text.toString().trim().trimEnd('/')
            prefs.edit().putString("server", url).apply()
            connect(url)
        }
        onClick(R.id.codeButton) { createCode() }
        onClick(R.id.acceptButton) { respond(true) }
        onClick(R.id.rejectButton) { respond(false) }
        onClick(R.id.stopButton) { socket?.emit("session:stop") }

        show(Screen.OFFLINE, "Not connected.")
    }

    override fun onDestroy() {
        closeSocket()
        timer?.cancel()
        super.onDestroy()
    }

    private fun onClick(id: Int, action: () -> Unit) {
        findViewById<Button>(id).setOnClickListener { action() }
    }

    private fun closeSocket() {
        socket?.off()
        socket?.disconnect()
        socket = null
    }

    private fun connect(url: String) {
        closeSocket()
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            show(Screen.OFFLINE, "Address must start with http:// or https://")
            return
        }
        val newSocket = try {
            IO.socket(url)
        } catch (e: Exception) {
            show(Screen.OFFLINE, "Invalid server address.")
            return
        }
        socket = newSocket
        show(Screen.OFFLINE, "Connecting...")

        listen(newSocket, Socket.EVENT_CONNECT) { show(Screen.READY, "Connected. Ready.") }
        listen(newSocket, Socket.EVENT_CONNECT_ERROR) {
            show(Screen.OFFLINE, "Cannot reach server. Retrying...")
        }
        listen(newSocket, Socket.EVENT_DISCONNECT) { show(Screen.OFFLINE, "Server disconnected.") }
        listen(newSocket, "target:request") {
            show(Screen.REQUEST, "Someone wants to view this phone. Allow?")
        }
        listen(newSocket, "session:started") {
            timer?.cancel()
            show(Screen.PAIRED, "Viewer paired. Screen capture comes in Phase 4.")
        }
        listen(newSocket, "session:ended") { args ->
            val reason = (args.firstOrNull() as? JSONObject)?.optString("reason")
            show(Screen.READY, reason ?: "Session ended.")
        }
        newSocket.connect()
    }

    // Socket events arrive on a background thread; update the UI on the main one.
    private fun listen(source: Socket, event: String, handler: (Array<out Any>) -> Unit) {
        source.on(event) { args ->
            runOnUiThread { if (source === socket) handler(args) }
        }
    }

    private fun createCode() {
        val current = socket ?: return
        current.emit("target:create", arrayOf<Any>(), Ack { args ->
            val code = (args.firstOrNull() as? JSONObject)?.optString("code")
            runOnUiThread {
                if (current !== socket || code.isNullOrEmpty()) return@runOnUiThread
                show(Screen.WAITING, "Give this code to the viewer.")
                codeText.text = code
                startTimer()
            }
        })
    }

    private fun respond(accept: Boolean) {
        socket?.emit("target:respond", JSONObject().put("accept", accept))
    }

    // The server enforces the real expiry; this only displays the 5 minutes.
    private fun startTimer() {
        timer?.cancel()
        timer = object : CountDownTimer(5 * 60 * 1000L, 1000L) {
            override fun onTick(left: Long) {
                val s = left / 1000
                timerText.text = "Expires in %d:%02d".format(s / 60, s % 60)
            }

            override fun onFinish() {
                timerText.text = "Expired"
            }
        }.start()
    }

    private fun show(screen: Screen, message: String) {
        statusText.text = message
        if (screen == Screen.OFFLINE || screen == Screen.READY) {
            timer?.cancel()
            codeText.text = "--------"
            timerText.text = ""
        }
        fun visible(id: Int, on: Boolean) {
            findViewById<View>(id).visibility = if (on) View.VISIBLE else View.GONE
        }
        visible(R.id.codeButton, screen == Screen.READY || screen == Screen.WAITING)
        visible(R.id.acceptButton, screen == Screen.REQUEST)
        visible(R.id.rejectButton, screen == Screen.REQUEST)
        visible(R.id.stopButton, screen == Screen.PAIRED)
    }
}
