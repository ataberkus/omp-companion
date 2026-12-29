import Foundation

// MARK: - Generic JSON Value

public enum JSONValue: Codable, Hashable, Sendable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let i = try? container.decode(Int.self) {
            self = .int(i)
        } else if let d = try? container.decode(Double.self) {
            self = .double(d)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let a = try? container.decode([JSONValue].self) {
            self = .array(a)
        } else if let o = try? container.decode([String: JSONValue].self) {
            self = .object(o)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let b): try container.encode(b)
        case .int(let i): try container.encode(i)
        case .double(let d): try container.encode(d)
        case .string(let s): try container.encode(s)
        case .array(let a): try container.encode(a)
        case .object(let o): try container.encode(o)
        }
    }

    public var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    public var doubleValue: Double? {
        switch self {
        case .int(let i): return Double(i)
        case .double(let d): return d
        default: return nil
        }
    }

    public var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    public var arrayValue: [JSONValue]? {
        if case .array(let a) = self { return a }
        return nil
    }

    public var objectValue: [String: JSONValue]? {
        if case .object(let o) = self { return o }
        return nil
    }

    public var displayString: String {
        switch self {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .int(let i): return String(i)
        case .double(let d): return String(d)
        case .string(let s): return s
        case .array, .object:
            guard let data = try? JSONEncoder.pretty.encode(self),
                  let text = String(data: data, encoding: .utf8) else {
                return "{}"
            }
            return text
        }
    }
}

extension JSONEncoder {
    static let pretty: JSONEncoder = {
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        return enc
    }()
}

// MARK: - Store & Polling Models

public struct StoreSnapshot: Codable, Hashable, Sendable {
    public var projects: [WorkspaceProject]
    public var sessions: [SessionSummary]
    public var archived: [String]
    public var pinned: [String]
    public var ui: SidebarUI?
    public var drafts: [String: Double]?
    public var editor: String?
    public var enhanceMode: String?
    /// Settings › Enhance: the enhanced prompt asks for new tests / allows smoke runs (both off by default, every mode).
    public var enhanceTests: Bool?
    public var enhanceSmoke: Bool?
    /// Settings › Enhance › Preview before render: Video mode only (off by default).
    public var enhanceVideoReview: Bool?
    public var accountChoices: [String: String]?
    public var activity: [ActivityItem]?
    public var instance: String?
    public var canRestart: Bool?
    /// The desktop app can install its own update (POST /api/app-update); its version, empty from start.bat.
    public var canAppUpdate: Bool?
    public var appVersion: String?
    public var autoShutdown: AutoShutdownState?
    public var autoRestart: AutoShutdownState?
    public var migration: StorageMigration?
    var budget: SpendingBudget?

    public init(
        projects: [WorkspaceProject] = [],
        sessions: [SessionSummary] = [],
        archived: [String] = [],
        pinned: [String] = [],
        ui: SidebarUI? = nil,
        drafts: [String: Double]? = nil,
        editor: String? = nil,
        enhanceMode: String? = nil,
        enhanceTests: Bool? = nil,
        enhanceSmoke: Bool? = nil,
        enhanceVideoReview: Bool? = nil,
        accountChoices: [String: String]? = nil,
        activity: [ActivityItem]? = nil,
        instance: String? = nil,
        canRestart: Bool? = nil,
        canAppUpdate: Bool? = nil,
        appVersion: String? = nil,
        autoShutdown: AutoShutdownState? = nil,
        autoRestart: AutoShutdownState? = nil
    ) {
        self.projects = projects
        self.sessions = sessions
        self.archived = archived
        self.pinned = pinned
        self.ui = ui
        self.drafts = drafts
        self.editor = editor
        self.enhanceMode = enhanceMode
        self.enhanceTests = enhanceTests
        self.enhanceSmoke = enhanceSmoke
        self.enhanceVideoReview = enhanceVideoReview
        self.accountChoices = accountChoices
        self.activity = activity
        self.instance = instance
        self.canRestart = canRestart
        self.canAppUpdate = canAppUpdate
        self.appVersion = appVersion
        self.autoShutdown = autoShutdown
        self.autoRestart = autoRestart
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projects = c.lossyArray(WorkspaceProject.self, forKey: .projects) ?? []
        sessions = c.lossyArray(SessionSummary.self, forKey: .sessions) ?? []
        archived = c.lossyArray(String.self, forKey: .archived) ?? []
        pinned = c.lossyArray(String.self, forKey: .pinned) ?? []
        ui = c.lenient(SidebarUI.self, forKey: .ui)
        drafts = c.lenient([String: Double].self, forKey: .drafts)
        editor = c.lenient(String.self, forKey: .editor)
        enhanceMode = c.lenient(String.self, forKey: .enhanceMode)
        enhanceTests = c.lenientFlag(forKey: .enhanceTests)
        enhanceSmoke = c.lenientFlag(forKey: .enhanceSmoke)
        enhanceVideoReview = c.lenientFlag(forKey: .enhanceVideoReview)
        accountChoices = c.lenient([String: String].self, forKey: .accountChoices)
        activity = c.lossyArray(ActivityItem.self, forKey: .activity)
        instance = c.lenient(String.self, forKey: .instance)
        canRestart = c.lenientFlag(forKey: .canRestart)
        canAppUpdate = c.lenientFlag(forKey: .canAppUpdate)
        appVersion = c.lenient(String.self, forKey: .appVersion)
        autoShutdown = c.lenient(AutoShutdownState.self, forKey: .autoShutdown)
        autoRestart = c.lenient(AutoShutdownState.self, forKey: .autoRestart)
        migration = c.lenient(StorageMigration.self, forKey: .migration)
        budget = c.lenient(SpendingBudget.self, forKey: .budget)
    }
}

public struct StatePollResponse: Codable, Sendable {
    var hostProtocol: HostProtocol?
    public var sx: StoreDelta?
    public var tx: TranscriptDelta?
    public var btw: [BtwRecord]?
    // Full store fallback (without ?store=)
    public var projects: [WorkspaceProject]?
    public var sessions: [SessionSummary]?
    public var archived: [String]?
    public var pinned: [String]?
    public var ui: SidebarUI?
    public var drafts: [String: Double]?
    public var editor: String?
    public var enhanceMode: String?
    public var enhanceTests: Bool?
    public var enhanceSmoke: Bool?
    public var enhanceVideoReview: Bool?
    public var accountChoices: [String: String]?
    public var activity: [ActivityItem]?
    public var instance: String?
    public var canRestart: Bool?
    public var canAppUpdate: Bool?
    public var appVersion: String?
    public var autoShutdown: AutoShutdownState?
    public var autoRestart: AutoShutdownState?
    public var migration: StorageMigration?
    var budget: SpendingBudget?

    // `sx` and `tx` stay strict at their own level (a store delta without its epoch/rev cannot be applied); everything
    // inside them is lenient.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sx = try c.decodeIfPresent(StoreDelta.self, forKey: .sx)
        tx = try c.decodeIfPresent(TranscriptDelta.self, forKey: .tx)
        btw = c.lossyArray(BtwRecord.self, forKey: .btw)
        projects = c.lossyArray(WorkspaceProject.self, forKey: .projects)
        sessions = c.lossyArray(SessionSummary.self, forKey: .sessions)
        archived = c.lossyArray(String.self, forKey: .archived)
        pinned = c.lossyArray(String.self, forKey: .pinned)
        ui = c.lenient(SidebarUI.self, forKey: .ui)
        drafts = c.lenient([String: Double].self, forKey: .drafts)
        editor = c.lenient(String.self, forKey: .editor)
        enhanceMode = c.lenient(String.self, forKey: .enhanceMode)
        enhanceTests = c.lenientFlag(forKey: .enhanceTests)
        enhanceSmoke = c.lenientFlag(forKey: .enhanceSmoke)
        enhanceVideoReview = c.lenientFlag(forKey: .enhanceVideoReview)
        accountChoices = c.lenient([String: String].self, forKey: .accountChoices)
        activity = c.lossyArray(ActivityItem.self, forKey: .activity)
        instance = c.lenient(String.self, forKey: .instance)
        canRestart = c.lenientFlag(forKey: .canRestart)
        canAppUpdate = c.lenientFlag(forKey: .canAppUpdate)
        appVersion = c.lenient(String.self, forKey: .appVersion)
        autoShutdown = c.lenient(AutoShutdownState.self, forKey: .autoShutdown)
        autoRestart = c.lenient(AutoShutdownState.self, forKey: .autoRestart)
        migration = c.lenient(StorageMigration.self, forKey: .migration)
        budget = c.lenient(SpendingBudget.self, forKey: .budget)
    }
}

public struct StoreTop: Codable, Hashable, Sendable {
    public var projects: [WorkspaceProject]
    public var archived: [String]
    public var pinned: [String]
    public var ui: SidebarUI?
    public var drafts: [String: Double]?
    public var editor: String?
    public var enhanceMode: String?
    public var enhanceTests: Bool?
    public var enhanceSmoke: Bool?
    public var enhanceVideoReview: Bool?
    public var accountChoices: [String: String]?
    public var instance: String?
    public var canRestart: Bool?
    public var canAppUpdate: Bool?
    public var appVersion: String?
    public var autoShutdown: AutoShutdownState?
    public var autoRestart: AutoShutdownState?
    public var migration: StorageMigration?
    var budget: SpendingBudget?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projects = c.lossyArray(WorkspaceProject.self, forKey: .projects) ?? []
        archived = c.lossyArray(String.self, forKey: .archived) ?? []
        pinned = c.lossyArray(String.self, forKey: .pinned) ?? []
        ui = c.lenient(SidebarUI.self, forKey: .ui)
        drafts = c.lenient([String: Double].self, forKey: .drafts)
        editor = c.lenient(String.self, forKey: .editor)
        enhanceMode = c.lenient(String.self, forKey: .enhanceMode)
        enhanceTests = c.lenientFlag(forKey: .enhanceTests)
        enhanceSmoke = c.lenientFlag(forKey: .enhanceSmoke)
        enhanceVideoReview = c.lenientFlag(forKey: .enhanceVideoReview)
        accountChoices = c.lenient([String: String].self, forKey: .accountChoices)
        instance = c.lenient(String.self, forKey: .instance)
        canRestart = c.lenientFlag(forKey: .canRestart)
        canAppUpdate = c.lenientFlag(forKey: .canAppUpdate)
        appVersion = c.lenient(String.self, forKey: .appVersion)
        autoShutdown = c.lenient(AutoShutdownState.self, forKey: .autoShutdown)
        autoRestart = c.lenient(AutoShutdownState.self, forKey: .autoRestart)
        migration = c.lenient(StorageMigration.self, forKey: .migration)
        budget = c.lenient(SpendingBudget.self, forKey: .budget)
    }
}

public struct StoreDelta: Codable, Sendable {
    public var epoch: String
    public var rev: Int
    public var top: StoreTop?
    public var order: [String]?
    public var changed: [SessionSummary]?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        epoch = try c.decode(String.self, forKey: .epoch)
        rev = try c.decode(Int.self, forKey: .rev)
        top = c.lenient(StoreTop.self, forKey: .top)
        order = c.lossyArray(String.self, forKey: .order)
        changed = c.lossyArray(SessionSummary.self, forKey: .changed)
    }
}

public struct TranscriptDelta: Codable, Sendable {
    public var session: String
    public var epoch: String?
    public var rev: Int?
    public var order: [String]?
    public var orderEdit: OrderEdit?
    public var changed: [TranscriptMessage]?
    public var messages: [TranscriptMessage]?
    public var hasMore: Bool?
    public var historyIncomplete: Bool?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        session = try c.decode(String.self, forKey: .session)
        epoch = c.lenient(String.self, forKey: .epoch)
        rev = c.lenient(Int.self, forKey: .rev)
        order = c.lossyArray(String.self, forKey: .order)
        orderEdit = c.lenient(OrderEdit.self, forKey: .orderEdit)
        changed = c.lossyArray(TranscriptMessage.self, forKey: .changed)
        messages = c.lossyArray(TranscriptMessage.self, forKey: .messages)
        hasMore = c.lenientFlag(forKey: .hasMore)
        historyIncomplete = c.lenientFlag(forKey: .historyIncomplete)
    }
}

public struct OrderEdit: Codable, Hashable, Sendable {
    public var drop: Int
    public var at: Int
    public var del: Int
    public var add: [String]
    public var n: Int
}

/// Sidebar layout shared by every device. Each engine filter (`all` / `omp` / `claude` / `agy` / `codex`) has its own workspace order, so
/// Recent or a dragged header in one leaves the others alone: `groupOrder` is All engines' (and the single order saved
/// before orders were per engine); an engine's own order shows `groupOrder` until it is first saved.
public struct SidebarUI: Codable, Hashable, Sendable {
    public var groupOrder: [String]?
    public var groupOrderOmp: [String]?
    public var groupOrderClaude: [String]?
    public var groupOrderAgy: [String]?
    public var groupOrderCodex: [String]?
    public var collapsed: [String]?

    /// The order the engine filter `engine` shows: its own as saved, else All engines'.
    public func order(forEngine engine: String) -> [String]? {
        switch engine {
        case "omp": return groupOrderOmp ?? groupOrder
        case "claude": return groupOrderClaude ?? groupOrder
        case "agy": return groupOrderAgy ?? groupOrder
        case "codex": return groupOrderCodex ?? groupOrder
        default: return groupOrder
        }
    }

    /// The order saved for `engine` alone (nil: not saved yet).
    public func savedOrder(forEngine engine: String) -> [String]? {
        switch engine {
        case "omp": return groupOrderOmp
        case "claude": return groupOrderClaude
        case "agy": return groupOrderAgy
        case "codex": return groupOrderCodex
        default: return groupOrder
        }
    }

    public mutating func setOrder(_ order: [String]?, forEngine engine: String) {
        switch engine {
        case "omp": groupOrderOmp = order
        case "claude": groupOrderClaude = order
        case "agy": groupOrderAgy = order
        case "codex": groupOrderCodex = order
        default: groupOrder = order
        }
    }

    /// The wire field holding `engine`'s order (POST /api/ui).
    public static func orderField(forEngine engine: String) -> String {
        switch engine {
        case "omp": return "groupOrderOmp"
        case "claude": return "groupOrderClaude"
        case "agy": return "groupOrderAgy"
        case "codex": return "groupOrderCodex"
        default: return "groupOrder"
        }
    }
}

