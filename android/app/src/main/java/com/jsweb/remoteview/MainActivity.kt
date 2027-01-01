package com.jsweb.remoteview

import android.Manifest
import android.animation.ObjectAnimator
import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PorterDuff
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.os.Build
import android.os.CountDownTimer
import android.util.DisplayMetrics
import android.view.View
import android.view.animation.LinearInterpolator
import android.widget.Button
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import io.socket.client.Ack
import io.socket.client.IO
import io.socket.client.Socket
import org.json.JSONObject
import java.util.UUID

/**
 * Change this once, before building the app, to your own server's address.
 * The phone owner never has to type it.
 */
private const val SERVER_URL = "https://jsweb-remote-view.onrender.com"

private const val REQUEST_CAPTURE = 10
private const val REQUEST_NOTIFICATIONS = 11
private const val PREFS = "jsweb"
private const val KEY_DEVICE_ID = "device_id"

private enum class Screen { OFFLINE, READY, REQUEST, PAIRED }

class MainActivity : Activity(), ScreenShareService.Listener {
    private var socket: Socket? = null
    private var timer: CountDownTimer? = null
    private var screen = Screen.OFFLINE
    private var captureData: Intent? = null
    private var shareRequested = false
    private var iceServers = "[]"
    private lateinit var deviceId: String

    private lateinit var statusText: TextView
    private lateinit var timerText: TextView
    private lateinit var statusDot: ImageView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        deviceId = prefs.getString(KEY_DEVICE_ID, null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString(KEY_DEVICE_ID, it).apply()
        }

        statusText = findViewById(R.id.statusText)
        timerText = findViewById(R.id.timerText)
        statusDot = findViewById(R.id.statusDot)

        onClick(R.id.codeButton) { createCode() }
        onClick(R.id.acceptButton) { askPermission() }
        onClick(R.id.rejectButton) { respond(false) }
        onClick(R.id.stopButton) {
            stopShare()
            socket?.emit("session:stop")
        }
        ScreenShareService.listener = this

