import Foundation

/// One step of a turn's activity (a tool call or a thought) as a single past-tense line, the way the web dashboard
/// reads it (`toolLine` in local-dist/activity/format.js): "Read **Foo.swift**", "Edited **a.swift, b.swift**", "Ran `git status`".
public struct ActivityStepLine: Hashable, Sendable {
    /// What the step counts as in its group's phrase ("read 3 files, ran 12 commands").
    public enum Bucket: String, Hashable, Sendable {
        case think, search, web, read, edit, run, task, other
    }

    public let bucket: Bucket
    public let verb: String
    /// The object the line names in bold: a file, a tool.
    public let bold: String?
    /// Plain detail after it: a search pattern, an intent.
    public let detail: String?
    /// A shell command, shown in monospace.
    public let code: String?
    /// The files a read or edit touched, so a group counts each file once.
    public let keys: [String]
    /// The tool's own name, for "used x, y".
    public let toolName: String?
    /// Lines added and removed by an edit.
    public let adds: Int
    public let dels: Int

    private static let pathKeys = ["path", "file_path", "file", "filePath"]

    private init(
        _ bucket: Bucket,
        verb: String,
        bold: String? = nil,
        detail: String? = nil,
        code: String? = nil,
        keys: [String] = [],
        toolName: String? = nil,
        adds: Int = 0,
        dels: Int = 0
    ) {
        self.bucket = bucket
        self.verb = verb
        self.bold = bold
        self.detail = detail
        self.code = code
        self.keys = keys
        self.toolName = toolName
        self.adds = adds
        self.dels = dels
    }

    public init(message: TranscriptMessage) {
        if message.role == .thinking {
            self.init(.think, verb: String(localized: "Thought", bundle: .main), detail: Self.thinkTitle(message.text))
            return
        }
        let tool = message.tool ?? ToolRecord(name: "tool", status: "done")
        let name = tool.name.lowercased()
        let raw = tool.args ?? ""
        var args = ToolCallSummary.parseObject(raw) ?? ToolCallSummary.recoverClipped(raw)
        if let command = tool.command, !command.isEmpty, args["command"] == nil {
            args["command"] = .string(command)
        }
        let path = Self.pathKeys.lazy.compactMap { args[$0]?.stringValue }.first { !$0.isEmpty }
        let files = Self.realFiles(tool)
        let intent = Self.nonEmpty(tool.intent.map(Self.firstLine))
        let keyArg = Self.keyArg(args)

        if name == "read", let path {
            let clean = Self.stripRange(path)
            self.init(.read, verb: String(localized: "Read", bundle: .main), bold: Self.baseName(clean), keys: [clean])
        } else if name == "delete", let path {
            self.init(.edit, verb: String(localized: "Deleted", bundle: .main), bold: Self.baseName(path), keys: [path])
        } else if name == "move", let path {
            let target = Self.nonEmpty(args["to"]?.stringValue).map { "→ " + Self.baseName($0) }
            self.init(.edit, verb: String(localized: "Moved", bundle: .main), bold: Self.baseName(path), detail: target, keys: [path])
        } else if !files.isEmpty {
            var names: [String] = []
            for file in files where !names.contains(Self.baseName(file.path)) { names.append(Self.baseName(file.path)) }
            let stat = Self.diffStat(files)
            self.init(.edit, verb: Self.changeVerb(files), bold: names.joined(separator: ", "),
                      keys: files.map(\.path), adds: stat.adds, dels: stat.dels)
        } else if name == "edit" || name == "write", let path {
            // No diff yet (running) or none at all (failed): the line still names the file.
            self.init(.other, verb: name == "edit" ? String(localized: "Edit", bundle: .main) : String(localized: "Write", bundle: .main),
                      bold: Self.baseName(path), toolName: tool.name)
        } else if ["grep", "glob", "find"].contains(name) {
            let what = Self.nonEmpty(args["pattern"]?.stringValue) ?? Self.nonEmpty(args["query"]?.stringValue)
            let scope = path.map { ToolCallSummary.shortPath($0) }
            let detail = what.map { Self.firstLine($0) + (scope.map { " in " + $0 } ?? "") } ?? scope
            let verb = name == "find" && what == nil ? String(localized: "Listed", bundle: .main) : String(localized: "Searched", bundle: .main)
            self.init(.search, verb: verb, detail: detail)
        } else if ["web_search", "websearch"].contains(name) {
            self.init(.web, verb: String(localized: "Searched the web for", bundle: .main),
                      detail: Self.nonEmpty(args["query"]?.stringValue).map(Self.firstLine))
        } else if name == "bash" {
            self.init(.run, verb: String(localized: "Ran", bundle: .main),
                      code: Self.nonEmpty(args["command"]?.stringValue).map(Self.firstLine))
        } else if name == "eval" {
            self.init(.run, verb: String(localized: "Ran code", bundle: .main), detail: intent)
        } else if ["task", "agent"].contains(name) {
            self.init(.task, verb: String(localized: "Delegated", bundle: .main),
                      bold: keyArg ?? String(localized: "a task", bundle: .main))
        } else if let verb = Self.namedVerb(name) {
            self.init(.other, verb: verb, detail: intent ?? keyArg, toolName: tool.name)
        } else {
            self.init(.other, verb: String(localized: "Used", bundle: .main), bold: tool.name, detail: intent ?? keyArg,
                      toolName: tool.name)
        }
    }

