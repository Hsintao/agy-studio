package com.agystudio.remote

import android.app.Application
import androidx.appcompat.app.AppCompatDelegate

class AgyRemoteApp : Application() {
    override fun onCreate() {
        super.onCreate()
        AppCompatDelegate.setDefaultNightMode(AppTheme.nightModeFor(ServerPrefs.getThemeMode(this)))
    }
}