public struct WorkspaceProject: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var path: String
    public var description: String?
    public var color: String?
    public var branch: String?
    public var hidden: Bool?
    public var createdAt: String?
    public var updatedAt: String?

    public init(
        id: String,
        name: String,
        path: String,
        description: String? = nil,
        color: String? = nil,
        branch: String? = nil,
        hidden: Bool? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.name = name
        self.path = path
        self.description = description
        self.color = color
        self.branch = branch
        self.hidden = hidden
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

public enum SessionInspectorTab: String, CaseIterable, Identifiable, Sendable {
    case chat
    case changes
    case todos
    case subagents
    case screen

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .chat: return "Chat"
        case .changes: return "Changes"
        case .todos: return "Todos"
        case .subagents: return "Agents"
        case .screen: return "Screen"
        }
    }

    public var systemImage: String {
        switch self {
        case .chat: return "bubble.left.and.bubble.right"
        case .changes: return "doc.text.magnifyingglass"
        case .todos: return "checklist"
        case .subagents: return "cpu"
        case .screen: return "terminal"
        }
    }
}

public struct VibeModeState: Codable, Hashable, Sendable {
    public var enabled: Bool?

    public init(enabled: Bool? = nil) {
        self.enabled = enabled
    }
}

public enum SessionStatus: String, Codable, Hashable, Sendable {
    case running
    case queued
    case review
    case paused
    case done
    case error

    /// A status this build does not know yet reads as paused (idle) rather than failing the session.
    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = SessionStatus(rawValue: raw) ?? .paused
    }

    public var label: String {
        switch self {
        case .running: return String(localized: "Working", bundle: .main)
        case .queued: return String(localized: "Queued", bundle: .main)
        case .review: return String(localized: "Ready", bundle: .main)
        case .paused: return String(localized: "Paused", bundle: .main)
        case .done: return String(localized: "Done", bundle: .main)
        case .error: return String(localized: "Error", bundle: .main)
        }
    }
}

/// Ephemeral controls for the host computer's microphone and speakers. The live widget carries the text.
public struct LiveVoiceCall: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var phase: String
    public var muted: Bool
    public var ready: Bool
    public var microphone: String?
    public var speaker: String?
    /// The phone whose microphone and speaker the call uses; nil for the companion computer's.
    public var remote: String?
    public var input: Double
    public var output: Double
}

