// Overseer Notifier (AC-52): posts Overseer's macOS notifications under Overseer's own name
// and icon, and opens the Overseer app at the agent when a notification is clicked.
//
//   notifier --title T --body B [--open URL] [--thread ID] [--tui CMD] [--result FILE]
//                                               post; exit 0 posted, 3 denied, 4 error, 5 no answer yet.
//                                               The daemon launches it through LaunchServices (`open -W`),
//                                               which hides the exit code, so the outcome is also written
//                                               to FILE as "<code> <message>". --thread groups the
//                                               notification with others of the same agent (AC-240).
//                                               --tui is the shell command that opens the TUI on that
//                                               agent: a click with the app closed runs it in Terminal.
//   notifier --simulate-click --open URL [--tui CMD] --app running|closed [--show-app]
//                                               what a click would do, printed, nothing opened (tests);
//                                               --show-app adds the app the URL would open in
//   notifier --status                           print notDetermined|denied|authorized|provisional
//   (no arguments)                              launched by macOS for a click: open the URL, then quit
//
// Built by extension/notifier/build.js into bin/Overseer Notifier.app (LSUIElement, ad-hoc signed),
// or with --variant dev into Overseer Dev Notifier.app (Overseer Dev's dev daemon, scripts/dev up
// --notifier). The bundle's Info.plist names the one scheme its clicks may open (OverseerURLSchemes):
// production's opens only the installed Overseer app, the dev copy only Overseer Dev.
import AppKit
import UserNotifications

/// Where to report the outcome when launched with `open` (set from --result).
var resultFile: String?

/// Records the outcome for the daemon, then exits with the same code.
func finish(_ code: Int32, _ message: String) -> Never {
    if let path = resultFile { try? "\(code) \(message)\n".write(toFile: path, atomically: true, encoding: .utf8) }
    if code == 0 { print(message) } else { FileHandle.standardError.write("\(message)\n".data(using: .utf8)!) }
    exit(code)
}

enum Mode {
    case post(title: String, body: String, open: String?, thread: String?, tui: String?, rollback: String?)
    case status
    case click
    case simulate(open: String?, tui: String?, rollback: String?, action: String?, appRunning: Bool, showApp: Bool)
}

func parse(_ args: [String]) -> Mode {
    if args.contains("--status") { return .status }
    func value(_ flag: String) -> String? {
        guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
        return args[i + 1]
    }
    resultFile = value("--result")
    if args.contains("--simulate-click") { return .simulate(open: value("--open"), tui: value("--tui"), rollback: value("--rollback"), action: value("--action"), appRunning: value("--app") != "closed", showApp: args.contains("--show-app")) }
    if let title = value("--title") { return .post(title: title, body: value("--body") ?? "", open: value("--open"), thread: value("--thread"), tui: value("--tui"), rollback: value("--rollback")) }
    return .click
}

final class Notifier: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    let mode: Mode
    let center = UNUserNotificationCenter.current()
    init(mode: Mode) { self.mode = mode }

    func applicationDidFinishLaunching(_ note: Notification) {
        center.delegate = self
        switch mode {
        case .status:
            center.getNotificationSettings { settings in
                let s: String
                switch settings.authorizationStatus {
                case .authorized: s = "authorized"
                case .denied: s = "denied"
                case .provisional: s = "provisional"
                case .ephemeral: s = "ephemeral"
                default: s = "notDetermined"
                }
                print(s)
                exit(0)
            }
        case .simulate:
            exit(0) // handled before the app starts (simulate(), below)
        case let .post(title, body, open, thread, tui, rollback):
            let back = UNNotificationAction(identifier: "rollback", title: "Roll back", options: [.foreground])
            center.setNotificationCategories([UNNotificationCategory(identifier: "overseer-update", actions: [back], intentIdentifiers: [], options: [])])
            // Never wait forever for the first-time permission prompt; the daemon falls back.
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) { finish(5, "no answer to the permission prompt yet") }
            center.requestAuthorization(options: [.alert, .sound]) { granted, error in
                guard granted else { finish(3, "notifications denied\(error.map { ": \($0.localizedDescription)" } ?? "")") }
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                var info: [String: String] = [:]
                if let open { info["open"] = open }
                if let tui { info["tui"] = tui }
                if let rollback, rollbackURL(rollback) != nil { info["rollback"] = rollback; content.categoryIdentifier = "overseer-update" }
                content.userInfo = info
                if let thread { content.threadIdentifier = thread }
                let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
                self.center.add(request) { error in
                    if let error { finish(4, "could not post: \(error.localizedDescription)") }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { finish(0, "posted") }
                }
            }
        case .click:
            // Launched by macOS for a notification click; the response arrives via the delegate.
            DispatchQueue.main.asyncAfter(deadline: .now() + 10) { exit(0) }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        switch route(info, appRunning: appRunning(for: info["open"] as? String), action: response.actionIdentifier) {
        case let .url(url): openInApp(url)
        case let .terminal(file): NSWorkspace.shared.open(file)
        case .nothing: break
        }
        done()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { exit(0) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }
}

/// Where a click goes (AC-240): that agent in the Overseer app the URL is for while it runs; with
/// it closed, the TUI on that agent in Terminal (a `.command` file, which Terminal opens and runs; it removes itself), else the app's URL, which starts it.
enum Route { case url(URL), terminal(URL), nothing }

/// The URL schemes a click may open, with the bundle identifiers of the app each one opens: the
/// editor host schemes the daemon uses (daemon/src/client_preferences.rs HOST_SCHEMES).
let allHostApps: [String: [String]] = [
    "overseer-desktop": ["com.beelol.overseer.desktop", "com.beelol.overseer.standalone"],
    "overseer-dev-app": ["com.beelol.overseer.dev"],
]

