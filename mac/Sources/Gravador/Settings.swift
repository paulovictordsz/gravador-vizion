import AppKit
import AVFoundation

/// Janela de configurações. Na primeira abertura, guia as permissões e a conta.
@MainActor
final class Settings: NSObject, NSWindowDelegate {
    var onDone: (() -> Void)?
    var onUpdate: (() -> Void)?
    var release: Updater.Release?

    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 500),
                                  styleMask: [.titled, .closable], backing: .buffered, defer: false)
    private var timer: Timer?
    private var drawn = ""
    private var askedScreen = false

    /// Falta algo para gravar?
    static var needsSetup: Bool { !CGPreflightScreenCaptureAccess() || Keychain.read() == nil }

    override init() {
        super.init()
        window.title = "Configurações do Gravador"
        window.isReleasedWhenClosed = false
        window.delegate = self
    }

    func show() {
        drawn = ""
        refresh()
        window.center()
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        timer?.invalidate()
        // As permissões mudam nos Ajustes do Sistema: confere de tempos em tempos.
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
    }

    func close() { window.close() }

    func windowWillClose(_ notification: Notification) { timer?.invalidate() }

    private var cameras: [AVCaptureDevice] {
        AVCaptureDevice.DiscoverySession(deviceTypes: [.builtInWideAngleCamera, .external, .continuityCamera],
                                         mediaType: .video, position: .unspecified).devices
    }
    private var microphones: [AVCaptureDevice] {
        AVCaptureDevice.DiscoverySession(deviceTypes: [.microphone], mediaType: .audio, position: .unspecified).devices
    }

    /// Só redesenha quando algo mudou, para não fechar menus abertos.
    private func refresh() {
        if askedScreen, !CGPreflightScreenCaptureAccess() { reopenWhenAllowed() }
        let state = [
            "\(CGPreflightScreenCaptureAccess())", "\(askedScreen)",
            "\(AVCaptureDevice.authorizationStatus(for: .video).rawValue)",
            "\(AVCaptureDevice.authorizationStatus(for: .audio).rawValue)",
            "\(Keychain.read() != nil)", release?.version ?? "", cameras.map(\.uniqueID).joined(), microphones.map(\.uniqueID).joined(),
        ].joined(separator: "|")
        guard state != drawn else { return }
        drawn = state
        draw()
    }

    /// O app aberto só percebe a liberação da tela depois de reabrir. Um processo novo já percebe:
    /// quando ele disser que sim, o app reabre sozinho.
    private var checking = false
    private func reopenWhenAllowed() {
        guard !checking, let binary = Bundle.main.executableURL else { return }
        checking = true
        let probe = Process()
        probe.executableURL = binary
        probe.arguments = ["--tela-liberada"]
        probe.terminationHandler = { process in
            let allowed = process.terminationStatus == 0
            Task { @MainActor [weak self] in
                self?.checking = false
                if allowed { relaunch() }
            }
        }
        do { try probe.run() } catch { checking = false }
    }

    private func draw() {
        let screen = CGPreflightScreenCaptureAccess()
        var sections: [NSView] = [heading("Permissões")]
        sections.append(card([
            permission("display", "Gravação de tela", "Obrigatória para gravar telas e janelas.", granted: screen) {
                [weak self] in
                // O macOS só mostra o pedido uma vez; depois, o caminho é pelos Ajustes.
                if !CGRequestScreenCaptureAccess() { openPrivacy("ScreenCapture") }
                self?.askedScreen = true
            },
            devicePermission(.video, "video", "Câmera", "Para a bolha com o seu rosto.", pane: "Camera"),
            devicePermission(.audio, "mic", "Microfone", "Para gravar a sua voz.", pane: "Microphone"),
        ]))
        if !screen && askedScreen {
            sections.append(row("arrow.clockwise", "Já liberou a tela?",
                                "O macOS só aplica depois de reabrir o app.",
                                button("arrow.clockwise", "Reabrir") { relaunch() }))
        }

        sections.append(heading("Conta"))
        let connected = Keychain.read() != nil
        sections.append(card([
            row(connected ? "checkmark.circle.fill" : "link", connected ? "Conta conectada" : "Conecte sua conta",
                connected ? "As gravações vão para o seu Drive." : "Na biblioteca, clique em Conectar app.",
                button("safari", connected ? "Biblioteca" : "Conectar") {
                    NSWorkspace.shared.open(API(token: "").base)
                }),
        ]))

        sections.append(heading("Versão"))
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        sections.append(card([
            row("arrow.down.circle", "Gravador \(version)",
                release.map { "Versão \($0.version) disponível." } ?? "Você está na versão mais recente.",
                release == nil ? NSView() : button("arrow.down.circle", "Atualizar") { [weak self] in self?.onUpdate?() }),
        ]))

        sections.append(heading("Preferências"))
        sections.append(card([
            row("video", "Câmera padrão", nil, popup(
                [("Sem câmera", nil)] + cameras.map { ($0.localizedName, $0.uniqueID) }, selected: Prefs.cameraID) {
                    Prefs.cameraID = $0
                }),
            row("mic", "Microfone padrão", nil, popup(
                [("Padrão do sistema", nil), ("Sem microfone", "")]
                    + microphones.map { ($0.localizedName, $0.uniqueID) },
                selected: Prefs.microphoneID) {
                    Prefs.microphoneID = $0
                }),
            row("photo", "Fundo padrão", nil, popup(
                [("Sem fundo", nil)] + Backdrop.Style.allCases.map { ($0.rawValue, $0.rawValue) },
                selected: Prefs.background?.rawValue) { Prefs.background = $0.flatMap(Backdrop.Style.init) }),
            row("timer", "Contagem 3, 2, 1", nil, toggle(Prefs.countdown) { Prefs.countdown = $0 }),
            row("safari", "Abrir o vídeo ao terminar", nil, toggle(Prefs.openBrowser) { Prefs.openBrowser = $0 }),
        ]))

        let done = button("checkmark", "Pronto") { [weak self] in
            self?.window.close()
            self?.onDone?()
        }
        let shortcuts = label("⌥⇧R grava e para   ·   ⌥⇧P pausa", size: 12, color: .secondaryLabelColor)
        sections.append(spread(shortcuts, done))

        let stack = NSStackView(views: sections)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.edgeInsets = NSEdgeInsets(top: 18, left: 20, bottom: 18, right: 20)
        stack.translatesAutoresizingMaskIntoConstraints = false
        for view in sections {
            view.widthAnchor.constraint(equalToConstant: 520).isActive = true
        }
        let content = NSView()
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: content.topAnchor),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
        ])
        window.contentView = content
        window.setContentSize(content.fittingSize)
    }

    // MARK: peças

    private func label(_ text: String, size: CGFloat = 13, weight: NSFont.Weight = .regular,
                       color: NSColor = .ink) -> NSTextField {
        let field = NSTextField(labelWithString: text)
        field.font = .systemFont(ofSize: size, weight: weight)
        field.textColor = color
        field.lineBreakMode = .byTruncatingTail
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    private func heading(_ text: String) -> NSView { label(text, size: 14, weight: .semibold) }

    private func spread(_ left: NSView, _ right: NSView) -> NSView {
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow - 1, for: .horizontal)
        let stack = NSStackView(views: [left, spacer, right])
        stack.spacing = 10
        return stack
    }

    private func row(_ symbol: String, _ title: String, _ detail: String?, _ control: NSView) -> NSView {
        let icon = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil) ?? NSImage())
        icon.contentTintColor = .ink
        icon.widthAnchor.constraint(equalToConstant: 26).isActive = true
        let texts = NSStackView(views: [label(title, weight: .medium)]
            + (detail.map { [label($0, size: 11, color: .secondaryLabelColor)] } ?? []))
        texts.orientation = .vertical
        texts.alignment = .leading
        texts.spacing = 1
        let left = NSStackView(views: [icon, texts])
        left.spacing = 10
        return spread(left, control)
    }

    private func card(_ rows: [NSView]) -> NSView {
        let pill = Pill()
        pill.radius = 14
        pill.fill = .track
        pill.border = nil
        let stack = NSStackView(views: rows)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        pill.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: pill.topAnchor, constant: 12),
            stack.bottomAnchor.constraint(equalTo: pill.bottomAnchor, constant: -12),
            stack.leadingAnchor.constraint(equalTo: pill.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: pill.trailingAnchor, constant: -12),
        ])
        rows.forEach { $0.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true }
        return pill
    }

    private func button(_ symbol: String, _ title: String, _ run: @escaping () -> Void) -> RoundButton {
        let button = RoundButton(symbol, title, title: title, size: 32)
        button.run = { _ in run() }
        return button
    }

    private func permission(_ symbol: String, _ title: String, _ detail: String, granted: Bool,
                            _ allow: @escaping () -> Void) -> NSView {
        let control: NSView = granted
            ? label("✓ Liberada", weight: .semibold, color: .brandInk)
            : button("lock.open", "Permitir", allow)
        return row(symbol, title, detail, control)
    }

    private func devicePermission(_ type: AVMediaType, _ symbol: String, _ title: String, _ detail: String,
                                  pane: String) -> NSView {
        let status = AVCaptureDevice.authorizationStatus(for: type)
        return permission(symbol, title, detail, granted: status == .authorized) {
            if status == .notDetermined {
                AVCaptureDevice.requestAccess(for: type) { _ in }
            } else {
                openPrivacy(pane)
            }
        }
    }

    private final class Popup: NSPopUpButton {
        var changed: (String?) -> Void = { _ in }
        @objc func pick() { changed(selectedItem?.representedObject as? String) }
    }

    private func popup(_ entries: [(String, String?)], selected: String?,
                       _ changed: @escaping (String?) -> Void) -> NSView {
        let popup = Popup()
        for (title, value) in entries {
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            item.representedObject = value
            popup.menu?.addItem(item)
            if value == selected { popup.select(item) }
        }
        popup.changed = changed
        popup.target = popup
        popup.action = #selector(Popup.pick)
        popup.widthAnchor.constraint(equalToConstant: 220).isActive = true
        return popup
    }

    private final class Toggle: NSSwitch {
        var changed: (Bool) -> Void = { _ in }
        @objc func flip() { changed(state == .on) }
    }

    private func toggle(_ value: Bool, _ changed: @escaping (Bool) -> Void) -> NSView {
        let toggle = Toggle()
        toggle.state = value ? .on : .off
        toggle.changed = changed
        toggle.target = toggle
        toggle.action = #selector(Toggle.flip)
        return toggle
    }

}

@MainActor
func openPrivacy(_ pane: String) {
    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(pane)") {
        NSWorkspace.shared.open(url)
    }
}

/// Sai e abre o app de novo.
@MainActor
func relaunch(_ path: String = Bundle.main.bundlePath) {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/bin/sh")
    // Espera este processo sair antes de abrir de novo.
    task.arguments = ["-c", "sleep 1; /usr/bin/open \"$0\"", path]
    try? task.run()
    NSApp.terminate(nil)
}
