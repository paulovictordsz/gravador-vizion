import AppKit
import AVFoundation
import ScreenCaptureKit

enum CaptureSource {
    case display(CGDirectDisplayID), window(CGWindowID)
    /// Retângulo em pontos, a partir do canto superior esquerdo da tela.
    case area(CGDirectDisplayID, CGRect)
}

private class KeyPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}

/// Barra flutuante de antes da gravação: o que gravar, câmera, microfone e fundo.
@MainActor
final class Launcher: NSObject {
    enum Mode { case pick, area }

    let panel: NSPanel = KeyPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                                  backing: .buffered, defer: false)
    var onClose: (() -> Void)?
    var onRecord: (() -> Void)?
    var onCamera: ((AVCaptureDevice?) -> Void)?
    var onMicrophone: ((String?) -> Void)?
    var onMore: ((NSView) -> Void)?
    var onSettings: (() -> Void)?
    var onUpdate: (() -> Void)?
    private let upgrade = RoundButton("arrow.down.circle", "Instalar a versão nova", title: "Atualizar", size: 40)
    private var row: NSStackView?

    private(set) var mode = Mode.pick
    private(set) var microphoneID: String?
    var background: Backdrop.Style? { Prefs.background }
    private let settings = RoundButton("gearshape", "Configurações")

    private let close = RoundButton("xmark", "Fechar", size: 40)
    private let screenButton = RoundButton("macwindow.on.rectangle", "Escolher tela ou janela", size: 40)
    private let areaButton = RoundButton("rectangle.dashed", "Gravar uma área", size: 40)
    private let camera = RoundButton("video.slash", "Câmera")
    private let microphone = RoundButton("mic", "Microfone")
    private let backdrop = RoundButton("photo", "Fundo")
    private let more = RoundButton("ellipsis", "Mais opções")
    private let record = RoundButton("record.circle", "Gravar (Enter)", title: "Gravar", size: 46)

    private var cameras: [AVCaptureDevice] = []
    private var cameraID: String?
    private var microphones: [AVCaptureDevice] = []

    override init() {
        super.init()
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false

        close.run = { [weak self] _ in self?.onClose?() }
        record.run = { [weak self] _ in self?.onRecord?() }
        record.keyEquivalent = "\r"
        settings.run = { [weak self] _ in self?.onSettings?() }
        upgrade.run = { [weak self] _ in self?.onUpdate?() }
        upgrade.isHidden = true
        more.run = { [weak self] button in self?.onMore?(button) }
        screenButton.run = { [weak self] _ in self?.select(.pick) }
        areaButton.run = { [weak self] _ in self?.select(.area) }
        camera.run = { [weak self] button in self?.chooseCamera(button) }
        microphone.run = { [weak self] button in self?.chooseMicrophone(button) }
        backdrop.run = { [weak self] button in self?.chooseBackground(button) }

        let modes = bar([screenButton, areaButton], spacing: 4, padding: 3, fill: .track, border: nil)
        let pill = bar([close, modes, camera, microphone, backdrop, settings, more, upgrade, record], spacing: 10)
        install(pill, in: panel)
        row = pill.subviews.first as? NSStackView
        refresh()
    }

    /// Mostra ou esconde o botão de atualizar e ajusta a largura da barra.
    func offerUpdate(_ available: Bool) {
        guard upgrade.isHidden == available, let pill = panel.contentView else { return }
        upgrade.isHidden = !available
        pill.layoutSubtreeIfNeeded()
        let size = pill.fittingSize
        panel.setContentSize(size)
        pill.frame = NSRect(origin: .zero, size: size)
        panel.invalidateShadow()
    }

    func show() {
        if let screen = NSScreen.main {
            panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.midX - panel.frame.width / 2,
                                         y: screen.visibleFrame.minY + 80))
        }
        panel.makeKeyAndOrderFront(nil)
        panel.invalidateShadow()
    }

    func update(cameras: [AVCaptureDevice], cameraID: String?,
                microphones: [AVCaptureDevice], microphoneID: String?) {
        self.cameras = cameras
        self.cameraID = cameraID
        self.microphones = microphones
        self.microphoneID = microphoneID
        refresh()
    }

    private func refresh() {
        screenButton.selected = mode == .pick
        areaButton.selected = mode == .area
        let cameraName = cameras.first { $0.uniqueID == cameraID }?.localizedName
        camera.symbol = cameraID == nil ? "video.slash" : "video.fill"
        camera.label = "Câmera: \(cameraName ?? "desligada")"
        let microphoneName = microphones.first { $0.uniqueID == microphoneID }?.localizedName
        microphone.symbol = microphoneID == nil ? "mic.slash" : "mic.fill"
        microphone.label = "Microfone: \(microphoneName ?? "desligado")"
        backdrop.swatch = background.map { [NSColor(ciColor: $0.colors.0), NSColor(ciColor: $0.colors.1)] }
        backdrop.label = "Fundo: \(background?.rawValue ?? "nenhum")"
        panel.contentView?.needsDisplay = true
    }

    private func select(_ mode: Mode) {
        self.mode = mode
        refresh()
    }

    private func chooseCamera(_ button: RoundButton) {
        popUp([Action("Sem câmera", checked: cameraID == nil) { [weak self] in self?.onCamera?(nil) }]
            + cameras.map { device in
                Action(device.localizedName, checked: device.uniqueID == cameraID) { [weak self] in
                    self?.onCamera?(device)
                }
            }, under: button)
    }

    private func chooseMicrophone(_ button: RoundButton) {
        let pick = { [weak self] (id: String?) in
            self?.microphoneID = id
            self?.onMicrophone?(id)
            self?.refresh()
        }
        popUp([Action("Sem microfone", checked: microphoneID == nil) { pick(nil) }]
            + microphones.map { device in
                Action(device.localizedName, checked: device.uniqueID == microphoneID) { pick(device.uniqueID) }
            }, under: button)
    }

    private func chooseBackground(_ button: RoundButton) {
        let pick = { [weak self] (style: Backdrop.Style?) in
            Prefs.background = style
            self?.refresh()
        }
        popUp([Action("Sem fundo", checked: background == nil) { pick(nil) }]
            + Backdrop.Style.allCases.map { style in
                Action(style.rawValue, checked: style == background) { pick(style) }
            }, under: button)
    }
}

