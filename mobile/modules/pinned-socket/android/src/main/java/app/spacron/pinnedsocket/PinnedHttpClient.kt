package app.spacron.pinnedsocket

import okhttp3.OkHttpClient
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/** Builds an OkHttpClient that pins exactly the paired desktop's SHA-256 leaf certificate. */
internal object PinnedHttpClient {
  fun create(fingerprint: String, connectTimeoutSec: Long = 10): OkHttpClient {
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
      .connectTimeout(connectTimeoutSec, TimeUnit.SECONDS)
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .pingInterval(20, TimeUnit.SECONDS)
      .build()
  }
}
