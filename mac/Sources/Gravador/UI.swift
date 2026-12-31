import AppKit

// Peças visuais dos painéis. Tudo é desenhado aqui para a sombra do macOS
// seguir o contorno arredondado, sem cantos brancos.

extension NSColor {
    private static func adaptive(_ light: NSColor, _ dark: NSColor) -> NSColor {
        NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light }
    }
    static let surface = adaptive(NSColor(white: 0.985, alpha: 1), NSColor(white: 0.14, alpha: 1))
    static let track = adaptive(NSColor(white: 0, alpha: 0.06), NSColor(white: 1, alpha: 0.08))
    static let raised = adaptive(.white, NSColor(white: 0.30, alpha: 1))
    static let hairline = adaptive(NSColor(white: 0, alpha: 0.10), NSColor(white: 1, alpha: 0.14))
    static let ink = adaptive(NSColor(white: 0.18, alpha: 1), NSColor(white: 0.93, alpha: 1))
    // Studio Vizion: lima com texto quase preto; verde escuro para texto em fundo claro.
    static let brand = NSColor(red: 0xD6 / 255, green: 0xFF / 255, blue: 0x91 / 255, alpha: 1)
    static let onBrand = NSColor(red: 0x0B / 255, green: 0x0C / 255, blue: 0x09 / 255, alpha: 1)
    static let brandInk = adaptive(NSColor(red: 0x2E / 255, green: 0x53 / 255, blue: 0x14 / 255, alpha: 1), .brand)
}

/// Fundo em formato de pílula.
final class Pill: NSView {
    var fill = NSColor.surface
    var border: NSColor? = .hairline
    var radius: CGFloat? // sem valor, as pontas ficam totalmente redondas
    override var mouseDownCanMoveWindow: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        let rect = bounds.insetBy(dx: 0.5, dy: 0.5)
        let corner = radius ?? rect.height / 2
        let path = NSBezierPath(roundedRect: rect, xRadius: corner, yRadius: corner)
        fill.setFill()
        path.fill()
        if let border {
            border.setStroke()
            path.stroke()
        }
    }
}

/// Botão redondo com ícone; com `title`, vira uma pílula colorida.
final class RoundButton: NSButton {
    var symbol: String { didSet { needsDisplay = true } }
    var label: String { didSet { toolTip = label; setAccessibilityLabel(label); needsDisplay = true } }
    var selected = false { didSet { needsDisplay = true } }
    var swatch: [NSColor]? { didSet { needsDisplay = true } }
    var tint: NSColor?
    var backing: NSColor? // círculo fixo atrás do ícone, para ficar legível sobre a imagem
    var text: String? { didSet { needsDisplay = true } }
    var run: (RoundButton) -> Void = { _ in }
    private var hovering = false { didSet { needsDisplay = true } }

    init(_ symbol: String, _ label: String, title: String? = nil, tint: NSColor? = nil, size: CGFloat = 44) {
        self.symbol = symbol
        self.label = label
        self.text = title
        self.tint = tint
        super.init(frame: .zero)
        isBordered = false
        self.title = ""
        toolTip = label
        setAccessibilityLabel(label)
        target = self
        action = #selector(fire)
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(equalToConstant: size).isActive = true
        let wide = title.map { ($0 as NSString).size(withAttributes: [.font: Self.font]).width + 62 }
        widthAnchor.constraint(equalToConstant: wide.map { max(104, $0.rounded()) } ?? size).isActive = true
    }

    required init?(coder: NSCoder) { fatalError() }

