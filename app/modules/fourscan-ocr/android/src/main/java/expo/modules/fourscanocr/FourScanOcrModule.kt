package expo.modules.fourscanocr

import android.graphics.Rect
import android.net.Uri
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OcrFailedException(message: String, cause: Throwable?) :
  CodedException("ERR_OCR_FAILED", message, cause)

/**
 * On-device text recognition (architecture §6): returns lines and words with pixel boxes,
 * which the JavaScript PDF writer turns into the invisible, searchable text layer.
 */
class FourScanOcrModule : Module() {
  private var recognizer: TextRecognizer? = null

  private fun client(): TextRecognizer =
    recognizer ?: TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS).also { recognizer = it }

  override fun definition() = ModuleDefinition {
    Name("FourScanOcr")

    OnDestroy {
      recognizer?.close()
      recognizer = null
    }

    AsyncFunction("recognize") { uri: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject(OcrFailedException("The app is not ready.", null))
        return@AsyncFunction
      }
      val image = try {
        InputImage.fromFilePath(context, Uri.parse(uri))
      } catch (e: Exception) {
        promise.reject(OcrFailedException("Could not read the image: ${e.message}", e))
        return@AsyncFunction
      }
      client().process(image)
        .addOnSuccessListener { text -> promise.resolve(toResult(text, image.width, image.height)) }
        .addOnFailureListener { e ->
          promise.reject(OcrFailedException(e.message ?: "Text recognition failed.", e))
        }
    }
  }

  private fun box(r: Rect?): List<Int>? = r?.let { listOf(it.left, it.top, it.width(), it.height()) }

  private fun toResult(text: Text, width: Int, height: Int): Map<String, Any?> = mapOf(
    "width" to width,
    "height" to height,
    "text" to text.text,
    "lines" to text.textBlocks.flatMap { block ->
      block.lines.map { line ->
        mapOf(
          "text" to line.text,
          "box" to box(line.boundingBox),
          "angle" to line.angle.toDouble(),
          "confidence" to line.confidence.toDouble(),
          "words" to line.elements.map { el -> mapOf("text" to el.text, "box" to box(el.boundingBox)) },
        )
      }
    },
  )
}