public struct SessionSummary: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var projectId: String?
    public var title: String
    public var cwd: String
    public var status: SessionStatus
    public var branch: String?
    public var isolated: Bool?
    /// How an isolated session is kept apart from its folder: "worktree" (a git worktree on an omp-web/ branch) or "copy"
    /// (a copy of a folder without git, under the companion's data folder). Nil on older companions: a worktree.
    public var isolation: String?
    /// A folder copy still being made: the session cannot run yet; copy_cancel stops it.
    public var copying: Bool?
    /// A folder copy: the project folder it was copied from (and its changes apply to).
    public var copyOf: String?
    /// A folder copy that could not be made: why.
    public var copyFailed: String?
    public var baseSha: String?
    public var worktreeRemoved: Bool?
    public var native: Bool?
    public var sessionFile: String?
    public var modelSelector: String?
    public var thinkingChoice: String?
    public var provider: String?
    public var model: String?
    public var thinking: String?
    public var tokens: Int?
    public var cost: Double?
    /// What the session's subagents cost (nested ones included), from their transcripts; Claude Code sessions have none,
    /// since their `cost` already covers their subagents.
    public var subagentCost: Double?
    public var contextPercent: Double?
    public var contextTokens: Int?
    public var contextWindow: Int?
    public var tps: Double?
    public var autoApprove: Bool?
    public var autoTitle: Bool?
    public var renamed: Bool?
    public var draft: Bool?
    public var promptTrimmed: Bool?
    public var error: String?
    public var createdAt: String?
    public var updatedAt: String
    public var lastActivityAt: String?
    /// The last interaction (a message sent, a question answered, an Enhance started, the session created): the
    /// companion keeps it, and it orders the session lists on every device. Nil from a companion that predates it.
    public var activeAt: String?
    public var workStartedAt: String?
    public var workFinishedAt: String?
    public var hidden: Bool?
    /// "claude" for a Claude Code session, "agy" for Antigravity CLI, "codex" for Codex CLI; nil or "omp" for OMP.
    public var engine: String?
    public var claudeModel: String?
    public var claudePermission: String?
    public var claudeSessionId: String?
    /// The permission mode the running claude reports (Shift+Tab on the web, the composer's menu here).
    public var _claudeMode: String?
    public var agyModel: String?
    public var agyPermission: String?
    public var agySessionId: String?
    public var _agyMode: String?
    /// A Codex CLI session's model ("" or nil: Codex's own default), thread, mode and terminal state.
    public var codexModel: String?
    public var codexPermission: String?
    public var codexThreadId: String?
    public var _codexMode: String?
    public var _codexLive: ClaudeLive?
    /// Open in Claude Code / Antigravity CLI / Codex CLI / OMP in a terminal as well (read-only here until taken over); conflict: the panel runs it too.
    public var _cliLive: ClaudeLive?

    public var fast: FastModeState?
    public var autoCompaction: Bool?
    public var modes: SessionModes?
    public var prefs: SessionPrefs?
    public var launch: SessionLaunchOptions?
    public var planMode: PlanModeState?
    public var goal: GoalState?
    public var advisor: AdvisorState?
    public var todos: [TodoPhase]?
    public var subagents: Int?
    public var subagentList: [SubagentInfo]?
    public var vibeMode: VibeModeState?
    public var queuedMessages: [QueuedMessage]?
    public var messages: [TranscriptMessage]?
    public var hasMore: Bool?
    public var historyIncomplete: Bool?

    // Ephemeral runtime fields from companion
    var quotaHandoff: QuotaHandoff?
    var quotaPending: QuotaPending?
    var setup: SetupStatus?
    var pr: PullRequest?
    public var uiRequests: [UIRequest]?
    public var _overlaps: [SessionOverlap]?
    public var _status: [String: String]?
    public var _widgets: [String: [String]]?
    public var _live: LiveVoiceCall?
    public var _commandRuns: [String: String]?
    public var _notices: [SessionNotice]?
    /// Codex CLI's startup diagnostics for this session (problems in the user's own config.toml, agent roles, MCP
    /// servers that Codex started past), grouped; nil when there are none.
    public var _codexDiag: CodexDiagnostics?
    public var _retry: RetryState?
    public var _openUrl: OpenUrlPrompt?
    /// The /login flow in progress (typed `/login`, the session menu, or a failed turn's "Log in to …"), on every client.
    public var _login: LoginProgress?
    /// A turn failed because this provider is not signed in, or its sign-in expired: offer its login.
    public var _loginNeeded: LoginNeeded?
    public var _editorText: EditorTextPrompt?
    public var _rateLimit: RateLimitHint?
    public var _connectionLost: Bool?
    public var _planReview: PlanProposal?
    public var _planSupported: Bool?
    public var _goalSupported: Bool?
    public var _goalAvailable: Bool?
    public var _unhosted: [String]?
    public var _thinkingLevels: [String]?
    public var _slow: SlowModeState?
    public var _cacheWarming: String?
    public var _loop: LoopState?
    public var _task: String?
    public var _bash: String?
    public var rateLimitResume: AutoResumeWindow?
    public var connectionResume: ConnectionResumeWindow?
    public var _compacting: Bool?
    public var _btw: [BtwRecord]?

    public init(
        id: String,
        projectId: String? = nil,
        title: String,
        cwd: String,
        status: SessionStatus = .paused,
        branch: String? = nil,
        isolated: Bool? = nil,
        isolation: String? = nil,
        copying: Bool? = nil,
        copyOf: String? = nil,
        copyFailed: String? = nil,
        baseSha: String? = nil,
        worktreeRemoved: Bool? = nil,
        native: Bool? = nil,
        sessionFile: String? = nil,
        modelSelector: String? = nil,
        thinkingChoice: String? = nil,
        provider: String? = nil,
        model: String? = nil,
        thinking: String? = nil,
        tokens: Int? = nil,
        cost: Double? = nil,
        subagentCost: Double? = nil,
        contextPercent: Double? = nil,
        contextTokens: Int? = nil,
        contextWindow: Int? = nil,
        tps: Double? = nil,
        autoApprove: Bool? = nil,
        autoTitle: Bool? = nil,
        renamed: Bool? = nil,
        draft: Bool? = nil,
        promptTrimmed: Bool? = nil,
        error: String? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil,
        lastActivityAt: String? = nil,
        activeAt: String? = nil,
        workStartedAt: String? = nil,
        workFinishedAt: String? = nil,
        hidden: Bool? = nil,
        fast: FastModeState? = nil,
        autoCompaction: Bool? = nil,
        modes: SessionModes? = nil,
        prefs: SessionPrefs? = nil,
        launch: SessionLaunchOptions? = nil,
        planMode: PlanModeState? = nil,
        goal: GoalState? = nil,
        advisor: AdvisorState? = nil,
        todos: [TodoPhase]? = nil,
        subagents: Int? = nil,
        subagentList: [SubagentInfo]? = nil,
        vibeMode: VibeModeState? = nil,
        queuedMessages: [QueuedMessage]? = nil,
        messages: [TranscriptMessage]? = nil,
        uiRequests: [UIRequest]? = nil,
        _overlaps: [SessionOverlap]? = nil,
        _status: [String: String]? = nil,
        _widgets: [String: [String]]? = nil,
        _live: LiveVoiceCall? = nil,
        _commandRuns: [String: String]? = nil,
        _notices: [SessionNotice]? = nil,
        _retry: RetryState? = nil,
        _openUrl: OpenUrlPrompt? = nil,
        _login: LoginProgress? = nil,
        _loginNeeded: LoginNeeded? = nil,
        _editorText: EditorTextPrompt? = nil,
        _rateLimit: RateLimitHint? = nil,
        _connectionLost: Bool? = nil,
        _planReview: PlanProposal? = nil,
        _planSupported: Bool? = nil,
        _goalSupported: Bool? = nil,
        _goalAvailable: Bool? = nil,
        _unhosted: [String]? = nil,
        _thinkingLevels: [String]? = nil,
        _slow: SlowModeState? = nil,
        _cacheWarming: String? = nil,
        _loop: LoopState? = nil,
        _task: String? = nil,
        _bash: String? = nil,
        rateLimitResume: AutoResumeWindow? = nil,
        connectionResume: ConnectionResumeWindow? = nil,
        _compacting: Bool? = nil,
        _btw: [BtwRecord]? = nil,
        engine: String? = nil,
        claudeModel: String? = nil,
        claudePermission: String? = nil,
        claudeSessionId: String? = nil,
        _claudeMode: String? = nil,
        agyModel: String? = nil,
        agyPermission: String? = nil,
        agySessionId: String? = nil,
        _agyMode: String? = nil,
        codexModel: String? = nil,
        codexPermission: String? = nil,
        codexThreadId: String? = nil,
        _codexMode: String? = nil
    ) {
        self.id = id
        self.projectId = projectId
        self.title = title
        self.cwd = cwd
        self.status = status
        self.branch = branch
        self.isolated = isolated
        self.isolation = isolation
        self.copying = copying
        self.copyOf = copyOf
        self.copyFailed = copyFailed
        self.baseSha = baseSha
        self.worktreeRemoved = worktreeRemoved
        self.native = native
        self.sessionFile = sessionFile
        self.modelSelector = modelSelector
        self.thinkingChoice = thinkingChoice
        self.provider = provider
        self.model = model
        self.thinking = thinking
        self.tokens = tokens
        self.cost = cost
        self.subagentCost = subagentCost
        self.contextPercent = contextPercent
        self.contextTokens = contextTokens
        self.contextWindow = contextWindow
        self.tps = tps
        self.autoApprove = autoApprove
        self.autoTitle = autoTitle
        self.renamed = renamed
        self.draft = draft
        self.promptTrimmed = promptTrimmed
        self.error = error
        self.createdAt = createdAt
        self.updatedAt = updatedAt ?? ""
        self.lastActivityAt = lastActivityAt
        self.activeAt = activeAt
        self.workStartedAt = workStartedAt
        self.workFinishedAt = workFinishedAt
        self.hidden = hidden
        self.fast = fast
        self.autoCompaction = autoCompaction
        self.modes = modes
        self.prefs = prefs
        self.launch = launch
        self.planMode = planMode
        self.goal = goal
        self.advisor = advisor
        self.todos = todos
        self.subagents = subagents
        self.subagentList = subagentList
        self.vibeMode = vibeMode
        self.queuedMessages = queuedMessages
        self.messages = messages
        self.uiRequests = uiRequests
        self._overlaps = _overlaps
        self._status = _status
        self._widgets = _widgets
        self._live = _live
        self._commandRuns = _commandRuns
        self._notices = _notices
        self._retry = _retry
        self._openUrl = _openUrl
        self._login = _login
        self._loginNeeded = _loginNeeded
        self._editorText = _editorText
        self._rateLimit = _rateLimit
        self._connectionLost = _connectionLost
        self._planReview = _planReview
        self._planSupported = _planSupported
        self._goalSupported = _goalSupported
        self._goalAvailable = _goalAvailable
        self._unhosted = _unhosted
        self._thinkingLevels = _thinkingLevels
        self._slow = _slow
        self._cacheWarming = _cacheWarming
        self._loop = _loop
        self._task = _task
        self._bash = _bash
        self.rateLimitResume = rateLimitResume
        self.connectionResume = connectionResume
        self._compacting = _compacting
        self._btw = _btw
        self.engine = engine
        self.claudeModel = claudeModel
        self.claudePermission = claudePermission
        self.claudeSessionId = claudeSessionId
        self._claudeMode = _claudeMode
        self.agyModel = agyModel
        self.agyPermission = agyPermission
        self.agySessionId = agySessionId
        self._agyMode = _agyMode
        self.codexModel = codexModel
        self.codexPermission = codexPermission
        self.codexThreadId = codexThreadId
        self._codexMode = _codexMode
    }

    // Lenient: only `id` is required. An unexpected value in any other field reads as its default instead of failing
    // the whole store reply (the companion sends `worktreeRemoved` as the ISO time the worktree was removed).
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        projectId = c.lenient(String.self, forKey: .projectId)
        title = c.lenient(String.self, forKey: .title) ?? ""
        cwd = c.lenient(String.self, forKey: .cwd) ?? ""
        status = c.lenient(SessionStatus.self, forKey: .status) ?? .paused
        branch = c.lenient(String.self, forKey: .branch)
        isolated = c.lenientFlag(forKey: .isolated)
        isolation = c.lenient(String.self, forKey: .isolation)
        copying = c.lenientFlag(forKey: .copying)
        copyOf = c.lenient(String.self, forKey: .copyOf)
        copyFailed = c.lenient(String.self, forKey: .copyFailed)
        baseSha = c.lenient(String.self, forKey: .baseSha)
        worktreeRemoved = c.lenientFlag(forKey: .worktreeRemoved)
        native = c.lenientFlag(forKey: .native)
        sessionFile = c.lenient(String.self, forKey: .sessionFile)
        modelSelector = c.lenient(String.self, forKey: .modelSelector)
        thinkingChoice = c.lenient(String.self, forKey: .thinkingChoice)
        provider = c.lenient(String.self, forKey: .provider)
        model = c.lenient(String.self, forKey: .model)
        thinking = c.lenient(String.self, forKey: .thinking)
        tokens = c.lenient(Int.self, forKey: .tokens)
        cost = c.lenient(Double.self, forKey: .cost)
        subagentCost = c.lenient(Double.self, forKey: .subagentCost)
        contextPercent = c.lenient(Double.self, forKey: .contextPercent)
        contextTokens = c.lenient(Int.self, forKey: .contextTokens)
        contextWindow = c.lenient(Int.self, forKey: .contextWindow)
        tps = c.lenient(Double.self, forKey: .tps)
        autoApprove = c.lenientFlag(forKey: .autoApprove)
        autoTitle = c.lenientFlag(forKey: .autoTitle)
        renamed = c.lenientFlag(forKey: .renamed)
        draft = c.lenientFlag(forKey: .draft)
        promptTrimmed = c.lenientFlag(forKey: .promptTrimmed)
        error = c.lenient(String.self, forKey: .error)
        createdAt = c.lenient(String.self, forKey: .createdAt)
        updatedAt = c.lenient(String.self, forKey: .updatedAt) ?? ""
        lastActivityAt = c.lenient(String.self, forKey: .lastActivityAt)
        activeAt = c.lenient(String.self, forKey: .activeAt)
        workStartedAt = c.lenient(String.self, forKey: .workStartedAt)
        workFinishedAt = c.lenient(String.self, forKey: .workFinishedAt)
        hidden = c.lenientFlag(forKey: .hidden)
        engine = c.lenient(String.self, forKey: .engine)
        claudeModel = c.lenient(String.self, forKey: .claudeModel)
        claudePermission = c.lenient(String.self, forKey: .claudePermission)
        claudeSessionId = c.lenient(String.self, forKey: .claudeSessionId)
        _claudeMode = c.lenient(String.self, forKey: ._claudeMode)
        agyModel = c.lenient(String.self, forKey: .agyModel)
        agyPermission = c.lenient(String.self, forKey: .agyPermission)
        agySessionId = c.lenient(String.self, forKey: .agySessionId)
        _agyMode = c.lenient(String.self, forKey: ._agyMode)
        codexModel = c.lenient(String.self, forKey: .codexModel)
        codexPermission = c.lenient(String.self, forKey: .codexPermission)
        codexThreadId = c.lenient(String.self, forKey: .codexThreadId)
        _codexMode = c.lenient(String.self, forKey: ._codexMode)
        _codexLive = c.lenient(ClaudeLive.self, forKey: ._codexLive)
        // A Codex CLI session's terminal state comes as `_codexLive` (codex-live.mjs); the app reads both as `_cliLive`.
        _cliLive = c.lenient(ClaudeLive.self, forKey: ._cliLive) ?? _codexLive
        fast = c.lenient(FastModeState.self, forKey: .fast)
        autoCompaction = c.lenientFlag(forKey: .autoCompaction)
        modes = c.lenient(SessionModes.self, forKey: .modes)
        prefs = c.lenient(SessionPrefs.self, forKey: .prefs)
        launch = c.lenient(SessionLaunchOptions.self, forKey: .launch)
        planMode = c.lenient(PlanModeState.self, forKey: .planMode)
        goal = c.lenient(GoalState.self, forKey: .goal)
        advisor = c.lenient(AdvisorState.self, forKey: .advisor)
        todos = c.lossyArray(TodoPhase.self, forKey: .todos)
        subagents = c.lenient(Int.self, forKey: .subagents)
        subagentList = c.lossyArray(SubagentInfo.self, forKey: .subagentList)
        vibeMode = c.lenient(VibeModeState.self, forKey: .vibeMode)
        queuedMessages = c.lossyArray(QueuedMessage.self, forKey: .queuedMessages)
        messages = c.lossyArray(TranscriptMessage.self, forKey: .messages)
        hasMore = c.lenientFlag(forKey: .hasMore)
        historyIncomplete = c.lenientFlag(forKey: .historyIncomplete)
        quotaHandoff = c.lenient(QuotaHandoff.self, forKey: .quotaHandoff)
        quotaPending = c.lenient(QuotaPending.self, forKey: .quotaPending)
        setup = c.lenient(SetupStatus.self, forKey: .setup)
        pr = c.lenient(PullRequest.self, forKey: .pr)
        uiRequests = c.lossyArray(UIRequest.self, forKey: .uiRequests)
        _overlaps = c.lossyArray(SessionOverlap.self, forKey: ._overlaps)
        _status = c.lenient([String: String].self, forKey: ._status)
        _widgets = c.lenient([String: [String]].self, forKey: ._widgets)
        _live = c.lenient(LiveVoiceCall.self, forKey: ._live)
        _commandRuns = c.lenient([String: String].self, forKey: ._commandRuns)
        _notices = c.lossyArray(SessionNotice.self, forKey: ._notices)
        _codexDiag = c.lenient(CodexDiagnostics.self, forKey: ._codexDiag)
        _retry = c.lenient(RetryState.self, forKey: ._retry)
        _openUrl = c.lenient(OpenUrlPrompt.self, forKey: ._openUrl)
        _login = c.lenient(LoginProgress.self, forKey: ._login)
        _loginNeeded = c.lenient(LoginNeeded.self, forKey: ._loginNeeded)
        _editorText = c.lenient(EditorTextPrompt.self, forKey: ._editorText)
        _rateLimit = c.lenient(RateLimitHint.self, forKey: ._rateLimit)
        _connectionLost = c.lenientFlag(forKey: ._connectionLost)
        _planReview = c.lenient(PlanProposal.self, forKey: ._planReview)
        _planSupported = c.lenientFlag(forKey: ._planSupported)
        _goalSupported = c.lenientFlag(forKey: ._goalSupported)
        _goalAvailable = c.lenientFlag(forKey: ._goalAvailable)
        _unhosted = c.lenient([String].self, forKey: ._unhosted)
        _thinkingLevels = c.lenient([String].self, forKey: ._thinkingLevels)
        _slow = c.lenient(SlowModeState.self, forKey: ._slow)
        _cacheWarming = c.lenient(String.self, forKey: ._cacheWarming)
        _loop = c.lenient(LoopState.self, forKey: ._loop)
        _task = c.lenient(String.self, forKey: ._task)
        _bash = c.lenient(String.self, forKey: ._bash)
        rateLimitResume = c.lenient(AutoResumeWindow.self, forKey: .rateLimitResume)
        connectionResume = c.lenient(ConnectionResumeWindow.self, forKey: .connectionResume)
        _compacting = c.lenientFlag(forKey: ._compacting)
        _btw = c.lossyArray(BtwRecord.self, forKey: ._btw)
    }

    public var isWorking: Bool {
        status == .running || status == .queued || !(_task?.isEmpty ?? true) || !(_bash?.isEmpty ?? true)
    }

    public var isVibeActive: Bool {
        vibeMode?.enabled == true || (_status?["vibe"]?.isEmpty == false)
    }

    public var isPauseGateActive: Bool {
        !(_widgets?["pause"]?.isEmpty ?? true)
    }

    public var hasPlanReviewPending: Bool {
        _planReview != nil || planMode?.reviewPending == true
    }

    public var activeSubagentCount: Int {
        subagentList?.filter(\.isActive).count ?? 0
    }

    public var resolvedSubagentCount: Int {
        let live = activeSubagentCount
        return live > 0 ? live : (subagents ?? 0)
    }

    public var needsAttention: Bool {
        if hidden == true { return false }
        if !(uiRequests?.isEmpty ?? true) { return true }
        if _planReview != nil || planMode?.reviewPending == true { return true }
        return status == .review || status == .error
    }

    public var effectiveModelSelector: String? {
        if let modelSelector, !modelSelector.isEmpty { return modelSelector }
        if let provider, let model, !provider.isEmpty, !model.isEmpty, model != "OMP default" {
            return "\(provider)/\(model)"
        }
        return nil
    }

    public var panelKey: String { "s:\(id)" }
    public var draftKey: String { "session:\(id)" }

    public var isClaude: Bool { engine == ClaudeCode.engine }
    public var isAgy: Bool { engine == AntigravityCLI.engine }
    public var isCodex: Bool { engine == CodexCLI.engine }
    /// Claude Code, Antigravity CLI or Codex CLI: an engine the companion drives through its own CLI, without OMP's extras.
    public var isCliEngine: Bool { isClaude || isAgy || isCodex }

    /// The session's cost with its subagents' (the web header's total); nil when neither is known.
    public var totalCost: Double? {
        guard cost != nil || subagentCost != nil else { return nil }
        return (cost ?? 0) + max(subagentCost ?? 0, 0)
    }

    /// A Claude Code session's model: opus, sonnet, haiku or a full model id.
    public var claudeModelID: String {
        if let claudeModel, !claudeModel.isEmpty { return claudeModel }
        if let model, !model.isEmpty { return model }
        return "sonnet"
    }

    /// A Claude Code session's permission mode (the web's claudeMode): what claude reports, else the one picked, else
    /// the session's tool approvals, else the companion's default (Settings › Claude Code), else Ask before edits.
    public func claudePermissionMode(defaultMode: String? = nil) -> String {
        if let m = _claudeMode, !m.isEmpty { return m }
        if let m = claudePermission, !m.isEmpty { return m }
        switch launch?.approvalMode {
        case "always-ask"?: return "default"
        case "write"?: return "acceptEdits"
        case "yolo"?: return "bypassPermissions"
        default: break
        }
        if let m = defaultMode, !m.isEmpty { return m }
        return "default"
    }

    public var agyModelID: String {
        if let agyModel, !agyModel.isEmpty { return agyModel }
        if let model, !model.isEmpty { return model }
        return "gemini-4-carbon"
    }

    public func agyPermissionMode(defaultMode: String? = nil) -> String {
        if let m = _agyMode, !m.isEmpty { return m }
        if let m = agyPermission, !m.isEmpty { return m }
        switch launch?.approvalMode {
        case "always-ask"?: return "default"
        case "write"?: return "acceptEdits"
        case "yolo"?: return "bypassPermissions"
        default: break
        }
        if let m = defaultMode, !m.isEmpty { return m }
        return "acceptEdits"
    }

    /// A Codex CLI session's model id, or "" for Codex's own default.
    public var codexModelID: String {
        if let codexModel { return CodexCLI.stripPrefix(codexModel) }
        if let model, !model.isEmpty { return CodexCLI.stripPrefix(model) }
        return ""
    }

    /// A Codex CLI session's mode (the web's codexMode): what the runner reports, else the one picked, else the session's
    /// tool approvals, else Settings › Codex CLI, else Auto.
    public func codexPermissionMode(defaultMode: String? = nil) -> String {
        if let m = _codexMode, !m.isEmpty { return m }
        if let m = codexPermission, !m.isEmpty { return m }
        switch launch?.approvalMode {
        case "always-ask"?: return "default"
        case "write"?: return "acceptEdits"
        case "yolo"?: return "bypassPermissions"
        default: break
        }
        if let m = defaultMode, !m.isEmpty { return m }
        return CodexCLI.fallbackMode
    }
}

