import AppKit
import Foundation

struct TokenUsage: Decodable {
    let available: Bool
    let totalTokens: Int?
    let reason: String?
}

struct SessionCapabilities: Decodable {
    let canKill: Bool
    let killReason: String?
    let hasTokens: Bool
    let hasLiveActivity: Bool
}

struct DeliveryMeta: Decodable {
    let runId: String
    let key: String
    let mr: String?
    let sandboxed: Bool
    let runTokens: Int?
}

struct SessionAttention: Decodable {
    let state: String
    let reason: String
    let updatedAt: String?
}

struct AgentSession: Decodable {
    let id: String
    let provider: String
    let runtime: String
    let status: String
    let startedAt: String
    let durationSeconds: Double
    let task: String
    let currentActivity: String
    let tokens: TokenUsage
    let capabilities: SessionCapabilities
    let delivery: DeliveryMeta?
    let attention: SessionAttention?
    let repo: String?
    let workspace: String?
    let cwd: String?
}

struct ProviderStatus: Decodable {
    let provider: String
    let mode: String
    let message: String?
    let sessionCount: Int
}

struct MonitorSnapshot: Decodable {
    let generatedAt: String
    let providers: [ProviderStatus]
    let sessions: [AgentSession]
}

struct KillAllResponse: Decodable {
    let stopped: Int
    let skipped: Int
    let failed: Int
}

func validateLoopbackURL(_ raw: String) -> URL? {
    guard let components = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
          components.scheme == "http",
          components.user == nil,
          components.password == nil,
          components.query == nil,
          components.fragment == nil,
          let host = components.host?.lowercased(),
          host == "127.0.0.1" || host == "localhost" else {
        return nil
    }
    if let port = components.port, !(1...65535).contains(port) {
        return nil
    }
    let path = components.path
    guard path.isEmpty || path == "/" || path == "/api/sessions" else {
        return nil
    }
    var normalized = URLComponents()
    normalized.scheme = "http"
    normalized.host = "127.0.0.1"
    normalized.port = components.port
    return normalized.url
}

func sessionNeedsInput(_ session: AgentSession) -> Bool {
    session.attention?.state == "needs_input"
}

func sessionFinishedUnviewed(_ session: AgentSession) -> Bool {
    session.attention?.state == "finished_unviewed"
}

let isoFormatterWithFractional: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
}()

let isoFormatterStandard: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter
}()

func parseIsoTimestamp(_ raw: String?) -> Double? {
    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
        return nil
    }
    if let date = isoFormatterWithFractional.date(from: trimmed) {
        return date.timeIntervalSince1970
    }
    if let date = isoFormatterStandard.date(from: trimmed) {
        return date.timeIntervalSince1970
    }
    return nil
}

func sessionCompletionTimestamp(_ session: AgentSession) -> Double? {
    if let updatedAt = session.attention?.updatedAt {
        return parseIsoTimestamp(updatedAt)
    }
    guard let start = parseIsoTimestamp(session.startedAt) else {
        return nil
    }
    let duration = (session.durationSeconds.isFinite && session.durationSeconds > 0) ? session.durationSeconds : 0
    return start + duration
}

func sortUnviewedNewestFirst(_ sessions: [AgentSession]) -> [AgentSession] {
    return sessions.sorted { lhs, rhs in
        let lhsTs = sessionCompletionTimestamp(lhs) ?? -Double.infinity
        let rhsTs = sessionCompletionTimestamp(rhs) ?? -Double.infinity
        if lhsTs != rhsTs {
            return lhsTs > rhsTs
        }
        return lhs.id < rhs.id
    }
}

func sessionRepo(_ session: AgentSession) -> String? {
    if let repo = session.repo?.trimmingCharacters(in: .whitespacesAndNewlines), !repo.isEmpty {
        return repo
    }
    if let ws = session.workspace?.trimmingCharacters(in: .whitespacesAndNewlines), !ws.isEmpty {
        return ws
    }
    if let cwd = session.cwd?.trimmingCharacters(in: .whitespacesAndNewlines), !cwd.isEmpty {
        let name = URL(fileURLWithPath: cwd).lastPathComponent
        if !name.isEmpty && name != "/" && name != "." {
            return name
        }
    }
    return session.delivery?.runId
}

