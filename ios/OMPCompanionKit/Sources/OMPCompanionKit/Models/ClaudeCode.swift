import Foundation

/// Claude Code, the companion's second engine (the web's CLAUDE_MODES, CLAUDE_EFFORTS and model labels in local-dist/engines/labels.js).
public enum ClaudeCode {
    public struct Choice: Identifiable, Hashable, Sendable {
        public let id: String
        public let label: String
    }

    public static let engine = "claude"
    public static let models: [Choice] = [
        Choice(id: "opus", label: "Opus"),
        Choice(id: "sonnet", label: "Sonnet"),
        Choice(id: "haiku", label: "Haiku"),
    ]
    public static let efforts = ["low", "medium", "high", "xhigh", "max"]
    public static let permissionModes: [Choice] = [
        Choice(id: "default", label: "Ask before edits"),
        Choice(id: "acceptEdits", label: "Accept edits"),
        Choice(id: "plan", label: "Plan (read-only)"),
        Choice(id: "bypassPermissions", label: "Bypass permissions"),
    ]

    /// Opus, Sonnet or Haiku for Claude's aliases; a full model id as it is.
    public static func modelLabel(_ model: String?) -> String {
        guard let model, !model.isEmpty else { return "Sonnet" }
        if let alias = models.first(where: { $0.id == model }) { return alias.label }
        return model.hasPrefix("anthropic/") ? String(model.dropFirst("anthropic/".count)) : model
    }

    /// The effort Claude Code takes (--effort), or nil for its own default; OMP's "minimal" reads as low.
    public static func effort(_ thinking: String?) -> String? {
        guard let thinking else { return nil }
        if thinking == "minimal" { return "low" }
        return efforts.contains(thinking) ? thinking : nil
    }

    public static func permissionLabel(_ mode: String) -> String {
        permissionModes.first(where: { $0.id == mode })?.label ?? "Ask before edits"
    }
}

/// GET /api/claude: whether the Claude Code CLI is installed, and Settings › Claude Code.
public struct ClaudeStatus: Decodable, Hashable, Sendable {
    public struct Prefs: Decodable, Hashable, Sendable {
        public var defaultEngine: String?
        public var model: String?
        public var effort: String?
        public var permissionMode: String?

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            defaultEngine = c.lenient(String.self, forKey: .defaultEngine)
            model = c.lenient(String.self, forKey: .model)
            effort = c.lenient(String.self, forKey: .effort)
            permissionMode = c.lenient(String.self, forKey: .permissionMode)
        }

        enum CodingKeys: String, CodingKey { case defaultEngine, model, effort, permissionMode }
    }

    public var found: Bool
    public var version: String?
    public var prefs: Prefs?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        found = c.lenientFlag(forKey: .found) ?? false
        version = c.lenient(String.self, forKey: .version)
        prefs = c.lenient(Prefs.self, forKey: .prefs)
    }

    enum CodingKeys: String, CodingKey { case found, version, prefs }
}

/// Antigravity CLI (`agy`), the companion's third engine.
public enum AntigravityCLI {
    public struct Choice: Identifiable, Hashable, Sendable, Decodable {
        public let id: String
        public let label: String
    }

    public static let engine = "agy"
    public static let defaultModels: [Choice] = [
        Choice(id: "gemini-4-carbon", label: "Gemini 4 Carbon"),
        Choice(id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen"),
        Choice(id: "gemini-4-neon", label: "Gemini 4 Neon"),
        Choice(id: "gemini-4-argon", label: "Gemini 4 Argon"),
        Choice(id: "gemini-3.8-flash", label: "Gemini 3.8 Flash"),
        Choice(id: "claude-opus-5-5", label: "Claude Opus 5.5"),
        Choice(id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5"),
        Choice(id: "gpt-oss-120b-medium", label: "GPT-OSS 120B (Medium)"),
    ]
    public static let efforts = ["low", "medium", "high", "xhigh"]
    public static let permissionModes: [Choice] = ClaudeCode.permissionModes.map { Choice(id: $0.id, label: $0.label) }

    public static func modelLabel(_ model: String?, models: [Choice] = defaultModels) -> String {
        guard let model, !model.isEmpty else { return "Gemini 4 Carbon" }
        if let known = models.first(where: { $0.id == model }) { return known.label }
        return model.hasPrefix("antigravity-cli/") ? String(model.dropFirst("antigravity-cli/".count)) : model
    }

    public static func effort(_ thinking: String?) -> String? {
        guard let thinking else { return nil }
        return efforts.contains(thinking) ? thinking : nil
    }

    public static func permissionLabel(_ mode: String) -> String {
        permissionModes.first(where: { $0.id == mode })?.label ?? "Accept edits"
    }
}

/// GET /api/agy: whether the Antigravity CLI (`agy`) is installed, signed in, its models and Settings › Antigravity CLI.
public struct AgyStatus: Decodable, Hashable, Sendable {
    public struct Login: Decodable, Hashable, Sendable {
        public var loggedIn: Bool?
        public var account: String?
        public var method: String?

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            loggedIn = c.lenientFlag(forKey: .loggedIn)
            account = c.lenient(String.self, forKey: .account)
            method = c.lenient(String.self, forKey: .method)
        }

        enum CodingKeys: String, CodingKey { case loggedIn, account, method }
    }

    public struct Prefs: Decodable, Hashable, Sendable {
        public var defaultEngine: String?
        public var model: String?
        public var effort: String?
        public var permissionMode: String?

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            defaultEngine = c.lenient(String.self, forKey: .defaultEngine)
            model = c.lenient(String.self, forKey: .model)
            effort = c.lenient(String.self, forKey: .effort)
            permissionMode = c.lenient(String.self, forKey: .permissionMode)
        }

        enum CodingKeys: String, CodingKey { case defaultEngine, model, effort, permissionMode }
    }

