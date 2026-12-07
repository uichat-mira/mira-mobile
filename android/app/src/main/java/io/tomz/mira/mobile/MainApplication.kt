package io.tomz.mira.mobile

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          add(MiraSecureCredentialStorePackage())
          add(MiraLocalStorePackage())
          add(MiraNetworkMonitorPackage())
          add(MiraWebFetcherPackage())
          add(MiraAudioRecorderPackage())
          add(MiraImageSharePackage())
          add(MiraImagePickerPackage())
          add(MiraNotificationsPackage())
          add(MiraAppUpdatePackage())
          add(MiraMediaCachePackage())
        },
      useDevSupport = BuildConfig.DEBUG,
    )
  }

  override fun onCreate() {
    super.onCreate()
    MiraNotificationsModule.ensureNotificationChannel(this)
    loadReactNative(this)
  }
}
