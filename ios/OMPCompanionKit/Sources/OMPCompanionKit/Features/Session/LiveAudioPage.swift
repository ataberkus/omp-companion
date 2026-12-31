import UIKit
import WebKit

/// The WebRTC peer of a `/live` call hosted by this iPhone: WebKit's, in a one-point web view, so the app needs no WebRTC
/// library. WebKit captures the microphone, cancels the speaker's echo and plays the voice.
@MainActor
final class LiveAudioPage: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// Microphone and speaker levels in 0...1; `beat` marks the samples the companion should hear about.
    var onLevels: ((_ input: Double, _ output: Double, _ beat: Bool) -> Void)?
    /// How the page plays the voice (`playback` in `html`), as of the last levels: tells why a call is silent.
    private(set) var playback = ""
    /// The peer or the microphone stopped working; the page has already released both.
    var onFailure: ((String) -> Void)?

    private var webView: WKWebView?
    private var loading: CheckedContinuation<Void, Error>?

    /// Opens the microphone and returns the peer's SDP offer.
    func open() async throws -> String {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.add(self, name: "live")
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.alpha = 0.01
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        webView = view
        // WebKit gives the microphone only to a page on screen.
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        (windows.first(where: \.isKeyWindow) ?? windows.first)?.addSubview(view)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            loading = continuation
            // Any https origin will do: getUserMedia exists only on secure ones. Nothing is requested from it.
            view.loadHTMLString(Self.html, baseURL: URL(string: "https://live.omp.invalid/"))
        }
        let reply = try await call("return await live.open()")
        guard let sdp = reply["sdp"] as? String else {
            throw Failure(message: reply["error"] as? String ?? String(localized: "The microphone could not be opened.", bundle: .main))
        }
        return sdp
    }

    /// Connects the peer with the voice service's SDP answer.
    func answer(_ sdp: String) async throws {
        let reply = try await call("return await live.answer(sdp)", arguments: ["sdp": sdp])
        if let message = reply["error"] as? String { throw Failure(message: message) }
    }

    func setMuted(_ muted: Bool) {
        webView?.evaluateJavaScript("live.mute(\(muted))", completionHandler: nil)
    }

    /// Releases the microphone and the peer.
    func close() {
        finishLoading(CancellationError())
        guard let view = webView else { return }
        webView = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: "live")
        // The completion keeps the view alive until the page has let the microphone go.
        view.evaluateJavaScript("live.close()") { _, _ in view.removeFromSuperview() }
    }

    private func call(_ body: String, arguments: [String: Any] = [:]) async throws -> [String: Any] {
        guard let webView else { throw CancellationError() }
        return try await webView.callAsyncJavaScript(body, arguments: arguments, in: nil, contentWorld: .page) as? [String: Any] ?? [:]
    }

    private func finishLoading(_ error: Error? = nil) {
        guard let continuation = loading else { return }
        loading = nil
        if let error { continuation.resume(throwing: error) } else { continuation.resume() }
    }

    // MARK: WebKit

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finishLoading() }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finishLoading(error) }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finishLoading(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let message = String(localized: "The call's audio stopped unexpectedly.", bundle: .main)
        finishLoading(Failure(message: message))
        onFailure?(message)
    }

    /// The app has asked for the microphone already (LiveAudioCall.start); the page itself needs no second prompt.
    @objc(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void
    ) {
        decisionHandler(type == .microphone ? .grant : .deny)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard webView != nil, let body = message.body as? [String: Any] else { return }
        if let failed = body["failed"] as? String { onFailure?(failed); return }
        playback = body["playback"] as? String ?? ""
        onLevels?(body["input"] as? Double ?? 0, body["output"] as? Double ?? 0, body["beat"] as? Bool ?? false)
    }

    /// Beats every 2 s, and every 300 ms while the voice speaks, so OMP's call phase follows it (its detector lets go of
    /// "speaking" after 400 ms without a loud sample).
    static let html = #"""
    <!doctype html><meta charset="utf-8"><audio id="speaker" autoplay playsinline></audio>
    <script>
    const live = (() => {
      const LOUD = 0.015;
      const post = message => webkit.messageHandlers.live.postMessage(message);
      let mic, peer, timer, muted = false, loudAt = 0, beatAt = 0;
      let play = 'none', pauses = 0, packets = false, loud = false, clock = { at: 0, time: 0, runs: false };
      const speaker = document.getElementById('speaker');
      speaker.onpause = () => { pauses++; };
      // `packets` and `loud` stay true once the voice arrived; the rest is the player's state now. `clock` tells whether
      // its time moved during the last second.
      const playback = now => {
        if (now - clock.at >= 1000) clock = { at: now, time: speaker.currentTime, runs: speaker.currentTime > clock.time };
        const voice = speaker.srcObject?.getAudioTracks()[0];
        return Object.entries({
          packets, loud, play, paused: speaker.paused, pauses, clock: clock.runs, ready: speaker.readyState,
          silenced: speaker.muted || speaker.volume === 0, voice: voice ? voice.readyState + (voice.muted ? '/muted' : '') : 'none',
          mic: mic?.getAudioTracks()[0]?.muted ? 'interrupted' : 'ok',
        }).map(([key, value]) => key + '=' + value).join(' ');
      };
      const close = () => {
        clearInterval(timer);
        for (const track of mic?.getTracks() ?? []) { track.onended = null; track.stop(); }
        if (peer) { peer.onconnectionstatechange = null; peer.close(); }
        mic = peer = undefined;
      };
      const fail = failed => { close(); post({ failed }); };
      const attempt = async work => { try { return await work(); } catch (e) { close(); return { error: e.message || e.name || String(e) }; } };
      const sample = async () => {
        const from = peer;
        let input = 0, output = 0;
        for (const s of (await from.getStats()).values()) {
          if (s.kind !== 'audio') continue;
          if (s.type === 'media-source') input = muted ? 0 : s.audioLevel ?? 0;
          else if (s.type === 'inbound-rtp') {
            output = Math.max(output, s.audioLevel ?? 0);
            packets ||= s.packetsReceived > 0;
          }
        }
        if (from !== peer) return;
        const now = Date.now();
        if (output >= LOUD) { loudAt = now; loud = true; }
        const beat = now - beatAt >= (now - loudAt < 400 ? 300 : 2000);
        if (beat) beatAt = now;
        post({ input, output, beat, playback: playback(now) });
      };
      return {
        close,
        open: () => attempt(async () => {
          mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
          const [track] = mic.getAudioTracks();
          track.enabled = !muted;
          track.onended = () => fail('The microphone was taken away.');
          peer = new RTCPeerConnection();
          peer.addTrack(track, mic);
          // The voice service expects this channel in the offer; OMP reads the events from its own socket.
          peer.createDataChannel('oai-events');
          peer.ontrack = e => {
            speaker.srcObject = new MediaStream([e.track]);
            play = 'pending';
            speaker.play().then(() => { play = 'ok'; }, e => { play = e.name; });
          };
          peer.onconnectionstatechange = () => { if (peer?.connectionState === 'failed') fail('The connection to the voice service was lost.'); };
          await peer.setLocalDescription(await peer.createOffer());
          const own = peer;
          if (own.iceGatheringState !== 'complete') await new Promise(done => {
            setTimeout(done, 2000);
            own.onicegatheringstatechange = () => { if (own.iceGatheringState === 'complete') done(); };
          });
          return { sdp: own.localDescription.sdp };
        }),
        answer: sdp => attempt(async () => {
          await peer.setRemoteDescription({ type: 'answer', sdp });
          timer = setInterval(() => sample().catch(() => {}), 150);
          return {};
        }),
        mute(on) { muted = on; for (const track of mic?.getAudioTracks() ?? []) track.enabled = !on; },
      };
    })();
    </script>
    """#
}
