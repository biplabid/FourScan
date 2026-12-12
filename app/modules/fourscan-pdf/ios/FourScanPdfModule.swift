import ExpoModulesCore
import PDFKit
import UIKit

final class PdfFailedException: GenericException<String> {
  override var reason: String { param }
}

/// In-app preview of a downloaded scan with PDFKit. Same functions as the Android module.
/// Not yet built or tested: iOS builds start once an Apple Developer account is in place.
public class FourScanPdfModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FourScanPdf")

    AsyncFunction("pageSizes") { (uri: URL) -> [[String: Double]] in
      let doc = try FourScanPdfModule.open(uri)
      return (0..<doc.pageCount).compactMap { doc.page(at: $0) }.map { page in
        let size = FourScanPdfModule.displaySize(page)
        return ["width": Double(size.width), "height": Double(size.height)]
      }
    }

    AsyncFunction("renderPage") { (uri: URL, index: Int, width: Int, outUri: URL) -> [String: Any] in
      let doc = try FourScanPdfModule.open(uri)
      guard let page = doc.page(at: index) else { throw PdfFailedException("Page \(index + 1) does not exist.") }
      let size = FourScanPdfModule.displaySize(page)
      let w = max(1, min(width, 2048))
      let h = max(1, Int((Double(size.height) * Double(w) / Double(size.width)).rounded()))
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.opaque = true
      let target = CGSize(width: w, height: h)
      let image = UIGraphicsImageRenderer(size: target, format: format).image { ctx in
        UIColor.white.setFill()
        ctx.fill(CGRect(origin: .zero, size: target))
        // thumbnail(of:for:) applies the page rotation and keeps the aspect ratio.
        page.thumbnail(of: target, for: .mediaBox).draw(in: CGRect(origin: .zero, size: target))
      }
      guard let data = image.jpegData(compressionQuality: 0.9) else { throw PdfFailedException("Could not render the page.") }
      try FileManager.default.createDirectory(
        at: outUri.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: outUri)
      return ["uri": outUri.absoluteString, "width": w, "height": h]
    }
  }

  static func open(_ uri: URL) throws -> PDFDocument {
    guard let doc = PDFDocument(url: uri) else { throw PdfFailedException("Could not open this PDF.") }
    if doc.isLocked { throw PdfFailedException("This PDF is password protected.") }
    return doc
  }

  /// The page size as shown, with its rotation applied.
  static func displaySize(_ page: PDFPage) -> CGSize {
    let box = page.bounds(for: .mediaBox).size
    return page.rotation % 180 == 0 ? box : CGSize(width: box.height, height: box.width)
  }
}