func formatDuration(_ seconds: Double) -> String {
    let s = max(0, Int(seconds))
    let h = s / 3600
    let m = (s % 3600) / 60
    return h > 0 ? "\(h)h \(m)m" : "\(m)m \(s % 60)s"
}

func formatTokens(_ count: Int) -> String {
    let formatter = NumberFormatter()
    formatter.numberStyle = .decimal
    return formatter.string(from: NSNumber(value: count)) ?? "\(count)"
}

func compactText(_ raw: String, limit: Int = 52) -> String {
    let collapsed = raw
        .replacingOccurrences(of: #"[\r\n\t]+"#, with: " ", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    if collapsed.isEmpty { return "-" }
    if collapsed.count <= limit { return collapsed }
    return String(collapsed.prefix(max(1, limit - 3))) + "..."
}

final class AgentMonitorBarApp: NSObject, NSApplicationDelegate {
    private let baseURL: URL
    private let statusItem: NSStatusItem
    private let urlSession: URLSession
    private let killUrlSession: URLSession
    private var timer: Timer?
    private var pollGeneration: UInt64 = 0
    private var activePollTask: URLSessionDataTask?
    private var latestSnapshot: MonitorSnapshot?
    private var latestCsrfToken: String?
    private var lastError: String?

    init(baseURL: URL) {
        self.baseURL = baseURL
        self.statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 2.5
        config.timeoutIntervalForResource = 3.0
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.urlSession = URLSession(configuration: config)
        let killConfig = URLSessionConfiguration.ephemeral
        killConfig.timeoutIntervalForRequest = 15.0
        killConfig.timeoutIntervalForResource = 30.0
        killConfig.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.killUrlSession = URLSession(configuration: killConfig)
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem.button?.title = "○ Monitor offline"
        rebuildMenu()
        pollNow()
        timer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            self?.pollNow()
        }
    }

    @objc private func pollNow() {
        activePollTask?.cancel()
        pollGeneration &+= 1
        let generation = pollGeneration

        let sessionsURL = baseURL.appendingPathComponent("api/sessions")
        var request = URLRequest(url: sessionsURL)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let task = urlSession.dataTask(with: request) { [weak self] data, response, error in
            guard let self = self else { return }
            if let urlError = error as? URLError, urlError.code == .cancelled {
                return
            }
            if let error = error {
                DispatchQueue.main.async {
                    guard self.pollGeneration == generation else { return }
                    self.latestSnapshot = nil
                    self.latestCsrfToken = nil
                    self.lastError = error.localizedDescription
                    self.updateUI()
                }
                return
            }
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
                  let data = data else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                DispatchQueue.main.async {
                    guard self.pollGeneration == generation else { return }
                    self.latestSnapshot = nil
                    self.latestCsrfToken = nil
                    self.lastError = "HTTP \(code)"
                    self.updateUI()
                }
                return
            }
            let csrfToken = http.value(forHTTPHeaderField: "X-Delivery-CSRF")
            do {
                let snapshot = try JSONDecoder().decode(MonitorSnapshot.self, from: data)
                DispatchQueue.main.async {
                    guard self.pollGeneration == generation else { return }
                    self.latestSnapshot = snapshot
                    self.latestCsrfToken = csrfToken
                    self.lastError = nil
                    self.updateUI()
                }
            } catch {
                DispatchQueue.main.async {
                    guard self.pollGeneration == generation else { return }
                    self.latestSnapshot = nil
                    self.latestCsrfToken = nil
                    self.lastError = "Invalid monitor payload"
                    self.updateUI()
                }
            }
        }
        activePollTask = task
        task.resume()
    }

    private func pillTitle() -> String {
        guard let snapshot = latestSnapshot else {
            return "○ Monitor offline"
        }
        let activeCount = snapshot.sessions.filter { $0.status.lowercased() == "active" }.count
        let attentionCount = snapshot.sessions.filter { sessionNeedsInput($0) }.count
        let unviewedCount = snapshot.sessions.filter { sessionFinishedUnviewed($0) }.count
        if activeCount > 0 && attentionCount > 0 {
            return "● \(activeCount) active · \(attentionCount) needs input"
        }
        if activeCount > 0 {
            return "● \(activeCount) active"
        }
        if attentionCount > 0 {
            return "● \(attentionCount) needs input"
        }
        if unviewedCount > 0 {
            return "○ \(unviewedCount) unviewed"
        }
        return "○ Idle"
    }

    private func updateUI() {
        statusItem.button?.title = pillTitle()
        rebuildMenu()
    }

    private func addSessionSection(
        to menu: NSMenu,
        title: String,
        icon: String,
        sessions: [AgentSession]
    ) {
        guard !sessions.isEmpty else { return }
        let header = NSMenuItem(title: "\(title) (\(sessions.count))", action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)

        for session in sessions {
            let line = "\(icon) [\(compactText(session.provider, limit: 20))] \(compactText(session.task, limit: 42)) (\(formatDuration(session.durationSeconds)))"
            let item = NSMenuItem(title: line, action: #selector(openDashboard), keyEquivalent: "")
            item.target = self
            var details: [String] = []
            if let repo = sessionRepo(session) {
                details.append("Repo: \(compactText(repo, limit: 40))")
            }
            if let attention = session.attention {
                details.append("Attention: \(compactText(attention.reason, limit: 48))")
            }
            if session.tokens.available, let total = session.tokens.totalTokens {
                details.append("Tokens: \(formatTokens(total))")
            }
            details.append("Activity: \(compactText(session.currentActivity, limit: 48))")
            item.toolTip = details.joined(separator: "\n")
            menu.addItem(item)
        }
    }

    private func rebuildMenu() {
        let menu = NSMenu()
        if let snapshot = latestSnapshot {
            let activeCount = snapshot.sessions.filter { $0.status.lowercased() == "active" }.count
            let unviewedCount = snapshot.sessions.filter { sessionFinishedUnviewed($0) }.count
            let totalTokens = snapshot.sessions.reduce(0) { sum, s in
                sum + (s.tokens.available ? (s.tokens.totalTokens ?? 0) : 0)
            }
            let unviewedSegment = unviewedCount > 0 ? " · Unviewed: \(unviewedCount)" : ""
            let summary = NSMenuItem(
                title: "Sessions: \(snapshot.sessions.count) · Active: \(activeCount)\(unviewedSegment) · Tokens: \(formatTokens(totalTokens))",
                action: nil,
                keyEquivalent: ""
            )
            summary.isEnabled = false
            menu.addItem(summary)
            menu.addItem(.separator())

            let attention = snapshot.sessions.filter { sessionNeedsInput($0) }
            let active = snapshot.sessions.filter { !sessionNeedsInput($0) && $0.status.lowercased() == "active" }
            let unviewed = sortUnviewedNewestFirst(
                snapshot.sessions.filter { !sessionNeedsInput($0) && $0.status.lowercased() != "active" && sessionFinishedUnviewed($0) }
            )
            let other = snapshot.sessions.filter { !sessionNeedsInput($0) && $0.status.lowercased() != "active" && !sessionFinishedUnviewed($0) }
            if snapshot.sessions.isEmpty {
                let empty = NSMenuItem(title: "No active agent sessions", action: nil, keyEquivalent: "")
                empty.isEnabled = false
                menu.addItem(empty)
            } else {
                addSessionSection(to: menu, title: "Needs Input", icon: "▲", sessions: attention)
                addSessionSection(to: menu, title: "Active", icon: "●", sessions: active)
                addSessionSection(to: menu, title: "Unviewed", icon: "◈", sessions: unviewed)
                addSessionSection(to: menu, title: "Idle / Recent", icon: "○", sessions: other)
            }
        } else {
            let offline = NSMenuItem(
                title: "Offline: \(compactText(lastError ?? "unreachable", limit: 48))",
                action: nil,
                keyEquivalent: ""
            )
            offline.isEnabled = false
            menu.addItem(offline)
        }

        menu.addItem(.separator())

        let openItem = NSMenuItem(title: "Open Dashboard", action: #selector(openDashboard), keyEquivalent: "o")
        openItem.target = self
        menu.addItem(openItem)

        let refreshItem = NSMenuItem(title: "Refresh", action: #selector(pollNow), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)

        let killableCount = latestSnapshot?.sessions.filter { $0.capabilities.canKill }.count ?? 0
        let stopItem = NSMenuItem(
            title: "Stop Killable Sessions",
            action: killableCount > 0 ? #selector(confirmStopKillableSessions) : nil,
            keyEquivalent: ""
        )
        stopItem.target = self
        stopItem.isEnabled = killableCount > 0
        menu.addItem(stopItem)

        menu.addItem(.separator())
        let quitItem = NSMenuItem(title: "Quit", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    @objc private func openDashboard() {
        NSWorkspace.shared.open(baseURL)
    }

    @objc private func confirmStopKillableSessions() {
        guard let snapshot = latestSnapshot else { return }
        let targetIds = snapshot.sessions.filter { $0.capabilities.canKill }.map { $0.id }
        guard !targetIds.isEmpty else { return }

        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = "Stop Killable Sessions"
        let preview = targetIds.prefix(12).joined(separator: "\n")
        let overflow = targetIds.count > 12 ? "\n... and \(targetIds.count - 12) more" : ""
        alert.informativeText = "Stop \(targetIds.count) killable session(s)?\n\n" + preview + overflow
        alert.addButton(withTitle: "Stop Sessions")
        alert.addButton(withTitle: "Cancel")

        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else { return }

        let killURL = baseURL.appendingPathComponent("api/sessions/kill-all")
        var request = URLRequest(url: killURL)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(baseURL.absoluteString, forHTTPHeaderField: "Origin")
        if let csrfToken = latestCsrfToken, !csrfToken.isEmpty {
            request.setValue(csrfToken, forHTTPHeaderField: "X-Delivery-CSRF")
        }
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["targetIds": targetIds])

        killUrlSession.dataTask(with: request) { [weak self] data, response, error in
            guard let self = self else { return }
            let title: String
            let message: String
            let style: NSAlert.Style

            if let urlError = error as? URLError, urlError.code == .timedOut {
                title = "Stop Killable Sessions Timed Out"
                message = "Request timed out; sessions may still be stopping. Refresh to verify."
                style = .warning
            } else if let error = error {
                title = "Stop Killable Sessions Failed"
                message = error.localizedDescription
                style = .warning
            } else if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                title = "Stop Killable Sessions Failed"
                message = "Monitor returned HTTP \(http.statusCode)."
                style = .warning
            } else if let data = data, let result = try? JSONDecoder().decode(KillAllResponse.self, from: data) {
                title = result.failed > 0 ? "Stop Killable Sessions Completed with Errors" : "Stop Killable Sessions Complete"
                message = "Stopped: \(result.stopped) · Skipped: \(result.skipped) · Failed: \(result.failed)"
                style = result.failed > 0 ? .warning : .informational
            } else {
                title = "Stop Killable Sessions Failed"
                message = "Unexpected response from /api/sessions/kill-all."
                style = .warning
            }

            DispatchQueue.main.async {
                self.pollNow()
                let feedback = NSAlert()
                feedback.alertStyle = style
                feedback.messageText = title
                feedback.informativeText = message
                feedback.addButton(withTitle: "OK")
                NSApp.activate(ignoringOtherApps: true)
                feedback.runModal()
            }
        }.resume()
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

func resolveMonitorURL() -> URL {
    let args = CommandLine.arguments
    var raw = ProcessInfo.processInfo.environment["AGENT_MONITOR_URL"] ?? "http://127.0.0.1:4319"
    if let idx = args.firstIndex(of: "--url") {
        guard idx + 1 < args.count else {
            fputs("Missing value for --url\n", stderr)
            exit(2)
        }
        raw = args[idx + 1]
    }
    guard let url = validateLoopbackURL(raw) else {
        fputs("Refusing non-loopback monitor URL '\(raw)'. Only http://127.0.0.1 and http://localhost are allowed.\n", stderr)
        exit(2)
    }
    return url
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AgentMonitorBarApp(baseURL: resolveMonitorURL())
app.delegate = delegate
app.run()
