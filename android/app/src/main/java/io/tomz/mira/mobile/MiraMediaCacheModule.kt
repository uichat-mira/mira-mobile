package io.tomz.mira.mobile

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File

/**
 * 会话图片在本机的两层落盘：
 *
 * 1. 远端图片：`<Image>` 下载后进入 Fresco 磁盘缓存，位于 cacheDir/image_cache。
 * 2. 本地选图：react-native-image-picker 会把选中的图片写到 cacheDir 根目录，
 *    文件名形如 `rn_image_picker_lib_temp_<uuid>.jpg`（见该库 Utils.createFile）。
 *
 * 只统计与清理这两层。cacheDir 根目录里还有其它库的临时文件，因此必须按前缀精确匹配，
 * 不能整目录删除；http-cache 也不计入，它不专属会话媒体，混进来会让占用虚高。
 */
class MiraMediaCacheModule(
  reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = MODULE_NAME

  @ReactMethod
  fun getUsage(promise: Promise) {
    try {
      val cacheDir = reactApplicationContext.cacheDir
      if (cacheDir == null) {
        promise.reject("MEDIA_CACHE_UNAVAILABLE", "Android cache directory is unavailable")
        return
      }
      val imageBytes = directoryBytes(File(cacheDir, IMAGE_CACHE_DIR)) +
        pickerTemporaryBytes(cacheDir)
      val result = Arguments.createMap().apply {
        putDouble("imageBytes", imageBytes.toDouble())
        putDouble("networkBytes", 0.0)
      }
      promise.resolve(result)
    } catch (error: Exception) {
      promise.reject("MEDIA_CACHE_USAGE_FAILED", "Unable to read the local media cache size", error)
    }
  }

  @ReactMethod
  fun clear(promise: Promise) {
    try {
      val cacheDir = reactApplicationContext.cacheDir
      if (cacheDir == null) {
        promise.reject("MEDIA_CACHE_UNAVAILABLE", "Android cache directory is unavailable")
        return
      }

      val imageCacheDir = File(cacheDir, IMAGE_CACHE_DIR)
      if (imageCacheDir.exists() && !imageCacheDir.deleteRecursively()) {
        promise.reject("MEDIA_CACHE_CLEAR_FAILED", "Unable to delete the image cache directory")
        return
      }

      val failed = pickerTemporaryFiles(cacheDir).filter { !it.delete() }
      if (failed.isNotEmpty()) {
        promise.reject(
          "MEDIA_CACHE_CLEAR_FAILED",
          "Unable to delete ${failed.size} picked image temp file(s)",
        )
        return
      }
      promise.resolve(null)
    } catch (error: Exception) {
      promise.reject("MEDIA_CACHE_CLEAR_FAILED", "Unable to clear the local media cache", error)
    }
  }

  private fun directoryBytes(directory: File): Long {
    if (!directory.exists()) return 0L
    return directory.walkTopDown()
      .filter { it.isFile }
      .sumOf { it.length() }
  }

  /**
   * 只认 image-picker 自己的前缀，避免把 cacheDir 里其它库的临时文件算进会话媒体占用，
   * 也避免清理时误删它们。
   */
  private fun pickerTemporaryFiles(cacheDir: File): List<File> {
    val files = cacheDir.listFiles() ?: return emptyList()
    return files.filter { it.isFile && it.name.startsWith(PICKER_TEMP_PREFIX) }
  }

  private fun pickerTemporaryBytes(cacheDir: File): Long =
    pickerTemporaryFiles(cacheDir).sumOf { it.length() }

  companion object {
    private const val MODULE_NAME = "MiraMediaCache"
    // Fresco 默认磁盘缓存目录名。
    private const val IMAGE_CACHE_DIR = "image_cache"
    // react-native-image-picker 的临时文件名前缀（Utils.fileNamePrefix）。
    private const val PICKER_TEMP_PREFIX = "rn_image_picker_lib_temp_"
  }
}
