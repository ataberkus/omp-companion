import Foundation
import Network
import Observation
import os
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

public enum HostReachability: Equatable, Sendable {
    case unknown
    case checking
    case reachable(latencyMs: Int)
    case unreachable(String)
}

public enum ConnectionStatus: Equatable, Sendable {
    case disconnected
    case connecting
    case connected
    case offline(cachedAt: Date?, errorMessage: String, errorKind: TailscaleErrorKind)
    case error(errorMessage: String, errorKind: TailscaleErrorKind)

    public var isOnline: Bool {
        if case .connected = self { return true }
        return false
    }

    public var isOfflineReadOnly: Bool {
        if case .offline = self { return true }
        return false
    }
}

/// A toast's one action, Undo after a swipe. Equal by id: the closure itself cannot be compared.
public struct AppToastAction: Equatable, Sendable {
    public let id = UUID()
    public let title: String
    public let run: @MainActor @Sendable () -> Void

    public init(title: String, run: @escaping @MainActor @Sendable () -> Void) {
        self.title = title
        self.run = run
    }

    public static func == (lhs: AppToastAction, rhs: AppToastAction) -> Bool { lhs.id == rhs.id }
}

public struct AppToast: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let message: String
    public let isError: Bool
    public let action: AppToastAction?

    public init(message: String, isError: Bool = false, action: AppToastAction? = nil) {
        self.message = message
        self.isError = isError
        self.action = action
    }
}

private struct NativePreviewCacheEntry {
    let updatedAt: String
    let preview: NativeSessionPreview
    let storedAt: Date
}

private struct UILocalOverride: Equatable {
    var value: [String]
    var updatedAt: Date
    var seq: UInt64
}

private struct PriorSessionAttention {
    var status: SessionStatus
    var uiRequestCount: Int
    var workFinishedAt: String?
}
@Observable
@MainActor
public final class AppStore {
    // MARK: - Persistence & Dependencies
    private let credentialStore: CredentialStore
    private let offlineCache: OfflineCache
    private let urlSession: URLSession
    /// Where hosts, the active host and the theme persist; tests pass an isolated suite.
    private let defaults: UserDefaults
    private let syncReducer = SyncDeltaReducer()

    public let biometricLock = BiometricLock()
    public let notificationManager = NotificationManager()
    private let sessionActivities = SessionActivities()
    /// The live voice call on this phone's microphone and speaker, if any.
    public let liveAudio = LiveAudioCall()
    /// Messages written while the PC was unreachable, sent by `flushOutbox` once it answers.
    public let promptOutbox: PromptOutbox

    // MARK: - Host & Connection State
    public private(set) var hosts: [HostProfile] = []
    public private(set) var activeHostID: UUID?
    public private(set) var reachabilityByHost: [UUID: HostReachability] = [:]
    public private(set) var connectionStatus: ConnectionStatus = .disconnected
    public private(set) var lastTailscaleInfo: TailscaleInfoResponse?
    public private(set) var isInitialLoading: Bool = false

    // MARK: - Companion State
    public private(set) var snapshot: StoreSnapshot = StoreSnapshot()
    public private(set) var activityItems: [ActivityItem] = []
    public private(set) var cachedDiffsBySession: [String: ChangesWorktreeResponse] = [:]
    public private(set) var availableModels: [ModelEntry] = []
    /// GET /api/claude: the Claude Code CLI and Settings › Claude Code (nil until read; New session and Claude Code sessions read it).
    public private(set) var claudeStatus: ClaudeStatus?
    /// GET /api/agy: the Antigravity CLI (`agy`) and Settings › Antigravity CLI.
    public private(set) var agyStatus: AgyStatus?
    /// GET /api/codex: the Codex CLI (`codex`), its models and Settings › Codex CLI (nil until read).
    public private(set) var codexStatus: CodexStatus?
    public private(set) var modelRoles: [String: String] = [:]
    public private(set) var defaultThinking: String?
    public private(set) var thinkingLevels: [String] = ["off", "minimal", "low", "medium", "high", "xhigh"]
    public private(set) var commandsBySession: [String: [SlashCommandInfo]] = [:]
    public private(set) var commandsByPath: [String: [SlashCommandInfo]] = [:]
    public private(set) var cachedToolImages: [String: Data] = [:]
    public private(set) var nativeSessions: [NativeSessionSummary] = []
    public private(set) var nativeSessionsDir: String?
    public private(set) var isLoadingNativeSessions: Bool = false
    /// Why the last history refresh failed; nil once one succeeds.
    public private(set) var nativeSessionsError: String?
    public private(set) var advisorConfig: AdvisorConfigResponse?
    public private(set) var unseenSessionIDs: Set<String> = []

    // MARK: - Navigation & Sheet State
    var searchTarget: MessageHit?
    public var selectedSessionID: String? {
        didSet {
            if searchTarget?.sessionId != selectedSessionID { searchTarget = nil }
            if sessionLanding?.sessionID != selectedSessionID { sessionLanding = nil }
            // Remembered per host for the next launch. A host switch clears the selection; that must not forget it.
            if let selectedSessionID, let hostID = activeHost?.id {
                defaults.set(selectedSessionID, forKey: Self.lastSessionDefaultsPrefix + hostID.uuidString)
            }
        }
    }
    public var selectedProjectID: String?
    public var selectedSessionTab: SessionInspectorTab = .chat {
        didSet { defaults.set(selectedSessionTab.rawValue, forKey: Self.lastInspectorTabDefaultsKey) }
    }
    public var isDetailActiveOnCompact: Bool = false {
        didSet { defaults.set(isDetailActiveOnCompact, forKey: Self.lastDetailOpenDefaultsKey) }
    }
    /// The phone tab or iPad sidebar place. The Activity, History, Workspaces and Settings flags below open it.
    public var section: AppSection {
        didSet {
            defaults.set(section.rawValue, forKey: AppSection.defaultsKey)
            // Leaving Sessions before its tab showed cancels a detail push still waiting for it.
            if section != .sessions { pendingCompactDetailPush = false }
        }
    }
    /// A session opened from another phone tab: its detail is pushed once the Sessions tab is on screen
    /// (`presentPendingSessionDetail`). Pushing onto the Sessions NavigationStack in the same update that switches to its
    /// tab (often while the sheet the session came from is still going away) left an empty screen with only the title.
    @ObservationIgnored private var pendingCompactDetailPush = false
    /// Compact or comfortable lists, transcript and tool cards; compact unless changed.
    public var density: OMPDensity {
        didSet { defaults.set(density.rawValue, forKey: OMPDensity.defaultsKey) }
    }
    public var isShortcutsPresented: Bool = false
    /// Set by the root view: true while the phone tab bar is the navigation (compact width). Opening a session from another
    /// tab then switches to Sessions; in the iPad split view the detail column shows it without moving the sidebar.
    public var usesTabNavigation: Bool = false
    /// Sessions hidden by a swipe whose hide waits out its Undo toast (the server cannot un-hide a session).
    public private(set) var pendingHideSessionIDs: Set<String> = []
    @ObservationIgnored private var pendingHideTasks: [String: Task<Void, Never>] = [:]
    /// Hosts whose remembered session was already restored this launch.
    @ObservationIgnored private var restoredSessionHosts: Set<UUID> = []
    /// The inspector tab and phone detail state the last launch left, read once at init.
    @ObservationIgnored private var launchInspectorTab: SessionInspectorTab?
    @ObservationIgnored private var launchDetailOpen: Bool
    /// When the last poll reply arrived (a 304 counts); nil before the first one for this host.
    public private(set) var lastSyncAt: Date?
    /// Sessions that need a look (input, review, error) or changed since last seen: the Sessions tab and sidebar badge.
    public var attentionCount: Int {
        snapshot.sessions.reduce(0) { n, s in
            guard s.hidden != true, !pendingHideSessionIDs.contains(s.id) else { return n }
            return (s.needsAttention || unseenSessionIDs.contains(s.id)) ? n + 1 : n
        }
    }
    public var isQuickStartPresented: Bool = false
    public var quickStartInitialPath: String?
    /// Text New Session opens with, typed in the inbox's field.
    var quickStartInitialPrompt: String?
    /// The inbox field's text. Held here so it outlives the list, and until a session starts with it.
    var newSessionDraft: String = ""
    /// The inbox field's height, which toasts stay above. Zero while it is not shown.
    var newSessionDockHeight: CGFloat = 0
    /// Set when an inbox row opens a session at a certain place; that screen clears it once there.
    var sessionLanding: SessionLanding?
    /// A session whose Changes view should open on the Copy or Worktree section.
    public var openCopyFinishFor: String?
    public var isQuickSwitcherPresented: Bool = false
    public var isHostSwitcherPresented: Bool = false
    public var isAddHostPresented: Bool = false
    public var isActivityPresented: Bool = false
    public var isHistoryPresented: Bool = false
    public var isWorkspacesPresented: Bool = false
    public var isSettingsPresented: Bool = false
    public var settingsInitialSection: String?
    public var selectedNativeSessionFile: String?
    public var pendingPairingPayload: PairingPayload?
    public var toast: AppToast?

    public var themePreference: ThemePreference {
        didSet {
            defaults.set(themePreference.rawValue, forKey: Self.themeDefaultsKey)
        }
    }

    // MARK: - Private Polling Runtime
    private var scenePhase: ScenePhase = .active
    private var wasBackgrounded = false
    private var pollTask: Task<Void, Never>?
    private var stateStream: StateStream?
    private(set) var hostProtocol = HostProtocol()
    var isStreaming: Bool { stateStream != nil }
    /// Waits for a restarted or updated companion on GET /api/instance (waitForNewInstance).
    private var instanceWaitTask: Task<Void, Never>?
    private var lastEtag: String?
    private var nativeSessionsEtag: String?
    /// Incremented by every poll and every local change to the store; a poll reply is applied only if it is still the newest.
    private var pollGeneration: UInt64 = 0
    private var nativeSessionsGeneration: UInt64 = 0
    public private(set) var hasLoadedNativeSessions = false
    private var nativePreviewCache: [String: NativePreviewCacheEntry] = [:]
    private var lastCacheSaveAt: Date = .distantPast
    public private(set) var hasReceivedLiveSnapshotForHost = false
    /// Pending group-order changes, by engine filter (`all` / `omp` / `claude`): each filter has its own order.
    private var localGroupOrderOverrides: [String: UILocalOverride] = [:]
    private var localCollapsedOverride: UILocalOverride?
    private var uiMutationSeq: UInt64 = 0
    private var priorSessionAttention: [String: PriorSessionAttention] = [:]
    private var lastActivityFetchAt: Date = .distantPast
    private var lastNativeSessionsFetchAt: Date = .distantPast
    private var priorDroppedSteerIds: Set<String> = []
    private var toastDismissTask: Task<Void, Never>?
    /// When failOver last tried a host's other addresses.
    private var lastFailoverAt: [UUID: Date] = [:]
    /// bootstrap() is running, or found the app Face ID–locked and waits for the unlock to run again.
    private var bootstrapInProgress = false
    private var bootstrapAwaitingUnlock = false
    /// Polls in a row that failed (reset by any reply, a 304 included): the poll loop backs off on them like the web
    /// dashboard, min(30 s, 2^failures s), instead of hitting an unreachable PC every 1.2–4.5 s.
    private var consecutivePollFailures = 0
    /// `flushOutbox` is sending; another trigger meanwhile is a no-op.
    private var isFlushingOutbox = false
    @ObservationIgnored private var outboxRetry: Task<Void, Never>?
    private var outboxRetrySeconds = 1
    /// Reports network changes (NWPathMonitor); the last path seen, nil before the first report.
    private let pathMonitor = NWPathMonitor()
    private var lastNetworkPath: (satisfied: Bool, interfaces: [String])?

    static let hostsDefaultsKey = "omp.hosts.v1"
    static let activeHostDefaultsKey = "omp.activeHostID.v1"
    static let themeDefaultsKey = "omp.themePreference.v1"
    /// Prefix of a local composer draft's key, followed by `<hostID>.<sessionID>` (`LocalComposerDraft`).
    static let localDraftDefaultsPrefix = "omp.localDraft.v1."
    /// Prefix of a composer's enhance kept on the phone, followed by `<hostID>.<scope>` (`PendingEnhance`).
    static let pendingEnhanceDefaultsPrefix = "omp.enhance.v1."
    static let lastSessionDefaultsPrefix = "omp.last.session."
    static let lastInspectorTabDefaultsKey = "omp.last.inspectorTab"
    static let lastDetailOpenDefaultsKey = "omp.last.detailOpen"

