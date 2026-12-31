import Foundation
import Security

struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

/// Cliente do Worker. O endereço é fixo; só o autoteste troca.
struct API {
    var base = URL(string: "https://capture.studiovizion.com")!
    var token: String

    struct Started: Decodable { let id: String; let uploadUrl: URL }
    struct Session: Decodable { let uploadUrl: URL }
    private struct Reply: Decodable { let error: String? }

    func link(_ id: String) -> URL { base.appending(path: "v/\(id)") }

    /// De quem é a conta. `nil` quando o acesso não vale ou não há rede.
    func email() async -> String? {
        struct Me: Decodable { let email: String }
        return (try? await send("GET", "api/me")).flatMap { try? JSONDecoder().decode(Me.self, from: $0) }?.email
    }

    @discardableResult
    private func send(_ method: String, _ path: String, _ body: [String: Any]? = nil,
                      raw: (data: Data, type: String)? = nil) async throws -> Data {
        // appending(path:) codificaria o "?", então o endereço é montado como texto.
        var request = URLRequest(url: URL(string: path, relativeTo: base.appending(path: "/"))!)
        if let raw {
            request.setValue(raw.type, forHTTPHeaderField: "Content-Type")
            request.httpBody = raw.data
        }
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw Failure("O app não está conectado. Abra a biblioteca e clique em Conectar app.") }
        guard status < 300 else {
            throw Failure((try? JSONDecoder().decode(Reply.self, from: data))?.error ?? "Erro \(status)")
        }
        return data
    }

    func start(title: String) async throws -> Started {
        try JSONDecoder().decode(Started.self, from: await send("POST", "api/instant", ["title": title]))
    }

    func complete(_ id: String, fileId: String, duration: Double) async throws {
        try await send("POST", "api/videos/\(id)/complete", ["fileId": fileId, "duration": duration])
    }

    func progress(_ id: String, percent: Int) async throws {
        try await send("POST", "api/videos/\(id)/progress", ["percent": percent])
    }

    func thumbnail(_ id: String, jpeg: Data) async throws {
        try await send("PUT", "api/videos/\(id)/thumbnail", raw: (jpeg, "image/jpeg"))
    }

    func transcript(_ id: String, offset: Int, wav: Data, final: Bool) async throws {
        try await send("POST", "api/videos/\(id)/transcript?offset=\(offset)\(final ? "&final=1" : "")",
                       raw: (wav, "audio/wav"))
    }

    func replace(_ id: String, size: Int) async throws -> URL {
        let data = try await send("POST", "api/videos/\(id)/replace", ["size": size])
        return try JSONDecoder().decode(Session.self, from: data).uploadUrl
    }

    func delete(_ id: String) async throws {
        try await send("DELETE", "api/videos/\(id)")
    }
}

enum Keychain {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.studiovizion.gravador",
        kSecAttrAccount as String: "token",
    ]

    // Lê uma vez por abertura: cada leitura pode fazer o macOS perguntar.
    nonisolated(unsafe) static var cached: String??

    static func read() -> String? {
        if let cached { return cached }
        let value = load()
        cached = .some(value)
        return value
    }

    private static func load() -> String? {
        var result: AnyObject?
        let search = query.merging([kSecReturnData as String: true]) { $1 }
        guard SecItemCopyMatching(search as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ token: String) {
        cached = .some(token)
        SecItemDelete(query as CFDictionary)
        let item = query.merging([kSecValueData as String: Data(token.utf8)]) { $1 }
        SecItemAdd(item as CFDictionary, nil)
    }
}
