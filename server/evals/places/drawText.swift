// Draws the pictures for a FAKE test video: swift drawText.swift <json file>. macOS only.
// The json is a list of { file, hue, lines, at }. See Scene in makeVideo.ts.
import AppKit

struct Picture: Decodable { let file: String; let hue: Double; let lines: [String]; let at: String }

let size = NSSize(width: 720, height: 1280)
let pictures = try JSONDecoder().decode([Picture].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))

for picture in pictures {
  let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 720, pixelsHigh: 1280, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
  let colour = { (brightness: Double) in NSColor(deviceHue: picture.hue, saturation: 0.45, brightness: brightness, alpha: 1) }
  NSGradient(starting: colour(0.75), ending: colour(0.35))!.draw(in: NSRect(origin: .zero, size: size), angle: 70)

  // "sign": small and off to the side, as in the background. "cut": runs off the right edge.
  let points: CGFloat = picture.at == "sign" ? 22 : picture.at == "cut" ? 90 : 46
  let style = NSMutableParagraphStyle()
  style.alignment = picture.at == "middle" ? .center : .left
  style.lineBreakMode = picture.at == "cut" ? .byClipping : .byWordWrapping
  let text = NSAttributedString(string: picture.lines.joined(separator: "\n"), attributes: [
    .font: NSFont.boldSystemFont(ofSize: points), .foregroundColor: NSColor.white, .strokeColor: NSColor.black, .strokeWidth: -2, .paragraphStyle: style,
  ])
  switch picture.at {
  case "sign": text.draw(in: NSRect(x: 470, y: 850, width: 230, height: 120))
  case "cut": text.draw(in: NSRect(x: 300, y: 560, width: 2000, height: 240))
  default: text.draw(in: NSRect(x: 50, y: 300, width: 620, height: 600))
  }
  try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: picture.file))
}
