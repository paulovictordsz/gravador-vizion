// Gera Resources/AppIcon.icns: `swift icon.swift`
import AppKit

let lime = NSColor(red: 0xD6 / 255, green: 0xFF / 255, blue: 0x91 / 255, alpha: 1)

func draw(_ pixels: Int) -> Data {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
                                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                  colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    let scale = CGFloat(pixels) / 1024
    let transform = NSAffineTransform()
    transform.scale(by: scale)
    transform.concat()

    // Quadrado arredondado na grade de ícones do macOS (824 em 1024).
    let base = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 186, yRadius: 186)
    NSGradient(starting: NSColor(red: 0.04, green: 0.045, blue: 0.035, alpha: 1),
               ending: NSColor(red: 0.13, green: 0.15, blue: 0.11, alpha: 1))!.draw(in: base, angle: 90)

    lime.setStroke()
    let ring = NSBezierPath(ovalIn: NSRect(x: 232, y: 232, width: 560, height: 560))
    ring.lineWidth = 54
    ring.stroke()

    // O "V" da marca, centralizado dentro do anel.
    let points: [(CGFloat, CGFloat)] = [(34.29, 0), (22.16, 30.63), (10.11, 0), (0, 0), (13.98, 34), (30.43, 34), (44.41, 0)]
    let v = NSBezierPath()
    for (index, point) in points.enumerated() {
        let p = NSPoint(x: 512 + (point.0 - 22.2) * 7.4, y: 500 - (point.1 - 17) * 7.4)
        index == 0 ? v.move(to: p) : v.line(to: p)
    }
    v.close()
    lime.setFill()
    v.fill()
    return bitmap.representation(using: .png, properties: [:])!
}

let set = FileManager.default.temporaryDirectory.appending(path: "AppIcon.iconset")
try? FileManager.default.removeItem(at: set)
try! FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
    try! draw(size).write(to: set.appending(path: "icon_\(size)x\(size).png"))
    try! draw(size * 2).write(to: set.appending(path: "icon_\(size)x\(size)@2x.png"))
}
try! FileManager.default.createDirectory(atPath: "Resources", withIntermediateDirectories: true)
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
tool.arguments = ["-c", "icns", set.path, "-o", "Resources/AppIcon.icns"]
try! tool.run()
tool.waitUntilExit()
try! draw(512).write(to: URL(fileURLWithPath: "../public/icon.png"))
