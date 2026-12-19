import ExpoModulesCore
import CryptoKit

/// WebSocket client that trusts exactly one certificate: the one whose SHA-256 matches the pairing QR.
public class PinnedSocketModule: Module {
  private var tasks: [Int: URLSessionWebSocketTask] = [:]
  private var sessions: [Int: URLSession] = [:]

  private final class Pin: NSObject, URLSessionDelegate, URLSessionWebSocketDelegate {
    let want: String
    var onOpen: (() -> Void)?
    init(_ fingerprint: String) { want = fingerprint.replacingOccurrences(of: ":", with: "").lowercased() }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) { onOpen?() }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
      guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
            let trust = challenge.protectionSpace.serverTrust,
            let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
            let leaf = chain.first else {
        completionHandler(.cancelAuthenticationChallenge, nil); return
      }
      let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
      let got = digest.map { String(format: "%02x", $0) }.joined()
      if got == want { completionHandler(.useCredential, URLCredential(trust: trust)) }
      else { completionHandler(.cancelAuthenticationChallenge, nil) }
    }
  }

  public func definition() -> ModuleDefinition {
    Name("PinnedSocket")
    Events("open", "message", "close", "error")

    Function("connect") { (id: Int, url: String, protocols: [String], fingerprint: String) in
      guard let u = URL(string: url) else { return }
      var req = URLRequest(url: u)
      req.setValue(protocols.joined(separator: ", "), forHTTPHeaderField: "Sec-WebSocket-Protocol")
      let pin = Pin(fingerprint)
      pin.onOpen = { [weak self] in self?.sendEvent("open", ["id": id]) }
      let session = URLSession(configuration: .default, delegate: pin, delegateQueue: nil)
      let task = session.webSocketTask(with: req)
      self.sessions[id] = session
      self.tasks[id] = task
      task.resume()
      self.receive(id, task)
    }
    Function("send") { (id: Int, text: String) in
      self.tasks[id]?.send(.string(text)) { _ in }
    }
    Function("close") { (id: Int) in
      self.tasks[id]?.cancel(with: .normalClosure, reason: nil)
      self.tasks[id] = nil; self.sessions[id]?.invalidateAndCancel(); self.sessions[id] = nil
    }
    Function("isBackgroundAlertsSupported") { false }
    Function("isBackgroundAlertsRunning") { false }
    Function("configureBackgroundAlerts") { (_: [String: Any]?) in false }
  }

  private func receive(_ id: Int, _ task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self = self else { return }
      switch result {
      case .success(let msg):
        if case .string(let s) = msg { self.sendEvent("message", ["id": id, "data": s]) }
        self.receive(id, task)
      case .failure(let err):
        self.tasks[id] = nil
        self.sendEvent("error", ["id": id, "message": err.localizedDescription])
        self.sendEvent("close", ["id": id, "code": 1006])
      }
    }
  }
}
