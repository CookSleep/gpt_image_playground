package com.cooksleep.gpt_image_playground

import android.app.Application
import android.content.Context

class MainApplication : Application() {
  companion object {
    init {
      System.loadLibrary("gpt_image_playground_lib")
    }
  }

  private external fun initRustlsPlatformVerifier(context: Context)

  override fun onCreate() {
    super.onCreate()
    initRustlsPlatformVerifier(applicationContext)
  }
}
