package io.tomz.mira.mobile

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File

/**
 * 会话图片在 Android 上由 RN 的图片栈承载：`<Image>` 默认使用 Fresco，
 * 下载后的图片落在 cacheDir/image_cache（DiskCacheConfig 的默认 base directory name）。
 *
 * 这里只按目录统计与清理这一层图片缓存，不依赖 Fresco 内部 API，也不触碰 filesDir 中的业务数据。
 * 目录被删除后 Fresco 会在下次使用时自动重建，属于安全的缓存失效。
 *
 * 网络层 http-cache 不计入：它的内容不只属于会话媒体，混进来会让占用虚高。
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
      val result = Arguments.createMap().apply {
        putDouble("imageBytes", directoryBytes(File(cacheDir, IMAGE_CACHE_DIR)).toDouble())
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
      val directory = File(cacheDir, IMAGE_CACHE_DIR)
      if (directory.exists() && !directory.deleteRecursively()) {
        promise.reject("MEDIA_CACHE_CLEAR_FAILED", "Unable to delete the image cache directory")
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

  companion object {
    private const val MODULE_NAME = "MiraMediaCache"
    // Fresco 默认磁盘缓存目录名。
    private const val IMAGE_CACHE_DIR = "image_cache"
  }
}
