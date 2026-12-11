// Receipt Stats: a macOS window onto the Receipt Tracker data. No AI and no other services:
// it reads the receipts from Cosmos DB with a READ-ONLY key (kept in the Keychain), caches a
// trimmed copy on disk, and hands it to the web page in a WKWebView, where stats.js does the sums.
// The page itself can load only its own bundled files.
import Cocoa
import WebKit
import CryptoKit
import Security

let appName = "Receipt Stats"
let keychainService = "Receipt Stats"
let keychainAccount = "cosmos-read-only"

struct Config: Decodable {
    let endpoint: String   // https://<account>.documents.azure.com/
    let database: String
    let container: String
}

enum StatsError: LocalizedError {
    case notConfigured, noKey, http(Int, String), badResponse
    var errorDescription: String? {
        switch self {
        case .notConfigured: return "Not set up: run sh mac/setup.sh."
        case .noKey: return "The read-only key isn't in the Keychain (or access was denied). Run sh mac/setup.sh again."
        case let .http(code, message): return "Cosmos DB answered \(code): \(message)"
        case .badResponse: return "Cosmos DB sent something unexpected."
        }
    }
}

final class Store {
    let dir: URL = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(appName, isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        return d
    }()
    var configURL: URL { dir.appendingPathComponent("config.json") }
    var cacheURL: URL { dir.appendingPathComponent("receipts.json") }

    func config() -> Config? {
        guard let d = try? Data(contentsOf: configURL) else { return nil }
        return try? JSONDecoder().decode(Config.self, from: d)
    }

    func key() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: keychainAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// { receipts, syncedAt } from the last successful refresh, or an empty list.
    func cached() -> [String: Any] {
        guard let d = try? Data(contentsOf: cacheURL),
              let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else {
            return ["receipts": [Any](), "syncedAt": NSNull()]
        }
        return obj
    }

    func save(_ receipts: [[String: Any]]) throws -> [String: Any] {
        let payload: [String: Any] = ["receipts": receipts, "syncedAt": ISO8601DateFormatter().string(from: Date())]
        let data = try JSONSerialization.data(withJSONObject: payload)
        try data.write(to: cacheURL, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: cacheURL.path)
        return payload
    }
}

/// Reads every receipt document over the Cosmos DB REST API, signing each request with the key.
final class CosmosReader {
    let config: Config
    let key: Data
    init(config: Config, key: String) throws {
        guard let k = Data(base64Encoded: key) else { throw StatsError.noKey }
        self.config = config
        self.key = k
    }

