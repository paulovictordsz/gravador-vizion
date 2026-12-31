import AppKit
import AVFoundation

private func floatingPanel(_ frame: NSRect) -> NSPanel {
    let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
    panel.level = .statusBar
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    return panel
}

/// Bolha redonda da câmera. Arraste para mover; dois cliques mudam o tamanho.
@MainActor
final class Bubble {
    private final class View: NSView {
        var onDoubleClick: (() -> Void)?
        override var mouseDownCanMoveWindow: Bool { true }
        override func mouseDown(with event: NSEvent) {
            if event.clickCount == 2 { onDoubleClick?() } else { window?.performDrag(with: event) }
        }
    }

    let panel = floatingPanel(NSRect(x: 40, y: 40, width: 220, height: 220))
    private let session = AVCaptureSession()
    private let view = View()
    private let preview: AVCaptureVideoPreviewLayer
    private let queue = DispatchQueue(label: "gravador.camera")

    init() {
        preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.masksToBounds = true
        preview.borderWidth = 3
        preview.borderColor = NSColor.white.cgColor
        panel.hasShadow = false
        view.wantsLayer = true
        view.layer?.addSublayer(preview)
        panel.contentView = view
        view.onDoubleClick = { [weak self] in
            guard let self else { return }
            self.resize(self.panel.frame.width > 250 ? 220 : 360)
        }
        resize(220)
    }

    private func resize(_ side: CGFloat) {
        panel.setFrame(NSRect(origin: panel.frame.origin, size: NSSize(width: side, height: side)), display: true)
        preview.frame = NSRect(x: 0, y: 0, width: side, height: side)
        preview.cornerRadius = side / 2
    }

    func show(_ device: AVCaptureDevice) throws {
        session.beginConfiguration()
        session.inputs.forEach(session.removeInput)
        let input = try AVCaptureDeviceInput(device: device)
        if session.canAddInput(input) { session.addInput(input) }
        session.commitConfiguration()
        if let connection = preview.connection, connection.isVideoMirroringSupported {
            connection.automaticallyAdjustsVideoMirroring = false
            connection.isVideoMirrored = true
        }
        nonisolated(unsafe) let session = session
        queue.async { session.startRunning() }
        panel.orderFrontRegardless()
    }

    func hide() {
        nonisolated(unsafe) let session = session
        queue.async { session.stopRunning() }
        panel.orderOut(nil)
    }
}

/// Barra com tempo, pausar, reiniciar, apagar e parar. Não aparece no vídeo.
@MainActor
final class Controls: NSObject {
    let panel = floatingPanel(.zero)
    var onPause, onRestart, onCancel, onStop: (() -> Void)?
    private let time = NSTextField(labelWithString: "0:00")
    private let restart = RoundButton("arrow.counterclockwise", "Reiniciar", size: 40)
    private let discard = RoundButton("trash", "Apagar gravação", size: 40)
    private var armed: RoundButton?
    private let pauseButton = RoundButton("pause.fill", "Pausar (⌥⇧P)", size: 40)

    override init() {
        super.init()
        time.font = .monospacedDigitSystemFont(ofSize: 16, weight: .semibold)
        time.textColor = .ink
        time.alignment = .center
        time.widthAnchor.constraint(equalToConstant: 58).isActive = true
        let stop = RoundButton("stop.fill", "Parar e enviar (⌥⇧R)", title: "Parar", tint: .systemRed, size: 42)
        pauseButton.run = { [weak self] _ in self?.onPause?() }
        stop.run = { [weak self] _ in self?.onStop?() }
        restart.run = { [weak self] _ in self?.onRestart?() }
        discard.run = { [weak self] _ in self?.onCancel?() }
        install(bar([stop, time, pauseButton, restart, discard], spacing: 6, padding: 9), in: panel)
    }

    /// O primeiro clique deixa o botão vermelho por 3 s; o segundo confirma.
    func confirmed(restart isRestart: Bool) -> Bool {
        let button = isRestart ? restart : discard
        if armed === button { disarm(); return true }
        disarm()
        armed = button
        button.tint = .white
        button.backing = .systemRed
        button.label = isRestart ? "Clique de novo para reiniciar" : "Clique de novo para apagar"
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            if self?.armed === button { self?.disarm() }
        }
        return false
    }

    private func disarm() {
        armed = nil
        for button in [restart, discard] { button.tint = nil; button.backing = nil }
        restart.label = "Reiniciar"
        discard.label = "Apagar gravação"
    }

    func show() {
        disarm()
        if let screen = NSScreen.main {
            panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.midX - panel.frame.width / 2,
                                         y: screen.visibleFrame.minY + 24))
        }
        update(seconds: 0, paused: false)
        panel.orderFrontRegardless()
        panel.invalidateShadow()
    }

    func update(seconds: Int, paused: Bool) {
        time.stringValue = String(format: "%d:%02d", seconds / 60, seconds % 60)
        pauseButton.symbol = paused ? "play.fill" : "pause.fill"
        pauseButton.label = paused ? "Retomar (⌥⇧P)" : "Pausar (⌥⇧P)"
    }
}

/// Contagem 3, 2, 1 no meio da tela.
@MainActor
func countdown() async {
    let panel = floatingPanel(NSRect(x: 0, y: 0, width: 200, height: 200))
    let label = NSTextField(labelWithString: "")
    label.font = .systemFont(ofSize: 110, weight: .bold)
    label.textColor = .white
    label.alignment = .center
    label.frame = NSRect(x: 0, y: 30, width: 200, height: 140)
    let circle = NSView()
    circle.wantsLayer = true
    circle.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.7).cgColor
    circle.layer?.cornerRadius = 100
    circle.addSubview(label)
    panel.contentView = circle
    panel.center()
    panel.orderFrontRegardless()
    for number in (1...3).reversed() {
        label.stringValue = "\(number)"
        try? await Task.sleep(for: .seconds(1))
    }
    panel.orderOut(nil)
}
