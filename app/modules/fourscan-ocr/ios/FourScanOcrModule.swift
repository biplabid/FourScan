import ExpoModulesCore
import UIKit
import Vision

/// On-device text recognition with Apple Vision. Same result shape as the Android module.
/// Not yet built or tested: iOS builds start once an Apple Developer account is in place.
public class FourScanOcrModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FourScanOcr")

    AsyncFunction("recognize") { (uri: URL, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          promise.resolve(try FourScanOcrModule.recognize(uri))
        } catch {
          promise.reject("ERR_OCR_FAILED", error.localizedDescription)
        }
      }
    }
  }

  static func recognize(_ uri: URL) throws -> [String: Any] {
    guard let cg = UIImage(contentsOfFile: uri.path)?.cgImage else {
      throw NSError(domain: "FourScanOcr", code: 1, userInfo: [NSLocalizedDescriptionKey: "Could not read the image."])
    }
    let width = cg.width
    let height = cg.height
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.automaticallyDetectsLanguage = true
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([request])

    var lines: [[String: Any]] = []
    var all: [String] = []
    for observation in request.results ?? [] {
      guard let candidate = observation.topCandidates(1).first else { continue }
      let line = candidate.string
      all.append(line)
      var words: [[String: Any]] = []
      for range in wordRanges(line) {
        guard let rect = try? candidate.boundingBox(for: range)?.boundingBox else { continue }
        words.append(["text": String(line[range]), "box": pixelBox(rect, width, height)])
      }
      lines.append([
        "text": line,
        "box": pixelBox(observation.boundingBox, width, height),
        "angle": 0,
        "confidence": Double(candidate.confidence),
        "words": words,
      ])
    }
    return ["width": width, "height": height, "text": all.joined(separator: "\n"), "lines": lines]
  }

  /// Whitespace-separated runs, keeping punctuation with its word.
  static func wordRanges(_ s: String) -> [Range<String.Index>] {
    var ranges: [Range<String.Index>] = []
    var start: String.Index? = nil
    var i = s.startIndex
    while i < s.endIndex {
      if s[i].isWhitespace {
        if let st = start { ranges.append(st..<i); start = nil }
      } else if start == nil {
        start = i
      }
      i = s.index(after: i)
    }
    if let st = start { ranges.append(st..<s.endIndex) }
    return ranges
  }

  /// Vision boxes are normalised with the origin at bottom-left; convert to top-left pixels.
  static func pixelBox(_ r: CGRect, _ width: Int, _ height: Int) -> [Int] {
    let w = Double(width)
    let h = Double(height)
    return [
      Int((Double(r.minX) * w).rounded()),
      Int(((1 - Double(r.maxY)) * h).rounded()),
      Int((Double(r.width) * w).rounded()),
      Int((Double(r.height) * h).rounded()),
    ]
  }
}
