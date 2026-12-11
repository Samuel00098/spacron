package app.spacron.pinnedsocket

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/** WebSocket client that trusts exactly one certificate: the one whose SHA-256 matches the pairing QR. */
class PinnedSocketModule : Module() {
  private val sockets = ConcurrentHashMap<Int, WebSocket>()

  private fun pinnedClient(fingerprint: String): OkHttpClient {
    val want = fingerprint.replace(":", "").lowercase()
    val trust = object : X509TrustManager {
      override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
        throw CertificateException("client certificates are not used")
      }
      override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val got = MessageDigest.getInstance("SHA-256").digest(chain[0].encoded)
          .joinToString("") { "%02x".format(it) }
        if (got != want) throw CertificateException("certificate does not match the paired computer")
      }
      override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    val ctx = SSLContext.getInstance("TLS")
    ctx.init(null, arrayOf(trust), SecureRandom())
    return OkHttpClient.Builder()
      .sslSocketFactory(ctx.socketFactory, trust)
      .hostnameVerifier { _, _ -> true } // the pinned certificate is the identity; hosts are bare IPs
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .pingInterval(20, TimeUnit.SECONDS)
      .build()
  }

  override fun definition() = ModuleDefinition {
    Name("PinnedSocket")
    Events("open", "message", "close", "error")

    Function("connect") { id: Int, url: String, protocols: List<String>, fingerprint: String ->
      val req = Request.Builder().url(url)
        .header("Sec-WebSocket-Protocol", protocols.joinToString(", ")).build()
      val ws = pinnedClient(fingerprint).newWebSocket(req, object : WebSocketListener() {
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
  }
}
