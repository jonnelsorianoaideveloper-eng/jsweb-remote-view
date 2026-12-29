package com.jsweb.remoteview

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.util.DisplayMetrics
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

private const val REQUEST_CAPTURE = 10
private const val REQUEST_NOTIFICATIONS = 11

class MainActivity : Activity(), ScreenShareService.Listener {
    private var screen = Screen.OFFLINE
    private var captureData: Intent? = null // permission for one session only
    private var shareRequested = false
    private var iceServers = "[]" // sent by the server for each session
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
        onClick(R.id.acceptButton) { askPermission() }
        onClick(R.id.rejectButton) { respond(false) }
        onClick(R.id.stopButton) {
            stopShare()
            socket?.emit("session:stop")
        }
        ScreenShareService.listener = this

        show(Screen.OFFLINE, "Not connected.")
    }

    override fun onDestroy() {
        stopShare()
        ScreenShareService.listener = null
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
            show(Screen.REQUEST, "Someone wants to see your screen. Accept ONLY if you personally know them.")
        }
        listen(newSocket, "session:started") { args ->
            iceServers = (args.firstOrNull() as? JSONObject)?.optJSONArray("iceServers")?.toString() ?: "[]"
            timer?.cancel()
            show(Screen.PAIRED, "Sharing your screen with the viewer.")
            startShare()
        }
        listen(newSocket, "session:ended") { args ->
            val reason = (args.firstOrNull() as? JSONObject)?.optString("reason")
            show(Screen.READY, reason ?: "Session ended.")
        }
        listen(newSocket, "rtc:signal") { args ->
            (args.firstOrNull() as? JSONObject)?.let { ScreenShareService.instance?.handleSignal(it) }
        }
        newSocket.connect()
    }

    // Step 1: notifications must be on, so the owner can always see the sharing.
    private fun askPermission() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
            return
        }
        if (!getSystemService(NotificationManager::class.java).areNotificationsEnabled()) {
            statusText.text = "Turn on notifications for this app, then tap Accept."
            return
        }
        // Step 2: Android's own screen capture dialog.
        val manager = getSystemService(MediaProjectionManager::class.java)
        @Suppress("DEPRECATION")
        startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_CAPTURE)
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (code != REQUEST_NOTIFICATIONS) return
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            if (screen == Screen.REQUEST) askPermission()
        } else {
            statusText.text = "Notifications are required. Allow them in app settings."
        }
    }

    @Deprecated("Simple result API, enough for this app")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_CAPTURE || screen != Screen.REQUEST) return
        if (resultCode != RESULT_OK || data == null) {
            statusText.text = "Screen capture not allowed. Accept again or Reject."
            return
        }
        captureData = data
        respond(true)
    }

    // Step 3: start capturing once the server confirms the pairing.
    private fun startShare() {
        val data = captureData ?: return
        captureData = null
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay.getRealMetrics(metrics)
        // Limit the longer side to 1280 pixels to save data and battery.
        val scale = minOf(1f, 1280f / maxOf(metrics.widthPixels, metrics.heightPixels))
        val intent = Intent(this, ScreenShareService::class.java)
            .setAction(ScreenShareService.ACTION_START)
            .putExtra("permission", data)
            .putExtra("iceServers", iceServers)
            .putExtra("width", (metrics.widthPixels * scale).toInt() / 2 * 2)
            .putExtra("height", (metrics.heightPixels * scale).toInt() / 2 * 2)
        shareRequested = true
        startForegroundService(intent)
    }

    private fun stopShare() {
        captureData = null
        if (!shareRequested) return
        shareRequested = false
        val intent = Intent(this, ScreenShareService::class.java)
            .setAction(ScreenShareService.ACTION_STOP)
        runCatching { startService(intent) }
    }

    override fun onSignal(message: JSONObject) {
        socket?.emit("rtc:signal", message)
    }

    override fun onShareStopped() {
        if (!shareRequested) return
        shareRequested = false
        socket?.emit("session:stop")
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
        this.screen = screen
        statusText.text = message
        if (screen == Screen.OFFLINE || screen == Screen.READY) stopShare()
        if (screen == Screen.PAIRED) {
            codeText.text = "SHARING"
            timerText.text = ""
        }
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
