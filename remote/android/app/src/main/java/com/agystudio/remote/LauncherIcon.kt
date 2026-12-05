package com.agystudio.remote

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager

/**
 * Switches the launcher icon between light (#FFFFFF) and dark (#161616) variants
 * to follow the active app theme mode.
 * Always enables the target alias first and skips redundant PackageManager calls.
 */
object LauncherIcon {
    private const val LIGHT_ALIAS = "com.agystudio.remote.LauncherLight"
    private const val DARK_ALIAS = "com.agystudio.remote.LauncherDark"
    private const val DEFAULT_ENABLED_ALIAS = DARK_ALIAS

    fun sync(context: Context, dark: Boolean) {
        val pm = context.packageManager
        val target = if (dark) DARK_ALIAS else LIGHT_ALIAS
        val other = if (dark) LIGHT_ALIAS else DARK_ALIAS

        val targetActive = isEffectivelyEnabled(pm, context.packageName, target)
        val otherActive = isEffectivelyEnabled(pm, context.packageName, other)
        if (targetActive && !otherActive) return

        if (!setEnabled(pm, context.packageName, target, true)) return
        setEnabled(pm, context.packageName, other, false)
    }

    private fun isEffectivelyEnabled(pm: PackageManager, pkg: String, alias: String): Boolean {
        val state = runCatching {
            pm.getComponentEnabledSetting(ComponentName(pkg, alias))
        }.getOrDefault(PackageManager.COMPONENT_ENABLED_STATE_DEFAULT)
        return when (state) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> false
            else -> alias == DEFAULT_ENABLED_ALIAS
        }
    }

    private fun setEnabled(pm: PackageManager, pkg: String, alias: String, enabled: Boolean): Boolean {
        val state = if (enabled) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        } else {
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        }
        return runCatching {
            pm.setComponentEnabledSetting(
                ComponentName(pkg, alias),
                state,
                PackageManager.DONT_KILL_APP
            )
        }.isSuccess
    }
}
