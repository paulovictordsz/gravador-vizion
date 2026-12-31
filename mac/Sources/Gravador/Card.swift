import AppKit

/// Cartão que aparece no canto inferior esquerdo quando a gravação termina.
@MainActor
final class Card: NSObject {
    enum Status { case sending, ready, failed }

    let panel: NSPanel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                                 backing: .buffered, defer: false)
    private let preview = Preview()
    private let status = NSTextField(labelWithString: "")
    private let copy = RoundButton("link", "Copiar link", title: "Copiar link", size: 42)
    private let close = RoundButton("xmark", "Fechar", size: 30)
    private var link: URL?
    private var failed = false
    var onRetry: () -> Void = {}
    private var dismissal: Task<Void, Never>?

    /// Miniatura com o véu escuro; clicar fora dos botões abre o vídeo.
    private final class Preview: NSView {
        var image: NSImage? { didSet { needsDisplay = true } }
        var open: () -> Void = {}
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func mouseUp(with event: NSEvent) { open() }

        override func draw(_ dirtyRect: NSRect) {
            NSBezierPath(roundedRect: bounds, xRadius: 12, yRadius: 12).addClip()
            NSColor.black.setFill()
            bounds.fill()
            if let image, image.size.width > 0, image.size.height > 0 {
                // Preenche o quadro cortando o que sobrar.
                let scale = max(bounds.width / image.size.width, bounds.height / image.size.height)
                let size = NSSize(width: image.size.width * scale, height: image.size.height * scale)
                image.draw(in: NSRect(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2,
                                      width: size.width, height: size.height))
            }
            NSColor.black.withAlphaComponent(0.35).setFill()
            bounds.fill(using: .sourceOver)
        }
    }

    override init() {
        super.init()
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false

        let background = Pill()
        background.radius = 20
        preview.open = { [weak self] in
            if let link = self?.link { NSWorkspace.shared.open(link) }
        }
        preview.setAccessibilityLabel("Abrir o vídeo")
        copy.run = { [weak self] _ in self?.copyLink() }
        close.run = { [weak self] _ in self?.hide() }
        close.tint = .white
        close.backing = NSColor.black.withAlphaComponent(0.55)
        status.font = .systemFont(ofSize: 13, weight: .medium)
        status.textColor = .ink

        for view in [preview, status, copy, close] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            background.addSubview(view)
        }
        NSLayoutConstraint.activate([
            preview.topAnchor.constraint(equalTo: background.topAnchor, constant: 10),
            preview.leadingAnchor.constraint(equalTo: background.leadingAnchor, constant: 10),
            preview.trailingAnchor.constraint(equalTo: background.trailingAnchor, constant: -10),
            preview.widthAnchor.constraint(equalToConstant: 300),
            preview.heightAnchor.constraint(equalToConstant: 170),
            copy.centerXAnchor.constraint(equalTo: preview.centerXAnchor),
            copy.centerYAnchor.constraint(equalTo: preview.centerYAnchor),
            close.topAnchor.constraint(equalTo: preview.topAnchor, constant: 8),
            close.trailingAnchor.constraint(equalTo: preview.trailingAnchor, constant: -8),
            status.topAnchor.constraint(equalTo: preview.bottomAnchor, constant: 10),
            status.leadingAnchor.constraint(equalTo: preview.leadingAnchor, constant: 4),
            status.bottomAnchor.constraint(equalTo: background.bottomAnchor, constant: -12),
        ])
        install(background, in: panel)
    }

    func show(link: URL, thumbnail: Data?) {
        self.link = link
        preview.image = thumbnail.flatMap(NSImage.init(data:))
        copy.text = "Copiar link"
        set(.sending)
        if let screen = NSScreen.main {
            panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.minX + 24, y: screen.visibleFrame.minY + 24))
        }
        panel.orderFrontRegardless()
        panel.invalidateShadow()
    }

    func set(_ value: Status) {
        dismissal?.cancel()
        failed = value == .failed
        copy.symbol = failed ? "arrow.clockwise" : "link"
        copy.text = failed ? "Reenviar" : "Copiar link"
        switch value {
        case .sending: status.stringValue = "Enviando para o Drive…"
        case .ready:
            status.stringValue = "Pronto para compartilhar"
            dismiss(after: 10)
        case .failed: status.stringValue = "Sem envio. O vídeo está salvo neste Mac."
        }
    }

    func progress(_ percent: Int) {
        status.stringValue = "Enviando para o Drive… \(percent)%"
    }

    func hide() {
        dismissal?.cancel()
        panel.orderOut(nil)
    }

    /// Some sozinho; o tempo não corre com o ponteiro em cima.
    private func dismiss(after seconds: Int) {
        dismissal = Task { [weak self] in
            var left = seconds
            while left > 0 {
                try? await Task.sleep(for: .seconds(1))
                guard let self, !Task.isCancelled else { return }
                if !panel.frame.contains(NSEvent.mouseLocation) { left -= 1 }
            }
            self?.hide()
        }
    }

    private func copyLink() {
        if failed {
            set(.sending)
            return onRetry()
        }
        guard let link else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(link.absoluteString, forType: .string)
        copy.text = "Copiado ✓"
        Task {
            try? await Task.sleep(for: .seconds(2))
            if !failed { copy.text = "Copiar link" }
        }
    }
}
