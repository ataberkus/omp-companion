import Foundation

/// Where a session opened from an inbox row should land.
struct SessionLanding: Equatable {
    enum Place {
        /// The composer, focused to type an answer.
        case answer
        /// The waiting plan.
        case plan
    }

    /// The push onto the session's screen must finish before it can take focus or present a sheet.
    static let settleNanoseconds: UInt64 = 350_000_000

    let sessionID: String
    let place: Place
}

extension AppStore {
    /// Answers a session's pending question. False when no PC is connected, so nothing was sent.
    func answerRequest(_ requestID: String, in sessionID: String, with fields: [String: Any]) async throws -> Bool {
        guard let client = activeClient else { return false }
        let updated = try await client.answerUIRequest(sessionId: sessionID, requestId: requestID, payloadFields: fields)
        integrateSession(updated, from: client)
        return true
    }

    /// Try again after an error: sends the session's last prompt once more. The phone does not hold the picture a prompt
    /// came with, so such a prompt opens the session to attach it again.
    func retryLastPrompt(in session: SessionSummary) async {
        guard let client = activeClient else { return }
        do {
            guard let prompt = try await lastPrompt(in: session.id, client: client) else {
                showToast(String(localized: "There is no message to send again.", bundle: .main), isError: true)
                return
            }
            guard prompt.hasImage != true, let text = prompt.resendText else {
                showToast(
                    prompt.hasImage == true
                        ? String(localized: "Reattach the image before retrying.", bundle: .main)
                        : String(localized: "Reattach the PDF before resending.", bundle: .main),
                    isError: true
                )
                // Not awaited: the retry is over, so its row must not stay busy while the session loads.
                Task { await selectSession(session.id, tab: .chat, openDetail: true) }
                return
            }
            let updated = try await client.sendSessionPrompt(sessionId: session.id, type: "prompt", message: text)
            integrateSession(updated, from: client)
            notificationManager.triggerHaptic(.success)
        } catch {
            showToast(error.localizedDescription, isError: true)
            notificationManager.triggerHaptic(.error)
        }
    }

    /// Pages back until a prompt shows up: one long turn can fill the newest page on its own.
    private func lastPrompt(in sessionID: String, client: CompanionClient) async throws -> TranscriptMessage? {
        guard case .updated(let state, _) = try await client.fetchState(sessionId: sessionID, since: nil, storeToken: nil),
              let newest = state.tx, newest.session == sessionID else { return nil }
        var messages = newest.messages ?? []
        var hasMore = newest.hasMore == true
        while true {
            if let prompt = messages.last(where: { $0.role == .user }) { return prompt }
            guard hasMore, let oldest = messages.first else { return nil }
            let page = try await client.earlierMessages(sessionID: sessionID, before: oldest.id, limit: 80)
            messages = page.messages
            hasMore = page.hasMore
        }
    }
}

extension TranscriptMessage {
    /// The text that sends this message again. Its PDFs go as their reference lines, so the agent reads the stored files;
    /// nil when one has no stored path and must be attached again.
    var resendText: String? {
        let own = textAndPdfs
        guard !own.pdfs.isEmpty else { return own.text }
        guard own.pdfs.allSatisfy({ $0.path?.isEmpty == false }) else { return nil }
        return PdfAttachmentProcessor.withPdfRefs(own.text == "PDF attached" ? "" : own.text, pdfs: own.pdfs)
    }
}