        startDecorativeAnimations()
        show(Screen.OFFLINE, "Starting...")
        connect()
    }

    // Purely visual flourishes (pulsing status dot, scanline sweep) — no effect
    // on signaling or capture logic.
    private fun startDecorativeAnimations() {
        ObjectAnimator.ofFloat(statusDot, "alpha", 1f, 0.25f, 1f).apply {
            duration = 1400
            repeatCount = ObjectAnimator.INFINITE
            start()
        }
        val scanLine = findViewById<View>(R.id.scanLine)
        val screenHeight = resources.displayMetrics.heightPixels.toFloat()
        ObjectAnimator.ofFloat(scanLine, "translationY", 0f, screenHeight).apply {
            duration = 4000
            repeatCount = ObjectAnimator.INFINITE
            interpolator = LinearInterpolator()
            start()
        }
    }

    override fun onDestroy() {
        stopShare()
        ScreenShareService.listener = null
        socket?.off()
        socket?.disconnect()
        timer?.cancel()
        super.onDestroy()
    }

    private fun onClick(id: Int, action: () -> Unit) {
        findViewById<Button>(id).setOnClickListener { action() }
    }

    // Connects automatically, with no address or code to type.
    private fun connect() {
        val newSocket = try {
            IO.socket(SERVER_URL)
        } catch (e: Exception) {
            show(Screen.OFFLINE, "Invalid server address. Contact the developer.")
            return
        }
        socket = newSocket

        listen(newSocket, Socket.EVENT_CONNECT) {
            newSocket.emit(
                "target:hello",
                JSONObject()
                    .put("deviceId", deviceId)
                    .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
                    .put("osVersion", Build.VERSION.RELEASE)
            )
            show(Screen.READY, "Online. Ready for the owner to view.")
        }
        listen(newSocket, Socket.EVENT_CONNECT_ERROR) { show(Screen.OFFLINE, "No internet. Retrying...") }
        listen(newSocket, Socket.EVENT_DISCONNECT) { show(Screen.OFFLINE, "Disconnected. Retrying...") }
        listen(newSocket, "target:request") {
            show(Screen.REQUEST, "Someone wants to see your screen. Accept ONLY if you personally know them.")
        }
        listen(newSocket, "session:started") { args ->
            iceServers = (args.firstOrNull() as? JSONObject)?.optJSONArray("iceServers")?.toString() ?: "[]"
            show(Screen.PAIRED, "Sharing your screen with the owner.")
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

    // Socket events arrive on a background thread; update the UI on the main one.
    private fun listen(source: Socket, event: String, handler: (Array<out Any>) -> Unit) {
        source.on(event) { args -> runOnUiThread { if (source === socket) handler(args) } }
    }

    // Sent once per device, only when the owner is adding this phone to the dashboard.
    // The code itself is never shown here — it goes straight to the owner's Telegram.
    private fun createCode() {
        val current = socket ?: return
        current.emit("target:createCode", Ack { args ->
            val data = args.firstOrNull() as? JSONObject ?: return@Ack
            runOnUiThread {
                if (data.optBoolean("sent", false)) {
                    Toast.makeText(this, "Code sent — check Telegram.", Toast.LENGTH_LONG).show()
                    startTimer(data.optLong("expiresAt"))
                } else {
                    Toast.makeText(this, "Couldn't send the code. Contact the developer.", Toast.LENGTH_LONG).show()
                }
            }
        })
    }

    private fun startTimer(expiresAt: Long) {
        timer?.cancel()
        timer = object : CountDownTimer(maxOf(0L, expiresAt - System.currentTimeMillis()), 1000L) {
            override fun onTick(left: Long) {
                val s = left / 1000
                timerText.text = "Expires in %d:%02d".format(s / 60, s % 60)
            }
            override fun onFinish() {
                timerText.text = "Expired"
            }
        }.start()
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

    private fun respond(accept: Boolean) {
        socket?.emit("target:respond", JSONObject().put("accept", accept))
    }

    // Step 3: start capturing once the server confirms the pairing.
    private fun startShare() {
        val data = captureData ?: return
        captureData = null
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay.getRealMetrics(metrics)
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
        runCatching { startService(Intent(this, ScreenShareService::class.java).setAction(ScreenShareService.ACTION_STOP)) }
    }

    override fun onSignal(message: JSONObject) {
        socket?.emit("rtc:signal", message)
    }

    // Diagnostic: shows exactly why the capture stopped, so this can be reported back.
    override fun onShareStopped(reason: String) {
        if (!shareRequested) return
        shareRequested = false
        Toast.makeText(this, "Capture stopped: $reason", Toast.LENGTH_LONG).show()
        socket?.emit("session:stop")
    }

    private fun show(screen: Screen, message: String) {
        this.screen = screen
        statusText.text = message

        // Purely visual: tints the status dot to match the current state.
        val dotColor = when (screen) {
            Screen.OFFLINE -> Color.parseColor("#F43F5E")
            Screen.READY -> Color.parseColor("#22D3EE")
            Screen.REQUEST -> Color.parseColor("#FBBF24")
            Screen.PAIRED -> Color.parseColor("#10B981")
        }
        statusDot.setColorFilter(dotColor, PorterDuff.Mode.SRC_IN)

        if (screen == Screen.OFFLINE || screen == Screen.READY) stopShare()
        fun visible(id: Int, on: Boolean) {
            findViewById<View>(id).visibility = if (on) View.VISIBLE else View.GONE
        }
        visible(R.id.codeButton, screen == Screen.READY)
        visible(R.id.acceptButton, screen == Screen.REQUEST)
        visible(R.id.rejectButton, screen == Screen.REQUEST)
        visible(R.id.stopButton, screen == Screen.PAIRED)
        if (screen != Screen.READY) {
            timer?.cancel()
            timerText.text = ""
        }
    }
}
