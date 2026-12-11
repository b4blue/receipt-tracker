// Draws the Receipt Stats app icon into an .iconset folder (run by build.sh).
import Cocoa

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "AppIcon.iconset"
try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)

func draw(_ px: Int) -> Data {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                               colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let s = CGFloat(px)
    let inset = s * 0.09
    let rect = NSRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset)
    let bg = NSBezierPath(roundedRect: rect, xRadius: rect.width * 0.225, yRadius: rect.width * 0.225)
    NSGradient(starting: NSColor(red: 0.15, green: 0.49, blue: 0.88, alpha: 1),
               ending: NSColor(red: 0.06, green: 0.29, blue: 0.59, alpha: 1))!.draw(in: bg, angle: -90)

    // A receipt: white paper with a zigzag bottom edge.
    let w = rect.width * 0.46, h = rect.width * 0.62
    let x0 = rect.midX - w / 2, y0 = rect.midY - h / 2 + rect.width * 0.02
    let paper = NSBezierPath()
    let teeth = 6
    paper.move(to: NSPoint(x: x0, y: y0 + h))
    paper.line(to: NSPoint(x: x0 + w, y: y0 + h))
    paper.line(to: NSPoint(x: x0 + w, y: y0))
    for i in 0..<teeth {
        let tx = x0 + w - (CGFloat(i) + 0.5) * w / CGFloat(teeth)
        paper.line(to: NSPoint(x: tx, y: y0 + w * 0.06))
        paper.line(to: NSPoint(x: x0 + w - CGFloat(i + 1) * w / CGFloat(teeth), y: y0))
    }
    paper.close()
    NSColor.white.setFill()
    paper.fill()

    // Three columns of a bar chart on the paper.
    let blue = NSColor(red: 0.15, green: 0.49, blue: 0.88, alpha: 1)
    let baseY = y0 + h * 0.2
    let colW = w * 0.16
    for (i, frac) in [0.35, 0.62, 0.48].enumerated() {
        let cx = x0 + w * (0.22 + 0.28 * CGFloat(i))
        let col = NSBezierPath(roundedRect: NSRect(x: cx - colW / 2, y: baseY, width: colW, height: h * 0.62 * CGFloat(frac)),
                               xRadius: colW * 0.2, yRadius: colW * 0.2)
        blue.setFill()
        col.fill()
    }
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

for base in [16, 32, 128, 256, 512] {
    try! draw(base).write(to: URL(fileURLWithPath: "\(out)/icon_\(base)x\(base).png"))
    try! draw(base * 2).write(to: URL(fileURLWithPath: "\(out)/icon_\(base)x\(base)@2x.png"))
}
