package com.jsweb.remoteview

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.DisplayMetrics
import android.view.Display
import android.view.WindowManager
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.*

/** Captures the screen and sends it over WebRTC. Runs only after the owner allows it. */
class ScreenShareService : Service() {
    interface Listener {
        fun onSignal(message: JSONObject)
        fun onShareStopped(reason: String)
    }

    companion object {
        const val ACTION_START = "com.jsweb.remoteview.START"
        const val ACTION_STOP = "com.jsweb.remoteview.STOP"
        private const val ACTION_SHOW = "com.jsweb.remoteview.SHOW"
        private const val CHANNEL = "screen_share"
        private const val NOTIFICATION_ID = 1

        var listener: Listener? = null
        var instance: ScreenShareService? = null
    }

    private val main = Handler(Looper.getMainLooper())
    private var egl: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var helper: SurfaceTextureHelper? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var source: VideoSource? = null
    private var track: VideoTrack? = null
    private var peer: PeerConnection? = null
    private var remoteReady = false
    private var iceJson = "[]"
    private val waiting = mutableListOf<IceCandidate>()

    // Rotation handling: Android doesn't resize an in-progress screen capture by
    // itself, so we watch the display and resize the capture to match whenever
    // the phone is rotated (portrait <-> landscape, or anywhere in between).
    private var displayManager: DisplayManager? = null
    private var lastWidth = 0
    private var lastHeight = 0
    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) {}
        override fun onDisplayRemoved(displayId: Int) {}
        override fun onDisplayChanged(displayId: Int) {
            if (displayId != Display.DEFAULT_DISPLAY) return
            resizeCaptureIfRotated()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> start(intent)
            ACTION_SHOW -> getSystemService(NotificationManager::class.java)
                .notify(NOTIFICATION_ID, notification())
            else -> stopSharing("Stopped by request.")
        }
        return START_NOT_STICKY // never restart capture by itself
    }

    private fun start(intent: Intent) {
        if (peer != null) return
        instance = this

        // Android requires the notification BEFORE screen capture starts.
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Screen sharing", NotificationManager.IMPORTANCE_LOW)
        )
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(
                NOTIFICATION_ID, notification(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification())
        }

        @Suppress("DEPRECATION")
        val permission = intent.getParcelableExtra<Intent>("permission")
        if (permission == null) return stopSharing("No screen-capture permission was received.")

        try {
            iceJson = intent.getStringExtra("iceServers") ?: "[]"
            startWebRtc(permission, intent.getIntExtra("width", 720), intent.getIntExtra("height", 1280))
        } catch (e: Exception) {
            android.util.Log.e("JSWEB", "Capture failed", e)
            stopSharing("Capture failed to start: ${e.javaClass.simpleName} ${e.message}")
        }
    }

    private fun startWebRtc(permission: Intent, width: Int, height: Int) {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(applicationContext)
                .createInitializationOptions()
        )
        val base = EglBase.create().also { egl = it }
        val newFactory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(base.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(base.eglBaseContext))
            .createPeerConnectionFactory()
        factory = newFactory

        val screen = ScreenCapturerAndroid(permission, object : MediaProjection.Callback() {
            // Android ended the capture (status bar, screen lock, and so on) —
            // or, on some devices, after a rotation-driven resize.
            override fun onStop() {
                main.post { stopSharing("Android ended the screen capture (lock screen, system recording limit, or after a resize).") }
            }
        })
        capturer = screen
        val videoSource = newFactory.createVideoSource(true)
        source = videoSource
        val textureHelper = SurfaceTextureHelper.create("capture", base.eglBaseContext)
        helper = textureHelper
        screen.initialize(textureHelper, applicationContext, videoSource.capturerObserver)
        screen.startCapture(width, height, 15)
        lastWidth = width
        lastHeight = height
        val videoTrack = newFactory.createVideoTrack("screen", videoSource)
        track = videoTrack

        // Start watching for rotation now that capture is running.
        displayManager = getSystemService(DisplayManager::class.java)?.also {
            it.registerDisplayListener(displayListener, main)
        }

        val config = PeerConnection.RTCConfiguration(parseIceServers(iceJson))
        config.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        val newPeer = newFactory.createPeerConnection(config, peerObserver)
            ?: error("No peer connection")
        peer = newPeer
        newPeer.addTrack(videoTrack, listOf("jsweb"))

        newPeer.createOffer(object : SimpleSdpObserver() {
            override fun onCreateSuccess(offer: SessionDescription) {
                main.post {
                    if (peer !== newPeer) return@post
                    newPeer.setLocalDescription(SimpleSdpObserver(), offer)
                    val description = JSONObject().put("type", "offer").put("sdp", offer.description)
                    listener?.onSignal(JSONObject().put("description", description))
                }
            }
        }, MediaConstraints())
    }

    /** Reads the phone's current screen size and resizes the capture if it changed (i.e. rotated). */
    private fun resizeCaptureIfRotated() {
        val activeCapturer = capturer ?: return
        val (width, height) = currentScreenSize()
        if (width <= 0 || height <= 0) return
        if (width == lastWidth && height == lastHeight) return
        android.util.Log.i("JSWEB", "Rotation detected: ${lastWidth}x$lastHeight -> ${width}x$height")
        lastWidth = width
        lastHeight = height
        runCatching { activeCapturer.changeCaptureFormat(width, height, 15) }
            .onFailure {
                android.util.Log.e("JSWEB", "Rotation resize failed", it)
                main.post { stopSharing("Rotation resize failed: ${it.javaClass.simpleName} ${it.message}") }
            }
    }

    private fun currentScreenSize(): Pair<Int, Int> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = getSystemService(WindowManager::class.java).currentWindowMetrics.bounds
            bounds.width() to bounds.height()
        } else {
            @Suppress("DEPRECATION")
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            getSystemService(WindowManager::class.java).defaultDisplay.getRealMetrics(metrics)
            metrics.widthPixels to metrics.heightPixels
        }
    }

    // Each entry has "urls" (text or list) and, for TURN, a username and credential.
    private fun parseIceServers(json: String): List<PeerConnection.IceServer> {
        val list = JSONArray(json)
        return (0 until list.length()).map { i ->
            val item = list.getJSONObject(i)
            val urls = item.optJSONArray("urls")
                ?.let { array -> (0 until array.length()).map { array.getString(it) } }
                ?: listOf(item.getString("urls"))
            PeerConnection.IceServer.builder(urls)
                .setUsername(item.optString("username"))
                .setPassword(item.optString("credential"))
                .createIceServer()
        }
    }

    /** Messages from the viewer: its answer and network candidates. */
    fun handleSignal(message: JSONObject) {
        val current = peer ?: return
        message.optJSONObject("description")?.let { description ->
            if (description.optString("type") != "answer") return
            val answer = SessionDescription(SessionDescription.Type.ANSWER, description.optString("sdp"))
            current.setRemoteDescription(object : SimpleSdpObserver() {
                override fun onSetSuccess() {
                    main.post {
                        if (peer !== current) return@post
                        remoteReady = true
                        waiting.forEach { current.addIceCandidate(it) }
                        waiting.clear()
                    }
                }
            }, answer)
        }
        message.optJSONObject("candidate")?.let {
            val candidate = IceCandidate(
                it.optString("sdpMid"), it.optInt("sdpMLineIndex"), it.optString("candidate")
            )
            if (remoteReady) current.addIceCandidate(candidate) else waiting.add(candidate)
        }
    }

    private val peerObserver = object : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) {
            val json = JSONObject()
                .put("candidate", candidate.sdp)
                .put("sdpMid", candidate.sdpMid)
                .put("sdpMLineIndex", candidate.sdpMLineIndex)
            main.post { listener?.onSignal(JSONObject().put("candidate", json)) }
        }

        override fun onSignalingChange(state: PeerConnection.SignalingState?) {}
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {}
        override fun onIceConnectionReceivingChange(receiving: Boolean) {}
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {}
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) {}
        override fun onAddStream(stream: MediaStream?) {}
        override fun onRemoveStream(stream: MediaStream?) {}
        override fun onDataChannel(channel: DataChannel?) {}
        override fun onRenegotiationNeeded() {}
    }

    private fun notification(): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        fun serviceIntent(code: Int, name: String) = PendingIntent.getService(
            this, code, Intent(this, ScreenShareService::class.java).setAction(name), flags
        )
        val open = PendingIntent.getActivity(
            this, 0, packageManager.getLaunchIntentForPackage(packageName), flags
        )
        val builder = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("Guide Me is sharing your screen")
            .setContentText("A paired viewer can see this phone.")
            .setOngoing(true)
            .setContentIntent(open)
            .setDeleteIntent(serviceIntent(2, ACTION_SHOW)) // bring it back if swiped away
            .addAction(Notification.Action.Builder(null, "Stop sharing", serviceIntent(1, ACTION_STOP)).build())
        if (Build.VERSION.SDK_INT >= 31) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        }
        return builder.build()
    }

    private fun stopSharing(reason: String) {
        release()
        listener?.onShareStopped(reason)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun release() {
        instance = null
        remoteReady = false
        waiting.clear()
        runCatching { displayManager?.unregisterDisplayListener(displayListener) }
        displayManager = null
        lastWidth = 0
        lastHeight = 0
        runCatching { capturer?.stopCapture() }
        peer?.dispose()
        peer = null
        track?.dispose()
        track = null
        source?.dispose()
        source = null
        capturer?.dispose()
        capturer = null
        helper?.dispose()
        helper = null
        factory?.dispose()
        factory = null
        egl?.release()
        egl = null
    }

    // Swiping the app away also ends sharing.
    override fun onTaskRemoved(rootIntent: Intent?) {
        stopSharing("The app was swiped away.")
    }

    override fun onDestroy() {
        release()
        super.onDestroy()
    }
}

open class SimpleSdpObserver : SdpObserver {
    override fun onCreateSuccess(description: SessionDescription) {}
    override fun onSetSuccess() {}
    override fun onCreateFailure(error: String?) {
        android.util.Log.e("JSWEB", "SDP create failed: $error")
    }
    override fun onSetFailure(error: String?) {
        android.util.Log.e("JSWEB", "SDP set failed: $error")
    }
}