    public var found: Bool
    public var version: String?
    public var login: Login?
    public var prefs: Prefs?
    public var models: [AntigravityCLI.Choice]?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        found = c.lenientFlag(forKey: .found) ?? false
        version = c.lenient(String.self, forKey: .version)
        login = c.lenient(Login.self, forKey: .login)
        prefs = c.lenient(Prefs.self, forKey: .prefs)
        models = c.lenient([AntigravityCLI.Choice].self, forKey: .models)
    }

    enum CodingKeys: String, CodingKey { case found, version, login, prefs, models }
}

/// Codex CLI (`codex`), the companion's fourth engine (the web's CODEX_MODES, CODEX_EFFORTS and codexModelLabel in local-dist/engines/labels.js).
public enum CodexCLI {
    /// A model `codex app-server` lists (model/list), with the reasoning efforts it takes.
    public struct Model: Identifiable, Hashable, Sendable, Decodable {
        public let id: String
        public let label: String
        public var efforts: [String]
        public var defaultEffort: String?
        public var isDefault: Bool

        public init(id: String, label: String, efforts: [String] = CodexCLI.efforts, defaultEffort: String? = nil, isDefault: Bool = false) {
            self.id = id
            self.label = label
            self.efforts = efforts
            self.defaultEffort = defaultEffort
            self.isDefault = isDefault
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, forKey: .id) ?? ""
            label = c.lenient(String.self, forKey: .label) ?? id
            efforts = c.lenient([String].self, forKey: .efforts) ?? CodexCLI.efforts
            defaultEffort = c.lenient(String.self, forKey: .defaultEffort)
            isDefault = c.lenientFlag(forKey: .isDefault) ?? false
        }

