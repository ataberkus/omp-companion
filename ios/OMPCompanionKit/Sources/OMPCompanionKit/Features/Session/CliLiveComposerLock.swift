import SwiftUI

/// What Take over offers for a session a terminal has open (Claude Code, Antigravity CLI, Codex CLI or OMP), shared by the history preview and the
/// session screen: one choice while the terminal is idle, two while it works; an uncertain OMP match closes only the PID
/// it names, and one with no process found only opens the session here.
enum CliTakeover {
    @ViewBuilder
    static func buttons(for live: ClaudeLive, act: @escaping (String) -> Void) -> some View {
        if live.hasNoProcess {
            Button("Open Here") { act("now") }
        } else if live.isUncertain {
            Button(String(localized: "Close PID \(live.pid ?? 0) and Take Over", bundle: .main), role: .destructive) { act("now") }
        } else if live.isBusy && !live.takeoverQueued {
            Button("Take Over When Done") { act("idle") }
            Button("Take Over Now", role: .destructive) { act("now") }
        } else {
            Button("Take Over") { act("now") }
        }
    }

    /// The dialog's message: what taking over does, with the process to check when the match is uncertain.
    static func message(for live: ClaudeLive) -> String {
        guard live.isOmp else {
            let name = live.engineName
            return live.isBusy
                ? String(localized: "\(name) is working on this session in a terminal. Taking over now closes it there at once and cuts off the step it is on.", bundle: .main)
                : String(localized: "\(name) closes in the terminal and the session continues here.", bundle: .main)
        }
        if live.hasNoProcess {
            return String(localized: "The OMP process that wrote this session could not be found. The session opens here; nothing is closed, so quit omp in the terminal yourself if it still runs.", bundle: .main)
        }
        var parts = [live.isBusy
            ? String(localized: "OMP is working on this session in a terminal. Taking over now closes it there at once and cuts off the step it is on.", bundle: .main)
            : String(localized: "OMP closes in the terminal and the session continues here.", bundle: .main)]
        if live.isUncertain {
            parts.append(String(localized: "Which terminal process has this session is matched by start time, not certain: check PID \(live.pid ?? 0) before closing it.", bundle: .main))
            if let cwd = live.cwd { parts.append(cwd) }
        }
        parts.append(String(localized: "On Windows the terminal process is closed outright.", bundle: .main))
        return parts.joined(separator: "\n\n")
    }

    /// The line that stands in for the composer while a terminal has the session.
    static func lockText(for live: ClaudeLive) -> String {
        if live.isOmp {
            if live.hasNoProcess { return String(localized: "OMP wrote this session in a terminal just now. Take it over to write here.", bundle: .main) }
            return live.isBusy
                ? String(localized: "OMP is working on this session in a terminal. Take it over to write here.", bundle: .main)
                : String(localized: "This session is open in OMP in a terminal. Take it over to write here.", bundle: .main)
        }
        let name = live.engineName
        return live.isBusy
            ? String(localized: "\(name) is working on this session in a terminal. Take it over to write here.", bundle: .main)
            : String(localized: "This session is open in \(name) in a terminal. Take it over to write here.", bundle: .main)
    }
}

/// The session screen's composer while a terminal has the session (`_cliLive`, any engine): read-only, with
/// Take over (and Cancel takeover while one waits). The host refuses prompts meanwhile (409) as well.
struct CliLiveComposerLock: View {
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    let session: SessionSummary
    let live: ClaudeLive

    @State private var showTakeover = false
    @State private var isTakingOver = false
    @State private var note: String?
    @State private var errorMessage: String?