public struct TranscriptMessage: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var role: MessageRole
    public var text: String
    public var at: String?
    public var startedAt: String?
    public var model: String?
    public var from: String?
    public var adv: String?
    public var hasImage: Bool?
    public var imagePreview: [String]?
    /// The user message's images as the companion stores them (`GET /api/tool-image?id=`), matched to `imagePreview` by
    /// index; a transcript's prompt has only these. The viewer opens them at full size.
    public var images: [ToolImageRef]?
    public var steer: SteerState?
    public var entryId: String?
    public var ompAt: Double?
    public var tool: ToolRecord?
    public var notes: [AdvisorNote]?
    public var sourceTimestamp: Double?
    /// PDFs a user message carries (the companion stores them and keeps their "Attached PDF:" lines out of `text`).
    public var pdfs: [MessagePdf]?
    /// A slash command a button, menu or shortcut sent for the user (`control` on the send), not typed in the composer:
    /// left out of the transcript, as on the web. Its output still shows.
    public var control: Bool?

    enum CodingKeys: String, CodingKey {
        case id, role, text, at, startedAt, model, from, adv, hasImage, imagePreview, images, steer, entryId, ompAt, tool, notes, sourceTimestamp, pdfs, control
    }

    public init(
        id: String,
        role: MessageRole,
        text: String,
        at: String? = nil,
        startedAt: String? = nil,
        model: String? = nil,
        from: String? = nil,
        adv: String? = nil,
        hasImage: Bool? = nil,
        imagePreview: [String]? = nil,
        images: [ToolImageRef]? = nil,
        steer: SteerState? = nil,
        entryId: String? = nil,
        ompAt: Double? = nil,
        tool: ToolRecord? = nil,
        notes: [AdvisorNote]? = nil,
        sourceTimestamp: Double? = nil,
        pdfs: [MessagePdf]? = nil,
        control: Bool? = nil
    ) {
        self.id = id
        self.role = role
        self.text = text
        self.at = at
        self.startedAt = startedAt
        self.model = model
        self.from = from
        self.adv = adv
        self.hasImage = hasImage
        self.imagePreview = imagePreview
        self.images = images
        self.steer = steer
        self.entryId = entryId
        self.ompAt = ompAt
        self.tool = tool
        self.notes = notes
        self.sourceTimestamp = sourceTimestamp
        self.pdfs = pdfs
        self.control = control
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        role = c.lenient(MessageRole.self, forKey: .role) ?? .system
        text = c.lenient(String.self, forKey: .text) ?? ""
        at = c.lenient(String.self, forKey: .at)
        startedAt = c.lenient(String.self, forKey: .startedAt)
        model = c.lenient(String.self, forKey: .model)
        from = c.lenient(String.self, forKey: .from)
        adv = c.lenient(String.self, forKey: .adv)
        hasImage = c.lenientFlag(forKey: .hasImage)
        // imagePreview on companion can be either a single String or [String]
        if let arr = try? c.decodeIfPresent([String].self, forKey: .imagePreview) {
            imagePreview = arr
        } else if let single = try? c.decodeIfPresent(String.self, forKey: .imagePreview) {
            imagePreview = [single]
        } else {
            imagePreview = nil
        }
        images = c.lossyArray(ToolImageRef.self, forKey: .images)
        steer = c.lenient(SteerState.self, forKey: .steer)
        entryId = c.lenient(String.self, forKey: .entryId)
        ompAt = c.lenient(Double.self, forKey: .ompAt)
        tool = c.lenient(ToolRecord.self, forKey: .tool)
        notes = c.lossyArray(AdvisorNote.self, forKey: .notes)
        sourceTimestamp = c.lenient(Double.self, forKey: .sourceTimestamp)
        pdfs = c.lossyArray(MessagePdf.self, forKey: .pdfs)
        control = c.lenientFlag(forKey: .control)
    }

    /// A user message's own text and its PDFs: the companion's `pdfs` when it sent them, otherwise the trailing
    /// "Attached PDF:" lines parsed out of the text (an older companion, or a message imported from a file).
    public var textAndPdfs: (text: String, pdfs: [MessagePdf]) {
        if let pdfs, !pdfs.isEmpty { return (text, pdfs) }
        return PdfAttachmentProcessor.splitPdfRefs(text)
    }
}

/// One PDF a sent or queued message carries (`companion/media/pdfs.mjs` storePdfs/splitPdfRefs): `id` is the SHA-256 the
/// host stores it under (`GET /api/attachment?id=`), `path` the stored file the agent reads.
public struct MessagePdf: Codable, Hashable, Sendable {
    public var id: String?
    public var name: String
    public var pages: Int?
    public var bytes: Int?
    public var title: String?
    public var path: String?

    enum CodingKeys: String, CodingKey {
        case id, name, pages, bytes, title, path
    }

    public init(id: String?, name: String, pages: Int?, bytes: Int?, title: String? = nil, path: String?) {
        self.id = id
        self.name = name
        self.pages = pages
        self.bytes = bytes
        self.title = title
        self.path = path
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        id = c.lenient(String.self, forKey: .id)
        pages = c.lenient(Int.self, forKey: .pages)
        bytes = c.lenient(Int.self, forKey: .bytes)
        title = c.lenient(String.self, forKey: .title)
        path = c.lenient(String.self, forKey: .path)
    }

    /// Opens from the host only with a stored content ID.
    public var storedID: String? {
        guard let id, id.count == 64, id.allSatisfy({ $0.isHexDigit && !$0.isUppercase }) else { return nil }
        return id
    }
}

public enum MessageRole: String, Codable, Hashable, Sendable {
    case user
    case assistant
    case system
    case thinking
    case tool
    case advisor
    case advisorUpdate = "advisor-update"
    case liveUser = "live-user"
    case liveAssistant = "live-assistant"
    case liveDelegation = "live-delegation"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = MessageRole(rawValue: raw) ?? .system
    }
}

public enum SteerState: String, Codable, Hashable, Sendable {
    case pending
    case received
    case dropped
}

public struct ToolRecord: Codable, Hashable, Sendable {
    public var name: String
    public var intent: String?
    public var args: String?
    public var status: String // running | done | error
    public var result: String?
    public var ms: Int?
    public var images: [ToolImageRef]?
    /// Why an image the call read is not shown (too large, an unsupported format, the file gone); set instead of `images`.
    public var imageIssue: String?
    public var files: [ToolFileDiff]?
    public var tasks: [ToolTaskItem]?
    public var command: String?
    public var exitCode: Int?

    public init(
        name: String,
        intent: String? = nil,
        args: String? = nil,
        status: String = "done",
        result: String? = nil,
        ms: Int? = nil,
        images: [ToolImageRef]? = nil,
        imageIssue: String? = nil,
        files: [ToolFileDiff]? = nil,
        tasks: [ToolTaskItem]? = nil,
        command: String? = nil,
        exitCode: Int? = nil
    ) {
        self.name = name
        self.intent = intent
        self.args = args
        self.status = status
        self.result = result
        self.ms = ms
        self.images = images
        self.imageIssue = imageIssue
        self.files = files
        self.tasks = tasks
        self.command = command
        self.exitCode = exitCode
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.lenient(String.self, forKey: .name) ?? "tool"
        intent = c.lenient(String.self, forKey: .intent)
        // The companion sends `args` as JSON text (clipped at 6,000 chars); an object from another build reads as its JSON.
        if let text = c.lenient(String.self, forKey: .args) {
            args = text
        } else if let value = c.lenient(JSONValue.self, forKey: .args), value != .null {
            args = value.displayString
        } else {
            args = nil
        }
        status = c.lenient(String.self, forKey: .status) ?? "done"
        result = c.lenient(String.self, forKey: .result)
        ms = c.lenient(Int.self, forKey: .ms)
        images = c.lossyArray(ToolImageRef.self, forKey: .images)
        imageIssue = c.lenient(String.self, forKey: .imageIssue)
        files = c.lossyArray(ToolFileDiff.self, forKey: .files)
        tasks = c.lossyArray(ToolTaskItem.self, forKey: .tasks)
        command = c.lenient(String.self, forKey: .command)
        exitCode = c.lenient(Int.self, forKey: .exitCode)
    }
}

public struct ToolTaskItem: Codable, Hashable, Sendable {
    public var id: String?
    public var name: String?
    public var description: String?
    public var assignment: String?
}

/// A tool-result image the companion stores by content ID (`GET /api/tool-image?id=`), with what its caption shows when
/// the companion knew it: file name, pixel size and byte size.
public struct ToolImageRef: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var mimeType: String?
    public var name: String?
    public var w: Int?
    public var h: Int?
    public var size: Int?
}

public struct ToolFileDiff: Codable, Hashable, Identifiable, Sendable {
    public var id: String { "\(path):\(op ?? "")" }
    public var path: String
    public var op: String? // create | modify | delete | rename
    public var diff: String?
}

public struct AdvisorNote: Codable, Hashable, Identifiable, Sendable {
    public var id: String { "\(advisor ?? ""):\(severity):\(note.prefix(32))" }
    public var note: String
    public var severity: String // nit | concern | blocker
    public var advisor: String?
}

public struct QueuedMessage: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var text: String
    public var hasImage: Bool?
    public var imagePreview: [String]?
    /// The stored images, matched to `imagePreview` by index (see TranscriptMessage.images).
    public var images: [ToolImageRef]?
    public var pdfs: [MessagePdf]?
    public var at: String?

    enum CodingKeys: String, CodingKey {
        case id, text, hasImage, imagePreview, images, pdfs, at
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        hasImage = try c.decodeIfPresent(Bool.self, forKey: .hasImage)
        pdfs = c.lossyArray(MessagePdf.self, forKey: .pdfs)
        if let arr = try? c.decodeIfPresent([String].self, forKey: .imagePreview) {
            imagePreview = arr
        } else if let single = try? c.decodeIfPresent(String.self, forKey: .imagePreview) {
            imagePreview = [single]
        } else {
            imagePreview = nil
        }
        images = c.lossyArray(ToolImageRef.self, forKey: .images)
        at = try c.decodeIfPresent(String.self, forKey: .at)
    }
}

// MARK: - Interactive UI Requests & Modes

public struct UIRequest: Codable, Identifiable, Hashable, Sendable {
    var _notification: NotificationGrant?
    public var id: String
    public var method: String // ask | select | confirm | input | editor | custom
    public var title: String?
    public var message: String?
    public var placeholder: String?
    public var secret: Bool?
    public var prefill: String?
    public var options: [String]?
    public var optionDetails: [OptionDetail]?
    public var checked: [Int]?
    /// Options listed but not choosable (the /login picker's unavailable providers).
    public var disabled: [Int]?
    public var questions: [AskQuestion]?
    public var lines: [String]?

    public init(
        id: String,
        method: String,
        title: String? = nil,
        message: String? = nil,
        placeholder: String? = nil,
        secret: Bool? = nil,
        prefill: String? = nil,
        options: [String]? = nil,
        optionDetails: [OptionDetail]? = nil,
        checked: [Int]? = nil,
        disabled: [Int]? = nil,
        questions: [AskQuestion]? = nil,
        lines: [String]? = nil
    ) {
        self.id = id
        self.method = method
        self.title = title
        self.message = message
        self.placeholder = placeholder
        self.secret = secret
        self.prefill = prefill
        self.options = options
        self.optionDetails = optionDetails
        self.checked = checked
        self.disabled = disabled
        self.questions = questions
        self.lines = lines
    }
}

public struct OptionDetail: Codable, Hashable, Sendable {
    public var description: String?

    public init(description: String? = nil) {
        self.description = description
    }
}

public struct AskQuestion: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var question: String
    public var multi: Bool?
    public var header: String?
    public var recommended: Int?
    public var options: [AskOption]
    /// A form's question (OMP's `ask` forms) may come with the text around it, take no answer, offer no free text, or be a
    /// text field.
    public var context: String?
    public var optional: Bool?
    public var required: Bool?
    public var noOther: Bool?
    public var text: AskTextField?

    public init(id: String, question: String, multi: Bool? = nil, header: String? = nil, recommended: Int? = nil, options: [AskOption]) {
        self.id = id
        self.question = question
        self.multi = multi
        self.header = header
        self.recommended = recommended
        self.options = options
    }
}

public struct AskTextField: Codable, Hashable, Sendable {
    public var type: String?
    public var multiline: Bool?
    public var value: String?
    public var placeholder: String?
}

public struct AskOption: Codable, Hashable, Identifiable, Sendable {
    public var id: String { label }
    public var label: String
    public var description: String?
    public var preview: String?
    /// Preselected, and listed but not choosable (a form's options).
    public var checked: Bool?
    public var disabled: Bool?

    public init(label: String, description: String? = nil, preview: String? = nil) {
        self.label = label
        self.description = description
        self.preview = preview
    }
}

public struct FastModeState: Codable, Hashable, Sendable {
    public var enabled: Bool?
    public var active: Bool?
}

public struct SlowModeState: Codable, Hashable, Sendable {
    public var supported: Bool?
    public var enabled: Bool?
    public var scope: String?
}

public struct SessionModes: Codable, Hashable, Sendable {
    public var steering: String?
    public var followUp: String?
    public var interrupt: String?
}

public struct SessionPrefs: Codable, Hashable, Sendable {
    public var fast: Bool?
    public var autoCompaction: Bool?
    public var autoRetry: Bool?
    public var steeringMode: String?
    public var followUpMode: String?
    public var interruptMode: String?
    public var slowMode: Bool?
    public var cacheWarming: String?
}

public struct SessionLaunchOptions: Codable, Hashable, Sendable {
    public var approvalMode: String?
    public var prewalk: Bool?
    public var planYolo: Bool?
    public var noTools: Bool?
    public var noLsp: Bool?
    public var noPty: Bool?
    public var noSkills: Bool?
    public var noRules: Bool?
    public var noExtensions: Bool?
    public var noTitle: Bool?
    public var smol: String?
    public var slow: String?
    public var plan: String?
    public var prewalkInto: String?
    public var planYoloInto: String?
    public var tools: [String]?
    public var skills: [String]?
    public var maxTime: String?
    public var addDirs: [String]?
    public var systemPrompt: String?
    public var appendSystemPrompt: String?

    public init() {}

    public var activeCount: Int {
        var count = 0
        if approvalMode != nil { count += 1 }
        for b in [prewalk, planYolo, noTools, noLsp, noPty, noSkills, noRules, noExtensions, noTitle] where b == true { count += 1 }
        for s in [smol, slow, plan, prewalkInto, planYoloInto, maxTime, systemPrompt, appendSystemPrompt] where !(s ?? "").isEmpty { count += 1 }
        if !(tools ?? []).isEmpty { count += 1 }
        if !(skills ?? []).isEmpty { count += 1 }
        if !(addDirs ?? []).isEmpty { count += 1 }
        return count
    }

    public func toDictionary() -> [String: Any]? {
        var out: [String: Any] = [:]
        if let approvalMode, !approvalMode.isEmpty { out["approvalMode"] = approvalMode }
        if prewalk == true { out["prewalk"] = true }
        if planYolo == true { out["planYolo"] = true }
        if noTools == true { out["noTools"] = true }
        if noLsp == true { out["noLsp"] = true }
        if noPty == true { out["noPty"] = true }
        if noSkills == true { out["noSkills"] = true }
        if noRules == true { out["noRules"] = true }
        if noExtensions == true { out["noExtensions"] = true }
        if noTitle == true { out["noTitle"] = true }
        if let smol, !smol.isEmpty { out["smol"] = smol }
        if let slow, !slow.isEmpty { out["slow"] = slow }
        if let plan, !plan.isEmpty { out["plan"] = plan }
        if let prewalkInto, !prewalkInto.isEmpty { out["prewalkInto"] = prewalkInto }
        if let planYoloInto, !planYoloInto.isEmpty { out["planYoloInto"] = planYoloInto }
        if let tools, !tools.isEmpty { out["tools"] = tools }
        if let skills, !skills.isEmpty { out["skills"] = skills }
        if let maxTime, !maxTime.isEmpty { out["maxTime"] = maxTime }
        if let addDirs, !addDirs.isEmpty { out["addDirs"] = addDirs }
        if let systemPrompt, !systemPrompt.isEmpty { out["systemPrompt"] = systemPrompt }
        if let appendSystemPrompt, !appendSystemPrompt.isEmpty { out["appendSystemPrompt"] = appendSystemPrompt }
        return out.isEmpty ? nil : out
    }
}