    private static let httpDate: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return f
    }()

    // Like JavaScript's encodeURIComponent.
    private static let unreserved = CharacterSet(charactersIn:
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")

    private func authorization(verb: String, resourceType: String, resourceLink: String, date: String) -> String {
        let text = "\(verb.lowercased())\n\(resourceType.lowercased())\n\(resourceLink)\n\(date.lowercased())\n\n"
        let mac = HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: SymmetricKey(data: key))
        let token = "type=master&ver=1.0&sig=\(Data(mac).base64EncodedString())"
        return token.addingPercentEncoding(withAllowedCharacters: Self.unreserved) ?? token
    }

    /// Only the fields the statistics use: no receipt text, no image paths.
    static func trim(_ doc: [String: Any]) -> [String: Any] {
        var out: [String: Any] = [:]
        for k in ["id", "merchant", "date", "createdAt", "total", "currency", "category", "source"] {
            if let v = doc[k], !(v is NSNull) { out[k] = v }
        }
        let items = (doc["items"] as? [[String: Any]] ?? []).map { item -> [String: Any] in
            var i: [String: Any] = [:]
            for k in ["description", "en", "itemCategory", "quantity", "price"] {
                if let v = item[k], !(v is NSNull) { i[k] = v }
            }
            return i
        }
        out["items"] = items
        return out
    }

    func readAll(completion: @escaping (Result<[[String: Any]], Error>) -> Void) {
        let link = "dbs/\(config.database)/colls/\(config.container)"
        var all: [[String: Any]] = []

        func page(_ continuation: String?) {
            let base = config.endpoint.hasSuffix("/") ? config.endpoint : config.endpoint + "/"
            guard let url = URL(string: "\(base)\(link)/docs") else { return completion(.failure(StatsError.notConfigured)) }
            var req = URLRequest(url: url, timeoutInterval: 30)
            let date = Self.httpDate.string(from: Date())
            req.setValue(date, forHTTPHeaderField: "x-ms-date")
            req.setValue("2018-12-31", forHTTPHeaderField: "x-ms-version")
            req.setValue(authorization(verb: "GET", resourceType: "docs", resourceLink: link, date: date),
                         forHTTPHeaderField: "Authorization")
            req.setValue("500", forHTTPHeaderField: "x-ms-max-item-count")
            if let c = continuation { req.setValue(c, forHTTPHeaderField: "x-ms-continuation") }

            URLSession.shared.dataTask(with: req) { data, response, error in
                if let error = error { return completion(.failure(error)) }
                guard let http = response as? HTTPURLResponse, let data = data else { return completion(.failure(StatsError.badResponse)) }
                guard http.statusCode == 200 else {
                    let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["message"] as? String
                    let firstLine = (message ?? "").split(separator: "\r\n").first.map(String.init) ?? ""
                    return completion(.failure(StatsError.http(http.statusCode, firstLine)))
                }
                guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let docs = obj["Documents"] as? [[String: Any]] else { return completion(.failure(StatsError.badResponse)) }
                all.append(contentsOf: docs.map(Self.trim))
                if let next = http.value(forHTTPHeaderField: "x-ms-continuation"), !next.isEmpty {
                    page(next)
                } else {
                    completion(.success(all))
                }
            }.resume()
        }
        page(nil)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    let store = Store()
    var refreshing = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()

        var start = store.cached()
        start["configured"] = store.config() != nil
        let json = (try? JSONSerialization.data(withJSONObject: start)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"

        let ucc = WKUserContentController()
        ucc.addUserScript(WKUserScript(source: "window.__RECEIPTS__ = \(json);",
                                       injectionTime: .atDocumentStart, forMainFrameOnly: true))
        ucc.add(self, name: "stats")
        let cfg = WKWebViewConfiguration()
        cfg.userContentController = ucc

        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 860),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = appName
        window.minSize = NSSize(width: 820, height: 600)
        window.contentView = webView
        window.center()
        window.setFrameAutosaveName("ReceiptStatsMain")

        if let index = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "web") {
            webView.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // Fresh numbers on every launch, when set up; the cached copy shows meanwhile (and offline).
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if store.config() != nil { refresh() }
    }

    // The page may load its own bundled files and nothing else: no web pages, no remote scripts.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(navigationAction.request.url?.isFileURL == true ? .allow : .cancel)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], body["cmd"] as? String == "refresh" else { return }
        refresh()
    }

    @objc func refresh() {
        if refreshing { return }
        guard let config = store.config() else { return deliver(error: StatsError.notConfigured) }
        guard let key = store.key(), let reader = try? CosmosReader(config: config, key: key) else {
            return deliver(error: StatsError.noKey)
        }
        refreshing = true
        webView.evaluateJavaScript("document.getElementById('refresh').disabled = true; document.getElementById('sync-status').textContent = 'Updating…';")
        reader.readAll { result in
            DispatchQueue.main.async {
                self.refreshing = false
                switch result {
                case let .success(receipts):
                    do {
                        var payload = try self.store.save(receipts)
                        payload["configured"] = true
                        self.send(payload)
                    } catch {
                        self.deliver(error: error)
                    }
                case let .failure(error):
                    self.deliver(error: error)
                }
            }
        }
    }

    private func deliver(error: Error) {
        var payload = store.cached()
        payload["configured"] = store.config() != nil
        payload["error"] = error.localizedDescription
        send(payload)
    }

    private func send(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.receiveReceipts(\(json));")
    }

    func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About \(appName)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide \(appName)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit \(appName)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        let refreshItem = NSMenuItem(title: "Refresh", action: #selector(refresh), keyEquivalent: "r")
        refreshItem.target = self
        viewMenu.addItem(refreshItem)
        viewItem.submenu = viewMenu
        main.addItem(viewItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        main.addItem(editItem)

        let winItem = NSMenuItem()
        let winMenu = NSMenu(title: "Window")
        winMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winItem.submenu = winMenu
        main.addItem(winItem)
        NSApp.windowsMenu = winMenu

        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
