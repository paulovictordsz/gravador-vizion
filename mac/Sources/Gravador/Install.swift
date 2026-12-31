import AppKit

/// Aberto direto de Downloads, o macOS roda o app de um lugar temporário e somente leitura,
/// e a atualização não funciona. Aqui o app se instala em Aplicativos e reabre de lá.
@MainActor
enum Install {
    static func needed(_ bundle: URL) -> Bool {
        let path = bundle.path
        let downloads = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first?.path
        return path.contains("/AppTranslocation/") || (downloads.map { path.hasPrefix($0 + "/") } ?? false)
    }

    /// Copia para a pasta e devolve onde ficou. Uma versão igual ou mais nova já instalada é mantida.
    static func copy(_ bundle: URL, to folder: URL) throws -> URL {
        let files = FileManager.default
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appending(path: "Gravador.app")
        if files.fileExists(atPath: target.path) {
            if Updater.build(of: target) >= Updater.build(of: bundle) { return target }
            let work = try files.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: target, create: true)
            defer { try? files.removeItem(at: work) }
            let fresh = work.appending(path: "Gravador.app")
            try files.copyItem(at: bundle, to: fresh)
            _ = try files.replaceItemAt(target, withItemAt: fresh)
        } else {
            try files.copyItem(at: bundle, to: target)
        }
        // A pessoa já autorizou esta cópia ao abri-la; sem isto o macOS a rodaria isolada de novo.
        let clean = Process()
        clean.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
        clean.arguments = ["-dr", "com.apple.quarantine", target.path]
        clean.standardError = FileHandle.nullDevice
        try? clean.run()
        clean.waitUntilExit()
        return target
    }

    /// `true` quando o app vai reabrir de Aplicativos.
    static func run() -> Bool {
        let bundle = Bundle.main.bundleURL
        guard needed(bundle) else { return false }
        let personal = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Applications")
        let shared = URL(fileURLWithPath: "/Applications")
        let folders = FileManager.default.fileExists(atPath: personal.appending(path: "Gravador.app").path)
            ? [personal, shared] : [shared, personal]
        for folder in folders {
            if let target = try? copy(bundle, to: folder) {
                relaunch(target.path)
                return true
            }
        }
        return false
    }
}
