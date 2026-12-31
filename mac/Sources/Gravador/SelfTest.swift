import AVFoundation

/// `Gravador --selftest <servidor> <token>`: grava quadros e som falsos e envia,
/// sem pedir permissão de tela, câmera ou microfone.
enum SelfTest {
    static func run(base: URL, token: String) async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "gravador-selftest")
        let movie = try Movie(width: 1280, height: 720, microphone: true)
        let session = try await Session(api: API(base: base, token: token), title: "Autoteste",
                                        movie: movie, folder: folder)
        let clock = CMClockGetHostTimeClock()
        var noise = SystemRandomNumberGenerator()

        let backdrop = try Backdrop(.sunset, width: 1280, height: 720)
        for tick in 0..<240 { // 8 s a 30 fps, com pausa de 2 s no meio
            let now = CMClockGetTime(clock)
            if tick == 90 { movie.pause(at: now) }
            if tick == 150 { movie.resume(at: now) }
            movie.frame(try backdrop.compose(try frame(&noise)), at: now)
            movie.sound(try silence(at: now))
            try await Task.sleep(for: .milliseconds(33))
        }
        try await movie.finish(at: CMClockGetTime(clock))
        try await session.publish(total: movie.bytes) { print("enviado \($0)%") }
        try await check(session.file, label: "ao vivo")
        try await session.optimize()
        try await check(session.file, label: "final")
        await session.enrich()
        let chunks = try await Media.speech(of: session.file)
        print("miniatura: \(await Media.thumbnail(of: session.file)?.count ?? 0) bytes, áudio: \(chunks.map(\.count))")
        print("OK \(session.id)")
    }

    private static func check(_ file: URL, label: String) async throws {
        let asset = AVURLAsset(url: file)
        let duration = try await asset.load(.duration).seconds
        let tracks = try await asset.load(.tracks).count
        let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        print("\(label): \(String(format: "%.1f", duration)) s, \(tracks) faixas, \(size) bytes")
    }

    // Ruído no brilho deixa o arquivo grande o bastante para testar vários blocos.
    private static func frame(_ noise: inout SystemRandomNumberGenerator) throws -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        CVPixelBufferCreate(nil, 1280, 720, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, nil, &buffer)
        guard let buffer else { throw Failure("sem buffer") }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        for plane in 0..<2 {
            let bytes = CVPixelBufferGetBytesPerRowOfPlane(buffer, plane) * CVPixelBufferGetHeightOfPlane(buffer, plane)
            let address = CVPixelBufferGetBaseAddressOfPlane(buffer, plane)!
            memset(address, 128, bytes)
            if plane == 0 {
                let words = address.bindMemory(to: UInt64.self, capacity: bytes / 8)
                for index in 0..<bytes / 8 { words[index] = noise.next() }
            }
        }
        return buffer
    }

    private static func silence(at time: CMTime) throws -> CMSampleBuffer {
        var format = AudioStreamBasicDescription(
            mSampleRate: 48_000, mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
            mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2,
            mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
        var description: CMAudioFormatDescription?
        CMAudioFormatDescriptionCreate(allocator: nil, asbd: &format, layoutSize: 0, layout: nil,
                                       magicCookieSize: 0, magicCookie: nil, extensions: nil,
                                       formatDescriptionOut: &description)
        var block: CMBlockBuffer?
        CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: 3200,
                                           blockAllocator: nil, customBlockSource: nil, offsetToData: 0,
                                           dataLength: 3200, flags: kCMBlockBufferAssureMemoryNowFlag,
                                           blockBufferOut: &block)
        CMBlockBufferFillDataBytes(with: 0, blockBuffer: block!, offsetIntoDestination: 0, dataLength: 3200)
        var sample: CMSampleBuffer?
        CMAudioSampleBufferCreateReadyWithPacketDescriptions(
            allocator: nil, dataBuffer: block!, formatDescription: description!, sampleCount: 1600,
            presentationTimeStamp: time, packetDescriptions: nil, sampleBufferOut: &sample)
        guard let sample else { throw Failure("sem áudio") }
        return sample
    }
}