/// This notifier's own share of them: the schemes its bundle names (OverseerURLSchemes, written by
/// build.js), so production's notifications never open Overseer Dev and the dev notifier's never
/// open production. A bare binary outside a bundle (tests) knows them all.
let hostApps: [String: [String]] = {
    guard let own = Bundle.main.object(forInfoDictionaryKey: "OverseerURLSchemes") as? [String] else { return allHostApps }
    return allHostApps.filter { own.contains($0.key) }
}()

/// The bundle ids a scheme's clicks may open. Every checkout's Overseer Dev (`just dev`) is its own
/// copy of the app, `overseer-dev-app-NAME` opening only `com.beelol.overseer.dev.NAME`
/// (scripts/dev-app-instance.js); the dev notifier knows them because it knows overseer-dev-app.
func appsFor(_ scheme: String) -> [String] {
    if let ids = hostApps[scheme] { return ids }
    let base = "overseer-dev-app"
    guard hostApps[base] != nil, scheme.hasPrefix(base + "-") else { return [] }
    let name = String(scheme.dropFirst(base.count + 1))
    guard !name.isEmpty, name.count <= 32, name.range(of: "^[a-z0-9-]+$", options: .regularExpression) != nil else { return [] }
    return ["com.beelol.overseer.dev." + name]
}

/// The app a URL opens in: the running copy of one of its scheme's apps (the one the owner has
/// open, never another build with the same bundle id), else the first LaunchServices knows, or nil.
func targetApp(_ url: URL) -> (id: String, url: URL)? {
    let ids = appsFor(url.scheme ?? "")
    for id in ids {
        if let app = NSRunningApplication.runningApplications(withBundleIdentifier: id).first?.bundleURL { return (id, app) }
    }
    for id in ids {
        if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) { return (id, app) }
    }
    return nil
}

/// Opens the URL in its own app by bundle id, never whatever else claims the scheme.
func openInApp(_ url: URL) {
    guard let target = targetApp(url) else { NSWorkspace.shared.open(url); return }
    let done = DispatchSemaphore(value: 0)
    NSWorkspace.shared.open([url], withApplicationAt: target.url, configuration: NSWorkspace.OpenConfiguration()) { _, _ in done.signal() }
    _ = done.wait(timeout: .now() + 5)
}

func rollbackURL(_ raw: String) -> URL? {
    guard let c = URLComponents(string: raw), !appsFor(c.scheme ?? "").isEmpty,
          c.host == "beelol.overseer", c.user == nil, c.password == nil, c.port == nil,
          c.path == "/rollback-update", c.fragment == nil, c.queryItems?.count == 1,
          c.queryItems?.first?.name == "action", let token = c.queryItems?.first?.value,
          token.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return nil }
    return c.url
}

func route(_ info: [AnyHashable: Any], appRunning: Bool, action: String? = nil) -> Route {
    if action == "rollback" {
        return (info["rollback"] as? String).flatMap(rollbackURL).map { .url($0) } ?? .nothing
    }
    if let action, action != UNNotificationDefaultActionIdentifier { return .nothing }
    let url = (info["open"] as? String).flatMap(URL.init(string:)).flatMap { appsFor($0.scheme ?? "").isEmpty ? nil : $0 }
    if !appRunning, let tui = info["tui"] as? String, !tui.isEmpty {
        let file = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("overseer-tui-\(UUID().uuidString.prefix(8)).command")
        let script = "#!/bin/sh\n# Overseer: the agent from the notification, in the terminal UI (the Overseer app is closed).\nrm -f \"$0\"\nexec \(tui)\n"
        if (try? script.write(to: file, atomically: true, encoding: .utf8)) != nil,
           (try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)) != nil {
            return .terminal(file)
        }
    }
    return url.map { .url($0) } ?? .nothing
}

/// Whether the Overseer app the URL is for is running (overseer-desktop:, overseer-dev-app:).
/// The daemon never names VS Code's schemes any more (client_preferences.rs link_scheme).
func appRunning(for open: String?) -> Bool {
    let scheme = (open ?? "").components(separatedBy: ":").first ?? ""
    return appsFor(scheme).contains { !NSRunningApplication.runningApplications(withBundleIdentifier: $0).isEmpty }
}

/// `--simulate-click`: prints where a click would go and writes the Terminal file, opening nothing.
/// Runs before the app (no notification center: it works outside the app bundle, in tests).
func simulate(open: String?, tui: String?, rollback: String?, action: String?, appRunning running: Bool, showApp: Bool) -> Never {
    var info: [AnyHashable: Any] = [:]
    if let open { info["open"] = open }
    if let tui { info["tui"] = tui }
    if let rollback { info["rollback"] = rollback }
    switch route(info, appRunning: running, action: action) {
    case let .url(url): print("open \(url.absoluteString)" + (showApp ? " in \(targetApp(url)?.id ?? "the scheme's handler (\(appsFor(url.scheme ?? "").joined(separator: ", ")) not installed)")" : ""))
    case let .terminal(file): print("terminal \(file.path)")
    case .nothing: print("nothing")
    }
    exit(0)
}

let mode = parse(Array(CommandLine.arguments.dropFirst()))
if case let .simulate(open, tui, rollback, action, running, showApp) = mode { simulate(open: open, tui: tui, rollback: rollback, action: action, appRunning: running, showApp: showApp) }
let app = NSApplication.shared
let delegate = Notifier(mode: mode)
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
