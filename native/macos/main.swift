import AppKit
import UserNotifications

struct Command: Decodable {
    let operation: String
    let id: String?
    let title: String?
    let body: String?
}

struct Response: Encodable {
    var ok = true
    var permission: String?
    var detail: String?
}

let center = UNUserNotificationCenter.current()

func notificationStatus(_ settings: UNNotificationSettings) -> Response {
    switch settings.authorizationStatus {
    case .notDetermined:
        return Response(permission: "notDetermined", detail: "允许后，关掉网页也能收到待处理提醒。")
    case .denied:
        return Response(permission: "denied", detail: "在「系统设置 → 通知 → ShiftKat」中允许通知。")
    case .authorized:
        if settings.alertSetting != .enabled || settings.alertStyle == .none {
            return Response(permission: "unavailable", detail: "在「系统设置 → 通知 → ShiftKat」中打开横幅或提醒。")
        }
        return Response(permission: "granted", detail: "已允许系统提醒。显示时间和声音遵循 macOS 设置。")
    case .provisional:
        return Response(permission: "unavailable", detail: "ShiftKat 当前只能静默通知。请在系统通知设置中开启横幅。")
    @unknown default:
        return Response(permission: "unavailable", detail: "无法确认通知权限。请查看系统通知设置。")
    }
}

func validID(_ value: String?) -> Bool {
    guard let value = value, value.utf8.count == 64 else { return false }
    return value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

func targetURL(for id: String) -> URL? {
    guard validID(id) else { return nil }
    // Each installed bundle lives in <support>/Helpers/<build>/ShiftKat.app. This also keeps
    // the reader and writer together when the monitor uses an isolated support directory.
    let helpers = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
    guard helpers.lastPathComponent == "Helpers" else { return nil }
    let directory = helpers.deletingLastPathComponent().appendingPathComponent("NotificationLinks", isDirectory: true)
    // A click and the source's reply can cross. Keep the recently retired target usable.
    for name in [id, id + ".resolved"] {
        let file = directory.appendingPathComponent(name)
        guard let text = try? String(contentsOf: file, encoding: .utf8),
              let parts = URLComponents(string: text),
              parts.scheme == "http", parts.host == "127.0.0.1",
              let port = parts.port, (1...65535).contains(port),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.percentEncodedPath.range(of: "^/notice/[a-f0-9]{48}$", options: .regularExpression) != nil,
              let url = parts.url else { continue }
        return url
    }
    return nil
}

final class Helper: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private var replyFile: URL?

    func applicationWillFinishLaunching(_ notification: Notification) {
        center.delegate = self
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = ProcessInfo.processInfo.arguments
        guard let position = args.firstIndex(of: "--exchange"), position + 1 < args.count else {
            // Launch Services can relaunch a stopped app to deliver a banner click.
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) { NSApp.terminate(nil) }
            return
        }
        let directory = URL(fileURLWithPath: args[position + 1], isDirectory: true)
        replyFile = directory.appendingPathComponent("response.json")
        do {
            let data = try Data(contentsOf: directory.appendingPathComponent("request.json"))
            handle(try JSONDecoder().decode(Command.self, from: data))
        } catch {
            finish(Response(ok: false, detail: "通知请求无法读取。"))
        }
    }

    private func finish(_ response: Response) {
        DispatchQueue.main.async {
            if let url = self.replyFile, let data = try? JSONEncoder().encode(response) {
                try? data.write(to: url, options: .atomic)
            }
            NSApp.terminate(nil)
        }
    }

    private func handle(_ command: Command) {
        switch command.operation {
        case "status":
            center.getNotificationSettings { self.finish(notificationStatus($0)) }
        case "enable":
            center.requestAuthorization(options: [.alert, .sound]) { _, error in
                if error != nil {
                    self.finish(Response(ok: false, detail: "macOS 未能完成通知授权。请查看系统通知设置。"))
                    return
                }
                self.centerStatus()
            }
        case "withdraw":
            guard let id = command.id, validID(id) else { return finish(Response(ok: false, detail: "无效的提醒编号。")) }
            center.removePendingNotificationRequests(withIdentifiers: [id])
            center.removeDeliveredNotifications(withIdentifiers: [id])
            // Keep this short-lived helper alive until notificationd receives the removal.
            center.getDeliveredNotifications { _ in self.finish(Response()) }
        case "send":
            guard let id = command.id, validID(id), let title = command.title, let body = command.body else {
                return finish(Response(ok: false, detail: "提醒缺少标题或正文。"))
            }
            center.getNotificationSettings { settings in
                let status = notificationStatus(settings)
                guard status.permission == "granted" else {
                    return self.finish(Response(ok: false, permission: status.permission, detail: status.detail))
                }
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                content.sound = .default
                // Only the opaque identifier is passed to the system. The scoped link stays on disk.
                let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
                center.add(request) { error in
                    self.finish(error == nil ? Response() : Response(ok: false, detail: "macOS 拒绝了这条提醒。"))
                }
            }
        default:
            finish(Response(ok: false, detail: "未知的提醒操作。"))
        }
    }

    private func centerStatus() {
        center.getNotificationSettings { self.finish(notificationStatus($0)) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           let url = targetURL(for: response.notification.request.identifier) {
            DispatchQueue.main.async { NSWorkspace.shared.open(url); completionHandler() }
        } else {
            completionHandler()
        }
    }
}

let app = NSApplication.shared
let helper = Helper()
app.setActivationPolicy(.accessory)
app.delegate = helper
app.run()
