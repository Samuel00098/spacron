package app.spacron.pinnedsocket

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

internal data class BackgroundAlertConfig(
  val hosts: List<String>,
  val port: Int,
  val fingerprint: String,
  val token: String,
  val name: String,
  val enabled: Boolean,
)

/** Private on-device store for the background alert listener's pairing details. */
internal object AlertServiceStore {
  private const val PREFS_NAME = "spacron_background_alerts"
  private const val KEY_CONFIG = "config"

  private val TAILSCALE_IPV4 = Regex("^100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.")

  fun orderHosts(hosts: List<String>): List<String> {
    val tailscale = mutableListOf<String>()
    val other = mutableListOf<String>()
    for (host in hosts) {
      val trimmed = host.trim()
      if (trimmed.isEmpty()) continue
      if (TAILSCALE_IPV4.containsMatchIn(trimmed) || trimmed.endsWith(".ts.net", ignoreCase = true)) {
        tailscale.add(trimmed)
      } else {
        other.add(trimmed)
      }
    }
    return tailscale + other
  }

  fun save(context: Context, config: BackgroundAlertConfig) {
    val arr = JSONArray()
    config.hosts.forEach { arr.put(it) }
    val json = JSONObject().apply {
      put("hosts", arr)
      put("port", config.port)
      put("fingerprint", config.fingerprint)
      put("token", config.token)
      put("name", config.name)
      put("enabled", config.enabled)
    }
    context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_CONFIG, json.toString())
      .apply()
  }

  fun clear(context: Context) {
    context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .remove(KEY_CONFIG)
      .apply()
  }

  fun load(context: Context): BackgroundAlertConfig? {
    val raw = context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(KEY_CONFIG, null) ?: return null
    return try {
      val json = JSONObject(raw)
      val arr = json.optJSONArray("hosts") ?: return null
      val hosts = mutableListOf<String>()
      for (i in 0 until arr.length()) {
        val h = arr.optString(i, "").trim()
        if (h.isNotEmpty()) hosts.add(h)
      }
      val port = json.optInt("port", 0)
      val fingerprint = json.optString("fingerprint", "")
      val token = json.optString("token", "")
      val name = json.optString("name", "Spacron").ifBlank { "Spacron" }
      val enabled = json.optBoolean("enabled", false)
      if (!enabled || hosts.isEmpty() || port !in 1..65535 || fingerprint.isBlank() || token.isBlank()) {
        return null
      }
      BackgroundAlertConfig(hosts, port, fingerprint, token, name, enabled)
    } catch (_: Throwable) {
      null
    }
  }
}
