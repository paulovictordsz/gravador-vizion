import Foundation

/// Envio retomável do Drive: blocos múltiplos de 256 KiB, total informado só no fim.
actor DriveUpload {
    private let url: URL
    private var pending = Data()
    private var offset = 0 // bytes que o Drive já confirmou
    private let chunk = 8 * 256 * 1024

    init(url: URL) { self.url = url }

    var sent: Int { offset }

    func append(_ data: Data) async throws {
        pending.append(data)
        while pending.count >= chunk {
            _ = try await put(Data(pending.prefix(chunk)), total: nil)
        }
    }

    /// Manda o que sobrou e devolve o id do arquivo no Drive.
    func finish() async throws -> String {
        let total = offset + pending.count
        for _ in 0..<50 {
            if let id = try await put(pending, total: total) { return id }
        }
        throw Failure("O Drive não confirmou o fim do envio.")
    }

    func cancel() async {
        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        _ = try? await URLSession.shared.data(for: request)
    }

    private struct File: Decodable { let id: String }

    private func put(_ body: Data, total: Int?) async throws -> String? {
        let size = total.map(String.init) ?? "*"
        let range = body.isEmpty ? "bytes */\(size)" : "bytes \(offset)-\(offset + body.count - 1)/\(size)"
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue(range, forHTTPHeaderField: "Content-Range")

        var lastError: Error = Failure("O envio ao Drive falhou.")
        for attempt in 0..<4 {
            do {
                let (data, response) = try await URLSession.shared.upload(for: request, from: body)
                guard let http = response as? HTTPURLResponse else { break }
                if http.statusCode == 200 || http.statusCode == 201 {
                    offset += body.count
                    pending.removeAll()
                    return try JSONDecoder().decode(File.self, from: data).id
                }
                if http.statusCode == 308 {
                    // "Range: bytes=0-N" diz até onde o Drive guardou.
                    let last = http.value(forHTTPHeaderField: "Range")?.split(separator: "-").last.flatMap { Int($0) }
                    let committed = last.map { $0 + 1 } ?? 0
                    guard committed >= offset, committed - offset <= pending.count else { break }
                    pending = Data(pending.dropFirst(committed - offset))
                    offset = committed
                    return nil
                }
                lastError = Failure("O Drive respondeu \(http.statusCode).")
                if http.statusCode < 500 && http.statusCode != 429 { break }
            } catch {
                lastError = error
            }
            try await Task.sleep(for: .seconds(1 << attempt))
        }
        throw lastError
    }

    /// Envia um arquivo pronto, do começo ao fim.
    static func file(_ file: URL, to url: URL) async throws -> String {
        let upload = DriveUpload(url: url)
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        while let data = try handle.read(upToCount: 1 << 21), !data.isEmpty {
            try await upload.append(data)
        }
        return try await upload.finish()
    }
}
