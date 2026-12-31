import ScreenCaptureKit

/// Liga o ScreenCaptureKit ao Movie. Tudo que mexe no Movie passa pela fila.
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let movie: Movie
    var onStop: (@Sendable () -> Void)?
    private let queue = DispatchQueue(label: "gravador.capture")
    private var stream: SCStream!
    private var timer: DispatchSourceTimer?
    private var closed = false
    private let backdrop: Backdrop?

    private static var now: CMTime { CMClockGetTime(CMClockGetHostTimeClock()) }

    init(filter: SCContentFilter, size: CGSize, sourceRect: CGRect?, microphone: String?, background: Backdrop.Style?) throws {
        // Limita a 1920 de largura e usa dimensões pares, como o H.264 pede.
        let scale = min(1, 1920 / size.width)
        let width = Int(size.width * scale) & ~1
        let height = Int(size.height * scale) & ~1
        let config = SCStreamConfiguration()
        config.width = width
        config.height = height
        if let sourceRect { config.sourceRect = sourceRect }
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        config.showsCursor = true
        config.queueDepth = 6
        if let microphone {
            config.captureMicrophone = true
            config.microphoneCaptureDeviceID = microphone
        }
        backdrop = try background.map { try Backdrop($0, width: width, height: height) }
        movie = try Movie(width: width, height: height, microphone: microphone != nil)
        super.init()
        stream = SCStream(filter: filter, configuration: config, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        if microphone != nil {
            try stream.addStreamOutput(self, type: .microphone, sampleHandlerQueue: queue)
        }
    }

    func start() async throws {
        try await stream.startCapture()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 0.5, repeating: 0.5)
        timer.setEventHandler { [weak self] in
            guard let self, !self.closed else { return }
            self.movie.heartbeat(at: Capture.now)
        }
        timer.resume()
        self.timer = timer
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !closed, sample.isValid else { return }
        if type == .microphone {
            movie.sound(sample)
        } else if type == .screen {
            let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]]
            guard let raw = attachments?.first?[.status] as? Int,
                  SCFrameStatus(rawValue: raw) == .complete,
                  let buffer = sample.imageBuffer else { return }
            let framed = backdrop.flatMap { try? $0.compose(buffer) } ?? buffer
            movie.frame(framed, at: sample.presentationTimeStamp)
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        onStop?()
    }

    func setPaused(_ paused: Bool) {
        queue.async { [movie] in
            if paused { movie.pause(at: Capture.now) } else { movie.resume(at: Capture.now) }
        }
    }

    private func halt() async {
        timer?.cancel()
        try? await stream.stopCapture()
    }

    func finish() async throws {
        let end = Capture.now
        await halt()
        queue.sync { closed = true } // depois disso ninguém mais escreve
        try await movie.finish(at: end)
    }

    func cancel() async {
        await halt()
        queue.sync {
            closed = true
            movie.cancel()
        }
    }
}
