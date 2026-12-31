import AppKit

let arguments = CommandLine.arguments
if arguments.contains("--tela-liberada") { exit(CGPreflightScreenCaptureAccess() ? 0 : 1) }

// `--instalar <app> <pasta>`: usado nos testes da instalação automática.
if arguments.count == 4, arguments[1] == "--instalar" {
    MainActor.assumeIsolated {
        do {
            let app = URL(fileURLWithPath: arguments[2])
            print("precisa: \(Install.needed(app))")
            print("ficou em \(try Install.copy(app, to: URL(fileURLWithPath: arguments[3])).path)")
            exit(0)
        } catch {
            print("FALHOU: \(error.localizedDescription)")
            exit(1)
        }
    }
}
// Os testes só falam com este computador: outro programa não pode usá-los para mandar a tela para fora.
func isLocal(_ base: URL) -> Bool { ["localhost", "127.0.0.1"].contains(base.host() ?? "") }

if arguments.count == 4, arguments[1] == "--selftest", let base = URL(string: arguments[2]), isLocal(base) {
    Task {
        do {
            try await SelfTest.run(base: base, token: arguments[3])
            exit(0)
        } catch {
            print("FALHOU: \(error.localizedDescription)")
            exit(1)
        }
    }
    dispatchMain()
}

// `--update <servidor> <token> <app>`: atualiza o app indicado e sai (usado nos testes).
if arguments.count == 5, arguments[1] == "--update", let base = URL(string: arguments[2]), isLocal(base) {
    Task {
        do {
            let api = API(base: base, token: arguments[3]), app = URL(fileURLWithPath: arguments[4])
            guard let release = await Updater.check(api, installed: app) else {
                print("sem novidade")
                exit(0)
            }
            try await Updater.install(api, at: app)
            print("atualizado para \(release.version)")
            exit(0)
        } catch {
            print("RECUSADO: \(error.localizedDescription)")
            exit(1)
        }
    }
    dispatchMain()
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    let delegate = App()
    application.delegate = delegate
    application.setActivationPolicy(.accessory)
    application.run()
}
