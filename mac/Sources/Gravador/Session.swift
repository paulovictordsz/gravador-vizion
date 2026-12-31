import AVFoundation

/// Uma gravação: guarda o arquivo local e envia ao Drive enquanto grava.
final class Session: Sendable {
    let id: String
    let file: URL
    private let api: API
    private let title: String
    private let upload: DriveUpload
    private let pump: Task<Bool, Never> // true se o envio ao vivo não falhou

    /// Só temporário: cada arquivo é apagado quando o Drive confirma o envio.
    static let folder = URL.applicationSupportDirectory.appending(path: "Gravador/pendentes")

    var link: URL { api.link(id) }

    init(api: API, title: String, movie: Movie, folder: URL = Session.folder) async throws {
        self.api = api
        self.title = title
        let started = try await api.start(title: title)
        id = started.id
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: "\(started.id).mp4")
        FileManager.default.createFile(atPath: file.path, contents: nil)
        self.file = file
        let upload = DriveUpload(url: started.uploadUrl)
        self.upload = upload
        let handle = try FileHandle(forWritingTo: file)
        let segments = movie.segments
        pump = Task {
            var online = true
            for await data in segments {
                try? handle.write(contentsOf: data) // o disco vem primeiro
                if online {
                    do { try await upload.append(data) } catch { online = false }
                }
            }
            try? handle.close()
            return online
        }
    }

    /// Chamar depois de Movie.finish().
    func publish(total: Int, progress: @escaping @MainActor @Sendable (Int) -> Void) async throws {
        // Avisa a página e o cartão enquanto o resto do arquivo sobe.
        let reporter = Task { [upload, api, id] in
            var last = -1
            while !Task.isCancelled && total > 0 {
                let percent = min(99, await upload.sent * 100 / total)
                if percent != last {
                    last = percent
                    await progress(percent)
                    try? await api.progress(id, percent: percent)
                }
                try? await Task.sleep(for: .seconds(1))
            }
        }
        defer { reporter.cancel() }
        var fileId: String?
        if await pump.value { fileId = try? await upload.finish() }
        if let fileId {
            try await api.complete(id, fileId: fileId, duration: await Media.duration(of: file))
        } else {
            try await Session.send(file, id: id, title: title, api: api)
        }
    }

    func removeLocal() {
        try? FileManager.default.removeItem(at: file)
    }

    /// Miniatura e transcrição. Nada disso pode derrubar um envio que já deu certo.
    func enrich() async { await Session.enrich(file, id: id, api: api) }

    static func enrich(_ file: URL, id: String, api: API) async {
        if let jpeg = await Media.thumbnail(of: file) { try? await api.thumbnail(id, jpeg: jpeg) }
        guard let chunks = try? await Media.speech(of: file) else { return }
        for (index, wav) in chunks.enumerated() {
            do {
                try await api.transcript(id, offset: index * 60, wav: wav, final: index == chunks.count - 1)
            } catch { return }
        }
    }

    /// Reorganiza o MP4 (avançar e voltar funcionam bem) e troca o conteúdo no Drive.
    func optimize() async throws {
        let fixed = file.deletingLastPathComponent().appending(path: "\(id)-final.mp4")
        try? FileManager.default.removeItem(at: fixed)
        defer { try? FileManager.default.removeItem(at: fixed) } // não deixa sobra no Mac
        guard let export = AVAssetExportSession(asset: AVURLAsset(url: file), presetName: AVAssetExportPresetPassthrough)
        else { return }
        export.shouldOptimizeForNetworkUse = true
        try await export.export(to: fixed, as: .mp4)
        let size = try fixed.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        _ = try await DriveUpload.file(fixed, to: api.replace(id, size: size))
        _ = try FileManager.default.replaceItemAt(file, withItemAt: fixed)
    }

    /// Plano B: envia o arquivo local inteiro, mantendo o mesmo link.
    static func send(_ file: URL, id: String, title: String, api: API) async throws {
        // Abre uma sessão nova de envio para o mesmo vídeo.
        let again = try await api.start(title: title)
        do {
            let fileId = try await DriveUpload.file(file, to: again.uploadUrl)
            try await api.complete(id, fileId: fileId, duration: await Media.duration(of: file))
        } catch {
            try? await api.delete(again.id)
            throw error
        }
        try await api.delete(again.id)
    }

    func discard() async {
        _ = await pump.value
        await upload.cancel()
        try? await api.delete(id)
        try? FileManager.default.removeItem(at: file)
    }
}