        enum CodingKeys: String, CodingKey { case id, label, efforts, defaultEffort, isDefault }
    }

    public struct Mode: Identifiable, Hashable, Sendable {
        public let id: String
        public let label: String
        public let detail: String
    }

    public static let engine = "codex"
    /// The roster the companion falls back on when `model/list` cannot be reached (codex-cli.mjs CODEX_DEFAULT_MODELS).
    public static let defaultModels: [Model] = [
        Model(id: "gpt-6.3-astra", label: "GPT-6.3 Astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "low", isDefault: true),
        Model(id: "gpt-6.2-sol", label: "GPT-6.2 Sol", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium"),
        Model(id: "gpt-6.2-astra", label: "GPT-6.2 Astra", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium"),
    ]
    public static let efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
    /// Codex's modes, in Shift+Tab order. The ids are the companion's shared permission modes (launch.mjs
    /// CODEX_PERMISSION_MODES); Codex runs each as an approval policy and a sandbox.
    public static let modes: [Mode] = [
        Mode(id: "default", label: "Ask", detail: "Asks before running untrusted commands; edits stay in the workspace sandbox"),
        Mode(id: "acceptEdits", label: "Auto", detail: "Works in the workspace sandbox and asks only to go beyond it (Codex’s default)"),
        Mode(id: "plan", label: "Plan", detail: "Read-only: Codex plans before it changes anything"),
        Mode(id: "bypassPermissions", label: "Full access", detail: "No sandbox; the companion approves everything except git branch and worktree changes"),
    ]
    /// The mode a session without one runs in (Codex's own default, "Auto").
    public static let fallbackMode = "acceptEdits"

    public static func stripPrefix(_ model: String) -> String {
        for p in ["codex-cli/", "codex/"] where model.hasPrefix(p) { return String(model.dropFirst(p.count)) }
        return model
    }

    /// The model's name; an empty model is Codex's own default (Settings › Codex CLI, else config.toml, else model/list's).
    public static func modelLabel(_ model: String?, models: [Model] = defaultModels, configured: String? = nil) -> String {
        let id = stripPrefix(model ?? "")
        if id.isEmpty {
            let def = (configured?.isEmpty == false ? configured : nil) ?? models.first(where: \.isDefault)?.id
            if let def, !def.isEmpty { return String(localized: "\(modelLabel(def, models: models)) (default)", bundle: .main) }
            return String(localized: "Codex default", bundle: .main)
        }
        return models.first(where: { $0.id == id })?.label ?? id
    }

    /// The efforts a model takes; every effort for a model Codex did not list.
    public static func modelEfforts(_ model: String?, models: [Model] = defaultModels) -> [String] {
        let id = stripPrefix(model ?? "")
        let m = id.isEmpty ? models.first(where: \.isDefault) : models.first(where: { $0.id == id })
        return m?.efforts.isEmpty == false ? m!.efforts : efforts
    }

    /// The effort Codex takes, or nil for the model's own default; OMP's "off" reads as none.
    public static func effort(_ thinking: String?) -> String? {
        guard let thinking else { return nil }
        if thinking == "off" { return "none" }
        return efforts.contains(thinking) ? thinking : nil
    }

    public static func modeLabel(_ mode: String) -> String {
        modes.first(where: { $0.id == mode })?.label ?? "Auto"
    }

    public static func modeDetail(_ mode: String) -> String {
        modes.first(where: { $0.id == mode })?.detail ?? ""
    }

    /// `cd "<folder>" && codex resume <thread>`, what the terminal runs to pick the thread up.
    public static func resumeCommand(cwd: String?, threadId: String) -> String {
        guard let cwd, !cwd.isEmpty else { return "codex resume \(threadId)" }
        return "cd \"\(cwd)\" && codex resume \(threadId)"
    }
}

/// GET /api/codex: whether the Codex CLI is installed, recent enough and signed in, its models and Settings › Codex CLI.
public struct CodexStatus: Decodable, Hashable, Sendable {
    public struct Login: Decodable, Hashable, Sendable {
        public var loggedIn: Bool?
        public var account: String?
        public var method: String?
        public var plan: String?

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            loggedIn = c.lenientFlag(forKey: .loggedIn)
            account = c.lenient(String.self, forKey: .account)
            method = c.lenient(String.self, forKey: .method)
            plan = c.lenient(String.self, forKey: .plan)
        }

        enum CodingKeys: String, CodingKey { case loggedIn, account, method, plan }
    }

    public struct Prefs: Decodable, Hashable, Sendable {
        public var defaultEngine: String?
        public var model: String?
        public var effort: String?
        public var permissionMode: String?

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            defaultEngine = c.lenient(String.self, forKey: .defaultEngine)
            model = c.lenient(String.self, forKey: .model)
            effort = c.lenient(String.self, forKey: .effort)
            permissionMode = c.lenient(String.self, forKey: .permissionMode)
        }

        enum CodingKeys: String, CodingKey { case defaultEngine, model, effort, permissionMode }
    }

    public var found: Bool
    public var version: String?
    public var outdated: Bool
    public var minVersion: String?
    /// Why a Codex session cannot start right now (not found, too old, not signed in), in the companion's words.
    public var reason: String?
    public var login: Login?
    public var prefs: Prefs?
    public var models: [CodexCLI.Model]?

    /// Codex is installed, recent enough and not known to be signed out.
    public var usable: Bool { found && !outdated && login?.loggedIn != false }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        found = c.lenientFlag(forKey: .found) ?? false
        version = c.lenient(String.self, forKey: .version)
        outdated = c.lenientFlag(forKey: .outdated) ?? false
        minVersion = c.lenient(String.self, forKey: .minVersion)
        reason = c.lenient(String.self, forKey: .reason)
        login = c.lenient(Login.self, forKey: .login)
        prefs = c.lenient(Prefs.self, forKey: .prefs)
        models = c.lenient([CodexCLI.Model].self, forKey: .models)
    }

    enum CodingKeys: String, CodingKey { case found, version, outdated, minVersion, reason, login, prefs, models }
}
