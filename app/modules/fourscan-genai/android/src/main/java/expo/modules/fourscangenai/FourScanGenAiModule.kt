package expo.modules.fourscangenai

import android.util.Log
import com.google.mlkit.genai.common.DownloadStatus
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.prompt.GenerativeModel
import com.google.mlkit.genai.prompt.Generation
import com.google.mlkit.genai.prompt.TextPart
import com.google.mlkit.genai.prompt.generateContentRequest
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Gemini Nano on the phone (ML Kit GenAI Prompt API). Nothing leaves the device.
 * status(): "available" | "downloadable" | "downloading" | "unavailable"
 * download(): starts fetching the model in the background (AICore manages it).
 * generate(prompt, maxOutputTokens): the model's text answer.
 */
class FourScanGenAiModule : Module() {
  private var model: GenerativeModel? = null
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  @Volatile private var downloading = false

  private fun client(): GenerativeModel = model ?: Generation.getClient().also { model = it }

  override fun definition() = ModuleDefinition {
    Name("FourScanGenAi")

    AsyncFunction("status") Coroutine { ->
      if (downloading) {
        "downloading"
      } else {
        try {
          when (client().checkStatus()) {
            FeatureStatus.AVAILABLE -> "available"
            FeatureStatus.DOWNLOADABLE -> "downloadable"
            FeatureStatus.DOWNLOADING -> "downloading"
            else -> "unavailable"
          }
        } catch (e: Throwable) {
          // Old Android, no AICore, or AICore not set up yet: treat as unavailable.
          Log.i(TAG, "Gemini Nano status check failed: ${e.message}")
          "unavailable"
        }
      }
    }

    AsyncFunction("download") {
      if (!downloading) {
        downloading = true
        startDownload()
      }
    }

    AsyncFunction("tokenLimit") Coroutine { ->
      try {
        client().getTokenLimit()
      } catch (e: Throwable) {
        0
      }
    }

    AsyncFunction("generate") Coroutine { prompt: String, maxOutputTokens: Int ->
      try {
        val response = client().generateContent(
          generateContentRequest(TextPart(prompt)) {
            temperature = 0.1f
            this.maxOutputTokens = maxOutputTokens
          }
        )
        response.candidates.firstOrNull()?.text ?: ""
      } catch (e: Throwable) {
        throw GenAiFailed(e.message ?: e.javaClass.simpleName)
      }
    }

    OnDestroy {
      scope.cancel()
      model = null
    }
  }

  private fun startDownload() {
      scope.launch {
        try {
          client().download().collect { status ->
            when (status) {
              is DownloadStatus.DownloadFailed -> Log.w(TAG, "Gemini Nano download failed: ${status.e.message}")
              DownloadStatus.DownloadCompleted -> Log.i(TAG, "Gemini Nano downloaded")
              else -> Unit
            }
          }
        } catch (e: Throwable) {
          Log.w(TAG, "Gemini Nano download failed: ${e.message}")
        } finally {
          downloading = false
        }
      }
  }

  private class GenAiFailed(message: String) :
    CodedException("ERR_GENAI", "On-device AI failed: $message", null)

  companion object {
    private const val TAG = "FourScanGenAi"
  }
}
