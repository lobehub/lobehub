// Compile once with swiftc -O frameText.swift -o frameText.
import Foundation
import ImageIO
import Vision

let root = URL(fileURLWithPath: CommandLine.arguments[1])
let names = try FileManager.default.contentsOfDirectory(atPath: root.path)
    .filter { $0.hasSuffix(".jpg") }.sorted()

// Compare to the last recognized frame. Small accumulating changes must eventually trigger OCR.
func fingerprint(_ image: CGImage) -> [UInt8] {
    let w = 192, h = 108
    var pixels = [UInt8](repeating: 0, count: w * h)
    pixels.withUnsafeMutableBytes { bytes in
        let context = CGContext(data: bytes.baseAddress, width: w, height: h, bitsPerComponent: 8,
                                bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
        context.interpolationQuality = .medium
        context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    }
    return pixels
}

struct TextBox: Encodable {
    let text: String
    let confidence: Float
    let x, y, width, height: CGFloat
}

func recognize(_ image: CGImage, languages: [String]) throws -> [TextBox] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = languages
    request.usesLanguageCorrection = false
    request.minimumTextHeight = 0.015
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { observation in
        guard let line = observation.topCandidates(1).first else { return nil }
        let box = observation.boundingBox
        return TextBox(text: line.string, confidence: line.confidence,
                       x: box.minX, y: box.midY, width: box.width, height: box.height)
    }
}

var last = [UInt8]()
var recognized = 0
var lastTime = -30
var partial = false
for name in names {
    try autoreleasepool {
        let url = root.appendingPathComponent(name)
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return }
        let next = fingerprint(image)
        let seconds = Int(url.deletingPathExtension().lastPathComponent) ?? 0
        if !last.isEmpty && seconds - lastTime < 30 {
            var changes = 0
            for i in next.indices where abs(Int(next[i]) - Int(last[i])) > 16 {
                changes += 1
            }
            if changes < next.count / 50 { return }
        }
        last = next
        lastTime = seconds
        let primary = try recognize(image, languages: ["zh-Hans", "en-US"])
        // Mixed-language OCR often drops punctuation in extension lists. Retry only likely tables.
        let candidates = primary.filter { box in
            box.text.range(of: #"^\s*[.．•][a-zA-Z0-9]"#, options: .regularExpression) != nil
        }
        var latin = [TextBox]()
        if candidates.count >= 2 {
            do {
                latin = try recognize(image, languages: ["en-US"])
            } catch {
                partial = true
            }
        }
        recognized += 1
        let data = try JSONEncoder().encode(["primary": primary, "latin": latin])
        print(url.deletingPathExtension().lastPathComponent, String(decoding: data, as: UTF8.self))
    }
}
if partial {
    FileHandle.standardError.write(Data("VIDEO_OCR_PARTIAL\n".utf8))
}
FileHandle.standardError.write(Data("Sampled \(names.count) frames, recognized \(recognized) distinct frames.\n".utf8))
