import AVFoundation
import AppKit

/// O que se tira do arquivo pronto: duração, miniatura e o áudio para transcrever.
enum Media {
    static func duration(of file: URL) async -> Double {
        (try? await AVURLAsset(url: file).load(.duration).seconds) ?? 0
    }

    static func thumbnail(of file: URL) async -> Data? {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: file))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 640, height: 640)
        let time = CMTime(seconds: await duration(of: file) / 3, preferredTimescale: 600)
        guard let image = try? await generator.image(at: time).image else { return nil }
        return NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.6])
    }

    /// Áudio em WAV 16 kHz mono, em pedaços de 1 minuto. Vazio se não houver som.
    static func speech(of file: URL) async throws -> [Data] {
        let asset = AVURLAsset(url: file)
        guard let track = try await asset.loadTracks(withMediaType: .audio).first else { return [] }
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
        ])
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? Failure("Não consegui ler o áudio.") }
        var samples = Data()
        while let buffer = output.copyNextSampleBuffer() {
            guard let block = buffer.dataBuffer else { continue }
            samples.append(try block.dataBytes())
        }
        let size = 16_000 * 2 * 60
        return stride(from: 0, to: samples.count, by: size).map { start in
            wav(samples.subdata(in: start..<min(start + size, samples.count)))
        }
    }

    private static func wav(_ samples: Data) -> Data {
        var data = Data()
        func text(_ value: String) { data.append(contentsOf: value.utf8) }
        func number<T: FixedWidthInteger>(_ value: T) {
            withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
        }
        text("RIFF"); number(UInt32(36 + samples.count)); text("WAVEfmt ")
        number(UInt32(16)); number(UInt16(1)); number(UInt16(1))
        number(UInt32(16_000)); number(UInt32(32_000)); number(UInt16(2)); number(UInt16(16))
        text("data"); number(UInt32(samples.count))
        data.append(samples)
        return data
    }
}