    var body: some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            ClaudeLiveBadge(live: live)
            Text(CliTakeover.lockText(for: live))
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            if live.conflict == true {
                Text("Open here and in a terminal: the transcript may fork.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.red)
            }
            if live.isUncertain, let pid = live.pid {
                Text("Terminal process matched by start time: PID \(pid)")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.amber)
            }
            if live.takeoverQueued {
                Text("Takes over here once its turn ends.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.accent)
            }
            if let err = live.takeoverError {
                Text("Takeover failed: \(err)")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.red)
            }
            if let note {
                Text(note)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            }
            if let errorMessage {
                Text(errorMessage)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.red)
            }
            // Side by side where they fit; stacked full width on a narrow screen or a large text size.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) {
                    cancelButton
                    Spacer(minLength: 0)
                    takeButton
                }
                VStack(spacing: OMPSpace.sm) {
                    takeButton.frame(maxWidth: .infinity)
                    cancelButton.frame(maxWidth: .infinity)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(OMPSpace.md)
        .background(palette.surface)
        .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
        .confirmationDialog("Take Over from the Terminal", isPresented: $showTakeover, titleVisibility: .visible) {
            CliTakeover.buttons(for: live) { when in Task { await takeover(when: when) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(CliTakeover.message(for: live))
        }
    }

    @ViewBuilder
    private var cancelButton: some View {
        if live.takeoverQueued || live.takeoverError != nil {
            Button("Cancel Takeover") { Task { await cancelTakeover() } }
                .buttonStyle(.bordered)
                .frame(minHeight: 44)
        }
    }

    private var takeButton: some View {
        Button {
            showTakeover = true
        } label: {
            if isTakingOver {
                ProgressView().controlSize(.small)
            } else {
                Label("Take Over", systemImage: "arrow.left.arrow.right")
            }
        }
        .buttonStyle(.borderedProminent)
        .tint(palette.accent)
        .frame(minHeight: 44)
        .disabled(isTakingOver || live.takeover == "running" || !store.canPerformMutatingActions)
        .accessibilityHint(live.hasNoProcess
            ? String(localized: "Opens the session here", bundle: .main)
            : live.isOmp
                ? String(localized: "Closes OMP in the terminal and continues the session here", bundle: .main)
                : String(localized: "Closes \(live.engineName) in the terminal and continues the session here", bundle: .main))
    }

    private var claudeId: String? { session.isClaude ? session.claudeSessionId : nil }
    private var agyId: String? { session.isAgy ? session.agySessionId : nil }
    private var codexId: String? { session.isCodex ? session.codexThreadId : nil }

    private func takeover(when: String) async {
        guard let client = store.activeClient else { return }
        isTakingOver = true
        errorMessage = nil
        defer { isTakingOver = false }
        do {
            let r: ClaudeTakeoverResult
            if let id = claudeId {
                r = try await client.takeover(claudeSessionId: id, when: when)
            } else if let id = agyId {
                r = try await client.agyTakeover(agySessionId: id, when: when)
            } else if let id = codexId {
                r = try await client.codexTakeover(codexThreadId: id, when: when)
            } else {
                r = try await client.ompTakeover(sessionId: session.id, when: when, pid: live.isUncertain ? live.pid : nil)
            }
            if r.pending {
                note = live.isOmp
                    ? String(localized: "Takes over when OMP finishes its turn in the terminal.", bundle: .main)
                    : agyId != nil
                    ? String(localized: "Takes over when Antigravity CLI finishes its turn in the terminal.", bundle: .main)
                    : codexId != nil
                    ? String(localized: "Takes over when Codex CLI finishes its turn in the terminal.", bundle: .main)
                    : String(localized: "Takes over when Claude Code finishes its turn in the terminal.", bundle: .main)
            } else if let taken = r.session {
                note = nil
                store.integrateSession(taken, from: client)
                store.notificationManager.triggerHaptic(.success)
            }
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }

    private func cancelTakeover() async {
        guard let client = store.activeClient else { return }
        do {
            if let id = claudeId {
                try await client.cancelTakeover(claudeSessionId: id)
            } else if let id = agyId {
                try await client.cancelAgyTakeover(agySessionId: id)
            } else if let id = codexId {
                try await client.cancelCodexTakeover(codexThreadId: id)
            } else {
                try await client.cancelOmpTakeover(sessionId: session.id)
            }
            note = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