/// Escurece a tela para arrastar o retângulo a gravar. Esc cancela.
@MainActor
func selectArea(_ done: @escaping (CaptureSource?) -> Void) {
    final class View: NSView {
        var finish: ((CGRect?) -> Void)?
        private var start = NSPoint.zero
        private var selection = CGRect.zero
        override var isFlipped: Bool { true }
        override var acceptsFirstResponder: Bool { true }
        override func mouseDown(with event: NSEvent) { start = convert(event.locationInWindow, from: nil) }
        override func mouseDragged(with event: NSEvent) {
            let now = convert(event.locationInWindow, from: nil)
            selection = CGRect(x: min(start.x, now.x), y: min(start.y, now.y),
                               width: abs(now.x - start.x), height: abs(now.y - start.y)).intersection(bounds)
            needsDisplay = true
        }
        override func mouseUp(with event: NSEvent) {
            finish?(selection.width > 100 && selection.height > 100 ? selection : nil)
        }
        override func keyDown(with event: NSEvent) {
            if event.keyCode == 53 { finish?(nil) }
        }
        override func draw(_ dirtyRect: NSRect) {
            NSColor.black.withAlphaComponent(0.35).setFill()
            bounds.fill()
            NSColor.clear.setFill()
            selection.fill(using: .copy)
            NSColor.white.setStroke()
            NSBezierPath(rect: selection).stroke()
        }
    }

    guard let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main,
          let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID
    else { return done(nil) }
    let window = KeyPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
                          backing: .buffered, defer: false)
    window.level = .screenSaver
    window.isOpaque = false
    window.backgroundColor = .clear
    window.isReleasedWhenClosed = false
    let view = View()
    view.finish = { rect in
        window.orderOut(nil)
        done(rect.map { .area(id, $0) })
    }
    window.contentView = view
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(view)
    NSCursor.crosshair.set()
}