public struct PlanModeState: Codable, Hashable, Sendable {
    public var enabled: Bool?
    public var paused: Bool?
    public var workflow: String?
    public var available: Bool?
    public var reviewPending: Bool?
    public var planFilePath: String?

    public init(
        enabled: Bool? = nil,
        paused: Bool? = nil,
        workflow: String? = nil,
        available: Bool? = nil,
        reviewPending: Bool? = nil,
        planFilePath: String? = nil
    ) {
        self.enabled = enabled
        self.paused = paused
        self.workflow = workflow
        self.available = available
        self.reviewPending = reviewPending
        self.planFilePath = planFilePath
    }
}

public struct PlanProposal: Codable, Identifiable, Hashable, Sendable {
    var _notification: NotificationGrant?
    public var id: String
    public var title: String?
    public var content: String?
    public var planFilePath: String?
    public var plan: String?
    public var summary: String?
    public var filePath: String?
    public var workflow: String?
    public var executionModel: String?

    public init(
        id: String,
        title: String? = nil,
        content: String? = nil,
        planFilePath: String? = nil,
        plan: String? = nil,
        summary: String? = nil,
        filePath: String? = nil,
        workflow: String? = nil,
        executionModel: String? = nil
    ) {
        self.id = id
        self.title = title
        self.content = content
        self.planFilePath = planFilePath
        self.plan = plan
        self.summary = summary
        self.filePath = filePath
        self.workflow = workflow
        self.executionModel = executionModel
    }

    public var markdownContent: String {
        content ?? plan ?? summary ?? ""
    }

    public var resolvedFilePath: String? {
        planFilePath ?? filePath
    }
}

public struct GoalState: Codable, Hashable, Sendable {
    public var objective: String?
    public var status: String?
    public var tokensUsed: Int?
    public var tokenBudget: Int?
}

public struct LoopState: Codable, Hashable, Sendable {
    public var state: String // running | waiting | paused
    public var description: String?
    public var prompt: String?
}

public struct AdvisorState: Codable, Hashable, Sendable {
    public var enabled: Bool?
    public var noModel: Bool?
    public var model: String?
    public var count: Int?
    public var contextTokens: Int?
    public var contextWindow: Int?
    public var cost: Double?
    public var name: String?
    public var state: String?
    public var at: String?
}

public struct SessionOverlap: Codable, Hashable, Identifiable, Sendable {
    public var id: String { "\(sessionId ?? ""):\(title ?? "")" }
    public var sessionId: String?
    public var title: String?
    public var files: [String]?
    public var count: Int?

    enum CodingKeys: String, CodingKey {
        case sessionId = "id"
        case title, files, count
    }
}

public struct SessionNotice: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var level: String // info | warning | error
    public var text: String
    public var at: String?
    /// What details the notice has: "codex-config" for Codex's grouped config diagnostics (the session's `_codexDiag`).
    public var kind: String?
}

/// Codex CLI's startup diagnostics, as codex-runner.mjs groups them: every agent role with a missing file in one group,
/// each MCP server that did not start and each config entry Codex ignored its own.
public struct CodexDiagnostics: Codable, Hashable, Sendable {
    public var count: Int
    public var groups: [CodexDiagnosticGroup]?
    /// The config.toml to fix.
    public var config: String?
    public var summary: String?
    public var at: String?
}

public struct CodexDiagnosticGroup: Codable, Hashable, Sendable {
    public var kind: String // roles | mcp | config
    public var title: String
    public var detail: String?
    public var names: [String]?
    /// The folder the roles' files were expected in.
    public var path: String?
    /// The MCP server's name.
    public var name: String?
}

public struct RetryState: Codable, Hashable, Sendable {
    public var attempt: Int?
    public var maxAttempts: Int?
    public var delayMs: Int?
    public var error: String?
    public var at: String?
}

public struct OpenUrlPrompt: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var url: String
    public var title: String?
    public var instructions: String?
}

/// What /login reports while it runs: `phase` is choosing, starting, waiting or finishing; `progress` is OMP's latest
/// progress line; `instructions` what the provider says to do with its link.
public struct LoginProgress: Codable, Hashable, Sendable {
    public var provider: String?
    public var name: String?
    public var phase: String?
    public var message: String?
    public var instructions: String?
    public var progress: String?
}

public struct LoginNeeded: Codable, Hashable, Sendable {
    public var provider: String
    public var name: String
}

public struct AutoResumeWindow: Codable, Hashable, Sendable {
    public var at: String
}

public struct ConnectionResumeWindow: Codable, Hashable, Sendable {
    public var at: String
    public var attempt: Int?
}

public struct EditorTextPrompt: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var text: String
}

public struct RateLimitHint: Codable, Hashable, Sendable {
    public var waitMs: Int?
    public var until: String?
    public var provider: String?
    public var reason: String?
    public var remaining: Int?
}

public struct TodoPhase: Codable, Hashable, Identifiable, Sendable {
    public var id: String { name }
    public var name: String
    public var tasks: [TodoItem]

    public init(name: String, tasks: [TodoItem]) {
        self.name = name
        self.tasks = tasks
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.lenient(String.self, forKey: .name) ?? ""
        tasks = c.lossyArray(TodoItem.self, forKey: .tasks) ?? []
    }
}

public enum TodoStatus: String, Codable, Hashable, CaseIterable, Sendable {
    case pending
    case inProgress = "in_progress"
    case completed
    case abandoned
    case blocked

    /// A status this build does not know yet reads as pending rather than failing the plan.
    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TodoStatus(rawValue: raw) ?? .pending
    }

    public var label: String {
        switch self {
        case .pending: return String(localized: "Pending", bundle: .main)
        case .inProgress: return String(localized: "In Progress", bundle: .main)
        case .completed: return String(localized: "Completed", bundle: .main)
        case .abandoned: return String(localized: "Abandoned", bundle: .main)
        case .blocked: return String(localized: "Blocked", bundle: .main)
        }
    }
}

public struct TodoItem: Codable, Hashable, Identifiable, Sendable {
    public var id: String { "\(content):\(status.rawValue)" }
    public var content: String
    public var status: TodoStatus
    public var blocker: String?
    public var details: String?
    public var notes: [String]?

    public init(content: String, status: TodoStatus, blocker: String? = nil, details: String? = nil, notes: [String]? = nil) {
        self.content = content
        self.status = status
        self.blocker = blocker
        self.details = details
        self.notes = notes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        content = try c.decode(String.self, forKey: .content)
        status = c.lenient(TodoStatus.self, forKey: .status) ?? .pending
        blocker = c.lenient(String.self, forKey: .blocker)
        details = c.lenient(String.self, forKey: .details)
        notes = c.lenient([String].self, forKey: .notes)
    }
}

public struct ActivityResponse: Codable, Hashable, Sendable {
    public var activity: [ActivityItem]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        activity = c.lossyArray(ActivityItem.self, forKey: .activity) ?? []
    }
}

public struct ActivityItem: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var projectId: String?
    public var sessionId: String?
    public var text: String
    public var type: String // update | review | error | done | paused
    public var at: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        projectId = c.lenient(String.self, forKey: .projectId)
        sessionId = c.lenient(String.self, forKey: .sessionId)
        text = c.lenient(String.self, forKey: .text) ?? ""
        type = c.lenient(String.self, forKey: .type) ?? "update"
        at = c.lenient(String.self, forKey: .at) ?? ""
    }
}

public struct AutoShutdownError: Codable, Hashable, Sendable {
    public var message: String
    public var at: String?

    public init(message: String, at: String? = nil) {
        self.message = message
        self.at = at
    }
}

/// Also the state of "Restart companion when all work is done".
public struct AutoShutdownState: Codable, Hashable, Sendable {
    public var on: Bool
    public var firing: Bool?
    public var since: String?
    public var error: AutoShutdownError?
    public var busyCount: Int?

    enum CodingKeys: String, CodingKey {
        case on, firing, since, error, busyCount
    }

    public init(on: Bool, firing: Bool? = nil, since: String? = nil, error: AutoShutdownError? = nil, busyCount: Int? = nil) {
        self.on = on
        self.firing = firing
        self.since = since
        self.error = error
        self.busyCount = busyCount
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        on = try c.decode(Bool.self, forKey: .on)
        firing = try c.decodeIfPresent(Bool.self, forKey: .firing)
        since = try c.decodeIfPresent(String.self, forKey: .since)
        busyCount = try c.decodeIfPresent(Int.self, forKey: .busyCount)
        if let obj = try? c.decodeIfPresent(AutoShutdownError.self, forKey: .error) {
            error = obj
        } else if let str = try? c.decodeIfPresent(String.self, forKey: .error), !str.isEmpty {
            error = AutoShutdownError(message: str, at: nil)
        } else {
            error = nil
        }
    }
}

public struct BtwRecord: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var question: String
    public var answer: String
    public var status: String // running | complete | cancelled | error | interrupted
    public var error: String?
    public var createdAt: Double
    public var followUps: [BtwTurn]?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        question = c.lenient(String.self, forKey: .question) ?? ""
        answer = c.lenient(String.self, forKey: .answer) ?? ""
        status = c.lenient(String.self, forKey: .status) ?? "complete"
        error = c.lenient(String.self, forKey: .error)
        createdAt = c.lenient(Double.self, forKey: .createdAt) ?? 0
        followUps = c.lossyArray(BtwTurn.self, forKey: .followUps)
    }
}

public struct BtwTurn: Codable, Hashable, Identifiable, Sendable {
    public var id: String { "\(createdAt):\(question.prefix(24))" }
    public var question: String
    public var answer: String
    public var status: String
    public var error: String?
    public var createdAt: Double

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        question = c.lenient(String.self, forKey: .question) ?? ""
        answer = c.lenient(String.self, forKey: .answer) ?? ""
        status = c.lenient(String.self, forKey: .status) ?? "complete"
        error = c.lenient(String.self, forKey: .error)
        createdAt = c.lenient(Double.self, forKey: .createdAt) ?? 0
    }
}

// MARK: - Workspaces, History, Subagents & Files

public struct BrowseListing: Codable, Hashable, Sendable {
    public var path: String
    public var parent: String?
    public var isGit: Bool?
    /// How an isolated session would be kept apart here: "worktree" in a repository with a commit, else "copy".
    public var isolation: String?
    public var project: String?
    public var roots: [BrowseRoot]?
    public var recent: [BrowseRecent]?
    public var dirs: [BrowseEntry]
    public var files: [BrowseEntry]?
}

/// POST /api/mkdir: the folder just created.
public struct MakeDirectoryResponse: Codable, Hashable, Sendable {
    public var path: String
}

public struct BrowseRoot: Codable, Hashable, Identifiable, Sendable {
    public var id: String { path }
    public var path: String
    public var name: String
}

public struct BrowseRecent: Codable, Hashable, Identifiable, Sendable {
    public var id: String { path }
    public var path: String
    public var name: String
    public var lastUsed: String?
    public var project: String?
}

public struct BrowseEntry: Codable, Hashable, Identifiable, Sendable {
    public var id: String { path }
    public var name: String
    public var path: String
}

public struct FileSearchResponse: Codable, Hashable, Sendable {
    public var path: String
    public var files: [FileMatch]
    public var truncated: Bool?
}

public struct FileMatch: Codable, Hashable, Identifiable, Sendable {
    public var id: String { path }
    public var name: String
    public var rel: String
    public var path: String
}

public struct NativeSessionsResponse: Codable, Hashable, Sendable {
    public var dir: String?
    public var sessions: [NativeSessionSummary]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        dir = c.lenient(String.self, forKey: .dir)
        sessions = c.lossyArray(NativeSessionSummary.self, forKey: .sessions) ?? []
    }
}

public struct NativeSessionSummary: Codable, Identifiable, Hashable, Sendable {
    public var id: String { file }
    public var file: String
    public var title: String?
    public var named: Bool?
    public var cwd: String?
    public var sessionUUID: String?
    public var preview: String?
    public var model: String?
    public var thinking: String?
    public var updatedAt: String
    public var createdAt: String?
    public var parent: String?
    public var parentTitle: String?
    public var managedId: String?
    public var size: Int?
    /// "claude" for a Claude Code transcript (~/.claude/projects), "agy" for Antigravity CLI, "codex" for a Codex CLI
    /// rollout ($CODEX_HOME/sessions; `id` is its thread id); nil for OMP's own.
    public var engine: String?
    /// Open in Claude Code in a terminal right now (Claude Code rows only).
    public var live: ClaudeLive?

    enum CodingKeys: String, CodingKey {
        case file, title, named, cwd, sessionUUID = "id", preview, model, thinking, updatedAt, createdAt, parent, parentTitle, managedId, size, engine, live
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        file = try c.decode(String.self, forKey: .file)
        title = c.lenient(String.self, forKey: .title)
        named = c.lenientFlag(forKey: .named)
        cwd = c.lenient(String.self, forKey: .cwd)
        sessionUUID = c.lenient(String.self, forKey: .sessionUUID)
        preview = c.lenient(String.self, forKey: .preview)
        model = c.lenient(String.self, forKey: .model)
        thinking = c.lenient(String.self, forKey: .thinking)
        updatedAt = c.lenient(String.self, forKey: .updatedAt) ?? ""
        createdAt = c.lenient(String.self, forKey: .createdAt)
        parent = c.lenient(String.self, forKey: .parent)
        parentTitle = c.lenient(String.self, forKey: .parentTitle)
        managedId = c.lenient(String.self, forKey: .managedId)
        size = c.lenient(Int.self, forKey: .size)
        engine = c.lenient(String.self, forKey: .engine)
        live = c.lenient(ClaudeLive.self, forKey: .live)
    }

    public var panelKey: String { "f:\(file)" }
    public var isClaude: Bool { engine == ClaudeCode.engine }
    public var isAgy: Bool { engine == AntigravityCLI.engine }
    public var isCodex: Bool { engine == CodexCLI.engine }
}

