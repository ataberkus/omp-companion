import AVFAudio
import Foundation
import Observation
import UIKit

/// The `/live` call whose microphone and speaker are this iPhone's. The companion signals the voice service with the offer
/// of this phone's peer (LiveAudioPage) and keeps the conversation; the audio goes from the phone to the service directly.
@MainActor
@Observable
public final class LiveAudioCall {
    /// The session whose call this phone hosts, from the moment it starts connecting.
    public private(set) var sessionID: String?
    /// The call's `_live.id`, once this phone's audio is connected.
    public private(set) var callID: String?
    public private(set) var input: Double = 0
    public private(set) var output: Double = 0

    @ObservationIgnored private var page: LiveAudioPage?
    @ObservationIgnored private var client: CompanionClient?
    @ObservationIgnored private var beating = false
    @ObservationIgnored private var answeredAt = Date.distantPast
    @ObservationIgnored private var reportedAt = Date.distantPast
    /// The last playback report the companion received; it gets another one only after a change.
    @ObservationIgnored private var reported: String?
    /// Muted with this phone's button, before the host confirmed it.
    @ObservationIgnored private var mutedHere = false
    @ObservationIgnored private var mutedByHost = false

    /// As long as the companion waits for a silent phone (live-host.mjs PHONE_LEASE_MS): the call is over by then.
    private static let hostLease: TimeInterval = 20

    public init() {}

    /// Starts a call in the session on this phone's microphone and speaker. Ending it meanwhile is not an error.
    func start(sessionID: String, client: CompanionClient) async throws {
        guard self.sessionID == nil else { return }
        let page = LiveAudioPage()
        self.page = page
        self.sessionID = sessionID
        self.client = client
        page.onLevels = { [weak self] input, output, beat in self?.levels(input, output, beat: beat) }
        page.onFailure = { [weak self] message in self?.end(error: message) }
        UIApplication.shared.isIdleTimerDisabled = true
        var startedCall: String?
        do {
            guard await AVAudioApplication.requestRecordPermission() else {
                throw LiveAudioPage.Failure(message: String(localized: "Allow the microphone for OMP in iOS Settings to talk from this iPhone.", bundle: .main))
            }
            guard self.page === page else { return }
            let offer = try await page.open()
            guard self.page === page else { return }
            let reply = try await client.startLiveAudio(sessionId: sessionID, sdp: offer, label: UIDevice.current.name)
            startedCall = reply.call
            guard self.page === page else {
                if let startedCall { _ = try? await client.endLiveAudio(sessionId: sessionID, call: startedCall) }
                return
            }
            // No answer: the call ended while it connected, and the companion has said why.
            guard let sdp = reply.sdp, let call = reply.call else { close(); return }
            try await page.answer(sdp)
            guard self.page === page else { return }
            answeredAt = Date()
            callID = call
            mutedByHost = reply.muted ?? false
            applyMute()
        } catch {
            guard self.page === page else { return }
            close()
            if let startedCall { _ = try? await client.endLiveAudio(sessionId: sessionID, call: startedCall) }
            throw error
        }
    }

    /// Applies this phone's mute button at once; the companion's `/live mute` follows and `settleMute` settles it. Unmuting waits for the
    /// companion, so the call never hears what the bar shows as muted.
    func mute() {
        mutedHere = true
        applyMute()
    }

    /// The companion accepted (or refused) this phone's mute button: `muted` is the call's state now.
    func settleMute(_ muted: Bool) {
        mutedHere = false
        mutedByHost = muted
        applyMute()
    }

    /// Releases the microphone. The companion's side ends with `/live stop`, or on its own once this phone stays silent.
    func close() {
        guard let page else { return }
        self.page = nil
        page.close()
        sessionID = nil
        callID = nil
        client = nil
        input = 0
        output = 0
        mutedHere = false
        mutedByHost = false
        reportedAt = .distantPast
        reported = nil
        UIApplication.shared.isIdleTimerDisabled = false
    }

    private func end(error: String) {
        guard let sessionID, let client else { return }
        let hosted = callID
        close()
        // While connecting, the companion's lease ends the call.
        guard let call = hosted else { return }
        Task { _ = try? await client.endLiveAudio(sessionId: sessionID, call: call, error: error) }
    }

    private func levels(_ input: Double, _ output: Double, beat: Bool) {
        self.input = input
        self.output = output
        guard let call = callID, let sessionID, let client else { return }
        if Date().timeIntervalSince(answeredAt) > Self.hostLease { close(); return }
        guard beat, !beating else { return }
        beating = true
        let report = playbackReport()
        Task {
            defer { beating = false }
            guard let reply = try? await client.beatLiveAudio(sessionId: sessionID, call: call, input: input, output: output, playback: report),
                  callID == call else { return }
            // Ended, or moved to the computer's microphone.
            guard reply.active else { close(); return }
            answeredAt = Date()
            if let report { reported = report }
            mutedByHost = reply.muted ?? false
            applyMute()
        }
    }

    /// How this phone plays the voice and where to, when that changed; looked at every 2 s at most. WebKit plays in its own
    /// process, so the route and the volume are the system's as this app sees them.
    private func playbackReport() -> String? {
        guard let page, Date().timeIntervalSince(reportedAt) >= 2 else { return nil }
        reportedAt = Date()
        let audio = AVAudioSession.sharedInstance()
        let route = audio.currentRoute.outputs.map(\.portType.rawValue).joined(separator: "+")
        let report = "\(page.playback) route=\(route.isEmpty ? "none" : route) volume=\(Int((audio.outputVolume * 10).rounded()) * 10)%"
        return report == reported ? nil : report
    }

    private func applyMute() {
        page?.setMuted(mutedHere || mutedByHost)
    }
}
