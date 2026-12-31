import AppKit
import CoreImage.CIFilterBuiltins

/// Fundo colorido atrás da tela, com margem e cantos arredondados.
final class Backdrop: @unchecked Sendable {
    enum Style: String, CaseIterable {
        case sunset = "Pôr do sol", ocean = "Oceano", graphite = "Grafite"

        var colors: (CIColor, CIColor) {
            switch self {
            case .sunset: (CIColor(red: 0.96, green: 0.62, blue: 0.45), CIColor(red: 0.45, green: 0.35, blue: 0.70))
            case .ocean: (CIColor(red: 0.62, green: 0.86, blue: 0.84), CIColor(red: 0.16, green: 0.35, blue: 0.66))
            case .graphite: (CIColor(red: 0.32, green: 0.31, blue: 0.30), CIColor(red: 0.09, green: 0.08, blue: 0.08))
            }
        }
    }

    private let context = CIContext(options: [.cacheIntermediates: false])
    private let background: CIImage
    private let mask: CIImage
    private let placement: CGAffineTransform
    private var pool: CVPixelBufferPool?

    init(_ style: Style, width: Int, height: Int) throws {
        let canvas = CGRect(x: 0, y: 0, width: width, height: height)
        let gradient = CIFilter.linearGradient()
        gradient.point0 = CGPoint(x: 0, y: height)
        gradient.point1 = CGPoint(x: width, y: 0)
        (gradient.color0, gradient.color1) = style.colors
        background = gradient.outputImage!.cropped(to: canvas)

        let scale = 0.9
        let inner = canvas.insetBy(dx: canvas.width * (1 - scale) / 2, dy: canvas.height * (1 - scale) / 2)
        let rounded = CIFilter.roundedRectangleGenerator()
        rounded.extent = inner
        rounded.radius = Float(height) / 60
        rounded.color = .white
        mask = rounded.outputImage!
        placement = CGAffineTransform(translationX: inner.minX, y: inner.minY).scaledBy(x: scale, y: scale)

        CVPixelBufferPoolCreate(nil, nil, [
            kCVPixelBufferWidthKey: width, kCVPixelBufferHeightKey: height,
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ] as CFDictionary, &pool)
        if pool == nil { throw Failure("Não consegui preparar o fundo.") }
    }

    func compose(_ frame: CVPixelBuffer) throws -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool!, &buffer)
        guard let buffer else { throw Failure("Sem memória para o quadro.") }
        let blend = CIFilter.blendWithMask()
        blend.inputImage = CIImage(cvPixelBuffer: frame).transformed(by: placement)
        blend.backgroundImage = background
        blend.maskImage = mask
        context.render(blend.outputImage!, to: buffer)
        return buffer
    }
}
