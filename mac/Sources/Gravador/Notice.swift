import AppKit

/// Aviso discreto que some sozinho. Não rouba o foco nem trava a tela.
@MainActor
final class Notice {
    private let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                                backing: .buffered, defer: false)
    private var dismissal: Task<Void, Never>?

    init() {
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
    }

    func show(_ title: String, _ detail: String? = nil, action: (title: String, run: () -> Void)? = nil,
              seconds: Double = 8) {
        let texts = NSStackView(views: [label(title, 13, .semibold, .ink)]
            + (detail.map { [label($0, 12, .regular, .secondaryLabelColor)] } ?? []))
        texts.orientation = .vertical
        texts.alignment = .leading
        texts.spacing = 2
        var views: [NSView] = [texts]
        if let action {
            let button = RoundButton("arrow.right", action.title, title: action.title, size: 34)
            button.run = { [weak self] _ in self?.hide(); action.run() }
            views.append(button)
        }
        let close = RoundButton("xmark", "Fechar", size: 28)
        close.run = { [weak self] _ in self?.hide() }
        views.append(close)
        let pill = bar(views, spacing: 14, padding: 14)
        pill.radius = 18
        install(pill, in: panel)
        if let screen = NSScreen.main {
            panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.midX - panel.frame.width / 2,
                                         y: screen.visibleFrame.maxY - panel.frame.height - 16))
        }
        panel.orderFrontRegardless()
        panel.invalidateShadow()
        NSAccessibility.post(element: panel, notification: .announcementRequested, userInfo: [
            .announcement: [title, detail].compactMap { $0 }.joined(separator: ". "),
            .priority: NSAccessibilityPriorityLevel.high.rawValue,
        ])
        dismissal?.cancel()
        dismissal = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { self?.hide() }
        }
    }

    func hide() {
        dismissal?.cancel()
        panel.orderOut(nil)
    }

    private func label(_ text: String, _ size: CGFloat, _ weight: NSFont.Weight, _ color: NSColor) -> NSTextField {
        let field = NSTextField(wrappingLabelWithString: text)
        field.isSelectable = false
        field.font = .systemFont(ofSize: size, weight: weight)
        field.textColor = color
        field.preferredMaxLayoutWidth = 340
        return field
    }
}
