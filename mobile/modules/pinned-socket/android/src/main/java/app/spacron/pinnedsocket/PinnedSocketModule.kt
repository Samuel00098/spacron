package app.spacron.pinnedsocket

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.ConcurrentHashMap

/** WebSocket client that trusts exactly one certificate: the one whose SHA-256 matches the pairing QR. */
class PinnedSocketModule : Module() {
  private val sockets = ConcurrentHashMap<Int, WebSocket>()

  override fun definition() = ModuleDefinition {
    Name("PinnedSocket")
    Events("open", "message", "close", "error")

    Function("connect") { id: Int, url: String, protocols: List<String>, fingerprint: String ->
      val req = Request.Builder().url(url)
        .header("Sec-WebSocket-Protocol", protocols.joinToString(", ")).build()
      val ws = PinnedHttpClient.create(fingerprint).newWebSocket(req, object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          sendEvent("open", mapOf("id" to id))
        }
        override fun onMessage(webSocket: WebSocket, text: String) {
          sendEvent("message", mapOf("id" to id, "data" to text))
        }
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
          sockets.remove(id)
          sendEvent("close", mapOf("id" to id, "code" to code))
        }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
          sockets.remove(id)
          sendEvent("error", mapOf("id" to id, "message" to (t.message ?: "connection failed")))
          sendEvent("close", mapOf("id" to id, "code" to 1006))
        }
      })
      sockets[id] = ws
    }

    Function("send") { id: Int, text: String -> sockets[id]?.send(text) }
    Function("close") { id: Int -> sockets.remove(id)?.close(1000, null) }

    Function("isBackgroundAlertsSupported") { true }
    Function("isBackgroundAlertsRunning") { SpacronAlertService.isRunning() }

    Function("configureBackgroundAlerts") { raw: Map<String, Any?>? ->
      val ctx = appContext.reactContext ?: return@Function false
      if (raw == null || raw["enabled"] != true) {
        AlertServiceStore.clear(ctx)
        SpacronAlertService.stop(ctx)
        return@Function false
      }
      val hosts = (raw["hosts"] as? List<*>)?.mapNotNull { it as? String }?.filter { it.isNotBlank() } ?: emptyList()
      val port = (raw["port"] as? Number)?.toInt() ?: 0
      val fingerprint = (raw["fingerprint"] as? String).orEmpty()
      val token = (raw["token"] as? String).orEmpty()
      val name = (raw["name"] as? String).orEmpty().ifBlank { "Spacron" }
      if (hosts.isEmpty() || port !in 1..65535 || fingerprint.isBlank() || token.isBlank()) {
        AlertServiceStore.clear(ctx)
        SpacronAlertService.stop(ctx)
        return@Function false
      }
      AlertServiceStore.save(ctx, BackgroundAlertConfig(hosts, port, fingerprint, token, name, true))
      SpacronAlertService.start(ctx)
    }
  }
}