public struct NativeSessionPreview: Codable, Hashable, Sendable {
    public var file: String
    public var engine: String?
    public var title: String?
    public var cwd: String?
    public var id: String?
    public var createdAt: String?
    public var updatedAt: String?
    public var preview: String?
    public var model: String?
    public var thinking: String?
    public var contextTokens: Int?
    public var messages: [TranscriptMessage]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        file = c.lenient(String.self, forKey: .file) ?? ""
        engine = c.lenient(String.self, forKey: .engine)
        title = c.lenient(String.self, forKey: .title)
        cwd = c.lenient(String.self, forKey: .cwd)
        id = c.lenient(String.self, forKey: .id)
        createdAt = c.lenient(String.self, forKey: .createdAt)
        updatedAt = c.lenient(String.self, forKey: .updatedAt)
        preview = c.lenient(String.self, forKey: .preview)
        model = c.lenient(String.self, forKey: .model)
        thinking = c.lenient(String.self, forKey: .thinking)
        contextTokens = c.lenient(Int.self, forKey: .contextTokens)
        messages = c.lossyArray(TranscriptMessage.self, forKey: .messages) ?? []
    }
}

/// A session a process outside the panel has open in a terminal: a Claude Code session (companion/claude/claude-live.mjs; GET
/// /api/claude-live) or an OMP session file (companion/omp/omp-live.mjs; GET /api/omp-live, `engine` "omp"); `live` on history
/// rows, `_cliLive` on panel sessions. Read-only here until taken over.
public struct ClaudeLive: Codable, Hashable, Sendable {
    /// "omp" for an OMP session, "agy" for Antigravity CLI, "codex" for Codex CLI; nil for Claude Code.
    public var engine: String?
    /// "busy" while its turn runs, "idle" otherwise.
    public var status: String
    public var since: String?
    public var pid: Int?
    public var name: String?
    public var startedAt: String?
    public var lastWrite: String?
    /// The tool it has been running for a while: it may wait for an approval in the terminal.
    public var pendingTool: String?
    /// "idle" (takes over once the turn ends), "running" or "error".
    public var takeover: String?
    public var takeoverError: String?
    /// On a panel session: the panel runs it too, so the transcript can fork.
    public var conflict: Bool?
    /// OMP: the terminal process's folder (macOS and Linux).
    public var cwd: String?
    /// OMP: which terminal process has the session is matched by start time, not certain; taking over names the PID.
    public var uncertain: Bool?
    /// OMP: the host could not list processes; the transcript was written just now. Taking over only opens it here.
    public var noProcess: Bool?

    enum CodingKeys: String, CodingKey {
        case engine, status, since, pid, name, startedAt, lastWrite, pendingTool, takeover, takeoverError, conflict, cwd, uncertain, noProcess
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = c.lenient(String.self, forKey: .status) ?? "idle"
        since = c.lenient(String.self, forKey: .since)
        pid = c.lenient(Int.self, forKey: .pid)
        name = c.lenient(String.self, forKey: .name)
        startedAt = c.lenient(String.self, forKey: .startedAt)
        lastWrite = c.lenient(String.self, forKey: .lastWrite)
        pendingTool = c.lenient(String.self, forKey: .pendingTool)
        takeover = c.lenient(String.self, forKey: .takeover)
        takeoverError = c.lenient(String.self, forKey: .takeoverError)
        conflict = c.lenientFlag(forKey: .conflict)
        engine = c.lenient(String.self, forKey: .engine)
        cwd = c.lenient(String.self, forKey: .cwd)
        uncertain = c.lenientFlag(forKey: .uncertain)
        noProcess = c.lenientFlag(forKey: .noProcess)
    }

    public var isBusy: Bool { status == "busy" }
    public var isOmp: Bool { engine == "omp" }
    /// The engine's name, for the texts that name what runs in the terminal.
    public var engineName: String {
        switch engine ?? "" {
        case "omp": return "OMP"
        case AntigravityCLI.engine: return "Antigravity CLI"
        case CodexCLI.engine: return "Codex CLI"
        default: return "Claude Code"
        }
    }
    public var isUncertain: Bool { uncertain == true }
    public var hasNoProcess: Bool { noProcess == true }
    public var takeoverQueued: Bool { takeover == "idle" }
}

/// GET /api/claude-live (by Claude Code session id) and GET /api/omp-live (by OMP session file): the terminal sessions.
public struct ClaudeLiveResponse: Codable, Hashable, Sendable {
    public var rev: Int
    public var sessions: [String: ClaudeLive]

    enum CodingKeys: String, CodingKey { case rev, sessions }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        rev = c.lenient(Int.self, forKey: .rev) ?? 0
        sessions = c.lenient([String: ClaudeLive].self, forKey: .sessions) ?? [:]
    }
}

/// POST /api/claude-sessions/takeover: the panel session (taken over now), or pending while it waits for the turn to end.
public struct ClaudeTakeoverResult: Decodable, Sendable {
    public var pending: Bool
    public var session: SessionSummary?

    enum CodingKeys: String, CodingKey { case pending }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pending = c.lenientFlag(forKey: .pending) ?? false
        session = pending ? nil : try SessionSummary(from: decoder)
    }
}

public struct SubagentInfo: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var agent: String?
    public var description: String?
    public var status: String
    public var sessionFile: String?
    public var remote: Bool?
    public var parentToolCallId: String?
    public var lastUpdate: Double?
    public var progress: [String: JSONValue]?
    public var thinking: String?
    public var startedAt: String?
    public var model: String?
    public var thinkingLevel: String?
    public var cost: Double?
    public var result: String?
    /// false for a Claude Code subagent: its headless mode cannot send a running subagent a message.
    public var steerable: Bool?

    public init(
        id: String,
        agent: String? = nil,
        description: String? = nil,
        status: String,
        sessionFile: String? = nil,
        remote: Bool? = nil,
        parentToolCallId: String? = nil,
        lastUpdate: Double? = nil,
        progress: [String: JSONValue]? = nil,
        thinking: String? = nil,
        startedAt: String? = nil,
        model: String? = nil,
        thinkingLevel: String? = nil,
        cost: Double? = nil,
        result: String? = nil,
        steerable: Bool? = nil
    ) {
        self.id = id
        self.agent = agent
        self.description = description
        self.status = status
        self.sessionFile = sessionFile
        self.remote = remote
        self.parentToolCallId = parentToolCallId
        self.lastUpdate = lastUpdate
        self.progress = progress
        self.thinking = thinking
        self.startedAt = startedAt
        self.model = model
        self.thinkingLevel = thinkingLevel
        self.cost = cost
        self.result = result
        self.steerable = steerable
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        agent = c.lenient(String.self, forKey: .agent)
        description = c.lenient(String.self, forKey: .description)
        status = c.lenient(String.self, forKey: .status) ?? ""
        sessionFile = c.lenient(String.self, forKey: .sessionFile)
        remote = c.lenientFlag(forKey: .remote)
        parentToolCallId = c.lenient(String.self, forKey: .parentToolCallId)
        lastUpdate = c.lenient(Double.self, forKey: .lastUpdate)
        progress = c.lenient([String: JSONValue].self, forKey: .progress)
        thinking = c.lenient(String.self, forKey: .thinking)
        startedAt = c.lenient(String.self, forKey: .startedAt)
        model = c.lenient(String.self, forKey: .model)
        thinkingLevel = c.lenient(String.self, forKey: .thinkingLevel)
        cost = c.lenient(Double.self, forKey: .cost)
        result = c.lenient(String.self, forKey: .result)
        steerable = c.lenientFlag(forKey: .steerable)
    }

    /// A value from the live progress record (Claude Code puts model, level, cost and timing there).
    func progressString(_ key: String) -> String? {
        guard let v = progress?[key]?.stringValue, !v.isEmpty else { return nil }
        return v
    }

    /// The model, from the field or the live progress record (`/history` sends `''` when there is none).
    var modelSelector: String? { (model?.isEmpty == false ? model : nil) ?? progressString("model") }

    /// The thinking level, never `thinking` (the subagent's thought text). `/history` sends `thinkingLevel: ''` when
    /// the level is unknown, so an empty one falls back to the progress record's `effort`.
    var effortLevel: String? { (thinkingLevel?.isEmpty == false ? thinkingLevel : nil) ?? progressString("effort") }

    func progressNumber(_ key: String) -> Double? { progress?[key]?.doubleValue }

    /// Sort order: running ones first, then the latest activity first.
    static func latestActivityFirst(_ a: SubagentInfo, _ b: SubagentInfo) -> Bool {
        if a.isActive != b.isActive { return a.isActive }
        let (x, y) = (a.lastUpdate ?? 0, b.lastUpdate ?? 0)
        return x == y ? a.id < b.id : x > y
    }

    public var isActive: Bool {
        let lower = status.lowercased()
        return lower.contains("run") || lower.contains("pend") || lower.contains("start") || lower.contains("queue")
    }
}

public struct BackgroundTask: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var order: Int?
    public var type: String?
    public var agent: String?
    public var title: String?
    public var task: String?
    public var intent: String?
    public var toolCallId: String?
    public var command: String?
    public var startedAt: String?
    public var finishedAt: String?
    public var durationMs: Int?
    public var status: String?
    public var output: String?
    public var transcript: String?
    public var model: String?
    public var thinking: String?
    public var summary: String?
    public var cost: Double?
    public var updatedAt: String?

    public init(
        id: String,
        order: Int? = nil,
        type: String? = nil,
        agent: String? = nil,
        title: String? = nil,
        task: String? = nil,
        intent: String? = nil,
        toolCallId: String? = nil,
        command: String? = nil,
        startedAt: String? = nil,
        finishedAt: String? = nil,
        durationMs: Int? = nil,
        status: String? = nil,
        output: String? = nil,
        transcript: String? = nil,
        model: String? = nil,
        thinking: String? = nil,
        summary: String? = nil,
        cost: Double? = nil,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.order = order
        self.type = type
        self.agent = agent
        self.title = title
        self.task = task
        self.intent = intent
        self.toolCallId = toolCallId
        self.command = command
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.durationMs = durationMs
        self.status = status
        self.output = output
        self.transcript = transcript
        self.model = model
        self.thinking = thinking
        self.summary = summary
        self.cost = cost
        self.updatedAt = updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        order = c.lenient(Int.self, forKey: .order)
        type = c.lenient(String.self, forKey: .type)
        agent = c.lenient(String.self, forKey: .agent)
        title = c.lenient(String.self, forKey: .title)
        task = c.lenient(String.self, forKey: .task)
        intent = c.lenient(String.self, forKey: .intent)
        toolCallId = c.lenient(String.self, forKey: .toolCallId)
        command = c.lenient(String.self, forKey: .command)
        startedAt = c.lenient(String.self, forKey: .startedAt)
        finishedAt = c.lenient(String.self, forKey: .finishedAt)
        durationMs = c.lenient(Int.self, forKey: .durationMs)
        status = c.lenient(String.self, forKey: .status)
        output = c.lenient(String.self, forKey: .output)
        transcript = c.lenient(String.self, forKey: .transcript)
        model = c.lenient(String.self, forKey: .model)
        thinking = c.lenient(String.self, forKey: .thinking)
        summary = c.lenient(String.self, forKey: .summary)
        cost = c.lenient(Double.self, forKey: .cost)
        updatedAt = c.lenient(String.self, forKey: .updatedAt)
    }
}

public struct BackgroundSubagentItem: Codable, Identifiable, Hashable, Sendable {
    public var id: String { file }
    public var name: String
    public var file: String
    public var size: Int?
    public var startedAt: String?
    public var updatedAt: String?
    public var model: String?
    public var thinking: String?
    public var preview: String?
    public var result: String?
    public var cost: Double?
    public var advisor: Bool?
}

public struct BackgroundLogFile: Codable, Identifiable, Hashable, Sendable {
    public var id: String { file }
    public var name: String
    public var file: String
    public var size: Int?
    public var updatedAt: String?
}

public struct BackgroundJob: Identifiable, Hashable, Sendable {
    public var id: String
    public var type: String
    public var agent: String?
    public var title: String
    public var task: String?
    public var intent: String?
    public var command: String?
    public var status: String // running | done | error | stale | cancelled
    public var transcript: String?
    public var logFile: String?
    public var model: String?
    public var thinking: String?
    public var cost: Double?
    public var durationMs: Int?
    public var output: String?
    public var summary: String?
    public var startedAt: String?
    public var finishedAt: String?
    public var updatedAt: String?
    public var liveAgent: SubagentInfo?

    public var isRunning: Bool { status == "running" }
    /// Claude Code subagents cannot be steered or messaged (send_task_message is unsupported); they can only be stopped.
    public var isSteerable: Bool { liveAgent?.steerable != false }
    /// The cost is the companion's estimate (Claude Code reports no per-subagent cost).
    public var isCostEstimated: Bool { liveAgent?.progress?["costEstimated"]?.boolValue == true }

    /// When it finished, or when it last did something. `startedAt` only counts when nothing better is known.
    var lastActivity: Date {
        if !isRunning, let end = SidebarLayoutHelper.parseISODate(finishedAt) { return end }
        let known: [Date?] = [
            SidebarLayoutHelper.parseISODate(updatedAt),
            liveAgent?.lastUpdate.map { Date(timeIntervalSince1970: $0 / 1000) }
        ]
        return known.compactMap { $0 }.max() ?? SidebarLayoutHelper.parseISODate(startedAt) ?? .distantPast
    }
}

public struct BackgroundViewResponse: Codable, Hashable, Sendable {
    public var dir: String?
    public var live: Bool?
    public var tasks: [BackgroundTask]?
    public var agents: [SubagentInfo]?
    public var subagents: [BackgroundSubagentItem]?
    public var jobs: [BackgroundLogFile]?

    public init(
        dir: String? = nil,
        live: Bool? = nil,
        tasks: [BackgroundTask]? = nil,
        agents: [SubagentInfo]? = nil,
        subagents: [BackgroundSubagentItem]? = nil,
        jobs: [BackgroundLogFile]? = nil
    ) {
        self.dir = dir
        self.live = live
        self.tasks = tasks
        self.agents = agents
        self.subagents = subagents
        self.jobs = jobs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        dir = c.lenient(String.self, forKey: .dir)
        live = c.lenientFlag(forKey: .live)
        tasks = c.lossyArray(BackgroundTask.self, forKey: .tasks)
        agents = c.lossyArray(SubagentInfo.self, forKey: .agents)
        subagents = c.lossyArray(BackgroundSubagentItem.self, forKey: .subagents)
        jobs = c.lossyArray(BackgroundLogFile.self, forKey: .jobs)
    }