    public init(
        credentialStore: CredentialStore = KeychainStore(),
        offlineCache: OfflineCache = OfflineCache(),
        urlSession: URLSession = CompanionClient.defaultURLSession(),
        defaults: UserDefaults = .standard,
        outboxDirectory: URL? = nil
    ) {
        self.credentialStore = credentialStore
        self.offlineCache = offlineCache
        self.urlSession = urlSession
        self.defaults = defaults
        self.promptOutbox = PromptOutbox(directory: outboxDirectory)
        if let rawTheme = defaults.string(forKey: Self.themeDefaultsKey),
           let pref = ThemePreference(rawValue: rawTheme) {
            self.themePreference = pref
        } else {
            self.themePreference = .dark
        }
        self.section = defaults.string(forKey: AppSection.defaultsKey).flatMap(AppSection.init(rawValue:)) ?? .sessions
        self.density = defaults.string(forKey: OMPDensity.defaultsKey).flatMap(OMPDensity.init(rawValue:)) ?? .compact
        // Read before a host switch resets them: restoreLastSessionIfNeeded reopens the last session as it was left.
        self.launchInspectorTab = defaults.string(forKey: Self.lastInspectorTabDefaultsKey).flatMap(SessionInspectorTab.init(rawValue:))
        self.launchDetailOpen = defaults.bool(forKey: Self.lastDetailOpenDefaultsKey)
        loadSavedHosts()

        notificationManager.onRoute = { [weak self] target in
            self?.pendingNotification = target
            self?.routeNotificationIfReady()
        }

        // Face ID lock: nothing is fetched while locked. Unlocking runs a bootstrap that waited on it, or resumes polling.
        biometricLock.onLockChanged = { [weak self] locked in
            guard let self else { return }
            if locked {
                self.stopPolling()
            } else if self.bootstrapInProgress {
                // bootstrap() unlocked it and carries on itself (hydrating the cache before the first poll).
            } else if self.bootstrapAwaitingUnlock {
                self.bootstrapAwaitingUnlock = false
                Task { await self.bootstrap() }
            } else if self.activeHost != nil, self.scenePhase == .active {
                self.startPolling()
                self.routeNotificationIfReady()
            }
        }
        // Local notifications show no session title or detail while the Face ID lock is on.
        notificationManager.redactsContent = { [weak self] in self?.biometricLock.isEnabled ?? false }
        // Apple push: registrations follow the in-app notifications switch and the Face ID lock (generic alerts while on).
        notificationManager.onEnabledChanged = { [weak self] in self?.syncPushRegistration() }
        biometricLock.onEnabledChanged = { [weak self] _ in self?.syncPushRegistration() }
        // In the foreground the active host is polled, and evaluateTransitions already reported its sessions.
        notificationManager.coversRemoteNotifications = { [weak self] hostID in
            guard let self else { return false }
            return self.scenePhase == .active && self.activeHost?.id == hostID && self.pollTask != nil
        }

        // The network came back or changed (Wi-Fi ↔ cellular, a VPN such as Tailscale up): sync at once rather than at
        // the end of a backoff, and let failOver try the other addresses right away.
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            let interfaces = path.availableInterfaces.map(\.name)
            Task { @MainActor in self?.networkPathChanged(satisfied: satisfied, interfaces: interfaces) }
        }
        pathMonitor.start(queue: DispatchQueue(label: "dev.omp.companion.network"))
    }

    deinit {
        pathMonitor.cancel()
    }

    // MARK: - Derived Accessors

    public var activeHost: HostProfile? {
        guard let activeHostID else { return hosts.first }
        return hosts.first(where: { $0.id == activeHostID }) ?? hosts.first
    }

    public var selectedSession: SessionSummary? {
        guard let id = selectedSessionID else { return nil }
        return snapshot.sessions.first(where: { $0.id == id })
    }
    public var isOfflineReadOnly: Bool {
        connectionStatus.isOfflineReadOnly
    }

    /// The PC gave this device read access only: it shows sessions and offers nothing that changes one.
    var isReadOnlyDevice: Bool { hostProtocol.readOnly }

    public var canPerformMutatingActions: Bool {
        !hostProtocol.readOnly && connectionStatus.isOnline
    }

    /// The composer takes a message: sent at once while connected, otherwise held in `promptOutbox` until the PC answers.
    /// Not while the PC refuses this phone (wrong token or password) or answers with errors: nothing queued would go through.
    public var canComposePrompts: Bool {
        guard !hostProtocol.readOnly, activeHost != nil else { return false }
        switch connectionStatus {
        case .connected, .connecting:
            return true
        case .offline(_, _, let kind):
            return !kind.isAuthFailure
        case .error(_, let kind):
            return kind.isConnectivityFailure
        case .disconnected:
            return false
        }
    }

    @ObservationIgnored public var confirmBudget: (@MainActor @Sendable (String) async -> Bool)?
    public var activeClient: CompanionClient? {
        guard let host = activeHost else { return nil }
        let token = (try? credentialStore.loadSecret(for: host.id)) ?? ""
        var client = CompanionClient(host: host, token: token, session: urlSession)
        client.replyGeneration = syncReducer.generation
        client.confirmBudget = { [weak self] path, reason in
            guard let self, self.activeHostID == host.id, self.scenePhase == .active, !self.isLockedOut,
                  let ask = self.confirmBudget else { return false }
            let id = path.split(separator: "/").dropFirst(2).first.map(String.init)
            let title = self.snapshot.sessions.first { $0.id == id }?.title
            let context = title ?? (path == "/api/quick-start" ? "New session" : path)
            guard await ask("\(host.name) · \(context)\n\(reason)\n\nAllow this request to incur additional costs?") else { return false }
            return self.activeHostID == host.id && self.scenePhase == .active && !self.isLockedOut
        }
        return client
    }

    public func client(for hostID: UUID) -> CompanionClient? {
        guard let host = hosts.first(where: { $0.id == hostID }) else { return nil }
        let token = (try? credentialStore.loadSecret(for: host.id)) ?? ""
        return CompanionClient(host: host, token: token, session: urlSession)
    }

    public func secret(for hostID: UUID) -> String? {
        try? credentialStore.loadSecret(for: hostID)
    }

    public var visibleSessions: [SessionSummary] {
        let archivedSet = Set(snapshot.archived.compactMap { $0.hasPrefix("s:") ? String($0.dropFirst(2)) : nil })
        return snapshot.sessions.filter { $0.hidden != true && !archivedSet.contains($0.id) }
    }

    public var attentionSessions: [SessionSummary] {
        let projectsByID = Dictionary(snapshot.projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return snapshot.sessions.filter { s in
            guard s.hidden != true else { return false }
            let proj = s.projectId.flatMap { projectsByID[$0] }
            return needsYou(s, project: proj)
        }
    }

    public var pinnedSessions: [SessionSummary] {
        let pinnedIds = Set(snapshot.pinned.compactMap { $0.hasPrefix("s:") ? String($0.dropFirst(2)) : nil })
        let archivedSet = Set(snapshot.archived.compactMap { $0.hasPrefix("s:") ? String($0.dropFirst(2)) : nil })
        return snapshot.sessions.filter { $0.hidden != true && !archivedSet.contains($0.id) && pinnedIds.contains($0.id) }
    }

    public var archivedSessions: [SessionSummary] {
        let archivedSet = Set(snapshot.archived.compactMap { $0.hasPrefix("s:") ? String($0.dropFirst(2)) : nil })
        return snapshot.sessions.filter { archivedSet.contains($0.id) }
    }

    public func isPinned(_ session: SessionSummary) -> Bool {
        snapshot.pinned.contains(session.panelKey)
    }

    public func isArchived(_ session: SessionSummary) -> Bool {
        snapshot.archived.contains(session.panelKey)
    }

    public func project(for session: SessionSummary) -> WorkspaceProject? {
        guard let pid = session.projectId else { return nil }
        return snapshot.projects.first(where: { $0.id == pid })
    }

    public var visibleProjects: [WorkspaceProject] {
        snapshot.projects.filter { $0.hidden != true }
    }

    public var hiddenProjects: [WorkspaceProject] {
        snapshot.projects.filter { $0.hidden == true }
    }

    /// The workspace order engine filter `engine` (`all` / `omp` / `claude`) shows. Each filter keeps its own, so Recent or a
    /// dragged header under one leaves the others alone; an engine's order is All engines' until it is first saved.
    public func effectiveGroupOrder(engine: String) -> [String] {
        let engine = Self.orderEngine(engine)
        return localGroupOrderOverrides[engine]?.value ?? snapshot.ui?.order(forEngine: engine) ?? []
    }

    private static func orderEngine(_ engine: String) -> String {
        engine == "omp" || engine == "claude" || engine == "agy" || engine == "codex" ? engine : "all"
    }

    public var effectiveCollapsed: [String] {
        localCollapsedOverride?.value ?? snapshot.ui?.collapsed ?? []
    }

    public func isGroupCollapsed(_ key: String, legacyProjectID: String? = nil) -> Bool {
        effectiveCollapsed.contains {
            SidebarLayoutHelper.isCollapsedMatch($0, groupKey: key, legacyProjectID: legacyProjectID)
        }
    }

    /// Workspaces in engine filter `engine`'s order (`all` where no engine filter applies: Workspaces, Quick Start).
    public func orderedProjects(includeHidden: Bool = false, engine: String = "all") -> [WorkspaceProject] {
        let base = includeHidden ? snapshot.projects : visibleProjects
        return SidebarLayoutHelper.orderedProjects(projects: base, groupOrder: effectiveGroupOrder(engine: engine))
    }

    public func isSessionUnseen(_ session: SessionSummary) -> Bool {
        session.id != selectedSessionID && unseenSessionIDs.contains(session.id)
    }

    public func needsYou(_ session: SessionSummary, project: WorkspaceProject? = nil) -> Bool {
        let resolvedProject = project ?? self.project(for: session)
        let isArchivedOrHidden = isArchived(session) || (resolvedProject?.hidden == true)
        let hasQuestions = !(session.uiRequests?.isEmpty ?? true)
        let reviewish = hasQuestions || session.hasPlanReviewPending || session.status == .review || session.status == .error
        return (reviewish || isSessionUnseen(session)) && (!isArchivedOrHidden || hasQuestions)
    }
    // MARK: - Lifecycle & Scene Handling

    /// True while Face ID locks the app: no polling, no cache hydration, until `biometricLock` unlocks.
    private var isLockedOut: Bool {
        biometricLock.isEnabled && biometricLock.isLocked
    }

    private var bootstrapped = false
    private var lastBudgetAlert: Bool?
    private var pendingNotification: NotificationTarget?
    private var routingNotification = false

    private func routeNotificationIfReady() {
        guard bootstrapped, !bootstrapInProgress, scenePhase == .active, !isLockedOut, !routingNotification,
              let target = pendingNotification else { return }
        pendingNotification = nil
        guard hosts.contains(where: { $0.id == target.hostID }) else {
            showToast("This notification belongs to a removed host.", isError: true)
            return
        }
        routingNotification = true
        restoredSessionHosts.insert(target.hostID)
        Task {
            defer {
                routingNotification = false
                routeNotificationIfReady()
            }
            searchTarget = nil
            if activeHostID != target.hostID {
                await selectHost(target.hostID)
            } else if target.isTerminal {
                await forceSync()
            }
            guard activeHostID == target.hostID, !isLockedOut else { return }
            if let id = target.sessionID,
               !target.isTerminal || snapshot.sessions.contains(where: { $0.id == id && $0.hidden != true }) {
                await selectSession(id, tab: .chat)
                if target.action != nil { await answerNotification(target, id: id) }
                return
            }
            // Never request a preview for an arbitrary path. Resolve it against this host's current history.
            guard let client = activeClient else { return }
            do {
                let result = try await client.fetchOmpSessions()
                guard activeHostID == target.hostID, !isLockedOut else { return }
                guard case .updated(let history, _) = result,
                      let item = target.historyItem(in: history.sessions) else {
                    open(.history)
                    showToast("This transcript is no longer in history.", isError: true)
                    return
                }
                selectedNativeSessionFile = item.file
                open(.history)
            } catch {
                guard activeHostID == target.hostID, !isLockedOut else { return }
                showToast(error.localizedDescription, isError: true)
            }
        }
    }

    private func answerNotification(_ target: NotificationTarget, id: String) async {
        guard scenePhase == .active, !isLockedOut, activeHostID == target.hostID,
              let client = activeClient, selectedSessionID == id else { return }
        do {
            let fresh = try await client.fetchState(sessionId: id, since: nil, storeToken: nil)
            guard scenePhase == .active, !isLockedOut, activeHostID == target.hostID, selectedSessionID == id else { return }
            guard case .updated(let state, _) = fresh, state.hostProtocol?.readOnly == false,
                  let session = (state.sx?.changed ?? state.sessions)?.first(where: { $0.id == id && $0.hidden != true }),
                  let payload = target.command(for: session) else {
                showToast("This request is no longer available. Review the session.", isError: true)
                return
            }
            // Never replay an approval or inline answer through the outbox.
            let updated: SessionSummary = try await client.sessionCommand(sessionId: id, payload: payload, lean: true)
            guard activeHostID == target.hostID, !isLockedOut else { return }
            integrateSession(updated, from: client)
            showToast("Response sent.")
        } catch {
            guard activeHostID == target.hostID, !isLockedOut else { return }
            showToast(error.localizedDescription, isError: true)
        }
    }

    private func updateActivities() {
        guard scenePhase == .active, !isLockedOut, let hostID = activeHostID else { return }
        let supportsActivityPush = hostProtocol.version >= 2 && !hostProtocol.readOnly
        sessionActivities.reconcile(host: hostID, sessions: snapshot.sessions, selected: selectedSession,
                                    client: supportsActivityPush ? activeClient : nil)
    }

    public func bootstrap() async {
        bootstrapInProgress = true
        defer {
            bootstrapInProgress = false
            routeNotificationIfReady()
        }
        if isLockedOut {
            _ = await biometricLock.unlock()
        }
        // Still locked (cancelled, or no passcode): the lock screen's unlock runs this again through onLockChanged.
        guard !isLockedOut else {
            bootstrapAwaitingUnlock = true
            return
        }
        if let host = activeHost {
            await hydrateOfflineCache(for: host.id)
            await promptOutbox.load(hostID: host.id)
            startPolling()
            Task { await refreshModelsAndActivity() }
            Task { await probeAllHosts() }
        }
        bootstrapped = true
    }

    public func handleScenePhaseChange(_ phase: ScenePhase) async {
        scenePhase = phase
        biometricLock.noteScenePhase(phase)
        if phase == .active {
            // The Face ID sheet itself moves the scene inactive → active, so prompting on every activation would
            // re-prompt forever after a cancel; prompt once per return from background (the lock screen has a button).
            let resumed = wasBackgrounded
            wasBackgrounded = false
            if resumed && isLockedOut {
                _ = await biometricLock.unlock()
            }
            if activeHost != nil, !isLockedOut {
                routeNotificationIfReady()
                startPolling()
                await forceSync()
                // A session opened just before going away: its Sessions tab may have shown while in the background.
                if section == .sessions { presentPendingSessionDetail() }
                // Messages written while away go out now if that poll reached the PC (it schedules this too).
                scheduleOutboxFlush()
                Task { await probeAllHosts() }
            }
        } else if phase == .background {
            wasBackgrounded = true
            stopPolling()
            await persistOfflineCacheNow()
        }
    }

    public func handleIncomingURL(_ url: URL) {
        guard let parsed = PairingPayload.parse(url.absoluteString) else {
            showToast(String(localized: "Unsupported link format.", bundle: .main), isError: true)
            return
        }
        pendingPairingPayload = parsed
        isAddHostPresented = true
    }

    public func presentQuickStart(projectPath: String? = nil, prompt: String? = nil) {
        quickStartInitialPath = projectPath?.isEmpty == false ? projectPath : nil
        quickStartInitialPrompt = prompt?.isEmpty == false ? prompt : nil
        isQuickStartPresented = true
    }

    public func showToast(_ message: String, isError: Bool = false, action: AppToastAction? = nil, duration: TimeInterval = 4) {
        toastDismissTask?.cancel()
        toast = AppToast(message: message, isError: isError, action: action)
        let nanos = UInt64(max(1, duration) * 1_000_000_000)
        toastDismissTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: nanos)
            guard !Task.isCancelled else { return }
            self?.toast = nil
        }
    }

    /// Runs the open toast's action (Undo) and closes the toast.
    public func performToastAction() {
        guard let action = toast?.action else { return }
        toastDismissTask?.cancel()
        toast = nil
        action.run()
    }

    // MARK: - Swipe actions with Undo

    /// How long a swipe's Undo stays offered; a hide is sent only once it runs out, like the web's.
    public static let undoWindow: TimeInterval = 6

    /// Hides a session from the panel after the Undo window. The server cannot un-hide a session, so nothing is sent until
    /// the toast's Undo has run out; meanwhile the row is left out of the list. Working sessions must be stopped first.
    public func hideSessionWithUndo(_ session: SessionSummary) {
        guard canPerformMutatingActions, let client = activeClient else { return }
        guard !session.isWorking else {
            showToast(String(localized: "Stop the session before hiding it", bundle: .main), isError: true)
            notificationManager.triggerHaptic(.warning)
            return
        }
        let id = session.id
        let hostID = activeHost?.id
        pendingHideTasks.removeValue(forKey: id)?.cancel()
        pendingHideSessionIDs.insert(id)
        if selectedSessionID == id {
            isDetailActiveOnCompact = false
        }
        notificationManager.triggerHaptic(.success)
        pendingHideTasks[id] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Self.undoWindow * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            self.pendingHideTasks[id] = nil
            do {
                // The client captured at the swipe: a host switch meanwhile still hides it on the host it was on.
                let updated = try await client.hideSession(sessionId: id)
                if self.activeHost?.id == hostID {
                    self.integrateSession(updated, from: client)
                    if self.selectedSessionID == id {
                        self.selectedSessionID = nil
                        self.isDetailActiveOnCompact = false
                    }
                }
            } catch {
                self.showToast(error.localizedDescription, isError: true)
            }
            self.pendingHideSessionIDs.remove(id)
        }
        showToast(
            String(localized: "Hidden “\(session.title)”", bundle: .main),
            action: AppToastAction(title: String(localized: "Undo", bundle: .main)) { [weak self] in
                self?.undoHide(sessionID: id)
            },
            duration: Self.undoWindow
        )
    }

    public func undoHide(sessionID: String) {
        pendingHideTasks.removeValue(forKey: sessionID)?.cancel()
        pendingHideSessionIDs.remove(sessionID)
        notificationManager.triggerHaptic(.lightTap)
    }

    /// Archives or restores any panel key and offers Undo (archiving is reversible on the server, so it is sent at once).
    public func setArchivedWithUndo(key: String, archived: Bool, title: String) async {
        guard await setArchived(key: key, archived: archived) else { return }
        notificationManager.triggerHaptic(.success)
        let message = archived
            ? String(localized: "Archived “\(title)”", bundle: .main)
            : String(localized: "Restored “\(title)”", bundle: .main)
        showToast(
            message,
            action: AppToastAction(title: String(localized: "Undo", bundle: .main)) { [weak self] in
                guard let self else { return }
                self.notificationManager.triggerHaptic(.lightTap)
                Task { await self.setArchived(key: key, archived: !archived) }
            },
            duration: Self.undoWindow
        )
    }

    public func toggleDensity() {
        density = density.toggled
        notificationManager.triggerHaptic(.selection)
    }

    /// Dark, light, OLED, system, in turn (the palette's Theme action).
    public func cycleTheme() {
        let all = ThemePreference.allCases
        let idx = all.firstIndex(of: themePreference) ?? 0
        themePreference = all[(idx + 1) % all.count]
        notificationManager.triggerHaptic(.selection)
    }

    /// Opens a top-level place: a tab on a phone, the sidebar's content column on iPad.
    public func open(_ section: AppSection) {
        self.section = section
    }

    /// Reopens the session the last launch left open on this host, on the same inspector tab, once per host and launch.
    /// Returns whether it selected one (the iPad split view then skips its select-the-first-session default).
    @discardableResult
    public func restoreLastSessionIfNeeded() async -> Bool {
        guard let hostID = activeHost?.id,
              !restoredSessionHosts.contains(hostID),
              !snapshot.sessions.isEmpty else { return false }
        restoredSessionHosts.insert(hostID)
        let tab = launchInspectorTab ?? .chat
        let open = launchDetailOpen
        launchInspectorTab = nil
        launchDetailOpen = false
        guard selectedSessionID == nil,
              let id = defaults.string(forKey: Self.lastSessionDefaultsPrefix + hostID.uuidString),
              snapshot.sessions.contains(where: { $0.id == id && $0.hidden != true }) else { return false }
        await selectSession(id, tab: tab, openDetail: open)
        return true
    }

    // MARK: - Host Management (Keychain + UserDefaults)

    private func loadSavedHosts() {
        if let data = defaults.data(forKey: Self.hostsDefaultsKey),
           let decoded = try? JSONDecoder().decode([HostProfile].self, from: data) {
            hosts = decoded.sorted { $0.sortOrder < $1.sortOrder }
        }
        if let rawID = defaults.string(forKey: Self.activeHostDefaultsKey),
           let id = UUID(uuidString: rawID),
           hosts.contains(where: { $0.id == id }) {
            activeHostID = id
        } else {
            activeHostID = hosts.first?.id
        }
    }

    private func persistHostMetadata() {
        if let data = try? JSONEncoder().encode(hosts) {
            defaults.set(data, forKey: Self.hostsDefaultsKey)
        }
        if let activeHostID {
            defaults.set(activeHostID.uuidString, forKey: Self.activeHostDefaultsKey)
        } else {
            defaults.removeObject(forKey: Self.activeHostDefaultsKey)
        }
    }

    @discardableResult
    public func saveHost(
        existingID: UUID? = nil,
        name: String,
        baseURL: String,
        authKind: HostAuthKind,
        secret: String,
        selectAsActive: Bool = true
    ) async throws -> HostProfile {
        let normalizedURL = HostProfile.normalizeBaseURL(baseURL)
        guard !normalizedURL.isEmpty, URL(string: normalizedURL) != nil else {
            throw CompanionAPIError(kind: .invalidURL)
        }
        let trimmedSecret = secret.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedSecret.isEmpty else {
            throw CompanionAPIError(kind: authKind == .remotePassword ? .wrongPassword : .invalidToken, serverMessage: String(localized: "Enter a token or password.", bundle: .main))
        }

        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedName = cleanName.isEmpty ? (URL(string: normalizedURL)?.host ?? normalizedURL) : cleanName

        var profile: HostProfile
        if let existingID, let idx = hosts.firstIndex(where: { $0.id == existingID }) {
            profile = hosts[idx]
            profile.name = resolvedName
            profile.baseURL = normalizedURL
            profile.authKind = authKind
            hosts[idx] = profile
        } else {
            profile = HostProfile(
                name: resolvedName,
                baseURL: normalizedURL,
                authKind: authKind,
                sortOrder: hosts.count
            )
            hosts.append(profile)
        }

        try credentialStore.saveSecret(trimmedSecret, for: profile.id)
        persistHostMetadata()
        syncPushRegistration(only: [profile.id])

        if selectAsActive {
            await selectHost(profile.id)
        } else {
            Task { await probeHost(profile.id) }
        }
        return profile
    }

    public func deleteHost(_ id: UUID) async {
        sessionActivities.remove(host: id)
        // Withdraw this phone's push registration while the host's token is still in the Keychain.
        if let token = pushToken, let client = client(for: id) {
            Task {
                do { try await client.unregisterPush(token: token) } catch {
                    Self.pushLog.error("Push unregistration failed: \(error.localizedDescription, privacy: .public)")
                }
            }
        }
        try? credentialStore.deleteSecret(for: id)
        await offlineCache.clear(hostID: id)
        await promptOutbox.clear(hostID: id)
        for prefix in [Self.localDraftDefaultsPrefix, Self.pendingEnhanceDefaultsPrefix] {
            let hostPrefix = prefix + id.uuidString + "."
            for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(hostPrefix) {
                defaults.removeObject(forKey: key)
            }
        }
        hosts.removeAll { $0.id == id }
        reachabilityByHost.removeValue(forKey: id)
        notificationManager.resetTracking(for: id)

        if activeHostID == id {
            stopPolling()
            activeHostID = hosts.first?.id
            resetHostScopedState()
            persistHostMetadata()
            if let nextID = activeHostID {
                await hydrateOfflineCache(for: nextID)
                startPolling()
                await forceSync()
                Task { await refreshModelsAndActivity() }
            } else {
                connectionStatus = .disconnected
            }
        } else {
            persistHostMetadata()
        }
    }

    public func selectHost(_ hostID: UUID) async {
        guard hosts.contains(where: { $0.id == hostID }) else { return }
        // Also retries a registration the host missed while it was offline.
        syncPushRegistration(only: [hostID])
        if activeHostID == hostID, pollTask != nil {
            await forceSync()
            scheduleOutboxFlush()
            return
        }
        await persistOfflineCacheNow()
        stopPolling()
        activeHostID = hostID
        persistHostMetadata()
        resetHostScopedState()

        await hydrateOfflineCache(for: hostID)
        guard activeHostID == hostID else { return }
        await promptOutbox.load(hostID: hostID)
        guard activeHostID == hostID else { return }
        startPolling()
        await forceSync()
        // This host's waiting messages go out if that poll reached it (pollOnce schedules this too).
        scheduleOutboxFlush()
        Task { await refreshModelsAndActivity() }
    }

    // MARK: - Apple Push

    private static let pushLog = Logger(subsystem: "dev.omp.companion", category: "push")
    /// The APNs device token (hex) iOS handed over this launch; nil until then (and on a simulator without push).
    public private(set) var pushToken: String?

    /// From the app delegate. A new token replaces the old one at every host (the old one would only fail at Apple).
    public func didRegisterForRemoteNotifications(deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard hex != pushToken else { return }
        if let old = pushToken {
            for host in hosts {
                guard let client = client(for: host.id) else { continue }
                Task { _ = try? await client.unregisterPush(token: old) }
            }
        }
        pushToken = hex
        syncPushRegistration()
    }

    /// From the app delegate: no push this launch (simulator, no network, missing entitlement); local notifications still work.
    public func didFailToRegisterForRemoteNotifications(_ error: Error) {
        Self.pushLog.notice("Push registration unavailable: \(error.localizedDescription, privacy: .public)")
    }

    /// Registers the push token with every saved host (or those in `only`), so each companion can push "needs input" and
    /// "plan ready" while the app is not running; withdraws it while the in-app notifications switch is off. `hostRef`
    /// is the host's id here, which the push carries back as `hostID` for tap routing. Failures are logged only: a host
    /// that was offline gets it the next time it is selected.
    func syncPushRegistration(only hostIDs: [UUID]? = nil) {
        guard let token = pushToken else { return }
        let enabled = notificationManager.notificationsEnabled
        let redact = biometricLock.isEnabled
        #if DEBUG
        let environment = "development"
        #else
        let environment = "production"
        #endif
        #if canImport(UIKit)
        let name: String? = UIDevice.current.name
        #else
        let name: String? = nil
        #endif
        for host in hosts where hostIDs?.contains(host.id) ?? true {
            guard let client = client(for: host.id) else { continue }
            let hostRef = host.id.uuidString
            Task {
                do {
                    if enabled {
                        try await client.registerPush(token: token, environment: environment, hostRef: hostRef, redact: redact, name: name)
                    } else {
                        try await client.unregisterPush(token: token)
                    }
                } catch {
                    Self.pushLog.error("Push registration with \(hostRef, privacy: .public) failed: \(error.localizedDescription, privacy: .public)")
                }
            }
        }
    }

    public func testHostConnection(baseURL: String, secret: String) async -> Result<(latencyMs: Int, tailscale: TailscaleInfoResponse), CompanionAPIError> {
        let normalized = HostProfile.normalizeBaseURL(baseURL)
        guard !normalized.isEmpty else {
            return .failure(CompanionAPIError(kind: .invalidURL))
        }
        let tempHost = HostProfile(name: "Test", baseURL: normalized)
        let tempClient = CompanionClient(host: tempHost, token: secret.trimmingCharacters(in: .whitespacesAndNewlines), session: urlSession)
        let start = CFAbsoluteTimeGetCurrent()
        do {
            let ts = try await tempClient.fetchTailscaleInfo()
            let ms = max(1, Int((CFAbsoluteTimeGetCurrent() - start) * 1000))
            return .success((ms, ts))
        } catch let err as CompanionAPIError {
            return .failure(err)
        } catch {
            return .failure(TailscaleDiagnostic.classifyTransport(error, host: tempHost))
        }
    }

    public func probeHost(_ hostID: UUID) async {
        guard let client = client(for: hostID) else { return }
        reachabilityByHost[hostID] = .checking
        do {
            let ms = try await client.probeReachability()
            reachabilityByHost[hostID] = .reachable(latencyMs: ms)
            if let idx = hosts.firstIndex(where: { $0.id == hostID }) {
                hosts[idx].lastConnectedAt = Date()
                hosts[idx].lastLatencyMs = ms
                persistHostMetadata()
            }
        } catch {
            reachabilityByHost[hostID] = .unreachable(error.localizedDescription)
        }
    }

    public func probeAllHosts() async {
        let ids = hosts.map(\.id)
        await withTaskGroup(of: Void.self) { group in
            for id in ids {
                group.addTask {
                    await self.probeHost(id)
                }
            }
        }
    }

    // MARK: - Sync Engine & Offline Cache

    private func hydrateOfflineCache(for hostID: UUID) async {
        let cached = await offlineCache.load(hostID: hostID)
        // The host may have changed while the cache file was read.
        guard hostID == activeHostID else { return }
        if let cached {
            snapshot = await offlineCache.hydratedSnapshot(from: cached)
            guard hostID == activeHostID else { return }
            activityItems = cached.activity
            cachedDiffsBySession = cached.diffs
            connectionStatus = .offline(
                cachedAt: cached.savedAt,
                errorMessage: String(localized: "Showing cached snapshot until connected", bundle: .main),
                errorKind: .tailscaleInactiveOrUnreachable
            )
        } else {
            connectionStatus = .connecting
        }
    }

    /// Forgets everything read from the previous host: sync cursors and ETags (a 304 against them would keep the old
    /// host's data), the store, history, previews and catalogs. Bumping the generations drops replies still in flight.
    private func resetHostScopedState() {
        liveAudio.close()
        hostProtocol = HostProtocol()
        syncReducer.reset()
        pollGeneration &+= 1
        nativeSessionsGeneration &+= 1
        lastEtag = nil
        nativeSessionsEtag = nil
        lastNativeSessionsFetchAt = .distantPast
        lastActivityFetchAt = .distantPast
        hasReceivedLiveSnapshotForHost = false
        hasLoadedNativeSessions = false
        selectedSessionID = nil
        lastBudgetAlert = nil
        selectedNativeSessionFile = nil
        searchTarget = nil
        isDetailActiveOnCompact = false
        pendingCompactDetailPush = false
        selectedSessionTab = .chat
        pendingHideSessionIDs = []
        lastSyncAt = nil
        snapshot = StoreSnapshot()
        activityItems = []
        nativeSessions = []
        nativeSessionsDir = nil
        nativeSessionsError = nil
        isLoadingNativeSessions = false
        nativePreviewCache = [:]
        advisorConfig = nil
        cachedDiffsBySession = [:]
        cachedToolImages = [:]
        availableModels = []
        claudeStatus = nil
        agyStatus = nil
        codexStatus = nil
        commandsBySession = [:]
        commandsByPath = [:]
        priorDroppedSteerIds = []
        localGroupOrderOverrides = [:]
        localCollapsedOverride = nil
        uiMutationSeq = 0
        unseenSessionIDs = []
        priorSessionAttention = [:]
        lastTailscaleInfo = nil
        consecutivePollFailures = 0
        instanceWaitTask?.cancel()
        instanceWaitTask = nil
    }

    private func persistOfflineCacheNow() async {
        guard let hostID = activeHostID, hasReceivedLiveSnapshotForHost else { return }
        lastCacheSaveAt = Date()
        await offlineCache.save(
            hostID: hostID,
            snapshot: snapshot,
            diffs: cachedDiffsBySession,
            activity: activityItems
        )
    }

    public func startPolling() {
        stopPolling()
        guard activeHost != nil, scenePhase == .active, !isLockedOut else { return }
        pollTask = Task { [weak self] in
            var retryStreamAfter = Date.distantPast
            while !Task.isCancelled {
                guard let self else { return }
                await self.pollOnce()
                guard !Task.isCancelled else { return }
                if self.connectionStatus.isOnline, self.hostProtocol.version == ProtocolSchema.version,
                   // Voice levels change without a store update, so during a call only polls carry them.
                   self.hostProtocol.capabilities.contains("stream"), self.selectedSession?._live == nil,
                   Date() >= retryStreamAfter, let client = self.activeClient {
                    do {
                        try await self.receiveStateStream(client)
                    } catch {
                        // A proxy may pass ordinary requests but not upgrades. Keep syncing and retry it later.
                        retryStreamAfter = Date().addingTimeInterval(20)
                        continue
                    }
                }
                let selected = self.selectedSession
                let anyWorking = !(selected?.uiRequests?.isEmpty ?? true) || self.snapshot.sessions.contains { $0.isWorking }
                let voice = self.consecutivePollFailures == 0 && selected?._live != nil
                try? await Task.sleep(nanoseconds: voice ? 200_000_000 : Self.pollDelay(failures: self.consecutivePollFailures, anyWorking: anyWorking))
            }
        }
    }

    /// Subscribe with the cursors applied by this store. A refresh or session change closes the old
    /// stream before polling so an in-flight frame cannot replace a newer result.
    private func receiveStateStream(_ client: CompanionClient) async throws {
        let generation = pollGeneration
        let stream = try await client.stateStream()
        defer { stream.close() }
        guard generation == pollGeneration, !Task.isCancelled, activeHost?.id == client.host.id else { return }
        stateStream = stream
        defer { if stateStream?.socket === stream.socket { stateStream = nil } }
        let sessionID = selectedSessionID
        let opening = Task {
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled { stream.close() }
        }
        defer { opening.cancel() }
        let heartbeat = Task {
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(15))
                    stream.socket.sendPing { error in
                        if error != nil { stream.close(); return }
                        Task { @MainActor in self.streamAnswered(stream) }
                    }
                } catch {
                    stream.close()
                    return
                }
            }
        }
        defer { heartbeat.cancel() }
        do {
            try await stream.subscribe(StreamSubscription(sessionID: sessionID, reducer: syncReducer))
            while !Task.isCancelled, sessionID == selectedSessionID, selectedSession?._live == nil {
                let frame = try await stream.next()
                opening.cancel()
                guard stateStream?.socket === stream.socket, activeHost?.id == client.host.id,
                      sessionID == selectedSessionID, !isLockedOut, !Task.isCancelled else { return }
                await applyState(frame)
            }
        } catch {
            if stateStream?.socket === stream.socket, !Task.isCancelled { throw error }
        }
    }

    /// A healthy stream sends nothing while the workspace is idle. Its pong stands in for the polls that kept the
    /// sync time and the history list fresh.
    private func streamAnswered(_ stream: StateStream) {
        guard stateStream?.socket === stream.socket else { return }
        lastSyncAt = Date()
        if Date().timeIntervalSince(lastNativeSessionsFetchAt) > 20 {
            Task { await refreshNativeSessions() }
        }
    }

    /// The poll loop's pause: 1.2 s while something works or asks, 4.5 s idle; after failed polls
    /// min(30 s, 2^failures s), as the web dashboard backs off.
    nonisolated static func pollDelay(failures: Int, anyWorking: Bool) -> UInt64 {
        if failures > 0 {
            return UInt64(min(30, 1 << min(failures, 5))) * 1_000_000_000
        }
        return anyWorking ? 1_200_000_000 : 4_500_000_000
    }

    /// A path that became usable, or moved to other interfaces, restarts the poll loop (it polls at once) with the
    /// backoff cleared. The first report is the state at launch, not a change. The outbox is flushed by that poll once it
    /// reaches the PC, not here: a send over a path that does not reach it yet could time out and leave its fate unknown.
    private func networkPathChanged(satisfied: Bool, interfaces: [String]) {
        let previous = lastNetworkPath
        lastNetworkPath = (satisfied, interfaces)
        guard let previous, satisfied, !previous.satisfied || previous.interfaces != interfaces else { return }
        consecutivePollFailures = 0
        lastFailoverAt.removeAll()
        startPolling()
    }

    public func stopPolling() {
        cancelOutboxRetry()
        stateStream?.close()
        stateStream = nil
        pollTask?.cancel()
        pollTask = nil
    }

    public func forceSync() async {
        lastEtag = nil
        await pollOnce()
    }

    /// A call goes on while other sessions are viewed, so a second one must not open a microphone beside it: why not,
    /// while another session's call uses this phone or the computer.
    func secondCallProblem(in sessionID: String?) -> String? {
        let otherID = liveAudio.sessionID ?? snapshot.sessions.first { $0.id != sessionID && $0._live != nil && $0._live?.remote == nil }?.id
        guard let otherID, otherID != sessionID else { return nil }
        let title = snapshot.sessions.first { $0.id == otherID }?.title ?? ""
        return String(localized: "A live call is running in “\(title)”. End it there first.", bundle: .main)
    }

    /// The same check with its reason as a toast.
    func refusesSecondCall(in sessionID: String?) -> Bool {
        guard let problem = secondCallProblem(in: sessionID) else { return false }
        showToast(problem, isError: true)
        return true
    }

    public func selectSession(_ sessionID: String?, tab: SessionInspectorTab? = nil, openDetail: Bool = true) async {
        selectedSessionID = sessionID
        if let sessionID {
            unseenSessionIDs.remove(sessionID)
        }
        if let tab {
            selectedSessionTab = tab
        }
        if openDetail && sessionID != nil {
            if usesTabNavigation && section != .sessions && !isDetailActiveOnCompact {
                // Another tab: show Sessions first, push its detail once that tab is on screen.
                section = .sessions
                pendingCompactDetailPush = true
            } else {
                pendingCompactDetailPush = false
                isDetailActiveOnCompact = true
                if usesTabNavigation { section = .sessions }
            }
        } else if sessionID == nil {
            pendingCompactDetailPush = false
            isDetailActiveOnCompact = false
        }
        lastEtag = nil
        if sessionID != nil {
            await pollOnce()
            if let sid = sessionID {
                Task { await refreshCommandsIfNeeded(for: sid) }
            }
        }
    }

    /// Opens a session a companion call just answered with (resumed from history, taken over from a terminal, a new one).
    /// Puts it into the list unless a poll already did, so its detail has the header, transcript and composer at once.
    public func openSession(_ session: SessionSummary, tab: SessionInspectorTab = .chat) async {
        if !snapshot.sessions.contains(where: { $0.id == session.id }) {
            integrateSession(session)
        }
        await selectSession(session.id, tab: tab, openDetail: true)
    }

    /// Pushes the detail `selectSession` left waiting for the Sessions tab; called once that tab is on screen.
    public func presentPendingSessionDetail() {
        guard pendingCompactDetailPush else { return }
        pendingCompactDetailPush = false
        guard section == .sessions, selectedSessionID != nil else { return }
        isDetailActiveOnCompact = true
    }

    public func selectInspectorTab(_ tab: SessionInspectorTab) {
        selectedSessionTab = tab
        notificationManager.triggerHaptic(.selection)
    }

    /// One poll of `/api/state`. Polls can overlap (the poll loop, `forceSync` after an action or a return to the
    /// foreground, `selectSession`): each takes a generation number, and a reply is applied only if no newer poll or
    /// local change started since and the host is unchanged, so a slow older reply never overwrites newer state.
    public func pollOnce() async {
        stateStream?.close()
        stateStream = nil
        await applyState(nil)
    }

    private func applyState(_ frame: StatePollResponse?) async {
        guard let host = activeHost, let client = activeClient else {
            connectionStatus = .disconnected
            return
        }
        pollGeneration &+= 1
        let generation = pollGeneration
        let isCurrent = { [weak self] in
            guard let self else { return false }
            return self.pollGeneration == generation && self.activeHost?.id == host.id
        }
        if !hasReceivedLiveSnapshotForHost && snapshot.sessions.isEmpty {
            isInitialLoading = true
        }
        defer { if isCurrent() { isInitialLoading = false } }

        do {
            let sid = selectedSessionID
            // An ETag only stands for a reply this store applied: without one for this host, ask for the whole reply.
            let etag = hasReceivedLiveSnapshotForHost ? lastEtag : nil
            let result: PollResult<StatePollResponse>
            if let frame {
                result = .updated(frame, etag: nil)
            } else {
                result = try await client.fetchState(
                    sessionId: sid,
                    since: syncReducer.sinceToken(for: sid),
                    storeToken: syncReducer.storeToken,
                    orderDelta: true,
                    etag: etag
                )
            }
            guard isCurrent(), sid == selectedSessionID else { return }
            consecutivePollFailures = 0

            switch result {
            case .notModified:
                connectionStatus = .connected
                lastSyncAt = Date()
                reachabilityByHost[host.id] = .reachable(latencyMs: host.lastLatencyMs ?? 15)
            case .updated(let poll, let etag):
                if let info = poll.hostProtocol { hostProtocol = info }
                lastEtag = etag
                let (nextSnapshot, retryTx) = syncReducer.apply(
                    poll: poll,
                    viewedSessionId: sid,
                    currentSnapshot: snapshot
                )
                let wasInitial = !hasReceivedLiveSnapshotForHost
                hasReceivedLiveSnapshotForHost = true
                // A new instance id: the companion restarted (or the desktop app updated) since the last poll. The
                // delta cursors and ETag belong to the old process, so drop them and take a whole state.
                let restarted = !wasInitial && snapshot.instance != nil && nextSnapshot.instance != nil
                    && snapshot.instance != nextSnapshot.instance
                snapshot = nextSnapshot
                if restarted {
                    companionInstanceChanged()
                    await pollOnce()
                    return
                }
                reconcileLocalUIOverrides()
                connectionStatus = .connected
                lastSyncAt = Date()
                reachabilityByHost[host.id] = .reachable(latencyMs: host.lastLatencyMs ?? 15)

                if let idx = hosts.firstIndex(where: { $0.id == host.id }) {
                    hosts[idx].lastConnectedAt = Date()
                    persistHostMetadata()
                }

                // The addresses to fall back on are recorded from a live companion: bootstrap may have run while it was off.
                if wasInitial {
                    Task { await refreshTailscaleInfo() }
                }

                if let sid = selectedSessionID, !snapshot.sessions.contains(where: { $0.id == sid }) {
                    selectedSessionID = nil
                    isDetailActiveOnCompact = false
                }

                notificationManager.evaluateTransitions(
                    host: host,
                    sessions: snapshot.sessions,
                    selectedSessionID: selectedSessionID,
                    isAppActive: scenePhase == .active,
                    isInitialSnapshot: wasInitial
                )
                updateActivities()
                if let budget = snapshot.budget, budget.warning || budget.blocked {
                    if lastBudgetAlert != budget.blocked {
                        let warning = budget.blocked ? "Spending limit reached. Automatic jobs are paused." : "At least 80% of a spending limit has been used."
                        showToast(budget.unavailable == true ? "Spending data unavailable. Automatic jobs are paused." : warning, isError: true)
                        lastBudgetAlert = budget.blocked
                    }
                } else {
                    lastBudgetAlert = nil
                }
                updateUnseenSessions(sessions: snapshot.sessions, isInitialSnapshot: wasInitial)

                detectDroppedSteers(in: selectedSession)

                if retryTx {
                    lastEtag = nil
                    await pollOnce()
                    return
                }

                if Date().timeIntervalSince(lastCacheSaveAt) > 10 {
                    await persistOfflineCacheNow()
                }
            }

            // The PC answered: messages written while it could not be reached go out now, in order.
            scheduleOutboxFlush()

            if Date().timeIntervalSince(lastNativeSessionsFetchAt) > 20 {
                Task { await refreshNativeSessions() }
            }
        } catch {
            guard isCurrent() else { return }
            let apiError = (error as? CompanionAPIError) ?? TailscaleDiagnostic.classifyTransport(error, host: host)
            if apiError.kind == .cancelled { return }
            // The paired address does not answer: the PC may have come back on another one it reported (its tailnet
            // after a reboot that left the LAN closed or changed its LAN address). Same credential, no new pairing.
            if apiError.kind.isConnectivityFailure, apiError.kind != .companionRestarting, await failOver(from: host) {
                guard activeHost?.id == host.id else { return }
                await pollOnce()
                return
            }
            guard isCurrent() else { return }
            reachabilityByHost[host.id] = .unreachable(apiError.localizedDescription)
            consecutivePollFailures += 1
            if hasReceivedLiveSnapshotForHost || !snapshot.sessions.isEmpty {
                let cachedAt = await offlineCache.load(hostID: host.id)?.savedAt
                guard isCurrent() else { return }
                connectionStatus = .offline(
                    cachedAt: cachedAt,
                    errorMessage: apiError.localizedDescription,
                    errorKind: apiError.kind
                )
            } else {
                connectionStatus = .error(errorMessage: apiError.localizedDescription, errorKind: apiError.kind)
            }
        }
    }

    private func detectDroppedSteers(in session: SessionSummary?) {
        guard let messages = session?.messages else { return }
        for msg in messages where msg.steer == .dropped {
            if !priorDroppedSteerIds.contains(msg.id) {
                priorDroppedSteerIds.insert(msg.id)
                notificationManager.triggerHaptic(.warning)
            }
        }
    }

    public func performBackgroundAttentionCheck() async -> Bool {
        var anySuccess = false
        for host in hosts {
            guard let client = client(for: host.id) else { continue }
            do {
                let result = try await client.fetchState(sessionId: "", since: nil, storeToken: nil, orderDelta: false, etag: nil)
                if case .updated(let poll, _) = result {
                    anySuccess = true
                    let sessions = poll.sx?.changed ?? poll.sessions ?? []
                    notificationManager.evaluateTransitions(
                        host: host,
                        sessions: sessions,
                        selectedSessionID: nil,
                        isAppActive: false,
                        isInitialSnapshot: false
                    )
                }
            } catch {
                // Keep checking remaining hosts
            }
        }
        return anySuccess
    }

    // MARK: - Shared Catalog & Metadata Refreshers

    public func refreshModelsAndActivity() async {
        guard activeClient != nil else { return }
        async let modelsTask: Void = refreshModels()
        async let nativeTask: Void = refreshNativeSessions(force: true)
        async let advisorTask: Void = refreshAdvisorConfig()
        async let tsTask: Void = refreshTailscaleInfo()
        _ = await (modelsTask, nativeTask, advisorTask, tsTask)
    }

    private func refreshTailscaleInfo() async {
        guard let client = activeClient, let hostID = activeHostID else { return }
        guard let ts = try? await client.fetchTailscaleInfo(), hostID == activeHostID else { return }
        lastTailscaleInfo = ts
        guard let idx = hosts.firstIndex(where: { $0.id == hostID }) else { return }
        // A companion whose Tailscale is down for the moment reports no tailnet: keep what an earlier answer recorded,
        // since those are the addresses a reboot that changed the LAN side still answers on.
        if let tailscale = ts.tailscale {
            hosts[idx].magicDNS = tailscale.name
            hosts[idx].tailscaleIPv4 = tailscale.ips?.first(where: { !$0.contains(":") })
            hosts[idx].tailscaleIPv6 = tailscale.ips?.first(where: { $0.contains(":") })
        }
        let reported = (ts.tailnetUrls + ts.lanUrls).map { HostProfile.normalizeBaseURL($0) }.filter { !$0.isEmpty }
        if !reported.isEmpty {
            var merged: [String] = []
            for url in reported + (hosts[idx].alternateURLs ?? []) where !merged.contains(url) {
                merged.append(url)
            }
            hosts[idx].alternateURLs = Array(merged.prefix(12))
        }
        persistHostMetadata()
    }

    /// When the paired address stops answering, tries the other addresses this companion reported (`alternateURLs`) with
    /// the same credential, all at once with a short timeout, and moves the host to the first one, in the companion's
    /// order, that accepts it. A PC that rebooted answers on its tailnet even when its LAN listener or LAN address
    /// changed, so the phone stays paired. Plain-HTTP LAN or public addresses are never tried: this runs unattended, and
    /// the credential would cross that network unencrypted (`HostProfile.sendsCredentialInClear`). At most once every
    /// 20 s per host, so an offline PC is not probed every poll.
    private func failOver(from host: HostProfile) async -> Bool {
        let now = Date()
        if let last = lastFailoverAt[host.id], now.timeIntervalSince(last) < 20 { return false }
        lastFailoverAt[host.id] = now
        let current = HostProfile.normalizeBaseURL(host.baseURL)
        let candidates = (host.alternateURLs ?? []).filter { $0 != current && !HostProfile.sendsCredentialInClear($0) }
        guard !candidates.isEmpty, let token = try? credentialStore.loadSecret(for: host.id), !token.isEmpty else { return false }
        let session = urlSession
        let answered = await withTaskGroup(of: (Int, Int?).self) { group -> [Int: Int] in
            for (order, url) in candidates.enumerated() {
                var moved = host
                moved.baseURL = url
                let probe = moved
                group.addTask {
                    let ms = try? await CompanionClient(host: probe, token: token, session: session).probeReachability()
                    return (order, ms)
                }
            }
            var latency: [Int: Int] = [:]
            for await (order, ms) in group {
                if let ms { latency[order] = ms }
            }
            return latency
        }
        guard let best = answered.keys.min(),
              let idx = hosts.firstIndex(where: { $0.id == host.id }),
              HostProfile.normalizeBaseURL(hosts[idx].baseURL) == current else { return false }
        hosts[idx].baseURL = candidates[best]
        hosts[idx].lastLatencyMs = answered[best]
        persistHostMetadata()
        return true
    }

    public func refreshModels() async {
        guard let client = activeClient else { return }
        if let resp = try? await client.fetchModels() {
            availableModels = resp.models
            modelRoles = resp.roles ?? [:]
            defaultThinking = resp.defaultThinking
            if let levels = resp.thinkingLevels, !levels.isEmpty {
                thinkingLevels = levels
            }
        }
    }

    public func refreshClaudeStatus() async {
        guard let client = activeClient else { return }
        if let status = try? await client.fetchClaudeStatus() {
            claudeStatus = status
        }
    }

    public func refreshAgyStatus() async {
        guard let client = activeClient else { return }
        if let status = try? await client.fetchAgyStatus() {
            agyStatus = status
        }
    }

    public func refreshCodexStatus() async {
        guard let client = activeClient else { return }
        if let status = try? await client.fetchCodexStatus() {
            codexStatus = status
        }
    }

    func refreshEngineStatuses() async {
        async let claude: Void = refreshClaudeStatus()
        async let agy: Void = refreshAgyStatus()
        async let codex: Void = refreshCodexStatus()
        _ = await (claude, agy, codex)
    }

    /// Re-check: the companion looks for the Codex CLI again (installed, updated or signed in since).
    public func recheckCodexStatus() async {
        guard let client = activeClient else { return }
        if let status = try? await client.recheckCodex() {
            codexStatus = status
        }
    }

    public func refreshAdvisorConfig() async {
        guard let client = activeClient else { return }
        if let cfg = try? await client.fetchAdvisorConfig() {
            advisorConfig = cfg
        }
    }

    /// Refreshes the OMP history list. Overlapping calls (the list's `.task`, pull-to-refresh, the poll loop's periodic
    /// refresh) all send, but only the newest reply for the current host is applied; a 304 keeps the list only when
    /// this host's list was actually loaded under that ETag.
    public func refreshNativeSessions(force: Bool = false) async {
        guard let client = activeClient, let hostID = activeHostID else { return }
        if force || !hasLoadedNativeSessions { nativeSessionsEtag = nil }
        nativeSessionsGeneration &+= 1
        let generation = nativeSessionsGeneration
        lastNativeSessionsFetchAt = Date()
        if nativeSessions.isEmpty { isLoadingNativeSessions = true }
        do {
            let res = try await client.fetchOmpSessions(etag: nativeSessionsEtag)
            guard generation == nativeSessionsGeneration, hostID == activeHostID else { return }
            switch res {
            case .notModified:
                break
            case .updated(let data, let tag):
                nativeSessionsEtag = tag
                nativeSessionsDir = data.dir
                nativeSessions = data.sessions
                hasLoadedNativeSessions = true
            }
            nativeSessionsError = nil
        } catch {
            guard generation == nativeSessionsGeneration, hostID == activeHostID else { return }
            if let apiError = error as? CompanionAPIError, apiError.kind == .cancelled {
                // Leave the spinner to the request that superseded this one.
            } else {
                nativeSessionsError = error.localizedDescription
            }
        }
        isLoadingNativeSessions = false
    }

    /// The activity log from `GET /api/activity`, which carries nothing else (the whole store reply also carries every
    /// transcript, hundreds of MB on a busy host).
    public func refreshActivityOnly() async {
        guard let client = activeClient, let hostID = activeHostID else { return }
        lastActivityFetchAt = Date()
        do {
            let res = try await client.fetchActivity()
            guard hostID == activeHostID else { return }
            activityItems = res.activity
        } catch {
            guard hostID == activeHostID else { return }
            if let apiError = error as? CompanionAPIError, apiError.kind == .cancelled { return }
            showToast(String(localized: "Activity: \(error.localizedDescription)", bundle: .main), isError: true)
        }
    }
    public func refreshCommandsIfNeeded(for sessionId: String, force: Bool = false) async {
        if !force, commandsBySession[sessionId] != nil { return }
        guard let client = activeClient else { return }
        if let resp = try? await client.fetchCommands(sessionId: sessionId) {
            commandsBySession[sessionId] = resp.commands
        }
    }

    public func fetchCommands(forPath path: String) async -> [SlashCommandInfo] {
        if let cached = commandsByPath[path] { return cached }
        guard let client = activeClient else { return [] }
        if let resp = try? await client.fetchCommands(path: path) {
            commandsByPath[path] = resp.commands
            return resp.commands
        }
        return []
    }

    // MARK: - Tool Image Fetching with Cache

    /// What became of loading a tool-result image.
    public enum ToolImageLoad: Sendable, Equatable {
        case loaded(Data)
        /// The companion no longer stores it (404).
        case gone
        /// Offline or another failure: worth a retry.
        case failed
    }

    /// A tool-result image by its content ID: from memory, then the device's offline cache (OfflineCache), then the
    /// companion, which stores it there for next time (offline, a reopened session, another host with the same image).
    public func loadToolImage(id: String) async -> ToolImageLoad {
        if let cached = cachedToolImages[id] { return .loaded(cached) }
        if let disk = await offlineCache.toolImage(id: id) {
            remember(toolImage: disk, id: id)
            return .loaded(disk)
        }
        guard let client = activeClient else { return .failed }
        do {
            let data = try await client.fetchToolImage(id: id)
            guard !data.isEmpty else { return .failed }
            remember(toolImage: data, id: id)
            await offlineCache.storeToolImage(id: id, data: data)
            return .loaded(data)
        } catch let error as CompanionAPIError where error.statusCode == 404 {
            return .gone
        } catch {
            return .failed
        }
    }

    private func remember(toolImage data: Data, id: String) {
        if cachedToolImages.count > 64 {
            cachedToolImages.removeAll()
        }
        cachedToolImages[id] = data
    }

    // MARK: - High-Level Session & Workspace Actions

    public func integrateSession(_ session: SessionSummary, from client: CompanionClient? = nil) {
        if let client, client.host.id != activeHost?.id { return }
        var mutable = snapshot
        guard syncReducer.integrateSessionReply(session, into: &mutable, since: client?.replyGeneration) else {
            // A later revision arrived before the HTTP response. Invalidate both cursors so an
            // unchanged delta cannot mask the canonical row, even if the socket is otherwise idle.
            pollGeneration &+= 1
            stateStream?.close()
            stateStream = nil
            syncReducer.reset()
            lastEtag = nil
            let hostID = activeHost?.id
            Task { [weak self] in
                guard let self, self.activeHost?.id == hostID, self.scenePhase == .active, !self.isLockedOut else { return }
                await self.forceSync()
            }
            return
        }
        snapshot = mutable
        updateActivities()
        lastEtag = nil
        // A poll sent before this reply could carry the session's older state: drop it.
        pollGeneration &+= 1
    }

    // MARK: - Offline Outbox & Local Drafts

    /// What became of one outbox message's send.
    private enum OutboxDelivery {
        case sent
        /// The PC could not be reached: the message stays pending, or is failed when it may have arrived.
        case unreachable(String)
        /// The PC answered with an error: the message is failed.
        case refused(String)
        /// Gone, or already on the wire.
        case skipped
    }

    /// The active host's waiting messages for a session, oldest first.
    public func outboxItems(sessionID: String) -> [OutboxItem] {
        guard let hostID = activeHost?.id else { return [] }
        return promptOutbox.items(hostID: hostID, sessionID: sessionID)
    }

    /// The active host's waiting messages, every session.
    public var outboxCount: Int {
        guard let hostID = activeHost?.id else { return 0 }
        return promptOutbox.items(hostID: hostID).count
    }

    /// Messages of this session still to go out on their own: a new one must wait behind them.
    public func hasUnsentOutboxItems(sessionID: String) -> Bool {
        guard let hostID = activeHost?.id else { return false }
        return promptOutbox.hasUnsent(hostID: hostID, sessionID: sessionID)
    }

    /// Reads the active host's outbox for display; not while Face ID locks the app.
    public func loadOutbox() async {
        guard !isLockedOut, let hostID = activeHost?.id else { return }
        await promptOutbox.load(hostID: hostID)
    }

    /// Holds a message for the active host behind the session's earlier ones: a `pending` one goes out on its own once the
    /// PC answers, a `failed` one (sent without an answer, so it may have arrived) waits for the user. Throws, holding
    /// nothing, when the outbox is full or cannot be saved.
    public func queuePrompt(
        session: SessionSummary,
        text: String,
        images: [PendingImageAttachment],
        pdfs: [PendingPdfAttachment],
        state: OutboxItem.State = .pending,
        lastError: String? = nil
    ) async throws {
        guard let hostID = activeHost?.id else { throw PromptOutboxError.notSaved("No PC is selected.") }
        try await promptOutbox.enqueue(OutboxItem(
            hostID: hostID,
            sessionID: session.id,
            draftKey: session.draftKey,
            text: text,
            images: images,
            pdfs: pdfs,
            lastError: lastError,
            state: state
        ))
    }

    private func cancelOutboxRetry() {
        outboxRetry?.cancel()
        outboxRetry = nil
        outboxRetrySeconds = 1
    }

    /// A healthy stream sends nothing when the workspace is idle. Retry a definitely unsent item
    /// independently of stream updates. A failed or uncertain item never enters this queue.
    private func retryPendingOutbox(hostID: UUID) {
        guard outboxRetry == nil, activeHost?.id == hostID, scenePhase == .active, !isLockedOut,
              canPerformMutatingActions, promptOutbox.hasPending(hostID: hostID) else { return }
        let delay = outboxRetrySeconds
        outboxRetrySeconds = min(30, delay * 2)
        outboxRetry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard !Task.isCancelled, let self else { return }
            self.outboxRetry = nil
            guard self.activeHost?.id == hostID else { return }
            self.scheduleOutboxFlush()
        }
    }

    /// The active host answered and its outbox is either unread or has messages waiting.
    func scheduleOutboxFlush() {
        guard outboxRetry == nil, !isFlushingOutbox, scenePhase == .active, !isLockedOut,
              canPerformMutatingActions, let hostID = activeHost?.id,
              !promptOutbox.isLoaded(hostID: hostID) || promptOutbox.hasPending(hostID: hostID) else { return }
        Task { await flushOutbox() }
    }

    /// Send pending messages oldest first, pausing on a connectivity failure. A refusal waits for the user.
    public func flushOutbox() async {
        guard !isFlushingOutbox, scenePhase == .active, !isLockedOut, canPerformMutatingActions,
              let hostID = activeHost?.id else { return }
        isFlushingOutbox = true
        defer { isFlushingOutbox = false }
        guard await promptOutbox.load(hostID: hostID) else { return }
        var sent = 0, refused = 0
        sending: while scenePhase == .active, !isLockedOut, canPerformMutatingActions,
                       activeHost?.id == hostID, let client = activeClient, let next = promptOutbox.items(hostID: hostID).first(where: { $0.state == .pending }) {
            switch await deliverOutboxItem(next.id, hostID: hostID, client: client) {
            case .sent: sent += 1; cancelOutboxRetry()
            case .refused: refused += 1
            case .unreachable, .skipped: break sending
            }
        }
        if refused > 0 {
            showToast(refused == 1
                ? String(localized: "A message written offline was refused by the PC. It is kept above the composer.", bundle: .main)
                : String(localized: "\(refused) messages written offline were refused by the PC. They are kept above the composer.", bundle: .main), isError: true)
        } else if sent > 0 {
            showToast(sent == 1
                ? String(localized: "Sent the message written while the PC was unreachable.", bundle: .main)
                : String(localized: "Sent \(sent) messages written while the PC was unreachable.", bundle: .main))
        }
    }

    /// Send now on one waiting message, whatever its state: the user's own resend, so a failed one (which may have
    /// arrived) goes again too.
    public func sendOutboxItemNow(_ id: UUID) async {
        guard !isLockedOut, let hostID = activeHost?.id, let client = activeClient else { return }
        switch await deliverOutboxItem(id, hostID: hostID, client: client) {
        case .sent:
            notificationManager.triggerHaptic(.lightTap)
            scheduleOutboxFlush()
        case .unreachable(let message), .refused(let message):
            showToast(message, isError: true)
            notificationManager.triggerHaptic(.error)
        case .skipped:
            break
        }
    }

    public func deleteOutboxItem(_ id: UUID) async {
        guard let hostID = activeHost?.id, let item = promptOutbox.item(id, hostID: hostID), item.state != .sending else { return }
        await promptOutbox.remove(id, hostID: hostID)
    }

    /// Takes a waiting message out of the outbox to edit it in the composer; nil while it is being sent.
    public func takeOutboxItem(_ id: UUID) async -> OutboxItem? {
        guard let hostID = activeHost?.id, let item = promptOutbox.item(id, hostID: hostID), item.state != .sending else { return nil }
        await promptOutbox.remove(id, hostID: hostID)
        return item
    }

    private func deliverOutboxItem(_ id: UUID, hostID: UUID, client: CompanionClient) async -> OutboxDelivery {
        guard let item = promptOutbox.item(id, hostID: hostID), item.state != .sending else { return .skipped }
        do {
            // On disk as sending before it is on the wire: if the app ends mid-send, it is never resent on its own.
            try await promptOutbox.update(id, hostID: hostID, state: .sending, lastError: item.lastError)
        } catch {
            let message = String(localized: "The outbox could not be saved on this phone: \(error.localizedDescription)", bundle: .main)
            try? await promptOutbox.update(id, hostID: hostID, state: item.state, lastError: message)
            return .unreachable(message)
        }
        // Disk persistence yields to the main actor. Recheck access before anything goes on the wire.
        guard scenePhase == .active, !isLockedOut, canPerformMutatingActions, activeHost?.id == hostID else {
            try? await promptOutbox.update(id, hostID: hostID, state: item.state, lastError: item.lastError)
            return .skipped
        }
        // As the composer decides: a working session queues it as a follow-up, an idle one takes it as a prompt. A
        // session this phone does not know goes as a follow-up, which the PC runs as a prompt when the session is idle.
        let working = snapshot.sessions.first(where: { $0.id == item.sessionID })?.isWorking ?? true
        let previews = item.images.compactMap(\.previewDataURL)
        do {
            let updated = try await client.sendSessionPrompt(
                sessionId: item.sessionID,
                type: working ? "follow_up" : "prompt",
                message: item.text,
                images: item.images.map(\.wireImagePart),
                preview: previews.isEmpty ? nil : previews,
                pdfs: item.pdfs.map(\.wirePromptEntry)
            )
            await promptOutbox.remove(id, hostID: hostID)
            if activeHost?.id == hostID { integrateSession(updated, from: client) }
            await clearDeliveredDraft(item, client: client)
            return .sent
        } catch {
            let apiError = (error as? CompanionAPIError) ?? TailscaleDiagnostic.classifyTransport(error, host: activeHost)
            if apiError.kind == .decodingFailed {
                // The PC took it (a 2xx reply) but the reply did not decode: delivered, so it is not kept to send again.
                await promptOutbox.remove(id, hostID: hostID)
                await clearDeliveredDraft(item, client: client)
                if activeHost?.id == hostID { await forceSync() }
                return .sent
            }
            if apiError.definitelyNotDelivered {
                try? await promptOutbox.update(id, hostID: hostID, state: item.state, lastError: apiError.localizedDescription)
                if item.state == .pending { retryPendingOutbox(hostID: hostID) }
                return .unreachable(apiError.localizedDescription)
            }
            if apiError.kind.isConnectivityFailure || apiError.kind == .cancelled {
                let message = PromptOutbox.uncertainDeliveryMessage(apiError)
                try? await promptOutbox.update(id, hostID: hostID, state: .failed, lastError: message)
                return .unreachable(message)
            }
            try? await promptOutbox.update(id, hostID: hostID, state: .failed, lastError: apiError.localizedDescription)
            return .refused(apiError.localizedDescription)
        }
    }

    /// After a delivery, clears the session's host draft while it still holds that message: the same text, or saved
    /// before the message was queued (the phone could not clear it then). A draft written later, elsewhere, stays.
    private func clearDeliveredDraft(_ item: OutboxItem, client: CompanionClient) async {
        let names = item.images.map(\.name) + item.pdfs.map(\.name)
        guard let draft = try? await client.fetchDraft(key: item.draftKey, haveNames: names) else { return }
        guard !draft.text.isEmpty || !draft.images.isEmpty || !(draft.pdfs ?? []).isEmpty else { return }
        let savedBefore = (draft.at ?? 0) <= item.createdAt.timeIntervalSince1970 * 1000
        guard draft.text == item.text || savedBefore else { return }
        _ = try? await client.saveDraft(key: item.draftKey, text: "", images: [], pdfs: [])
    }

    private func localDraftKey(sessionID: String) -> String? {
        guard let hostID = activeHost?.id else { return nil }
        return Self.localDraftDefaultsPrefix + hostID.uuidString + "." + sessionID
    }

    /// The draft text the composer kept on the phone for this session when the PC could not store it.
    public func localDraft(sessionID: String) -> LocalComposerDraft? {
        guard let key = localDraftKey(sessionID: sessionID), let value = defaults.object(forKey: key) else { return nil }
        guard let data = value as? Data, let draft = try? JSONDecoder().decode(LocalComposerDraft.self, from: data) else {
            defaults.removeObject(forKey: key)
            return nil
        }
        return draft
    }

    /// Keeps a draft's text on the phone; empty text removes it.
    public func setLocalDraft(_ text: String, sessionID: String) {
        guard let key = localDraftKey(sessionID: sessionID) else { return }
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            defaults.removeObject(forKey: key)
        } else if let data = try? JSONEncoder().encode(LocalComposerDraft(text: text)) {
            defaults.set(data, forKey: key)
        }
    }

    private func pendingEnhanceKey(scope: String) -> String? {
        guard let hostID = activeHost?.id else { return nil }
        return Self.pendingEnhanceDefaultsPrefix + hostID.uuidString + "." + scope
    }

    /// The enhance this phone started from a composer (`scope`: `session:<id>` or `new-session`) and has not settled yet,
    /// or whose result it read but nobody applied; stale ones are dropped here.
    public func pendingEnhance(scope: String) -> PendingEnhance? {
        guard let key = pendingEnhanceKey(scope: scope), let data = defaults.data(forKey: key) else { return nil }
        guard let record = try? JSONDecoder().decode(PendingEnhance.self, from: data), !record.isStale else {
            defaults.removeObject(forKey: key)
            return nil
        }
        return record
    }

    /// Keeps (or with nil forgets) a composer's enhance on the phone.
    public func setPendingEnhance(_ record: PendingEnhance?, scope: String) {
        guard let key = pendingEnhanceKey(scope: scope) else { return }
        if let record, let data = try? JSONEncoder().encode(record) {
            defaults.set(data, forKey: key)
        } else {
            defaults.removeObject(forKey: key)
        }
    }

    // MARK: - OMP History Preview Cache

    /// The last preview read for a history file, reused while the file is unchanged so reopening a preview shows it at
    /// once (the sheet still refreshes it). Keyed by file and its `updatedAt`, so a changed file is never shown stale.
    public func cachedNativePreview(file: String, updatedAt: String) -> NativeSessionPreview? {
        guard let entry = nativePreviewCache[file], entry.updatedAt == updatedAt else { return nil }
        return entry.preview
    }

    public func rememberNativePreview(_ preview: NativeSessionPreview, file: String, updatedAt: String) {
        if nativePreviewCache[file] == nil, nativePreviewCache.count >= 12,
           let oldest = nativePreviewCache.min(by: { $0.value.storedAt < $1.value.storedAt })?.key {
            nativePreviewCache.removeValue(forKey: oldest)
        }
        nativePreviewCache[file] = NativePreviewCacheEntry(updatedAt: updatedAt, preview: preview, storedAt: Date())
    }

    public func abortActiveSession() async {
        guard let session = selectedSession, let client = activeClient else { return }
        do {
            let updated = try await client.abortSession(sessionId: session.id, abortRetry: session._retry != nil)
            integrateSession(updated, from: client)
            notificationManager.triggerHaptic(.lightTap)
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func togglePin(for session: SessionSummary) async {
        if await setPinned(key: session.panelKey, pinned: !isPinned(session)) {
            notificationManager.triggerHaptic(.selection)
        }
    }

    public func toggleArchive(for session: SessionSummary) async {
        if await setArchived(key: session.panelKey, archived: !isArchived(session)) {
            notificationManager.triggerHaptic(.selection)
        }
    }

    /// Pins or unpins any panel key (`s:<id>` for a session, `f:<file>` for an OMP history transcript). The reply's
    /// lists are applied at once, and polls already in flight are dropped so a reply read before the change cannot put
    /// the old lists back; a fresh poll then confirms them.
    @discardableResult
    public func setPinned(key: String, pinned: Bool) async -> Bool {
        guard let client = activeClient else { return false }
        let hostID = activeHostID
        do {
            let res = try await client.setPinned(key: key, pinned: pinned)
            guard hostID == activeHostID else { return false }
            applyListMutation(pinned: res.pinned, archived: res.archived)
            await forceSync()
            return true
        } catch {
            showToast(error.localizedDescription, isError: true)
            return false
        }
    }

    @discardableResult
    public func setArchived(key: String, archived: Bool) async -> Bool {
        guard let client = activeClient else { return false }
        let hostID = activeHostID
        do {
            let res = try await client.setArchived(key: key, archived: archived)
            guard hostID == activeHostID else { return false }
            applyListMutation(pinned: res.pinned, archived: res.archived)
            await forceSync()
            return true
        } catch {
            showToast(error.localizedDescription, isError: true)
            return false
        }
    }

    private func applyListMutation(pinned: [String], archived: [String]) {
        pollGeneration &+= 1
        snapshot.pinned = pinned
        snapshot.archived = archived
    }

    public func completeSession(_ session: SessionSummary) async {
        guard let client = activeClient else { return }
        do {
            let updated = try await client.completeSession(sessionId: session.id)
            integrateSession(updated, from: client)
            notificationManager.triggerHaptic(.success)
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func hideSession(_ session: SessionSummary) async {
        guard let client = activeClient else { return }
        do {
            let updated = try await client.hideSession(sessionId: session.id)
            integrateSession(updated, from: client)
            if selectedSessionID == session.id {
                selectedSessionID = nil
                isDetailActiveOnCompact = false
            }
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    /// Discard Draft (the session's ⋯ menu): the only way a draft session (Enhance on New session) goes besides sending
    /// it. Leaving it, on this phone or any dashboard, keeps it with its text, attachments and enhance result. The
    /// companion removes the session, its draft, OMP process, session file and worktree or folder copy.
    public func discardDraft(_ session: SessionSummary) async {
        guard canPerformMutatingActions, let client = activeClient else { return }
        do {
            guard try await client.discardDraftSession(sessionId: session.id) else {
                showToast(String(localized: "This session was already sent, so it is no longer a draft.", bundle: .main), isError: true)
                return
            }
            if selectedSessionID == session.id {
                selectedSessionID = nil
                isDetailActiveOnCompact = false
            }
            notificationManager.triggerHaptic(.success)
            await pollOnce()
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    /// Delete Conversation's confirmation: what the companion would remove and keep, in its own words. Nil (with a toast)
    /// when it refuses, e.g. a session open in a terminal.
    public func deleteConversationPlan(_ session: SessionSummary) async -> DeleteConversationPlan? {
        guard canPerformMutatingActions, let client = activeClient else { return nil }
        do {
            return try await client.deleteConversationPlan(sessionId: session.id)
        } catch {
            showToast(error.localizedDescription, isError: true)
            return nil
        }
    }

    /// Delete Conversation (the row's swipe and context menu): the companion's one delete for any session on any engine
    /// (`POST /api/sessions/delete`, as on the dashboard). It stops the session first and refuses, deleting nothing, when
    /// that fails. Once deleted, the phone forgets it at once: its row, selection, local draft, kept enhance and waiting
    /// outbox messages, so nothing here sends to it or saves for it again.
    public func deleteConversation(_ session: SessionSummary) async {
        guard canPerformMutatingActions, let client = activeClient else { return }
        do {
            let result = try await client.deleteConversation(sessionId: session.id)
            await forgetDeletedSession(session.id)
            notificationManager.triggerHaptic(.success)
            showToast(result.pending == true
                ? String(localized: "Deleted “\(session.title)”. Windows still holds its folder; it is removed once Windows lets go of it.", bundle: .main)
                : String(localized: "Deleted “\(session.title)”", bundle: .main))
            await pollOnce()
            await refreshNativeSessions(force: true)
        } catch {
            notificationManager.triggerHaptic(.error)
            showToast(error.localizedDescription, isError: true)
        }
    }

    private func forgetDeletedSession(_ id: String) async {
        var mutable = snapshot
        mutable.sessions.removeAll { $0.id == id }
        mutable.archived.removeAll { $0 == "s:\(id)" }
        mutable.pinned.removeAll { $0 == "s:\(id)" }
        mutable.drafts?["session:\(id)"] = nil
        snapshot = mutable
        lastEtag = nil
        // A poll sent before the delete still lists the session: drop it.
        pollGeneration &+= 1
        cachedDiffsBySession[id] = nil
        if selectedSessionID == id {
            selectedSessionID = nil
            isDetailActiveOnCompact = false
        }
        setLocalDraft("", sessionID: id)
        setPendingEnhance(nil, scope: "session:\(id)")
        if let hostID = activeHost?.id {
            for item in promptOutbox.items(hostID: hostID, sessionID: id) where item.state != .sending {
                await promptOutbox.remove(item.id, hostID: hostID)
            }
        }
    }

    public func renameSession(_ session: SessionSummary, to name: String) async {
        guard let client = activeClient else { return }
        do {
            let updated = try await client.renameSession(sessionId: session.id, name: name)
            integrateSession(updated, from: client)
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func cacheWorktreeDiff(_ diff: ChangesWorktreeResponse, for sessionID: String) {
        cachedDiffsBySession[sessionID] = diff
    }

    public func updateProjectsOrder(_ order: [String], engine: String, collapsed: [String]? = nil) async {
        let projectsByID = Dictionary(snapshot.projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let normalizedOrder = order.map { projectsByID[$0]?.path ?? $0 }
        await saveUILayout(groupOrder: normalizedOrder, engine: engine, collapsed: collapsed, revertOnFailure: true)
    }

    public func toggleGroupCollapsed(_ key: String, legacyProjectID: String? = nil) async {
        var next = effectiveCollapsed
        let wasCollapsed = isGroupCollapsed(key, legacyProjectID: legacyProjectID)
        let expand = next.filter {
            SidebarLayoutHelper.isCollapsedMatch($0, groupKey: key, legacyProjectID: legacyProjectID)
        }
        next.removeAll {
            SidebarLayoutHelper.isCollapsedMatch($0, groupKey: key, legacyProjectID: legacyProjectID)
        }
        if !wasCollapsed {
            next.append(key)
        }
        notificationManager.triggerHaptic(.selection)
        await saveUILayout(collapsed: next, change: (collapse: wasCollapsed ? [] : [key], expand: expand), revertOnFailure: true)
    }

    public func setAllGroupsCollapsed(_ collapsed: Bool, keys: [String]) async {
        guard !keys.isEmpty else { return }
        let projectsByPathNorm = Dictionary(
            snapshot.projects.map { (SidebarLayoutHelper.normalizePathKey($0.path), $0.id) },
            uniquingKeysWith: { first, _ in first }
        )
        var next = effectiveCollapsed
        var expand: [String] = []
        for key in keys {
            let legacyID = projectsByPathNorm[SidebarLayoutHelper.normalizePathKey(key)]
            let match = { (stored: String) in
                SidebarLayoutHelper.isCollapsedMatch(stored, groupKey: key, legacyProjectID: legacyID)
            }
            expand += next.filter(match)
            next.removeAll(where: match)
            if collapsed {
                next.append(key)
            }
        }
        notificationManager.triggerHaptic(.selection)
        await saveUILayout(collapsed: next, change: (collapse: collapsed ? keys : [], expand: expand), revertOnFailure: true)
    }

    public func moveGroup(key: String, beforeKey: String?, visibleKeys: [String], engine: String) async {
        let nextOrder = SidebarLayoutHelper.moveGroup(
            key: key,
            beforeKey: beforeKey,
            currentOrder: effectiveGroupOrder(engine: engine),
            visibleKeys: visibleKeys
        )
        await saveUILayout(groupOrder: nextOrder, engine: engine, revertOnFailure: true)
    }

    /// Group by Project › Recent (as the web sidebar's ⇅ Recent): `keysByRecency` are the shown workspace groups' keys,
    /// newest shown session first (`DashboardView.recentGroupOrderKeys`); the rest of engine filter `engine`'s saved order
    /// follows. Saved as that filter's group order, like a drag, so it syncs to every dashboard and stays until changed;
    /// the other engine filters keep their own order.
    public func sortGroupsByRecent(keysByRecency: [String], engine: String) async {
        let seen = Set(keysByRecency.map(SidebarLayoutHelper.normalizePathKey))
        // Legacy project-id entries name a workspace by id; drop those of the workspaces now placed.
        let idToNorm = Dictionary(
            snapshot.projects.map { ($0.id, SidebarLayoutHelper.normalizePathKey($0.path)) },
            uniquingKeysWith: { first, _ in first }
        )
        let rest = effectiveGroupOrder(engine: engine).filter { raw in
            !seen.contains(SidebarLayoutHelper.normalizePathKey(raw)) && !(idToNorm[raw].map(seen.contains) ?? false)
        }
        notificationManager.triggerHaptic(.selection)
        await saveUILayout(groupOrder: keysByRecency + rest, engine: engine, revertOnFailure: true)
    }

    public func reconcileGroupOrderIfNeeded(visibleKeys: [String], presentNormalizedKeys: Set<String>, engine: String) async {
        guard hasReceivedLiveSnapshotForHost, canPerformMutatingActions else { return }
        let current = effectiveGroupOrder(engine: engine)
        let result = SidebarLayoutHelper.reconcileGroupOrder(
            saved: current,
            visibleKeys: visibleKeys,
            presentNormalizedKeys: presentNormalizedKeys,
            projects: snapshot.projects,
            allowPrune: hasLoadedNativeSessions
        )
        guard result.didChange, result.order != current else { return }
        await saveUILayout(groupOrder: result.order, engine: engine, revertOnFailure: false)
    }

    /// `change`: the collapsed keys added and removed, sent instead of the whole `collapsed` list (which only shows here at
    /// once), so the companion applies them to its list as saved and another device's change since is kept.
    /// `groupOrder` is saved as engine filter `engine`'s order; the other filters' orders are left as they are.
    public func saveUILayout(groupOrder: [String]? = nil, engine: String = "all", collapsed: [String]? = nil, change: (collapse: [String], expand: [String])? = nil, revertOnFailure: Bool = true) async {
        let engine = Self.orderEngine(engine)
        guard let client = activeClient else {
            if revertOnFailure {
                showToast(String(localized: "Not connected to companion host.", bundle: .main), isError: true)
            }
            return
        }
        let hostID = activeHostID
        let prevUI = snapshot.ui
        let prevOrderOverride = localGroupOrderOverrides[engine]
        let prevCollapsedOverride = localCollapsedOverride

        uiMutationSeq &+= 1
        let mySeq = uiMutationSeq
        let now = Date()

        var nextUI = snapshot.ui ?? SidebarUI()
        if let groupOrder {
            localGroupOrderOverrides[engine] = UILocalOverride(value: groupOrder, updatedAt: now, seq: mySeq)
            nextUI.setOrder(groupOrder, forEngine: engine)
        }
        if let collapsed {
            localCollapsedOverride = UILocalOverride(value: collapsed, updatedAt: now, seq: mySeq)
            nextUI.collapsed = collapsed
        }
        snapshot.ui = nextUI

        do {
            var saved = try await client.saveUI(
                groupOrder: groupOrder,
                engine: engine,
                collapsed: change == nil ? collapsed : nil,
                collapse: change?.collapse,
                expand: change?.expand
            )
            // A companion from before collapse/expand ignores them and answers with its list unchanged: send the whole list.
            if let change, let collapsed {
                let got = Set(saved.collapsed ?? [])
                if !change.collapse.allSatisfy(got.contains) || change.expand.contains(where: { got.contains($0) && !change.collapse.contains($0) }) {
                    saved = try await client.saveUI(collapsed: collapsed)
                }
            }
            guard hostID == activeHostID else { return }
            var merged = snapshot.ui ?? saved
            if groupOrder != nil {
                if localGroupOrderOverrides[engine]?.seq == mySeq {
                    merged.setOrder(saved.savedOrder(forEngine: engine) ?? groupOrder, forEngine: engine)
                    localGroupOrderOverrides[engine] = UILocalOverride(value: saved.savedOrder(forEngine: engine) ?? groupOrder ?? [], updatedAt: Date(), seq: mySeq)
                }
            }
            // The other filters' orders as the companion saved them (all of them when no order was sent).
            for other in ["all", "omp", "claude", "agy", "codex"] where groupOrder == nil || other != engine {
                merged.setOrder(saved.savedOrder(forEngine: other) ?? merged.savedOrder(forEngine: other), forEngine: other)
            }
            if collapsed != nil {
                if localCollapsedOverride?.seq == mySeq {
                    merged.collapsed = saved.collapsed
                    localCollapsedOverride = UILocalOverride(value: saved.collapsed ?? collapsed ?? [], updatedAt: Date(), seq: mySeq)
                }
            } else {
                merged.collapsed = saved.collapsed ?? merged.collapsed
            }
            snapshot.ui = merged
            reconcileLocalUIOverrides()
        } catch {
            guard hostID == activeHostID else { return }
            if revertOnFailure {
                var revertedUI = snapshot.ui ?? prevUI ?? SidebarUI()
                if groupOrder != nil && localGroupOrderOverrides[engine]?.seq == mySeq {
                    localGroupOrderOverrides[engine] = prevOrderOverride
                    revertedUI.setOrder(prevOrderOverride?.value ?? prevUI?.savedOrder(forEngine: engine), forEngine: engine)
                }
                if collapsed != nil && localCollapsedOverride?.seq == mySeq {
                    localCollapsedOverride = prevCollapsedOverride
                    revertedUI.collapsed = prevCollapsedOverride?.value ?? prevUI?.collapsed
                }
                snapshot.ui = revertedUI
            }
            showToast(error.localizedDescription, isError: true)
        }
    }

    private func reconcileLocalUIOverrides() {
        let now = Date()
        for (engine, orderOverride) in localGroupOrderOverrides {
            let serverOrder = snapshot.ui?.order(forEngine: engine) ?? []
            let matches = serverOrder.map(SidebarLayoutHelper.normalizePathKey) == orderOverride.value.map(SidebarLayoutHelper.normalizePathKey)
            if matches || now.timeIntervalSince(orderOverride.updatedAt) > 15 {
                localGroupOrderOverrides[engine] = nil
            }
        }
        if let collapsedOverride = localCollapsedOverride {
            let serverCollapsed = snapshot.ui?.collapsed ?? []
            let matches = Set(serverCollapsed.map(SidebarLayoutHelper.normalizePathKey)) == Set(collapsedOverride.value.map(SidebarLayoutHelper.normalizePathKey))
            if matches || now.timeIntervalSince(collapsedOverride.updatedAt) > 15 {
                localCollapsedOverride = nil
            }
        }
        for (engine, orderOverride) in localGroupOrderOverrides {
            var ui = snapshot.ui ?? SidebarUI()
            ui.setOrder(orderOverride.value, forEngine: engine)
            snapshot.ui = ui
        }
        if let collapsedOverride = localCollapsedOverride {
            var ui = snapshot.ui ?? SidebarUI()
            ui.collapsed = collapsedOverride.value
            snapshot.ui = ui
        }
    }

    private func updateUnseenSessions(sessions: [SessionSummary], isInitialSnapshot: Bool) {
        let visible = sessions.filter { $0.hidden != true }
        let viewingID = (scenePhase == .active) ? selectedSessionID : nil

        if !isInitialSnapshot && !priorSessionAttention.isEmpty {
            for s in visible {
                guard let prev = priorSessionAttention[s.id] else { continue }
                let reqCount = s.uiRequests?.count ?? 0
                let ended = prev.status == .running || prev.status == .queued || (s.workFinishedAt != nil && s.workFinishedAt != prev.workFinishedAt)
                let triggered: Bool
                if reqCount > prev.uiRequestCount {
                    triggered = true
                } else if s.status == .error && (prev.status != .error || ended) {
                    triggered = true
                } else if s.status == .review && ended {
                    triggered = true
                } else {
                    triggered = false
                }
                if triggered && s.id != viewingID {
                    unseenSessionIDs.insert(s.id)
                }
            }
        }

        priorSessionAttention = Dictionary(
            visible.map { ($0.id, PriorSessionAttention(status: $0.status, uiRequestCount: $0.uiRequests?.count ?? 0, workFinishedAt: $0.workFinishedAt)) },
            uniquingKeysWith: { _, later in later }
        )

        let byID = Dictionary(visible.map { ($0.id, $0) }, uniquingKeysWith: { _, later in later })
        for id in Array(unseenSessionIDs) {
            guard let s = byID[id] else {
                unseenSessionIDs.remove(id)
                continue
            }
            if id == viewingID || s.status == .done || (s.status == .running && (s.uiRequests?.isEmpty ?? true)) {
                unseenSessionIDs.remove(id)
            }
        }
    }

    public func updateProject(_ project: WorkspaceProject, name: String? = nil, color: String? = nil, hidden: Bool? = nil) async {
        guard let client = activeClient else { return }
        do {
            let updated = try await client.updateProject(id: project.id, name: name, color: color, hidden: hidden)
            if let idx = snapshot.projects.firstIndex(where: { $0.id == updated.id }) {
                snapshot.projects[idx] = updated
            }
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func openInEditor(path: String, cwd: String? = nil, line: Int? = nil) async {
        guard let client = activeClient else { return }
        do {
            let res = try await client.openFile(path: path, cwd: cwd, line: line)
            showToast(String(localized: "Opened \(URL(fileURLWithPath: res.path).lastPathComponent) in \(res.editor)", bundle: .main))
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func openTerminalOnHost(path: String) async {
        guard let client = activeClient else { return }
        do {
            let res = try await client.openTerminal(path: path)
            showToast(String(localized: "Opened terminal in \(res.path)", bundle: .main))
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func setHostEditor(_ editor: String) async {
        guard let client = activeClient else { return }
        do {
            let saved = try await client.setEditor(editor)
            snapshot.editor = saved
            showToast(String(localized: "Saved editor", bundle: .main))
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func setHostEnhanceMode(_ mode: String) async {
        guard let client = activeClient else { return }
        let prev = snapshot.enhanceMode
        snapshot.enhanceMode = mode
        do {
            let saved = try await client.setEnhanceMode(mode)
            snapshot.enhanceMode = saved
        } catch {
            snapshot.enhanceMode = prev
            showToast(error.localizedDescription, isError: true)
        }
    }

    /// Write new tests / Allow smoke runs / Preview before render (Settings › Enhance): applied at once, a failed save puts
    /// the previous value back. A companion without the video review setting answers nil for it.
    public func setHostEnhanceChecks(tests: Bool? = nil, smoke: Bool? = nil, videoReview: Bool? = nil) async {
        guard let client = activeClient else { return }
        let prevTests = snapshot.enhanceTests, prevSmoke = snapshot.enhanceSmoke, prevReview = snapshot.enhanceVideoReview
        if let tests { snapshot.enhanceTests = tests }
        if let smoke { snapshot.enhanceSmoke = smoke }
        if let videoReview { snapshot.enhanceVideoReview = videoReview }
        do {
            let saved = try await client.setEnhanceChecks(tests: tests, smoke: smoke, videoReview: videoReview)
            snapshot.enhanceTests = saved.tests
            snapshot.enhanceSmoke = saved.smoke
            snapshot.enhanceVideoReview = saved.videoReview
        } catch {
            snapshot.enhanceTests = prevTests
            snapshot.enhanceSmoke = prevSmoke
            snapshot.enhanceVideoReview = prevReview
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func setAutoShutdown(on: Bool) async {
        guard let client = activeClient else { return }
        do {
            let state = try await client.setAutoShutdown(on: on)
            snapshot.autoShutdown = state
            if on { snapshot.autoRestart?.on = false }
            notificationManager.triggerHaptic(.selection)
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    /// The companion restarts itself once no work is left; the poll then sees its new instance.
    public func setAutoRestart(on: Bool) async {
        guard let client = activeClient else { return }
        do {
            snapshot.autoRestart = try await client.setAutoRestart(on: on)
            if on { snapshot.autoShutdown?.on = false }
            notificationManager.triggerHaptic(.selection)
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    public func restartCompanionHost() async {
        guard let client = activeClient else { return }
        let previous = snapshot.instance
        do {
            _ = try await client.restartHost()
            showToast(String(localized: "Companion host restarting…", bundle: .main))
            notificationManager.triggerHaptic(.warning)
            waitForNewInstance(after: previous, upTo: 5 * 60) { [weak self] _ in
                self?.showToast(String(localized: "Companion restarted", bundle: .main))
            }
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }

    /// The desktop app checks for its own update (Updates & Host Power ▸ Update Desktop App, the web's ⋯ ▸ Update app):
    /// when it finds one it downloads, installs and restarts without asking, and this waits for the new companion.
    public func updateDesktopApp() async {
        guard let client = activeClient else { return }
        let previous = snapshot.instance, previousVersion = snapshot.appVersion ?? ""
        showToast(String(localized: "Checking for updates…", bundle: .main))
        let reply: AppUpdateResponse
        do {
            reply = try await client.startAppUpdate()
        } catch {
            showToast(error.localizedDescription, isError: true)
            return
        }
        switch reply.state {
        case "up-to-date":
            showToast(reply.current.map { String(localized: "OMP Control Room \($0) is up to date.", bundle: .main) }
                ?? String(localized: "OMP Control Room is up to date.", bundle: .main))
        case "error":
            let detail = [reply.error?.title.map { "\($0)." }, reply.error?.advice].compactMap { $0 }.joined(separator: " ")
            showToast(detail.isEmpty ? String(localized: "The update check failed.", bundle: .main) : detail, isError: true)
        case "downloading", "installing":
            showToast(reply.version.map { String(localized: "Updating to \($0). The app restarts when it is ready.", bundle: .main) }
                ?? String(localized: "Updating to the new version. The app restarts when it is ready.", bundle: .main))
            notificationManager.triggerHaptic(.success)
            // The runtime download can be large: up to an hour, as on the web.
            waitForNewInstance(after: previous, upTo: 60 * 60) { [weak self] next in
                let version = next.appVersion ?? ""
                self?.showToast(!version.isEmpty && version != previousVersion
                    ? String(localized: "OMP Control Room updated to \(version)", bundle: .main)
                    : String(localized: "OMP Control Room restarted", bundle: .main))
            }
        default:
            showToast(String(localized: "The update check gave no answer. Try again.", bundle: .main), isError: true)
        }
    }

    /// Polls the tiny GET /api/instance every 3 s (not the whole state) until a companion with another instance id
    /// answers on the active host, then resyncs from scratch at once instead of at the end of the poll backoff.
    private func waitForNewInstance(after previous: String?, upTo seconds: TimeInterval, then done: @escaping (InstanceResponse) -> Void) {
        guard let hostID = activeHostID else { return }
        instanceWaitTask?.cancel()
        instanceWaitTask = Task { [weak self] in
            let end = Date().addingTimeInterval(seconds)
            while Date() < end, !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                guard let self, !Task.isCancelled, self.activeHostID == hostID, let client = self.activeClient else { return }
                guard let reply = try? await client.fetchInstance() else { continue }
                guard reply.instance != previous, self.activeHostID == hostID else { continue }
                self.companionInstanceChanged()
                self.snapshot.instance = reply.instance
                self.snapshot.appVersion = reply.appVersion
                done(reply)
                self.startPolling()
                return
            }
            if !Task.isCancelled, let self, self.activeHostID == hostID {
                self.showToast(String(localized: "The companion did not come back. Check it on that computer.", bundle: .main), isError: true)
            }
        }
    }

    /// A new companion process: forget the old one's delta cursors, ETag and backoff.
    private func companionInstanceChanged() {
        hostProtocol = HostProtocol()
        syncReducer.reset()
        lastEtag = nil
        consecutivePollFailures = 0
        lastActivityFetchAt = .distantPast
        lastNativeSessionsFetchAt = .distantPast
    }

    public func shutdownCompanionHost() async {
        guard let client = activeClient else { return }
        do {
            _ = try await client.shutdownHost()
            showToast(String(localized: "Shutdown command sent to host", bundle: .main))
            notificationManager.triggerHaptic(.warning)
        } catch {
            showToast(error.localizedDescription, isError: true)
        }
    }
}
