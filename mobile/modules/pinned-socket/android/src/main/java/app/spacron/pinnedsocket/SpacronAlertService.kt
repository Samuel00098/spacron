package app.spacron.pinnedsocket

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Foreground service that maintains a lightweight certificate-pinned WebSocket
 * to the paired Spacron desktop so agent alerts still arrive even after the
 * mobile app is swiped away or closed.
 */
class SpacronAlertService : Service() {
  companion object {
    const val ACTION_START = "app.spacron.pinnedsocket.ACTION_START_ALERTS"
    const val ACTION_STOP = "app.spacron.pinnedsocket.ACTION_STOP_ALERTS"
    const val ACTION_RESTART = "app.spacron.pinnedsocket.ACTION_RESTART_ALERTS"

    private const val PROTOCOL = "spacron.v1"
    private const val CONNECTION_CHANNEL_ID = "spacron-connection"
    private const val ALERT_CHANNEL_ID = "agent-alerts"
    private const val FOREGROUND_NOTIFICATION_ID = 47821
    private const val MAX_SEEN_IDS = 64
    private const val MAX_RETRY_DELAY_MS = 15_000L

    private val runningFlag = AtomicBoolean(false)

    fun isRunning(): Boolean = runningFlag.get()

    fun start(context: Context): Boolean {
      return try {
        val intent = Intent(context.applicationContext, SpacronAlertService::class.java).apply {
          action = ACTION_START
        }
        ContextCompat.startForegroundService(context.applicationContext, intent)
        true
      } catch (_: Throwable) {
        false
      }
    }

    fun stop(context: Context) {
      try {
        val intent = Intent(context.applicationContext, SpacronAlertService::class.java).apply {
          action = ACTION_STOP
        }
        context.applicationContext.stopService(intent)
      } catch (_: Throwable) {
        // Ignore if not running.
      }
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private val seenAlertIds = LinkedHashSet<String>()
  private var config: BackgroundAlertConfig? = null
  private var client: OkHttpClient? = null
  private var socket: WebSocket? = null
  private var hostIndex = 0
  private var retryAttempt = 0
  private var destroyed = false
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  private val reconnectRunnable = Runnable {
    if (!destroyed) connectNext()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannels()
    registerNetworkWatcher()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopCleanly()
      return START_NOT_STICKY
    }

    val loaded = AlertServiceStore.load(this)
    if (loaded == null) {
      stopCleanly()
      return START_NOT_STICKY
    }

    runningFlag.set(true)
    startInForeground("Connecting to ${loaded.name} for alerts")

    val changed = config != loaded
    config = loaded
    if (changed || socket == null) {
      teardownSocket()
      client = PinnedHttpClient.create(loaded.fingerprint, connectTimeoutSec = 5)
      hostIndex = 0
      retryAttempt = 0
      handler.removeCallbacks(reconnectRunnable)
      connectNext()
    }
    return START_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    super.onTaskRemoved(rootIntent)
    // Extra resilience on OEMs that aggressively kill services when swiped from Recents.
    if (AlertServiceStore.load(this) != null) {
      try {
        val restart = Intent(applicationContext, SpacronBootReceiver::class.java).apply {
          action = ACTION_RESTART
        }
        val pi = PendingIntent.getBroadcast(
          applicationContext,
          47822,
          restart,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val alarm = getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        alarm?.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 1500L, pi)
      } catch (_: Throwable) {
        // Foreground service with stopWithTask=false remains alive anyway.
      }
    }
  }

  override fun onDestroy() {
    destroyed = true
    runningFlag.set(false)
    handler.removeCallbacks(reconnectRunnable)
    unregisterNetworkWatcher()
    teardownSocket()
    super.onDestroy()
  }

  private fun stopCleanly() {
    runningFlag.set(false)
    handler.removeCallbacks(reconnectRunnable)
    teardownSocket()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    stopSelf()
  }

  private fun teardownSocket() {
    val current = socket
    socket = null
    try {
      current?.close(1000, "reconnecting")
    } catch (_: Throwable) {
      // Ignore close failures.
    }
    try {
      client?.dispatcher?.cancelAll()
      client?.connectionPool?.evictAll()
    } catch (_: Throwable) {
      // Ignore cleanup failures.
    }
  }

  private fun connectNext() {
    if (destroyed) return
    val cfg = config ?: return
    val ordered = AlertServiceStore.orderHosts(cfg.hosts)
    if (ordered.isEmpty()) return

    val host = ordered[hostIndex % ordered.size]
    val url = "wss://$host:${cfg.port}"
    val req = Request.Builder()
      .url(url)
      .header("Sec-WebSocket-Protocol", "$PROTOCOL, token.${cfg.token}")
      .build()

    val okClient = client ?: PinnedHttpClient.create(cfg.fingerprint, connectTimeoutSec = 5).also {
      client = it
    }

    var opened = false
    val ws = okClient.newWebSocket(req, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (destroyed || socket !== webSocket) {
          webSocket.close(1000, null)
          return
        }
        opened = true
        retryAttempt = 0
        updateForegroundStatus("Listening for alerts from ${cfg.name}")
        val listenFrame = JSONObject().apply {
          put("id", 1)
          put("method", "alerts.listen")
          put("params", JSONObject().apply {
            put("background", true)
            put("enabled", true)
          })
        }
        webSocket.send(listenFrame.toString())
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (destroyed) return
        handleIncomingFrame(text)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        if (socket !== webSocket) return
        socket = null
        if (code == 4401) {
          // Device was revoked on desktop: clear credentials and stop service.
          AlertServiceStore.clear(applicationContext)
          handler.post { stopCleanly() }
          return
        }
        scheduleNext(opened, ordered.size)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (socket !== webSocket) return
        socket = null
        if (response?.code == 401) {
          AlertServiceStore.clear(applicationContext)
          handler.post { stopCleanly() }
          return
        }
        scheduleNext(opened, ordered.size)
      }
    })
    socket = ws
  }

  private fun scheduleNext(wasOpen: Boolean, hostCount: Int) {
    if (destroyed) return
    val cfg = config ?: return
    if (wasOpen) {
      updateForegroundStatus("Reconnecting to ${cfg.name}…")
    }
    hostIndex = (hostIndex + 1) % maxOf(1, hostCount)
    val delayMs = if (!wasOpen && hostIndex != 0) {
      // Immediately try the next candidate host before backing off.
      250L
    } else {
      val exp = 1000L shl minOf(retryAttempt, 4)
      retryAttempt = minOf(retryAttempt + 1, 6)
      minOf(MAX_RETRY_DELAY_MS, exp)
    }
    handler.removeCallbacks(reconnectRunnable)
    handler.postDelayed(reconnectRunnable, delayMs)
  }

  private fun handleIncomingFrame(text: String) {
    try {
      val frame = JSONObject(text)
      if (frame.optString("event") != "alert") return
      val data = frame.optJSONObject("data") ?: return
      val title = data.optString("title", "").trim()
      if (title.isEmpty()) return
      val body = data.optString("body", "").trim()
      val alertId = data.optString("id", "").ifBlank { "$title|$body|${System.currentTimeMillis() / 2000L}" }
      synchronized(seenAlertIds) {
        if (!seenAlertIds.add(alertId)) return
        if (seenAlertIds.size > MAX_SEEN_IDS) {
          val first = seenAlertIds.iterator().next()
          seenAlertIds.remove(first)
        }
      }
      postAgentAlert(alertId, title, body)
    } catch (_: Throwable) {
      // Ignore malformed frames.
    }
  }

  private fun ensureChannels() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

    val connChannel = NotificationChannel(
      CONNECTION_CHANNEL_ID,
      "Background connection",
      NotificationManager.IMPORTANCE_MIN,
    ).apply {
      description = "Keeps Spacron ready to receive agent alerts while closed."
      setShowBadge(false)
      setSound(null, null)
      enableVibration(false)
    }
    nm.createNotificationChannel(connChannel)

    val alertChannel = NotificationChannel(
      ALERT_CHANNEL_ID,
      "Agent activity",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "Alerts when an agent finishes, needs input, or fails."
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 200, 120, 200)
    }
    nm.createNotificationChannel(alertChannel)
  }

  private fun smallIconRes(): Int {
    val custom = resources.getIdentifier("notification_icon", "drawable", packageName)
    return if (custom != 0) custom else applicationInfo.icon
  }

  private fun launchPendingIntent(): PendingIntent? {
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    } ?: return null
    return PendingIntent.getActivity(
      this,
      0,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun buildForegroundNotification(statusText: String): Notification {
    val builder = NotificationCompat.Builder(this, CONNECTION_CHANNEL_ID)
      .setSmallIcon(smallIconRes())
      .setContentTitle("Spacron")
      .setContentText(statusText)
      .setOngoing(true)
      .setSilent(true)
      .setOnlyAlertOnce(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
    launchPendingIntent()?.let { builder.setContentIntent(it) }
    return builder.build()
  }

  private fun startInForeground(statusText: String) {
    val notification = buildForegroundNotification(statusText)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startForeground(
        FOREGROUND_NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING,
      )
    } else {
      startForeground(FOREGROUND_NOTIFICATION_ID, notification)
    }
  }

  private fun updateForegroundStatus(statusText: String) {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    nm.notify(FOREGROUND_NOTIFICATION_ID, buildForegroundNotification(statusText))
  }

  private fun postAgentAlert(alertId: String, title: String, body: String) {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    val builder = NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
      .setSmallIcon(smallIconRes())
      .setContentTitle(title)
      .setContentText(body.ifEmpty { "Open Spacron to take a look." })
      .setStyle(NotificationCompat.BigTextStyle().bigText(body.ifEmpty { "Open Spacron to take a look." }))
      .setAutoCancel(true)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
    launchPendingIntent()?.let { builder.setContentIntent(it) }
    var notifId = alertId.hashCode()
    if (notifId == FOREGROUND_NOTIFICATION_ID || notifId == 0) notifId += 1
    nm.notify(notifId, builder.build())
  }

  private fun registerNetworkWatcher() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        if (destroyed) return
        handler.post {
          if (!destroyed && socket == null && config != null) {
            retryAttempt = 0
            hostIndex = 0
            handler.removeCallbacks(reconnectRunnable)
            connectNext()
          }
        }
      }
    }
    try {
      cm.registerDefaultNetworkCallback(callback)
      networkCallback = callback
    } catch (_: Throwable) {
      networkCallback = null
    }
  }

  private fun unregisterNetworkWatcher() {
    val callback = networkCallback ?: return
    networkCallback = null
    try {
      val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      cm?.unregisterNetworkCallback(callback)
    } catch (_: Throwable) {
      // Ignore if already unregistered.
    }
  }
}