    private static func namedVerb(_ name: String) -> String? {
        switch name {
        case "todo", "todowrite": return String(localized: "Updated the plan", bundle: .main)
        case "write": return String(localized: "Wrote", bundle: .main)
        case "ask": return String(localized: "Asked", bundle: .main)
        case "fetch", "web_fetch", "webfetch": return String(localized: "Fetched", bundle: .main)
        case "wait": return String(localized: "Waited", bundle: .main)
        default: return nil
        }
    }

    /// One verb for what an edit call did to every file it touched, as `toolLine` words it.
    private static func changeVerb(_ files: [ToolFileDiff]) -> String {
        let ops = Set(files.map { file -> String in
            switch file.op ?? "" {
            case "create": return "create"
            case "write": return "write"
            case "delete": return "delete"
            default: return "edit"
            }
        })
        guard ops.count == 1, let op = ops.first else { return String(localized: "Edited", bundle: .main) }
        switch op {
        case "create": return String(localized: "Created", bundle: .main)
        case "write": return String(localized: "Wrote", bundle: .main)
        case "delete": return String(localized: "Deleted", bundle: .main)
        default: return String(localized: "Edited", bundle: .main)
        }
    }

    // MARK: Helpers

    /// File changes a tool reported, without URL-like "paths" (a fetched page is not an edited file).
    static func realFiles(_ tool: ToolRecord?) -> [ToolFileDiff] {
        (tool?.files ?? []).filter { $0.path.range(of: "^[a-z][\\w+.-]+://", options: [.regularExpression, .caseInsensitive]) == nil }
    }

    /// Added and removed lines of the companion's numbered diff rows ("+ 12|text", "-  5|text").
    static func diffStat(_ files: [ToolFileDiff]) -> (adds: Int, dels: Int) {
        var adds = 0, dels = 0
        for file in files {
            for line in (file.diff ?? "").split(separator: "\n", omittingEmptySubsequences: false) {
                guard let first = line.first, first == "+" || first == "-",
                      line.range(of: "^[+-]\\s*\\d+\\|", options: .regularExpression) != nil else { continue }
                if first == "+" { adds += 1 } else { dels += 1 }
            }
        }
        return (adds, dels)
    }

