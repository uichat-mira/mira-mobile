package io.tomz.mira.mobile

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.provider.MediaStore
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.Locale
import java.util.UUID

/**
 * 相册选图走厂商图库（ACTION_PICK），而不是 AndroidX 的 PickVisualMedia。
 *
 * 后者在缺少 Google Play 服务的设备上会尝试下载 photopicker 模块，大陆环境直接失败；
 * ACTION_PICK 由系统图库应用原生提供，离线可用。缩放与 JPEG 压缩在这一层完成，
 * 避免把整张原图读进 JS 内存。
 */
class MiraImagePickerModule(
  reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  private data class PickOptions(val maxDimension: Int, val quality: Int)

  private var pendingPromise: Promise? = null
  private var currentOptions = PickOptions(DEFAULT_MAX_DIMENSION, DEFAULT_QUALITY)

  private val activityEventListener: ActivityEventListener =
    object : BaseActivityEventListener() {
      override fun onActivityResult(
        activity: Activity,
        requestCode: Int,
        resultCode: Int,
        data: Intent?,
      ) {
        if (requestCode != PICK_IMAGE_REQUEST_CODE) return
        val promise = pendingPromise ?: return
        pendingPromise = null
        if (resultCode != Activity.RESULT_OK) {
          promise.reject(ERROR_CANCELLED, "Image selection was cancelled")
          return
        }
        val uri = data?.data
        if (uri == null) {
          promise.reject(ERROR_UNAVAILABLE, "The gallery returned no image")
          return
        }
        // Decoding and re-encoding are blocking; keep them off the UI thread.
        Thread {
          try {
            promise.resolve(writePickedImage(uri, currentOptions))
          } catch (error: Throwable) {
            promise.reject(
              ERROR_FAILED,
              error.message ?: "Unable to read the picked image",
              error,
            )
          }
        }.start()
      }
    }

  init {
    reactContext.addActivityEventListener(activityEventListener)
  }

  override fun getName(): String = MODULE_NAME

  @ReactMethod
  fun pickImage(options: ReadableMap?, promise: Promise) {
    if (pendingPromise != null) {
      promise.reject(ERROR_BUSY, "Another image pick is already in progress")
      return
    }
    val activity = reactApplicationContext.currentActivity
    if (activity == null) {
      promise.reject(ERROR_UNAVAILABLE, "Current activity is unavailable")
      return
    }
    currentOptions = PickOptions(
      maxDimension =
        if (options != null && options.hasKey("maxDimension")) {
          options.getInt("maxDimension").coerceIn(MIN_DIMENSION, MAX_DIMENSION)
        } else {
          DEFAULT_MAX_DIMENSION
        },
      quality =
        if (options != null && options.hasKey("quality")) {
          options.getInt("quality").coerceIn(1, 100)
        } else {
          DEFAULT_QUALITY
        },
    )
    val intent =
      Intent(Intent.ACTION_PICK, MediaStore.Images.Media.EXTERNAL_CONTENT_URI).apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
    pendingPromise = promise
    try {
      activity.startActivityForResult(intent, PICK_IMAGE_REQUEST_CODE)
    } catch (error: Exception) {
      pendingPromise = null
      promise.reject(ERROR_UNAVAILABLE, "No gallery app is available to pick an image", error)
    }
  }

  private fun writePickedImage(uri: Uri, options: PickOptions): WritableMap {
    val mimeType = reactApplicationContext.contentResolver.getType(uri)?.lowercase(Locale.ROOT)
    val name = displayName(uri)

    // Re-encoding a GIF would drop its animation, so keep the original bytes.
    if (mimeType == "image/gif") {
      val target = outputFile("gif")
      FileOutputStream(target).use { output -> openStream(uri).use { input -> input.copyTo(output) } }
      return result(target, "image/gif", name)
    }

    // `inJustDecodeBounds` makes `decodeStream` return null by design, so the
    // measurement pass must not be treated as a bitmap result.
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    openStream(uri).use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
      throw IOException("Unsupported image")
    }

    val decodeOptions = BitmapFactory.Options().apply {
      inSampleSize = sampleSizeFor(bounds.outWidth, bounds.outHeight, options.maxDimension)
    }
    val decoded =
      openStream(uri).use { BitmapFactory.decodeStream(it, null, decodeOptions) }
        ?: throw IOException("Unable to decode the picked image")

    val oriented = rotateForExif(uri, decoded)
    val scaled = scaleToLimit(oriented, options.maxDimension)
    val target = outputFile("jpg")
    FileOutputStream(target).use { output ->
      if (!scaled.compress(Bitmap.CompressFormat.JPEG, options.quality, output)) {
        throw IOException("Unable to encode the picked image")
      }
    }
    return result(target, "image/jpeg", name)
  }

  /** Opens a picked `content://` (or `file://`) image, failing loudly when absent. */
  private fun openStream(uri: Uri): InputStream =
    reactApplicationContext.contentResolver.openInputStream(uri)
      ?: throw IOException("Unable to open the picked image")

  /** Decode at the smallest power-of-two sample that still covers the limit. */
  private fun sampleSizeFor(width: Int, height: Int, maxDimension: Int): Int {
    var sample = 1
    var largest = maxOf(width, height)
    while (largest / 2 >= maxDimension) {
      largest /= 2
      sample *= 2
    }
    return sample
  }

  /**
   * Galaxies store orientation in EXIF instead of rotating pixels, so the decoded
   * bitmap may be sideways. `android.media.ExifInterface` accepts an InputStream
   * from API 24, which matches this app's minSdk.
   */
  private fun rotateForExif(uri: Uri, bitmap: Bitmap): Bitmap {
    val orientation =
      try {
        openStream(uri).use { input ->
          ExifInterface(input).getAttributeInt(
            ExifInterface.TAG_ORIENTATION,
            ExifInterface.ORIENTATION_NORMAL,
          )
        }
      } catch (error: IOException) {
        ExifInterface.ORIENTATION_NORMAL
      }
    val matrix = Matrix()
    when (orientation) {
      ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
      ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
      ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
      ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
      ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
      else -> return bitmap
    }
    return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
  }

  private fun scaleToLimit(bitmap: Bitmap, maxDimension: Int): Bitmap {
    val largest = maxOf(bitmap.width, bitmap.height)
    if (largest <= maxDimension) return bitmap
    val ratio = maxDimension.toFloat() / largest
    return Bitmap.createScaledBitmap(
      bitmap,
      (bitmap.width * ratio).toInt().coerceAtLeast(1),
      (bitmap.height * ratio).toInt().coerceAtLeast(1),
      true,
    )
  }

  private fun outputFile(extension: String): File {
    val directory = File(reactApplicationContext.cacheDir, PICKED_DIRECTORY_NAME)
    if (!directory.exists() && !directory.mkdirs()) {
      throw IOException("Unable to create the Mira picked image directory")
    }
    cleanupStalePickedFiles(directory)
    return File(directory, "picked-${UUID.randomUUID()}.$extension")
  }

  private fun cleanupStalePickedFiles(directory: File) {
    val cutoff = System.currentTimeMillis() - PICKED_FILE_MAX_AGE_MS
    directory.listFiles()?.forEach { file ->
      if (file.isFile && file.lastModified() < cutoff) {
        file.delete()
      }
    }
  }

  private fun displayName(uri: Uri): String? =
    try {
      reactApplicationContext.contentResolver
        .query(uri, arrayOf(MediaStore.Images.ImageColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    } catch (error: Exception) {
      null
    }

  private fun result(file: File, mimeType: String, name: String?): WritableMap =
    Arguments.createMap().apply {
      putString("uri", Uri.fromFile(file).toString())
      putString("fileName", name ?: file.name)
      putString("mimeType", mimeType)
      putDouble("size", file.length().toDouble())
    }

  companion object {
    private const val MODULE_NAME = "MiraImagePicker"
    private const val PICK_IMAGE_REQUEST_CODE = 41_001
    private const val PICKED_DIRECTORY_NAME = "mira-picked-images"
    private const val DEFAULT_MAX_DIMENSION = 2048
    private const val DEFAULT_QUALITY = 85
    private const val MIN_DIMENSION = 256
    private const val MAX_DIMENSION = 4096
    private const val PICKED_FILE_MAX_AGE_MS = 24L * 60L * 60L * 1000L
    private const val ERROR_CANCELLED = "E_CANCELLED"
    private const val ERROR_UNAVAILABLE = "E_UNAVAILABLE"
    private const val ERROR_FAILED = "E_FAILED"
    private const val ERROR_BUSY = "E_BUSY"
  }
}
