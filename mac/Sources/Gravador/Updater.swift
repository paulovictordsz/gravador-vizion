import Foundation
import Security

/// Atualiza o app a partir do Worker. Só instala pacote assinado como este.
enum Updater {
    struct Release: Decodable { let build: Int; let version: String }

    static func build(of bundle: URL) -> Int {
        let plist = NSDictionary(contentsOf: bundle.appending(path: "Contents/Info.plist"))
        return (plist?["CFBundleVersion"] as? String).flatMap(Int.init) ?? 0
    }

    private static func get(_ api: API, _ path: String) async throws -> Data {
        var request = URLRequest(url: api.base.appending(path: path))
        request.setValue("Bearer \(api.token)", forHTTPHeaderField: "Authorization")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw Failure("Não consegui baixar a atualização.")
        }
        return data
    }

    /// `nil` quando o app instalado já é o mais novo.
    static func check(_ api: API, installed: URL = Bundle.main.bundleURL) async -> Release? {
        guard let data = try? await get(api, "api/release/version.json"),
              let release = try? JSONDecoder().decode(Release.self, from: data),
              release.build > build(of: installed) else { return nil }
        return release
    }

    /// Baixa, confere a assinatura e troca o app no mesmo lugar.
    static func install(_ api: API, at installed: URL = Bundle.main.bundleURL) async throws {
        let files = FileManager.default
        let work = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                 appropriateFor: installed, create: true)
        defer { try? files.removeItem(at: work) }
        let zip = work.appending(path: "Gravador.zip")
        try await get(api, "api/release/Gravador.zip").write(to: zip)

        let unzip = Process()
        unzip.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        unzip.arguments = ["-x", "-k", zip.path, work.path]
        try unzip.run()
        unzip.waitUntilExit()

        let fresh = work.appending(path: "Gravador.app")
        guard unzip.terminationStatus == 0, files.fileExists(atPath: fresh.path) else {
            throw Failure("O pacote da atualização veio incompleto.")
        }
        try verify(fresh, matches: installed)
        guard build(of: fresh) > build(of: installed) else { throw Failure("O pacote não é mais novo que o app.") }
        _ = try files.replaceItemAt(installed, withItemAt: fresh)
    }

    /// A versão nova precisa cumprir o mesmo requisito de assinatura da instalada.
    /// É esse requisito que o macOS usa para manter as permissões.
    private static func verify(_ fresh: URL, matches installed: URL) throws {
        var current, candidate: SecStaticCode?
        var requirement: SecRequirement?
        guard SecStaticCodeCreateWithPath(installed as CFURL, [], &current) == errSecSuccess,
              SecCodeCopyDesignatedRequirement(current!, [], &requirement) == errSecSuccess,
              SecStaticCodeCreateWithPath(fresh as CFURL, [], &candidate) == errSecSuccess,
              SecStaticCodeCheckValidity(candidate!, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckNestedCode),
                                         requirement) == errSecSuccess
        else { throw Failure("A atualização não tem a assinatura esperada e foi recusada.") }
    }
}
