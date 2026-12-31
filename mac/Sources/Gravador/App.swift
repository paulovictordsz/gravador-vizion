import AppKit
import AVFoundation
import Carbon.HIToolbox
import ScreenCaptureKit

@MainActor
final class App: NSObject, NSApplicationDelegate {
    typealias Source = CaptureSource
    private enum State { case idle, busy, recording, paused }

    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let bubble = Bubble()
    private let controls = Controls()
    private let launcher = Launcher()
    private let card = Card()
    private let settings = Settings()
    private let notice = Notice()
    private var background: Backdrop.Style? { Prefs.background }
    private var state = State.idle { didSet { refreshIcon() } }
    private var capture: Capture?
    private var session: Session?
    private var source = Source.display(CGMainDisplayID())
    private var cameraID: String?
    /// Troca feita no painel: vale só para esta vez, sem mexer no padrão das Configurações.
    private var temporaryMicrophone: String??
    private var microphoneID: String? {
        get { temporaryMicrophone ?? Prefs.defaultMicrophone }
        set { temporaryMicrophone = .some(newValue) }
    }
    private let picker = Picker()
    private var release: Updater.Release?
    private var updateTimer: Timer?
    /// Envio que falhou: fica guardado mesmo se o app for fechado.
    private var failed: (id: String, title: String, file: URL)? {
        didSet {
            UserDefaults.standard.set(failed.map { [$0.id, $0.title, $0.file.path] }, forKey: "failed")
        }
    }
    private var resending = false
    private var elapsed = 0.0
    private var ticker: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        if Install.run() { return }
        item.button?.target = self
        item.button?.action = #selector(clicked)
        refreshIcon()
        if let saved = UserDefaults.standard.stringArray(forKey: "failed"), saved.count == 3,
           FileManager.default.fileExists(atPath: saved[2]) {
            failed = (saved[0], saved[1], URL(fileURLWithPath: saved[2]))
        }
        launcher.onClose = { [weak self] in self?.closeLauncher() }
        launcher.onRecord = { [weak self] in self?.recordFromLauncher() }
        launcher.onMicrophone = { [weak self] in self?.microphoneID = $0 }
        launcher.onCamera = { [weak self] in self?.selectCamera($0) }
        launcher.onUpdate = { [weak self] in self?.update() }
        launcher.onSettings = { [weak self] in self?.openSettings() }
        settings.onUpdate = { [weak self] in self?.update() }
        settings.onDone = { [weak self] in self?.showLauncher() }
        launcher.onMore = { [weak self] view in self?.showMore(from: view) }
        controls.onPause = { [weak self] in self?.togglePause() }
        controls.onStop = { [weak self] in self?.stop() }
        controls.onCancel = { [weak self] in self?.confirmDiscard(restart: false) }
        controls.onRestart = { [weak self] in self?.confirmDiscard(restart: true) }
        registerHotKeys()
        checkForUpdate()
        updateTimer = Timer.scheduledTimer(withTimeInterval: 6 * 3600, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkForUpdate() }
        }
        card.onRetry = { [weak self] in self?.resend() }
        Settings.needsSetup ? openSettings() : showLauncher()
        if failed != nil { resend(quiet: true) } // tenta de novo sozinho, sem incomodar
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if state == .idle { showLauncher() }
        return false
    }

    // Botão "Conectar app" da web: gravador://connect?token=...
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.scheme == "gravador" && url.host() == "connect" {
            let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
            if let token = parts?.queryItems?.first(where: { $0.name == "token" })?.value,
               token.wholeMatch(of: #/[A-Za-z0-9_-]{40,128}/#) != nil { offer(token) }
        }
    }

    /// Qualquer site consegue abrir esse endereço. Trocar a conta em uso exige um clique aqui,
    /// senão as gravações poderiam ir para a conta de outra pessoa.
    private func offer(_ token: String) {
        guard let current = Keychain.read(), current != token else { return connect(token) }
        Task {
            let email = await API(token: token).email()
            guard let email else {
                return notice.show("Não consegui conectar", "Clique em Conectar app de novo no site.")
            }
            if await API(token: current).email() == email { return connect(token) }
            notice.show("Trocar de conta?", "As próximas gravações irão para \(email).",
                        action: ("Trocar", { [weak self] in self?.connect(token) }), seconds: 30)
        }
    }

    private func connect(_ token: String) {
        Keychain.save(token)
        checkForUpdate()
        // Tudo certo: vai direto para o painel de gravar.
        if Settings.needsSetup { openSettings() } else if state == .idle {
            settings.close()
            showLauncher()
            notice.show("Conta conectada", "Já pode gravar.", seconds: 4)
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if state == .idle { return .terminateNow }
        return ask("Sair agora?", "A gravação ou o envio em andamento será interrompido.", "Sair")
            ? .terminateNow : .terminateCancel
    }

    // MARK: menu

    private func refreshIcon() {
        let symbol = state == .idle ? "record.circle" : state == .busy ? "arrow.up.circle" : "record.circle.fill"
        item.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Gravador")
    }

    private var cameras: [AVCaptureDevice] {
        AVCaptureDevice.DiscoverySession(
            deviceTypes: [.builtInWideAngleCamera, .external, .continuityCamera],
            mediaType: .video, position: .unspecified).devices
    }

    private var microphones: [AVCaptureDevice] {
        AVCaptureDevice.DiscoverySession(deviceTypes: [.microphone], mediaType: .audio, position: .unspecified).devices
    }

    // MARK: painel e menu

    @objc private func clicked() {
        switch state {
        case .idle:
            launcher.panel.isVisible ? closeLauncher() : showLauncher()
        case .recording, .paused:
            let menu = NSMenu()
            add(menu, "Parar e enviar  ⌥⇧R") { [weak self] in self?.stop() }
            add(menu, state == .paused ? "Retomar  ⌥⇧P" : "Pausar  ⌥⇧P") { [weak self] in self?.togglePause() }
            show(menu, from: item.button)
        case .busy:
            break
        }
    }

    private func show(_ menu: NSMenu, from view: NSView?) {
        guard let view else { return }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: view.bounds.height + 4), in: view)
    }

    private func showMore(from view: NSView) {
        let menu = NSMenu()
        if let release { add(menu, "Atualizar para \(release.version)") { [weak self] in self?.update() } }
        add(menu, "Configurações…") { [weak self] in self?.openSettings() }
        add(menu, "Abrir biblioteca / conectar conta") { NSWorkspace.shared.open(API(token: "").base) }
        if failed != nil { add(menu, "Reenviar última gravação") { [weak self] in self?.resend() } }
        menu.addItem(.separator())
        add(menu, "Sair do Gravador") { NSApp.terminate(nil) }
        show(menu, from: view)
    }

    private func updateLauncher() {
        launcher.update(cameras: cameras, cameraID: cameraID,
                        microphones: microphones, microphoneID: microphoneID)
    }

    private func showLauncher() {
        updateLauncher()
        launcher.show()
        checkForUpdate()
        // Liga a câmera escolhida como padrão.
        if cameraID == nil, AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
           let device = cameras.first(where: { $0.uniqueID == Prefs.cameraID }) {
            selectCamera(device)
        }
    }

    private func openSettings() {
        closeLauncher()
        checkForUpdate()
        settings.show()
    }

    private func closeLauncher() {
        launcher.panel.orderOut(nil)
        temporaryMicrophone = nil
        cameraID = nil
        bubble.hide()
    }

    private func recordFromLauncher() {
        guard state == .idle else { return }
        guard Keychain.read() != nil, CGPreflightScreenCaptureAccess() else { return openSettings() }
        launcher.panel.orderOut(nil)
        card.hide()
        switch launcher.mode {
        case .pick:
            state = .busy // evita abrir o seletor duas vezes
            picker.choose { [weak self] source in
                guard let self else { return }
                self.state = .idle
                if let source { self.record(source) } else { self.showLauncher() }
            }
        case .area:
            selectArea { [weak self] area in
                guard let self else { return }
                if let area { self.record(area) } else { self.showLauncher() }
            }
        }
    }

    private func add(_ menu: NSMenu, _ title: String, _ run: @escaping () -> Void) {
        menu.addItem(Action(title, run))
    }

    private func selectCamera(_ device: AVCaptureDevice?) {
        guard let device else {
            cameraID = nil
            Prefs.cameraID = nil
            bubble.hide()
            return updateLauncher()
        }
        Task {
            guard await AVCaptureDevice.requestAccess(for: .video) else {
                return notice.show("A câmera está bloqueada", "Libere o Gravador nos Ajustes do Sistema.",
                                   action: ("Abrir Ajustes", { openPrivacy("Camera") }))
            }
            do {
                try bubble.show(device)
                cameraID = device.uniqueID
                Prefs.cameraID = device.uniqueID
                updateLauncher()
            } catch {
                alert("Não consegui abrir a câmera", error.localizedDescription)
            }
        }
    }

    // MARK: atualização

    private func checkForUpdate() {
        guard let token = Keychain.read() else { return }
        Task {
            release = await Updater.check(API(token: token))
            launcher.offerUpdate(release != nil)
            settings.release = release
        }
    }

    private func update() {
        // Só com o app parado, para não perder gravação nem envio.
        guard state == .idle, let token = Keychain.read() else { return }
        state = .busy
        Task {
            do {
                try await Updater.install(API(token: token))
                state = .idle
                relaunch()
            } catch {
                state = .idle
                alert("Não consegui atualizar", error.localizedDescription)
            }
        }
    }

    // MARK: gravação

    private func record(_ source: Source) {
        guard state == .idle else { return }
        guard let token = Keychain.read(), CGPreflightScreenCaptureAccess() else { return openSettings() }
        self.source = source
        launcher.panel.orderOut(nil)
        card.hide()
        state = .busy
        Task {
            var starting: Capture?
            do {
                if microphoneID != nil, await !AVCaptureDevice.requestAccess(for: .audio) {
                    throw Failure("Libere o microfone nos Ajustes do Sistema ou escolha Desligado no menu.")
                }
                if Prefs.countdown { await countdown() }
                controls.show()
                let capture = try await makeCapture(source)
                starting = capture
                // O macOS também permite parar pelo ícone de compartilhamento.
                capture.onStop = { [weak self] in Task { @MainActor in self?.stop() } }
                let title = "Gravação \(Date.now.formatted(date: .numeric, time: .shortened))"
                session = try await Session(api: API(token: token), title: title, movie: capture.movie)
                currentTitle = title
                try await capture.start()
                self.capture = capture
                state = .recording
                startTicker()
            } catch {
                await starting?.cancel()
                await session?.discard()
                reset()
                alert("Não consegui gravar", error.localizedDescription)
            }
        }
    }

    private var currentTitle = ""

    private func makeCapture(_ source: Source) async throws -> Capture {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let own = { (number: Int) in content.windows.first { $0.windowID == CGWindowID(number) } }
        let filter: SCContentFilter
        let excluded = [own(controls.panel.windowNumber), own(launcher.panel.windowNumber)].compactMap { $0 }
        var rect: CGRect?
        var size: CGSize

        switch source {
        case .display(let id):
            guard let display = content.displays.first(where: { $0.displayID == id }) else {
                throw Failure("Tela não encontrada.")
            }
            filter = SCContentFilter(display: display, excludingWindows: excluded)
            size = filter.contentRect.size
        case .area(let id, let area):
            guard let display = content.displays.first(where: { $0.displayID == id }) else {
                throw Failure("Tela não encontrada.")
            }
            filter = SCContentFilter(display: display, excludingWindows: excluded)
            rect = area
            size = area.size
        case .window(let id):
            guard let window = content.windows.first(where: { $0.windowID == id }),
                  let display = content.displays.first(where: { $0.frame.intersects(window.frame) }) else {
                throw Failure("A janela não está mais aberta.")
            }
            // Captura a área da janela com a bolha junto. A área fica fixa durante a gravação.
            let bubbleWindow = cameraID == nil ? nil : own(bubble.panel.windowNumber)
            filter = SCContentFilter(display: display, including: [window, bubbleWindow].compactMap { $0 })
            let area = window.frame.intersection(display.frame)
            rect = area.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
            size = area.size
        }
        let scale = CGFloat(filter.pointPixelScale)
        size = CGSize(width: size.width * scale, height: size.height * scale)
        let capture = try Capture(filter: filter, size: size, sourceRect: rect, microphone: microphoneID, background: background)
        return capture
    }

    private func startTicker() {
        elapsed = 0
        ticker = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.state == .recording { self.elapsed += 0.25 }
                self.controls.update(seconds: Int(self.elapsed), paused: self.state == .paused)
            }
        }
    }

    private func togglePause() {
        guard state == .recording || state == .paused else { return }
        state = state == .paused ? .recording : .paused
        capture?.setPaused(state == .paused)
        controls.update(seconds: Int(elapsed), paused: state == .paused)
    }

    private func reset() {
        ticker?.invalidate()
        controls.panel.orderOut(nil)
        capture = nil
        session = nil
        state = .idle
    }

    private func confirmDiscard(restart: Bool) {
        guard let capture, let session else { return }
        // Gravação curta vai embora direto; nas outras, o botão pede um segundo clique.
        guard elapsed < 5 || controls.confirmed(restart: restart) else { return }
        state = .busy
        Task {
            await capture.cancel()
            await session.discard()
            reset()
            if restart { record(source) }
        }
    }

    private func stop() {
        guard state == .recording || state == .paused, let capture, let session else { return }
        state = .busy
        ticker?.invalidate()
        controls.panel.orderOut(nil)
        let title = currentTitle
        let movie = capture.movie
        temporaryMicrophone = nil // a próxima gravação volta ao padrão
        copy(session.link)
        Task {
            do {
                try await capture.finish()
                bubble.hide() // só depois, para não sumir nos últimos quadros
                cameraID = nil
                card.show(link: session.link, thumbnail: await Media.thumbnail(of: session.file))
                if Prefs.openBrowser { NSWorkspace.shared.open(session.link) }
                try await session.publish(total: movie.bytes) { [weak self] in self?.card.progress($0) }
                card.set(.ready)
                // O link já funciona; se esta melhoria falhar, o vídeo continua no ar.
                try? await session.optimize()
                reset()
                // Em segundo plano: já dá para gravar de novo enquanto isso.
                Task {
                    await session.enrich()
                    session.removeLocal() // o Drive já confirmou o envio
                }
            } catch {
                failed = (session.id, title, session.file)
                card.set(.failed)
                reset()
            }
        }
    }

    private func resend(quiet: Bool = false) {
        guard state == .idle, !resending, let failed, let token = Keychain.read() else { return }
        // Em silêncio, roda em segundo plano e não impede uma gravação nova.
        resending = true
        if !quiet { state = .busy }
        Task {
            do {
                let api = API(token: token)
                try await Session.send(failed.file, id: failed.id, title: failed.title, api: api)
                if self.failed?.id == failed.id { self.failed = nil }
                Task {
                    await Session.enrich(failed.file, id: failed.id, api: api)
                    try? FileManager.default.removeItem(at: failed.file)
                }
                if quiet {
                    notice.show("A gravação pendente foi enviada", failed.title,
                                action: ("Abrir", { NSWorkspace.shared.open(api.link(failed.id)) }))
                } else {
                    card.set(.ready)
                    copy(api.link(failed.id))
                    NSWorkspace.shared.open(api.link(failed.id))
                }
            } catch {
                if !quiet {
                    card.set(.failed)
                    alert("Ainda não consegui enviar", "O vídeo continua salvo no Mac. \(error.localizedDescription)")
                }
            }
            resending = false
            if !quiet { state = .idle }
        }
    }

    private func copy(_ url: URL) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
    }

    // MARK: atalhos e avisos

    private func registerHotKeys() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            var key = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                              nil, MemoryLayout<EventHotKeyID>.size, nil, &key)
            let app = Unmanaged<App>.fromOpaque(context!).takeUnretainedValue()
            MainActor.assumeIsolated { app.hotKey(key.id) }
            return noErr
        }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), nil)

        for (id, code) in [(1, kVK_ANSI_R), (2, kVK_ANSI_P)] {
            var reference: EventHotKeyRef?
            RegisterEventHotKey(UInt32(code), UInt32(optionKey | shiftKey), EventHotKeyID(signature: 0x4752_5644, id: UInt32(id)),
                                GetApplicationEventTarget(), 0, &reference)
        }
    }

    private func hotKey(_ id: UInt32) {
        if id == 2 { return togglePause() }
        if state == .idle { recordFromLauncher() } else { stop() }
    }

    private func alert(_ title: String, _ text: String) {
        notice.show(title, text)
    }

    private func ask(_ title: String, _ text: String, _ confirm: String) -> Bool {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: confirm)
        alert.addButton(withTitle: "Voltar")
        return alert.runModal() == .alertFirstButtonReturn
    }
}