    /// The first line of a thought, without markdown marks, clipped to 110 characters.
    static func thinkTitle(_ text: String) -> String? {
        let marks = CharacterSet(charactersIn: "*_#`>")
        let line = text.split(separator: "\n")
            .map { String($0.unicodeScalars.filter { !marks.contains($0) }).trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
        guard let line else { return nil }
        return line.count > 110 ? String(line.prefix(110)) + "…" : line
    }

    private static func keyArg(_ args: [String: JSONValue]) -> String? {
        if let path = pathKeys.lazy.compactMap({ args[$0]?.stringValue }).first(where: { !$0.isEmpty }) {
            return ToolCallSummary.shortPath(path)
        }
        if let command = nonEmpty(args["command"]?.stringValue) { return firstLine(command) }
        if let tasks = args["tasks"]?.arrayValue {
            let names = tasks.compactMap { $0.objectValue?["name"]?.stringValue }.filter { !$0.isEmpty }
            if !names.isEmpty { return names.joined(separator: ", ") }
        }
        for key in ["pattern", "query", "url", "glob", "code", "op", "id"] {
            if let value = nonEmpty(args[key]?.stringValue) { return firstLine(value) }
        }
        return nil
    }

    /// "src/x.ts:40-60" (a read's line range) without the range; "C:/x" keeps its drive.
    static func stripRange(_ path: String) -> String {
        guard let range = path.range(of: "(?<=[^\\\\/]):[^\\\\/]*$", options: .regularExpression) else { return path }
        let head = path[..<range.lowerBound]
        // A bare drive letter ("C:") is not a range.
        if head.count == 1, head.first?.isLetter == true { return path }
        return String(head)
    }

    static func baseName(_ path: String) -> String {
        path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path
    }

    private static func firstLine(_ text: String) -> String {
        text.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: true).first.map(String.init) ?? text
    }

    private static func nonEmpty(_ text: String?) -> String? {
        guard let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }
}

/// A run of tool calls and thoughts between two messages, summed up in one line as on the web dashboard
/// (`groupPhrase` in local-dist/activity/format.js): "Read 3 files, ran 12 commands, thought" with the lines it changed.
public struct ActivityGroupSummary: Hashable, Sendable {
    public let phrase: String
    public let adds: Int
    public let dels: Int
    /// Whether any step changed a file (shows "+0 −0" too, like the web).
    public let hasChanges: Bool
    public let failed: Int
    /// While the group runs: what its last step is doing.
    public let current: String?

    public init(messages: [TranscriptMessage], lines: [ActivityStepLine], live: Bool) {
        var order: [ActivityStepLine.Bucket] = []
        var byBucket: [ActivityStepLine.Bucket: [ActivityStepLine]] = [:]
        for line in lines {
            if byBucket[line.bucket] == nil { order.append(line.bucket) }
            byBucket[line.bucket, default: []].append(line)
        }
        let parts = order.map { bucket -> String in
            let group = byBucket[bucket] ?? []
            let files = Set(group.flatMap(\.keys)).count
            switch bucket {
            case .think: return String(localized: "thought", bundle: .main)
            case .search: return String(localized: "searched code", bundle: .main)
            case .web: return String(localized: "searched the web", bundle: .main)
            case .read:
                return files == 1 ? String(localized: "read 1 file", bundle: .main) : String(localized: "read \(files) files", bundle: .main)
            case .edit:
                return files == 1 ? String(localized: "edited 1 file", bundle: .main) : String(localized: "edited \(files) files", bundle: .main)
            case .run:
                return group.count == 1 ? String(localized: "ran a command", bundle: .main) : String(localized: "ran \(group.count) commands", bundle: .main)
            case .task:
                return group.count == 1 ? String(localized: "delegated a task", bundle: .main) : String(localized: "delegated \(group.count) tasks", bundle: .main)
            case .other:
                var names: [String] = []
                for name in group.compactMap(\.toolName) where !names.contains(name) { names.append(name) }
                return String(localized: "used \(names.joined(separator: ", "))", bundle: .main)
            }
        }
        let text = parts.joined(separator: ", ")
        phrase = text.prefix(1).uppercased(with: .current) + text.dropFirst()

        let edits = lines.filter { $0.bucket == .edit }
        hasChanges = !edits.isEmpty
        adds = edits.reduce(0) { $0 + $1.adds }
        dels = edits.reduce(0) { $0 + $1.dels }
        failed = messages.filter { $0.tool?.status == "error" }.count

        if live, let last = messages.last {
            if last.role == .thinking {
                current = String(localized: "Thinking", bundle: .main)
            } else if let tool = last.tool {
                let summary = ToolCallSummary(tool: tool, fallbackText: last.text)
                current = summary.intent ?? summary.primaryShort.map { String($0.split(separator: "\n").first ?? "") } ?? tool.name
            } else {
                current = nil
            }
        } else {
            current = nil
        }
    }
}
