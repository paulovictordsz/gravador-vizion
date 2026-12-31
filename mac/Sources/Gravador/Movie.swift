import AVFoundation
import UniformTypeIdentifiers

/// Escreve um MP4 fragmentado e entrega cada pedaço assim que fica pronto.
/// Todos os métodos devem ser chamados na mesma fila.
final class Movie: NSObject, AVAssetWriterDelegate, @unchecked Sendable {
    let segments: AsyncStream<Data>
    private let output: AsyncStream<Data>.Continuation
    private let writer = AVAssetWriter(contentType: .mpeg4Movie)
    private let video: AVAssetWriterInput
    private let audio: AVAssetWriterInput?

    private var start: CMTime?
    /// Total de bytes já produzidos; vale depois de `finish`.
    private(set) var bytes = 0
    private var paused = CMTime.zero
    private var pausedAt: CMTime?
    private var resumedAt = CMTime.zero
    private var lastFrame: CVPixelBuffer?
    private var lastVideo = CMTime.negativeInfinity
    private let adaptor: AVAssetWriterInputPixelBufferAdaptor

    init(width: Int, height: Int, microphone: Bool) throws {
        (segments, output) = AsyncStream.makeStream(of: Data.self)
        video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 5_000_000,
                AVVideoMaxKeyFrameIntervalDurationKey: 2,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoAllowFrameReorderingKey: false,
            ],
        ])
        video.expectsMediaDataInRealTime = true
        adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: nil)
        if microphone {
            let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 48_000,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 128_000,
            ])
            input.expectsMediaDataInRealTime = true
            audio = input
        } else {
            audio = nil
        }
        super.init()
        writer.outputFileTypeProfile = .mpeg4AppleHLS
        writer.preferredOutputSegmentInterval = CMTime(seconds: 2, preferredTimescale: 600)
        writer.initialSegmentStartTime = .zero
        writer.delegate = self
        writer.add(video)
        if let audio { writer.add(audio) }
        guard writer.startWriting() else { throw writer.error ?? Failure("Não consegui criar o vídeo.") }
        writer.startSession(atSourceTime: .zero)
    }

    func assetWriter(_ writer: AVAssetWriter, didOutputSegmentData data: Data, segmentType: AVAssetSegmentType) {
        bytes += data.count
        output.yield(data)
    }

    private func time(_ host: CMTime) -> CMTime? {
        guard let start, pausedAt == nil, host >= resumedAt, host >= start else { return nil }
        return host - start - paused
    }

    func frame(_ buffer: CVPixelBuffer, at host: CMTime) {
        if start == nil { start = host }
        lastFrame = buffer
        guard let time = time(host), time > lastVideo, video.isReadyForMoreMediaData else { return }
        if adaptor.append(buffer, withPresentationTime: time) { lastVideo = time }
    }

    /// Tela parada não gera quadros: repete o último para o vídeo seguir andando.
    func heartbeat(at host: CMTime) {
        guard let lastFrame, let time = time(host), (time - lastVideo).seconds > 0.5 else { return }
        frame(lastFrame, at: host)
    }

    func sound(_ sample: CMSampleBuffer) {
        guard let audio, audio.isReadyForMoreMediaData,
              let time = time(sample.presentationTimeStamp) else { return }
        let rate = sample.formatDescription?.audioStreamBasicDescription?.mSampleRate ?? 48_000
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: CMTimeScale(rate)), // por amostra
            presentationTimeStamp: time,
            decodeTimeStamp: .invalid)
        var copy: CMSampleBuffer?
        CMSampleBufferCreateCopyWithNewTiming(
            allocator: nil, sampleBuffer: sample, sampleTimingEntryCount: 1,
            sampleTimingArray: &timing, sampleBufferOut: &copy)
        if let copy { audio.append(copy) }
    }

    func pause(at host: CMTime) {
        if pausedAt == nil { pausedAt = host }
    }

    func resume(at host: CMTime) {
        guard let pausedAt else { return }
        paused = paused + (host - pausedAt)
        resumedAt = host
        self.pausedAt = nil
    }

    func finish(at host: CMTime) async throws {
        let end = pausedAt ?? host
        pausedAt = nil
        guard start != nil, let lastFrame else {
            cancel()
            throw Failure("Nada foi gravado.")
        }
        frame(lastFrame, at: end)
        video.markAsFinished()
        audio?.markAsFinished()
        await writer.finishWriting()
        output.finish()
        if let error = writer.error { throw error }
    }

    func cancel() {
        writer.cancelWriting()
        output.finish()
    }
}