    private static var font: NSFont { .systemFont(ofSize: 14, weight: .semibold) }
    @objc private func fire() { run(self) }
    // Responde no primeiro clique, mesmo com outro app em foco.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways], owner: self))
    }
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }

    private func icon(_ color: NSColor, size: CGFloat) -> NSImage? {
        NSImage(systemSymbolName: symbol, accessibilityDescription: label)?
            .withSymbolConfiguration(.init(pointSize: size, weight: .medium)
                .applying(.init(paletteColors: [color])))
    }

    private func place(_ image: NSImage?, center: NSPoint) {
        guard let image else { return }
        image.draw(in: NSRect(x: center.x - image.size.width / 2, y: center.y - image.size.height / 2,
                              width: image.size.width, height: image.size.height),
                   from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }

    override func draw(_ dirtyRect: NSRect) {
        let path = NSBezierPath(roundedRect: bounds, xRadius: bounds.height / 2, yRadius: bounds.height / 2)
        if let pillTitle = text {
            let base = tint ?? .brand
            (isHighlighted ? base.shadow(withLevel: 0.2) : hovering ? base.highlight(withLevel: 0.12) : base)?.setFill()
            path.fill()
            let ink: NSColor = tint == nil ? .onBrand : .white
            let text = NSAttributedString(string: pillTitle, attributes: [
                .font: Self.font, .foregroundColor: ink,
            ])
            let image = icon(ink, size: 14)
            let width = (image?.size.width ?? 0) + 8 + text.size().width
            let start = (bounds.width - width) / 2
            place(image, center: NSPoint(x: start + (image?.size.width ?? 0) / 2, y: bounds.midY))
            text.draw(at: NSPoint(x: start + (image?.size.width ?? 0) + 8, y: (bounds.height - text.size().height) / 2))
            return
        }
        if let backing {
            backing.setFill()
            path.fill()
        }
        if selected {
            NSColor.raised.setFill()
            path.fill()
            NSColor.hairline.setStroke()
            path.stroke()
        } else if hovering || isHighlighted {
            NSColor.track.setFill()
            path.fill()
        }
        if let swatch {
            let circle = NSBezierPath(ovalIn: bounds.insetBy(dx: 11, dy: 11))
            NSGradient(colors: swatch)?.draw(in: circle, angle: -45)
            NSColor.hairline.setStroke()
            circle.stroke()
        } else {
            place(icon(tint ?? .ink, size: 17), center: NSPoint(x: bounds.midX, y: bounds.midY))
        }
    }
}

/// Item de menu que executa um bloco.
final class Action: NSMenuItem {
    private var run: () -> Void = {}
    convenience init(_ title: String, checked: Bool = false, _ run: @escaping () -> Void) {
        self.init(title: title, action: #selector(fire), keyEquivalent: "")
        self.run = run
        target = self
        state = checked ? .on : .off
    }
    @objc private func fire() { run() }
}

@MainActor
func popUp(_ items: [NSMenuItem], under view: NSView) {
    let menu = NSMenu()
    items.forEach(menu.addItem)
    if items.isEmpty { menu.addItem(withTitle: "Nada disponível", action: nil, keyEquivalent: "") }
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: view.isFlipped ? view.bounds.height + 8 : -8), in: view)
}

/// Linha de botões dentro de uma pílula, do tamanho do conteúdo.
@MainActor
func bar(_ views: [NSView], spacing: CGFloat = 8, padding: CGFloat = 12, fill: NSColor = .surface,
         border: NSColor? = .hairline) -> Pill {
    let pill = Pill()
    pill.fill = fill
    pill.border = border
    let stack = NSStackView(views: views)
    stack.spacing = spacing
    stack.translatesAutoresizingMaskIntoConstraints = false
    pill.addSubview(stack)
    NSLayoutConstraint.activate([
        stack.leadingAnchor.constraint(equalTo: pill.leadingAnchor, constant: padding),
        stack.trailingAnchor.constraint(equalTo: pill.trailingAnchor, constant: -padding),
        stack.topAnchor.constraint(equalTo: pill.topAnchor, constant: padding),
        stack.bottomAnchor.constraint(equalTo: pill.bottomAnchor, constant: -padding),
    ])
    return pill
}

/// Coloca a pílula como conteúdo da janela, ajustando o tamanho e a sombra.
@MainActor
func install(_ pill: Pill, in panel: NSPanel) {
    let size = pill.fittingSize
    panel.setContentSize(size)
    pill.frame = NSRect(origin: .zero, size: size)
    panel.contentView = pill
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.isMovableByWindowBackground = true
}
