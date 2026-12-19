package com.xiaofei.liveagent.mobile

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import java.io.File
import java.util.TimeZone
import kotlin.concurrent.thread

/**
 * Keeps the app's process, and with it K-brain and the Gateway, running while a
 * task works in the background. The notification is the way to stop it.
 */
class BackendService : Service() {
    private var backend: LocalBackend? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Every startForegroundService() call has to be answered, also a repeated one.
        showNotification()
        if (intent?.action == ACTION_STOP) {
            stopSelf()
        } else if (backend == null || state is BackendState.Failed) {
            stopBackend()
            update(BackendState.Starting)
            backend = newBackend().also { it.start(previous = stopping) }
        }
        // After Android kills the process, the next launch of the app starts it again.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopBackend()
        update(BackendState.Stopped)
        super.onDestroy()
    }

    /** Stopping waits for the programs to save and exit; do not block the UI on that. */
    private fun stopBackend() {
        val old = backend ?: return
        backend = null
        stopping = thread(name = "stop-backend") { old.stop() }
    }

    private fun newBackend(): LocalBackend {
        // Android only executes files from the directory the installer unpacked.
        val programs = File(applicationInfo.nativeLibraryDir)
        val config = LocalBackend.Config(
            kbrainCommand = listOf(File(programs, "libkbrain.so").path, "backend"),
            gatewayCommand = listOf(File(programs, "libgateway.so").path),
            dataDir = File(filesDir, "liveagent"),
            workspaceDir = File(filesDir, "workspace"),
            cacheDir = cacheDir,
            timeZone = TimeZone.getDefault().id,
        )
        val preferences = getSharedPreferences("backend", MODE_PRIVATE)
        val ports = object : LocalBackend.PortStore {
            override var port: Int
                get() = preferences.getInt("port", 0)
                set(value) = preferences.edit { putInt("port", value) }
        }
        lateinit var created: LocalBackend
        created = LocalBackend(config, ports) { state ->
            // A replaced backend may still report while it shuts down.
            mainThread.post { if (backend === created) update(state) }
        }
        return created
    }

    private fun showNotification() {
        val channel = NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
            .setName(getString(R.string.notification_channel))
            .build()
        NotificationManagerCompat.from(this).createNotificationChannel(channel)
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this,
            0,
            Intent(this, BackendService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.notification_title))
            .setContentIntent(open)
            .setOngoing(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(R.string.notification_stop), stop)
            .build()
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
    }

    companion object {
        private const val ACTION_STOP = "com.xiaofei.liveagent.mobile.STOP"
        private const val CHANNEL = "backend"
        private const val NOTIFICATION_ID = 1

        /** Outlives the service: the next one has to wait for it. */
        private var stopping: Thread? = null

        private val mainThread = Handler(Looper.getMainLooper())

        /** Main thread only, like [observer]. */
        var state: BackendState = BackendState.Stopped
            private set

        /** The visible activity, if any. */
        var observer: ((BackendState) -> Unit)? = null

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, BackendService::class.java))
        }

        internal fun update(next: BackendState) {
            state = next
            observer?.invoke(next)
        }
    }
}
