package expo.modules.fourscanpdf

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import kotlin.math.roundToInt

class PdfFailedException(message: String, cause: Throwable?) :
  CodedException("ERR_PDF_FAILED", message, cause)

/**
 * In-app preview of a downloaded scan: reads page sizes and renders single pages to JPEG
 * files with Android's built-in PdfRenderer (no extra library).
 */
class FourScanPdfModule : Module() {
  // PdfRenderer allows one open page at a time; calls are serialised.
  private val lock = Any()

  override fun definition() = ModuleDefinition {
    Name("FourScanPdf")

    /** Page sizes in PDF points, in page order. */
    AsyncFunction("pageSizes") { uri: String ->
      withRenderer(uri) { renderer ->
        (0 until renderer.pageCount).map { i ->
          val page = renderer.openPage(i)
          try {
            mapOf("width" to page.width, "height" to page.height)
          } finally {
            page.close()
          }
        }
      }
    }

    /** Renders page `index` at `width` pixels (white background) and writes a JPEG to `outUri`. */
    AsyncFunction("renderPage") { uri: String, index: Int, width: Int, outUri: String ->
      withRenderer(uri) { renderer ->
        if (index < 0 || index >= renderer.pageCount) {
          throw PdfFailedException("Page ${index + 1} does not exist.", null)
        }
        val page = renderer.openPage(index)
        try {
          val w = width.coerceIn(1, MAX_PIXELS)
          val h = (page.height.toDouble() * w / page.width).roundToInt().coerceIn(1, MAX_PIXELS * 2)
          val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
          try {
            bitmap.eraseColor(Color.WHITE)
            val matrix = Matrix().apply { setScale(w.toFloat() / page.width, h.toFloat() / page.height) }
            page.render(bitmap, null, matrix, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            val out = File(pathOf(outUri))
            out.parentFile?.mkdirs()
            FileOutputStream(out).use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
            mapOf("uri" to Uri.fromFile(out).toString(), "width" to w, "height" to h)
          } finally {
            bitmap.recycle()
          }
        } finally {
          page.close()
        }
      }
    }
  }

  private fun pathOf(uri: String): String =
    (if (uri.startsWith("file:")) Uri.parse(uri).path else uri)
      ?: throw PdfFailedException("Not a local file: $uri", null)

  private fun <T> withRenderer(uri: String, block: (PdfRenderer) -> T): T = synchronized(lock) {
    try {
      ParcelFileDescriptor.open(File(pathOf(uri)), ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
        val renderer = PdfRenderer(fd)
        try {
          block(renderer)
        } finally {
          renderer.close()
        }
      }
    } catch (e: CodedException) {
      throw e
    } catch (e: SecurityException) {
      throw PdfFailedException("This PDF is password protected.", e)
    } catch (e: Exception) {
      throw PdfFailedException("Could not open this PDF: ${e.message}", e)
    }
  }

  companion object {
    private const val MAX_PIXELS = 2048
  }
}
