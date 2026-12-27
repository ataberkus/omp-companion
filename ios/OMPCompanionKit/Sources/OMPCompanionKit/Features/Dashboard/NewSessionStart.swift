import Foundation

/// How a new session begins.
enum NewSessionMode {
    case prompt, draft
    /// A `/live` call in the new session, on this phone's audio or the companion computer's; the prompt stays unsent in its composer.
    case liveHere, liveOnComputer

    var isLive: Bool { self == .liveHere || self == .liveOnComputer }

    static func isLiveCommand(_ prompt: String) -> Bool {
        ["/live", "/live start"].contains(prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    }

    /// What Start does with a typed prompt. `/live` alone means a call on this phone, as in a session's composer; only OMP has it.
    static func forTyped(_ prompt: String, engine: String, hasAttachments: Bool = false) -> NewSessionMode {
        engine == "omp" && !hasAttachments && isLiveCommand(prompt) ? .liveHere : .prompt
    }
}

/// What a new session starts with before anyone picks: the engine last used in New Session, else Settings' default engine,
/// and each engine's model from its Settings page (nil when none is named there).
struct NewSessionDefaults: Equatable {
    static let fallbackClaudeModel = "sonnet"
    static let fallbackAgyModel = "gemini-4-carbon"

    let engine: String
    let claudeModel: String?
    let agyModel: String?
    let codexModel: String?

    init(lastEngine: String, claude: ClaudeStatus.Prefs?, agy: AgyStatus.Prefs?, codex: CodexStatus.Prefs?) {
        let clis = [ClaudeCode.engine, AntigravityCLI.engine, CodexCLI.engine]
        if lastEngine.isEmpty {
            // Codex's and Antigravity's own pages can each make their engine the default, so theirs are read after Claude's.
            if codex?.defaultEngine == CodexCLI.engine {
                engine = CodexCLI.engine
            } else if agy?.defaultEngine == AntigravityCLI.engine {
                engine = AntigravityCLI.engine
            } else if let chosen = claude?.defaultEngine, clis.contains(chosen) {
                engine = chosen
            } else {
                engine = "omp"
            }
        } else {
            engine = clis.contains(lastEngine) ? lastEngine : "omp"
        }
        func named(_ model: String?) -> String? { model?.isEmpty == false ? model : nil }
        claudeModel = named(claude?.model)
        agyModel = named(agy?.model)
        codexModel = named(codex?.model)
    }

    /// The model to start `engine` with; nil leaves the choice to the engine.
    var model: String? {
        switch engine {
        case ClaudeCode.engine: return claudeModel ?? Self.fallbackClaudeModel
        case AntigravityCLI.engine: return agyModel ?? Self.fallbackAgyModel
        case CodexCLI.engine: return codexModel
        default: return nil
        }
    }
}

/// Everything a new session starts with. New Session fills it from its form, the inbox's field from `NewSessionDefaults`.
struct NewSessionRequest {
    var path: String
    var title = ""
    var prompt: String
    var mode: NewSessionMode
    var attachments: [PendingImageAttachment] = []
    var isolate = false
    var engine: String
    var model: String?
    var thinking: String?
    var autoApprove = false
    var fast = false
    var advisor = false
    var launch: SessionLaunchOptions?
}

extension AppStore {
    /// The workspace a new session starts in unless one is given.
    var defaultWorkspacePath: String? {
        let selected = snapshot.projects.first { $0.id == selectedProjectID }
        return (selected ?? visibleProjects.first)?.path
    }

    func newSessionDefaults(lastEngine: String) -> NewSessionDefaults {
        NewSessionDefaults(lastEngine: lastEngine, claude: claudeStatus?.prefs, agy: agyStatus?.prefs, codex: codexStatus?.prefs)
    }

    /// Creates the session on the PC and lists it. `openNewSession` shows it.
    func createSession(_ request: NewSessionRequest, client: CompanionClient) async throws -> SessionSummary {
        let isOmp = request.engine == "omp"
        let sendsPrompt = !request.mode.isLive
        let title = request.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let previews = sendsPrompt ? request.attachments.compactMap(\.previewDataURL) : []
        let created = try await client.quickStart(
            path: request.path,
            title: title.isEmpty ? nil : request.title,
            prompt: sendsPrompt ? request.prompt.trimmingCharacters(in: .whitespacesAndNewlines) : "",
            images: sendsPrompt ? request.attachments.map(\.wireImagePart) : [],
            preview: previews.isEmpty ? nil : previews,
            isolate: request.isolate,
            model: request.model,
            thinking: request.thinking,
            autoApprove: request.autoApprove ? true : nil,
            fast: isOmp && request.fast ? true : nil,
            advisor: isOmp && request.advisor ? true : nil,
            draft: request.mode == .draft,
            launch: isOmp ? request.launch?.toDictionary() : nil,
            engine: isOmp ? nil : request.engine
        )
        integrateSession(created, from: client)
        if request.mode.isLive { await keepUnsentPrompt(of: request, in: created, client: client) }
        notificationManager.triggerHaptic(.success)
        return created
    }

    /// Opens a session just created and, for a live start, begins its call. The host may have been switched while it
    /// started: then the session is not in this host's list, and nothing opens.
    func openNewSession(_ created: SessionSummary, mode: NewSessionMode, client: CompanionClient) async {
        guard activeHostID == client.host.id else { return }
        // Puts the session in the list if another session's update made the store refuse the create reply.
        await openSession(created)
        if mode.isLive { await startLive(in: created, here: mode == .liveHere, client: client) }
    }

    /// Text and images typed before a live start wait in the new session's composer, which reads them from the companion.
    private func keepUnsentPrompt(of request: NewSessionRequest, in created: SessionSummary, client: CompanionClient) async {
        let text = NewSessionMode.isLiveCommand(request.prompt) ? "" : request.prompt
        guard !text.isEmpty || !request.attachments.isEmpty else { return }
        // Picked photos share one name; a draft's attachments are told apart by theirs.
        var taken = Set<String>()
        var images: [[String: Any]] = []
        for var item in request.attachments {
            item.name = PdfAttachmentProcessor.uniqueName(item.name, taken: taken)
            taken.insert(item.name)
            images.append(item.wireDraftImageEntry())
        }
        do {
            _ = try await client.saveDraft(key: created.draftKey, text: text, images: images)
        } catch {
            setLocalDraft(text, sessionID: created.id)
            showToast(error.localizedDescription, isError: true)
        }
    }

    /// Starts the call in the session just opened; left meanwhile, no microphone opens.
    private func startLive(in created: SessionSummary, here: Bool, client: CompanionClient) async {
        guard selectedSessionID == created.id, !refusesSecondCall(in: created.id) else { return }
        do {
            if created.copying == true {
                showToast(String(localized: "Start Live once the folder copy is ready.", bundle: .main))
                return
            }
            if here {
                try await liveAudio.start(sessionID: created.id, client: client)
            } else {
                integrateSession(try await client.sendSessionPrompt(sessionId: created.id, type: "prompt", message: "/live start", control: true), from: client)
            }
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
        startPolling()
    }
}
