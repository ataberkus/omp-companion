import Foundation

/// Claude Code, the companion's second engine (the web's CLAUDE_MODES, CLAUDE_EFFORTS and model labels in app.js).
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