    public func resolvedJobs(session: SessionSummary?) -> [BackgroundJob] {
        let isLive = live ?? (session != nil && session?.status != .paused && session?.status != .done)
        var mergedAgents = agents ?? []
        for reg in session?.subagentList ?? [] where !reg.id.isEmpty {
            if let idx = mergedAgents.firstIndex(where: { $0.id == reg.id }) {
                mergedAgents[idx].status = reg.status
                mergedAgents[idx].description = reg.description ?? mergedAgents[idx].description
                mergedAgents[idx].progress = reg.progress ?? mergedAgents[idx].progress
                mergedAgents[idx].thinking = reg.thinking ?? mergedAgents[idx].thinking
                if let file = reg.sessionFile, !file.isEmpty { mergedAgents[idx].sessionFile = file }
                if let at = reg.lastUpdate { mergedAgents[idx].lastUpdate = max(at, mergedAgents[idx].lastUpdate ?? 0) }
            } else {
                mergedAgents.append(reg)
            }
        }

        var result: [BackgroundJob] = (tasks ?? []).map { t in
            BackgroundJob(
                id: t.id,
                type: t.type ?? "task",
                agent: t.agent,
                title: t.title ?? t.id,
                task: t.task,
                intent: t.intent,
                command: t.command,
                status: t.status ?? "done",
                transcript: t.transcript?.isEmpty == false ? t.transcript : nil,
                logFile: nil,
                model: t.model?.isEmpty == false ? t.model : nil,
                thinking: t.thinking?.isEmpty == false ? t.thinking : nil,
                cost: t.cost,
                durationMs: t.durationMs,
                output: t.output,
                summary: t.summary,
                startedAt: t.startedAt,
                finishedAt: t.finishedAt,
                updatedAt: t.updatedAt,
                liveAgent: nil
            )
        }

        for a in mergedAgents {
            let low = a.status.lowercased()
            let mappedStatus: String
            if low.contains("run") || low.contains("pend") || low.contains("start") || low.contains("queue") {
                mappedStatus = "running"
            } else if low.contains("fail") || low.contains("error") || low.contains("abort") {
                mappedStatus = "error"
            } else if low.contains("stop") || low.contains("cancel") || low.contains("kill") {
                mappedStatus = "cancelled"
            } else if !a.status.isEmpty {
                mappedStatus = "done"
            } else {
                mappedStatus = "running"
            }

            if let idx = result.firstIndex(where: { $0.id == a.id }) {
                if mappedStatus == "running" && isLive { result[idx].status = "running" }
                result[idx].liveAgent = a
                if result[idx].transcript == nil, let sf = a.sessionFile, !sf.isEmpty { result[idx].transcript = sf }
                if result[idx].model == nil, let m = a.modelSelector { result[idx].model = m }
                if result[idx].thinking == nil, let th = a.effortLevel { result[idx].thinking = th }
            } else {
                result.append(BackgroundJob(
                    id: a.id,
                    type: "task",
                    agent: a.agent,
                    title: (a.description?.isEmpty == false ? a.description : nil) ?? a.id,
                    task: nil,
                    intent: nil,
                    command: nil,
                    // Claude Code's registry keeps finished subagents with their final status after the process is gone.
                    status: isLive || (a.steerable == false && !a.status.isEmpty && mappedStatus != "running") ? mappedStatus : "stale",
                    transcript: a.sessionFile?.isEmpty == false ? a.sessionFile : nil,
                    logFile: nil,
                    model: a.modelSelector,
                    thinking: a.effortLevel,
                    cost: (a.cost ?? 0) > 0 ? a.cost : a.progressNumber("cost"),
                    durationMs: mappedStatus == "running" ? nil : a.progressNumber("durationMs").map { Int($0) },
                    output: nil,
                    summary: (a.result?.isEmpty == false ? a.result : nil) ?? a.progressString("summary"),
                    startedAt: a.startedAt ?? a.progressString("startedAt"),
                    finishedAt: nil,
                    liveAgent: a
                ))
            }
        }

        for sub in subagents ?? [] where sub.advisor != true && !result.contains(where: { $0.id == sub.name }) {
            result.append(BackgroundJob(
                id: sub.name,
                type: "task",
                agent: "subagent",
                title: sub.name,
                task: nil,
                intent: nil,
                command: nil,
                status: "done",
                transcript: sub.file,
                logFile: nil,
                model: sub.model?.isEmpty == false ? sub.model : nil,
                thinking: sub.thinking?.isEmpty == false ? sub.thinking : nil,
                cost: sub.cost,
                durationMs: nil,
                output: nil,
                summary: sub.result,
                startedAt: sub.startedAt ?? sub.updatedAt,
                finishedAt: sub.updatedAt,
                liveAgent: nil
            ))
        }

        let logs = jobs ?? []
        for idx in result.indices {
            if let log = logs.first(where: { $0.name.hasPrefix(result[idx].id + ".") || $0.name == result[idx].id + ".async.log" }) {
                result[idx].logFile = log.file
            }
        }

        // Running ones first, then the latest activity first.
        return result.map { (job: $0, at: $0.lastActivity) }
            .sorted { a, b in
                if a.job.isRunning != b.job.isRunning { return a.job.isRunning }
                return a.at == b.at ? a.job.id < b.job.id : a.at > b.at
            }
            .map { $0.job }
    }
}

public struct SubagentTranscriptResponse: Codable, Hashable, Sendable {
    public var title: String?
    public var cwd: String?
    public var model: String?
    public var thinking: String?
    public var file: String
    public var result: String?
    public var active: Bool?
    public var updatedAt: String?
    public var messages: [TranscriptMessage]
    /// "claude" for a Claude Code subagent; steerable is false there (it can be stopped, not messaged).
    public var engine: String?
    public var steerable: Bool?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = c.lenient(String.self, forKey: .title)
        cwd = c.lenient(String.self, forKey: .cwd)
        model = c.lenient(String.self, forKey: .model)
        thinking = c.lenient(String.self, forKey: .thinking)
        file = c.lenient(String.self, forKey: .file) ?? ""
        result = c.lenient(String.self, forKey: .result)
        active = c.lenientFlag(forKey: .active)
        updatedAt = c.lenient(String.self, forKey: .updatedAt)
        messages = c.lossyArray(TranscriptMessage.self, forKey: .messages) ?? []
        engine = c.lenient(String.self, forKey: .engine)
        steerable = c.lenientFlag(forKey: .steerable)
    }
}

public struct LogResponse: Codable, Hashable, Sendable {
    public var file: String
    public var size: Int
    public var text: String
}

// MARK: - Commands, Models, Usage, Drafts & Enhance

public struct CommandsResponse: Codable, Hashable, Sendable {
    public var commands: [SlashCommandInfo]
}

public struct SlashCommandInfo: Codable, Identifiable, Hashable, Sendable {
    public var id: String { name }
    public var name: String
    public var description: String?
    public var aliases: [String]?
    public var hint: String?
    public var source: String?
    public var subcommands: [SlashSubcommandInfo]?
}

public struct SlashSubcommandInfo: Codable, Identifiable, Hashable, Sendable {
    public var id: String { name }
    public var name: String
    public var description: String?
    public var usage: String?
}

public struct ModelsResponse: Codable, Hashable, Sendable {
    public var models: [ModelEntry]
    public var roles: [String: String]?
    public var defaultThinking: String?
    public var thinkingLevels: [String]?
}

public struct ModelEntry: Codable, Identifiable, Hashable, Sendable {
    public var id: String { selector }
    public var selector: String
    public var provider: String
    public var modelId: String
    public var name: String
    public var reasoning: Bool?
    public var thinking: [String]?
    public var contextWindow: Int?
    public var fast: Bool?

    enum CodingKeys: String, CodingKey {
        case selector, provider, modelId = "id", name, reasoning, thinking, contextWindow, fast
    }
}

public struct ProviderUsageResponse: Codable, Hashable, Sendable {
    public var provider: String
    public var model: String
    public var providers: [ProviderUsageGroup]
    public var updatedAt: String?
}

public struct ProviderUsageGroup: Codable, Identifiable, Hashable, Sendable {
    public var id: String { provider }
    public var provider: String
    public var accounts: [UsageAccount]
    public var unavailable: String?
}

public struct UsageAccount: Codable, Identifiable, Hashable, Sendable {
    public var id: String { name }
    public var name: String
    public var fetchedAt: String?
    public var notes: [String]
    public var limits: [UsageLimit]
    public var unavailable: String?
}

public struct UsageLimit: Codable, Identifiable, Hashable, Sendable {
    public var id: String { "\(label):\(detail ?? "")" }
    public var label: String
    public var detail: String?
    public var fraction: Double?
    public var summary: String
    public var resetsAt: Double?
    public var resetLabel: String?
    public var notes: [String]
}

public struct DraftReadResponse: Codable, Hashable, Sendable {
    public var text: String
    public var at: Double?
    public var images: [DraftImageEntry]
    /// Present only when the draft holds PDFs.
    public var pdfs: [DraftPdfEntry]?
}

public struct DraftImageEntry: Codable, Hashable, Identifiable, Sendable {
    public var id: String { name }
    public var name: String
    public var mimeType: String?
    public var tokens: Int
    public var preview: String?
    public var image: ImagePart?
}

public struct ImagePart: Codable, Hashable, Sendable {
    public var type: String
    public var mimeType: String
    public var data: String
}

/// A PDF in a composer draft (`companion/media/pdfs.mjs` draftPdfs): `pdf` (`{type: "pdf", mimeType, data}`) is left out for
/// names the reader said it already has.
public struct DraftPdfEntry: Codable, Hashable, Identifiable, Sendable {
    public var id: String { name }
    public var name: String
    public var tokens: Int
    public var pages: Int?
    public var bytes: Int?
    public var title: String?
    public var pdf: ImagePart?
}

public struct DraftSaveResponse: Codable, Hashable, Sendable {
    public var key: String
    public var at: Double?
    public var images: [String]
    public var pdfs: [String]?
}

/// The companion's enhance modes (`ENHANCE_MODES` in companion/enhance/enhance-prompts.mjs). fast, full and max are a ladder for
/// software work; video, polish and 3d each focus on one kind of work.
/// Writing new tests and smoke runs are separate settings (`enhanceTests`, `enhanceSmoke`) shared by every mode;
/// `enhanceVideoReview` changes only video. An old companion's `notest` mode is `full` with tests off:
/// `EnhanceMode(rawValue:) ?? .full` reads it as `.full`.
public enum EnhanceMode: String, Codable, CaseIterable, Identifiable, Sendable {
    case fast
    case full
    case max
    case video
    case polish
    case threeD = "3d"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .fast: return String(localized: "Fast", bundle: .main)
        case .full: return String(localized: "Full spec", bundle: .main)
        case .max: return String(localized: "Max", bundle: .main)
        case .video: return String(localized: "Video", bundle: .main)
        case .polish: return String(localized: "Polish", bundle: .main)
        case .threeD: return String(localized: "3D", bundle: .main)
        }
    }

    public var subtitle: String {
        switch self {
        case .fast: return "Only the essential gaps, in every place it must reach"
        case .full: return "Fast plus the complete core flow and added features"
        case .max: return "Full spec plus distinctive features for open-ended products, UI/UX and games"
        case .video: return "A creative brief for code-driven video: art direction, motion and timing"
        case .polish: return "The most important friction in existing work, keeping its identity"
        case .threeD: return "Geometry, scale, materials, lighting and camera for a 3D asset or scene"
        }
    }
}

public struct EnhanceStartResponse: Codable, Hashable, Sendable {
    public var id: String
    public var model: String
    public var mode: String
}

public struct EnhanceStatusResponse: Codable, Hashable, Sendable {
    public var id: String
    public var status: String // running | done | error | cancelled
    public var step: String?
    public var model: String?
    public var mode: String?
    public var text: String?
    public var error: String?
}

// MARK: - Git, Worktrees, Tree & Session Command Responses

public struct WorktreeStatusResponse: Codable, Hashable, Sendable {
    public var root: String?
    public var cwd: String?
    public var exists: Bool?
    public var branch: String?
    public var base: String?
    public var ahead: Int?
    public var behind: Int?
    public var commits: [String]?
    public var dirty: Int?
    public var rootDirty: Int?
    public var remote: String?
    public var upstream: String?
    public var problem: String?
    /// "copy" for a folder copy; then the fields below describe it and the git ones above stay empty.
    public var mode: String?
    public var changed: [CopyChange]?
    public var counts: CopyCounts?
    /// Files the project folder changed since the copy (nil when not counted).
    public var rootChanged: Int?
    /// Applies that can still be undone.
    public var undo: Int?
}

/// A file a folder copy changed: op is create, modify or delete; conflict when the project folder changed it too.
public struct CopyChange: Codable, Hashable, Identifiable, Sendable {
    public var id: String { path }
    public var path: String
    public var op: String
    public var conflict: Bool?
}

public struct CopyCounts: Codable, Hashable, Sendable {
    public var create: Int?
    public var modify: Int?
    public var delete: Int?
    public var conflict: Int?
}

/// What a folder copy's apply, undo-apply or refresh did.
public struct CopyFinishResult: Codable, Hashable, Sendable {
    public var applied: Int?
    public var skipped: [String]?
    public var failed: [CopyFailure]?
    public var backup: String?
    public var restored: Int?
    public var pulled: Int?
    public var conflicts: [String]?
}

public struct CopyFailure: Codable, Hashable, Sendable {
    public var path: String
    public var reason: String?
}

/// GET /api/copy-estimate: what a folder copy of a folder would take.
public struct CopyEstimate: Codable, Hashable, Sendable {
    public var files: Int?
    public var bytes: Int64?
    public var partial: Bool?
    public var big: Bool?
}

public struct WorktreeFinishResponse: Codable, Hashable, Sendable {
    public var action: String?
    public var deleted: Bool?
    public var result: CopyFinishResult?
    public var mode: String?
    public var changed: [CopyChange]?
    public var counts: CopyCounts?
    public var rootChanged: Int?
    public var undo: Int?
    public var root: String?
    public var cwd: String?
    public var exists: Bool?
    public var branch: String?
    public var base: String?
    public var ahead: Int?
    public var behind: Int?
    public var commits: [String]?
    public var dirty: Int?
    public var rootDirty: Int?
    public var remote: String?
    public var upstream: String?
    public var problem: String?
}

/// What Delete conversation would remove and keep (`POST /api/sessions/delete`, preview), in the companion's words.
public struct DeleteConversationPlan: Codable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var engine: String?
    public var removes: [String]
    public var warnings: [String]
    public var keeps: [String]
}

/// Delete conversation's answer: pending while Windows still holds the session's worktree or folder copy.
public struct DeleteConversationResult: Codable, Hashable, Sendable {
    public var deleted: Bool
    public var id: String?
    public var pending: Bool?
}

public struct ChangesWorktreeResponse: Codable, Hashable, Sendable {
    public var cwd: String
    public var base: String
    public var baseLabel: String?
    public var untrackedOmitted: Int?
    public var files: [ToolFileDiff]
}

public struct GitLogResponse: Codable, Hashable, Sendable {
    public var cwd: String
    public var top: String
    public var branch: String
    public var head: String
    public var upstream: String
    public var ahead: Int
    public var behind: Int
    public var dirty: Int?
    public var commits: [GitCommitSummary]
    public var limit: Int
}

public struct GitCommitSummary: Codable, Identifiable, Hashable, Sendable {
    public var id: String { sha }
    public var sha: String
    public var short: String
    public var author: String
    public var date: String
    public var merge: Bool?
    public var subject: String
    public var session: Bool?
}

public struct GitCommitResponse: Codable, Hashable, Sendable {
    public var cwd: String
    public var top: String
    public var sha: String
    public var author: String
    public var date: String
    public var message: String
    public var files: [ToolFileDiff]
}

public struct BranchMessagesResponse: Codable, Hashable, Sendable {
    public var messages: [BranchMessageItem]
}

public struct BranchMessageItem: Codable, Identifiable, Hashable, Sendable {
    public var id: String { entryId }
    public var entryId: String
    public var text: String
}

public struct BranchResultResponse: Codable, Sendable {
    public var session: SessionSummary
    public var text: String
    public var images: [ImagePart]?
}

public struct TreeViewResponse: Codable, Hashable, Sendable {
    public var leafId: String?
    public var nodes: [TreeNodeItem]?
    public var truncated: Bool?
}

public struct TreeNodeItem: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var kind: String? // user | assistant | compaction | branch
    public var text: String?
    public var at: String?
    public var label: String?
    public var depth: Int?
    public var forks: Int?
    public var onPath: Bool?
}

public struct SessionStatsResponse: Codable, Hashable, Sendable {
    public var stats: [String: JSONValue]
}

public struct ExportHtmlResponse: Codable, Hashable, Sendable {
    public var name: String
    public var html: String
}

public struct LoginProvidersResponse: Codable, Hashable, Sendable {
    public var providers: [LoginProviderInfo]
}

public struct LoginProviderInfo: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var available: Bool
    public var authenticated: Bool
}

public struct PredictWordResponse: Codable, Hashable, Sendable {
    public var suffix: String?
}

public struct BtwResultResponse: Codable, Hashable, Sendable {
    public var record: BtwRecord?
}

public struct BtwHistoryResponse: Codable, Hashable, Sendable {
    public var records: [BtwRecord]
}

// MARK: - Settings, Admin, Spend, Plugins, MCP, Tools, Storage & Screen

public struct SettingsResponse: Codable, Hashable, Sendable {
    public var file: String?
    public var settings: [SettingItem]
    public var changed: String?
}

public struct SettingItem: Codable, Identifiable, Hashable, Sendable {
    public var id: String { key }
    public var key: String
    public var type: String // boolean | number | string | array | record | enum
    public var group: String
    public var options: [String]?
    public struct Choice: Codable, Hashable, Sendable {
        public var value: String
        public var label: String
    }
    public var choices: [Choice]?
    public var description: String
    public var sensitive: Bool
    public var value: JSONValue?
    public var isSet: Bool
    public var `default`: JSONValue?
    public var modified: Bool
}

public struct AdvisorConfigResponse: Codable, Hashable, Sendable {
    public var model: String
    public var source: String
    public var file: String?
    public var enabled: Bool
}

public struct PluginsResponse: Codable, Hashable, Sendable {
    public var plugins: [PluginItem]
    public var available: [AvailablePlugin]
}

public struct PluginItem: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var version: String?
    public var scope: String?
    public var enabled: Bool
    public var description: String?
}

public struct AvailablePlugin: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var description: String
}

public struct McpResponse: Codable, Hashable, Sendable {
    public var servers: [McpServerItem]
    public var userFile: String?
    public var projectConfig: Bool
    public var warnings: [String]
}

public struct McpServerItem: Codable, Identifiable, Hashable, Sendable {
    public var id: String { "\(project?.id ?? "user")|\(name)" }
    public var name: String
    public var enabled: Bool
    public var state: String // active | disabled | shadowed
    public var reason: String?
    public var transport: String // stdio | http
    public var source: McpSource
    public var writable: Bool
    public var project: McpProjectRef?
    public var command: String?
    public var args: [String]?
    public var cwd: String?
    public var url: String?
    public var env: [String]?
    public var headers: [String]?
    public var timeout: Int?
    public var instructions: Bool?
    public var auth: String?
    public var oauth: Bool?
}

public struct McpSource: Codable, Hashable, Sendable {
    public var provider: String
    public var providerName: String
    public var path: String?
    public var level: String?
}

public struct McpProjectRef: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var path: String?
}

public struct AccountsResponse: Codable, Hashable, Sendable {
    public var providers: [ProviderAccountGroup]
}

public struct ProviderAccountGroup: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var accounts: [String]
    public var selected: String?
}

/// GET /api/instance: the companion's id for this run (a new one after a restart or an app update) and the desktop
/// app's version (empty when the companion runs from start.bat).
public struct InstanceResponse: Codable, Hashable, Sendable {
    public var instance: String
    public var appVersion: String?
}

/// POST /api/app-update: what the desktop app's update check found. `downloading`/`installing` means the app restarts
/// into `version`; `up-to-date` names the `current` one; `error` carries the shell's title and advice.
public struct AppUpdateResponse: Codable, Hashable, Sendable {
    public var state: String
    public var version: String?
    public var current: String?
    public var error: AppUpdateError?
}

public struct AppUpdateError: Codable, Hashable, Sendable {
    public var title: String?
    public var advice: String?
}

public struct UpdateStateResponse: Codable, Hashable, Sendable {
    public var status: String // idle | running | done | error
    public var startedAt: String?
    public var finishedAt: String?
    public var result: JSONValue?
    public var output: String?
    public var error: String?
}

public struct SpendResponse: Codable, Hashable, Sendable {
    public var rows: [SpendRow]
    public var syncing: Bool
    public var syncError: String?
}

public struct SpendRow: Codable, Hashable, Identifiable, Sendable {
    public var id: String { "\(at):\(model)" }
    public var at: String
    public var model: String
    public var cost: Double

    private enum CodingKeys: String, CodingKey { case at, model, cost }

    public init(at: String, model: String, cost: Double) {
        self.at = at
        self.model = model
        self.cost = cost
    }

    /// `at` is the hour bucket in epoch milliseconds, a JSON number (OMP's stats.db and the companion's ledger); a string is
    /// read as is.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let ms = try? c.decode(Int64.self, forKey: .at) { at = String(ms) }
        else if let ms = try? c.decode(Double.self, forKey: .at) { at = String(Int64(ms)) }
        else { at = try c.decode(String.self, forKey: .at) }
        model = try c.decode(String.self, forKey: .model)
        cost = c.lenient(Double.self, forKey: .cost) ?? 0
    }
}

public struct CliPollResponse: Codable, Hashable, Sendable {
    public var tools: [String: CliToolCatalogEntry]?
    public var jobs: [CliJob]
}

public struct CliToolCatalogEntry: Codable, Hashable, Sendable {
    public var title: String
    public var description: String
    public var actions: [String: CliToolAction]
}

public struct CliToolAction: Codable, Hashable, Sendable {
    public var label: String
    public var cwd: String?
    public var confirm: String?
    public var confirmIf: String?
    public var command: String
    public var fields: [CliToolField]
}

public struct CliToolField: Codable, Identifiable, Hashable, Sendable {
    public var id: String { name }
    public var name: String
    public var type: String // bool | text | int | select | model | dir | session | list
    public var label: String
    public var placeholder: String?
    public var pattern: String?
    public var options: [String]?
    public var required: Bool?
    public var `default`: JSONValue?
    public var min: Int?
    public var max: Int?
    public var flag: String?
}

public struct CliJob: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var tool: String?
    public var action: String?
    public var command: String?
    public var cwd: String?
    public var status: String // running | done | error
    public var output: String?
    public var exitCode: Int?
    public var startedAt: String?
    public var finishedAt: String?
    public var stopped: Bool?
    public var rev: Int?
    public var unchanged: Bool?
}

public struct StorageResponse: Codable, Hashable, Sendable {
    public var job: StorageJob?
    public var scannedAt: String?
    public var worktrees: [StorageWorktree]
    public var orphans: [StorageOrphan]
    public var locations: [StorageLocation]
    public var results: [StorageActionResult]
    /// Which job produced `results`: "remove" or "clean" ("scan" leaves them empty).
    public var resultsOf: String?
    /// Archived sessions with a worktree the last scan has no row for: Remove all archived checks and removes them too.
    public var unscanned: [StorageUnscanned]?
    public var error: String?
    /// POST /api/storage/clear-attachments only: how many PDF/video attachments it deleted and the bytes freed.
    public var cleared: StorageCleared?
}

public struct StorageCleared: Codable, Hashable, Sendable {
    public var count: Int
    public var freed: Int64
}

public struct StorageJob: Codable, Hashable, Sendable {
    public var kind: String?
    public var total: Int?
    public var done: Int?
    public var startedAt: String?
}

public struct StorageUnscanned: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var title: String?
    public var branch: String?
    public var copy: Bool?
}

public struct StorageWorktree: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var title: String?
    public var project: String?
    public var cwd: String?
    public var branch: String?
    public var status: String?
    public var archived: Bool?
    public var hidden: Bool?
    public var busy: Bool?
    public var exists: Bool?
    public var base: String?
    public var ahead: Int?
    public var behind: Int?
    public var dirty: Int?
    public var problem: String?
    public var error: String?
    public var bytes: Int64?
    public var tracked: Int64?
    public var linked: Int64?
    public var safe: Bool?
    /// What removing it would lose, one phrase each (uncommitted changes, commits not in the base branch…); empty when nothing.
    public var lost: [String]?
    /// "copy" for a folder copy (dirty then counts its changes not applied to the folder).
    public var mode: String?
    public var copyOf: String?
    public var conflicts: Int?
}

public struct StorageOrphan: Codable, Identifiable, Hashable, Sendable {
    public var id: String { dir }
    public var dir: String
    public var name: String?
    public var kind: String?
    public var sessionId: String?
    public var title: String?
    public var root: String?
    public var branch: String?
    public var dirty: Int?
    public var bytes: Int64?
    public var tracked: Int64?
    public var linked: Int64?
}

public struct StorageLocation: Codable, Identifiable, Hashable, Sendable {
    public var id: String { key ?? label }
    public var key: String?
    public var label: String
    public var path: String?
    public var group: String?
    public var cap: Int64?
    public var bytes: Int64?
    public var tracked: Int64?
    public var linked: Int64?
    public var missing: Bool?
    /// The attachments folder: POST /api/storage/clear-attachments empties it.
    public var clearable: Bool?
}

/// One item of the last removal or cleanup. ok: it went (freed: bytes, null when never measured). skipped: kept
/// because removing it would lose `lost` (remove again with confirm to take it anyway). Otherwise `error` is a real failure.
public struct StorageActionResult: Codable, Identifiable, Hashable, Sendable {
    public var id: String { key ?? "" }
    public var key: String?
    public var title: String?
    public var branch: String?
    public var copy: Bool?
    public var orphan: Bool?
    public var ok: Bool?
    public var freed: Int64?
    public var skipped: Bool?
    public var lost: [String]?
    public var bytes: Int64?
    public var error: String?
}

public struct ScreenInfoResponse: Codable, Hashable, Sendable {
    public var supported: Bool
    public var enabled: Bool
    public var desktop: Bool?
    public var viewer: ScreenViewerInfo?
}

public struct ScreenViewerInfo: Codable, Hashable, Sendable {
    public var address: String?
    public var since: String?
    /// What the PC reports about input for this viewer: the desktop state and the window in front, when it refuses
    /// remote input (runs as administrator, or a protected app such as an antivirus prompt).
    public var input: ScreenViewerInput?
}

public struct ScreenViewerInput: Codable, Hashable, Sendable {
    /// normal, locked, secure (administrator prompt, sign-in) or saver.
    public var desktop: String?
    public var blocked: ScreenBlockedWindow?
}

public struct ScreenBlockedWindow: Codable, Hashable, Sendable {
    public var app: String?
    public var title: String?
    /// elevated or protected.
    public var reason: String?
}

public struct ScreenTicketResponse: Codable, Hashable, Sendable {
    public var ticket: String
}

public struct TailscaleInfoResponse: Codable, Hashable, Sendable {
    public var port: Int?
    public var host: String?
    public var tailscale: TailscaleSelfInfo?
    public var tailnetUrls: [String]
    public var lanUrls: [String]
}

public struct TailscaleSelfInfo: Codable, Hashable, Sendable {
    public var name: String?
    public var ips: [String]?
}

public struct APIErrorBody: Codable, Sendable {
    public var code: String?
    public var error: String?
}

public struct OpenTerminalResponse: Codable, Hashable, Sendable {
    public var path: String
}

public struct OpenFileResponse: Codable, Hashable, Sendable {
    public var path: String
    public var editor: String
}

public struct OkResponse: Codable, Hashable, Sendable {
    public var ok: Bool?
}
