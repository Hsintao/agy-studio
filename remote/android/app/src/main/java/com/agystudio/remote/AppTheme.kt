package com.agystudio.remote

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import androidx.appcompat.app.AppCompatDelegate
import org.json.JSONObject

/**
 * Multi-theme appearance engine synced with AGY Remote Web & AGY Studio PWA.
 * Drives both the native Android shell (surfaces, status/nav bar icons, dialogs)
 * and the injected WebView palette tokens without altering layout or behavior.
 */
object AppTheme {
    const val MODE_SYSTEM = "system"
    const val MODE_LIGHT = "light"
    const val MODE_DARK = "dark"

    const val PALETTE_MONOCHROME = "monochrome"
    const val PALETTE_CLAUDE_WARM = "claude-warm"
    const val PALETTE_SLATE_COBALT = "slate-cobalt"
    const val PALETTE_MOSS_STUDIO = "moss-studio"
    const val PALETTE_NEBULA_IRIS = "nebula-iris"
    const val PALETTE_GRAPHITE_AMBER = "graphite-amber"
    const val PALETTE_DEFAULT_PWA = "default"

    data class SurfaceColors(
        val bgPrimary: String,
        val bgSidebar: String,
        val bgComposer: String,
        val bgTray: String,
        val bgElevated: String,
        val bgHover: String,
        val bgActive: String,
        val bgMutedBtn: String,
        val bgCode: String,
        val bgUserBubble: String,
        val textPrimary: String,
        val textStrong: String,
        val textSecondary: String,
        val textTertiary: String,
        val borderSubtle: String,
        val borderDefault: String,
        val borderStrong: String,
        val accent: String,
        val accentHover: String,
        val accentFg: String,
        val accentSoft: String,
        val rcHover: String,
        val rcUserBubbleBorder: String,
        val rcAssistantShadow: String,
        val shadowComposer: String,
        val shadowPopover: String,
        val rcShadow: String,
    ) {
        fun bgColorInt(): Int = Color.parseColor(bgPrimary)
        fun fgColorInt(): Int = Color.parseColor(textStrong)
        fun accentColorInt(): Int = Color.parseColor(accent)
        fun swatchSurfaceInt(): Int = Color.parseColor(bgElevated)
    }

    data class PaletteSpec(
        val id: String,
        val name: String,
        val tagline: String,
        val light: SurfaceColors,
        val dark: SurfaceColors,
    ) {
        fun colors(night: Boolean): SurfaceColors = if (night) dark else light
    }

    private val PWA_CLASSIC_SPEC = PaletteSpec(
        id = PALETTE_DEFAULT_PWA,
        name = "默认经典",
        tagline = "AGY Studio 原生暖橙",
        light = SurfaceColors(
            bgPrimary = "#ffffff",
            bgSidebar = "#f9f9f7",
            bgComposer = "#ffffff",
            bgTray = "#f1f1ed",
            bgElevated = "#f4f4f1",
            bgHover = "#eaeae6",
            bgActive = "#e0e0da",
            bgMutedBtn = "#d4d4ce",
            bgCode = "#f6f6f3",
            bgUserBubble = "#fae9e1",
            textPrimary = "#1f1e1d",
            textStrong = "#1f1e1d",
            textSecondary = "#6e6d68",
            textTertiary = "rgba(31,30,29,0.45)",
            borderSubtle = "rgba(31,30,29,0.09)",
            borderDefault = "rgba(31,30,29,0.14)",
            borderStrong = "rgba(31,30,29,0.22)",
            accent = "#d97757",
            accentHover = "#c26344",
            accentFg = "#ffffff",
            accentSoft = "rgba(217,119,87,0.14)",
            rcHover = "rgba(31,30,29,0.055)",
            rcUserBubbleBorder = "rgba(217,119,87,0.28)",
            rcAssistantShadow = "0 1px 2px rgba(0,0,0,0.035)",
            shadowComposer = "0 8px 28px rgba(0,0,0,0.08)",
            shadowPopover = "0 12px 36px rgba(0,0,0,0.12)",
            rcShadow = "0 10px 28px rgba(0,0,0,0.08)",
        ),
        dark = SurfaceColors(
            bgPrimary = "#0c0c0e",
            bgSidebar = "#0c0c0e",
            bgComposer = "#16171b",
            bgTray = "#16171b",
            bgElevated = "#1e2026",
            bgHover = "#252830",
            bgActive = "#2f333d",
            bgMutedBtn = "#424652",
            bgCode = "#13141a",
            bgUserBubble = "#23252d",
            textPrimary = "#f2f2f5",
            textStrong = "#faf9f5",
            textSecondary = "#8b8d97",
            textTertiary = "rgba(243,243,245,0.42)",
            borderSubtle = "rgba(255,255,255,0.08)",
            borderDefault = "rgba(255,255,255,0.11)",
            borderStrong = "rgba(255,255,255,0.18)",
            accent = "#e18463",
            accentHover = "#ec987a",
            accentFg = "#181614",
            accentSoft = "rgba(225,132,99,0.15)",
            rcHover = "rgba(255,255,255,0.06)",
            rcUserBubbleBorder = "rgba(255,255,255,0.085)",
            rcAssistantShadow = "none",
            shadowComposer = "0 8px 28px rgba(0,0,0,0.48)",
            shadowPopover = "0 12px 36px rgba(0,0,0,0.6)",
            rcShadow = "0 16px 40px rgba(0,0,0,0.56)",
        ),
    )

    val PALETTES: List<PaletteSpec> = listOf(
        PaletteSpec(
            id = PALETTE_MONOCHROME,
            name = "极简素墨",
            tagline = "默认纯灰黑白",
            light = SurfaceColors(
                bgPrimary = "#ffffff",
                bgSidebar = "#f7f7f5",
                bgComposer = "#ffffff",
                bgTray = "#f4f4f2",
                bgElevated = "#f2f2ef",
                bgHover = "#eaeae7",
                bgActive = "#e0e0dc",
                bgMutedBtn = "#d4d4d0",
                bgCode = "#f5f5f3",
                bgUserBubble = "#f0f1f3",
                textPrimary = "rgba(18,18,18,0.88)",
                textStrong = "#111111",
                textSecondary = "rgba(18,18,18,0.58)",
                textTertiary = "rgba(18,18,18,0.4)",
                borderSubtle = "rgba(18,18,18,0.08)",
                borderDefault = "rgba(18,18,18,0.13)",
                borderStrong = "rgba(18,18,18,0.2)",
                accent = "#141414",
                accentHover = "#2b2b2b",
                accentFg = "#ffffff",
                accentSoft = "rgba(18,18,18,0.07)",
                rcHover = "rgba(18,18,18,0.055)",
                rcUserBubbleBorder = "rgba(18,18,18,0.13)",
                rcAssistantShadow = "0 1px 2px rgba(0,0,0,0.035)",
                shadowComposer = "0 8px 28px rgba(0,0,0,0.07)",
                shadowPopover = "0 12px 36px rgba(0,0,0,0.12)",
                rcShadow = "0 10px 28px rgba(0,0,0,0.07)",
            ),
            dark = SurfaceColors(
                bgPrimary = "#121212",
                bgSidebar = "#181817",
                bgComposer = "#1f1f1f",
                bgTray = "#191918",
                bgElevated = "#242423",
                bgHover = "#292929",
                bgActive = "#323231",
                bgMutedBtn = "#444443",
                bgCode = "#171716",
                bgUserBubble = "#262625",
                textPrimary = "rgba(255,255,255,0.86)",
                textStrong = "#f5f5f4",
                textSecondary = "rgba(255,255,255,0.56)",
                textTertiary = "rgba(255,255,255,0.36)",
                borderSubtle = "rgba(255,255,255,0.08)",
                borderDefault = "rgba(255,255,255,0.11)",
                borderStrong = "rgba(255,255,255,0.18)",
                accent = "#f5f5f4",
                accentHover = "#e2e2df",
                accentFg = "#121212",
                accentSoft = "rgba(255,255,255,0.11)",
                rcHover = "rgba(255,255,255,0.06)",
                rcUserBubbleBorder = "rgba(255,255,255,0.11)",
                rcAssistantShadow = "none",
                shadowComposer = "0 8px 28px rgba(0,0,0,0.42)",
                shadowPopover = "0 12px 36px rgba(0,0,0,0.56)",
                rcShadow = "0 16px 40px rgba(0,0,0,0.56)",
            ),
        ),
        PaletteSpec(
            id = PALETTE_CLAUDE_WARM,
            name = "暖纸赤陶",
            tagline = "羊皮纸与赤陶墨",
            light = SurfaceColors(
                bgPrimary = "#faf9f5",
                bgSidebar = "#f2efe9",
                bgComposer = "#ffffff",
                bgTray = "#efece5",
                bgElevated = "#eae6dd",
                bgHover = "#e5e0d5",
                bgActive = "#dad3c6",
                bgMutedBtn = "#cfc8ba",
                bgCode = "#f3f0e9",
                bgUserBubble = "#efece4",
                textPrimary = "rgba(38,34,28,0.9)",
                textStrong = "#1f1b16",
                textSecondary = "rgba(54,48,40,0.62)",
                textTertiary = "rgba(54,48,40,0.44)",
                borderSubtle = "rgba(48,39,28,0.09)",
                borderDefault = "rgba(48,39,28,0.15)",
                borderStrong = "rgba(48,39,28,0.24)",
                accent = "#ae512c",
                accentHover = "#964423",
                accentFg = "#ffffff",
                accentSoft = "rgba(174,81,44,0.1)",
                rcHover = "rgba(48,39,28,0.06)",
                rcUserBubbleBorder = "rgba(174,81,44,0.24)",
                rcAssistantShadow = "0 1px 2px rgba(48,36,22,0.04)",
                shadowComposer = "0 8px 28px rgba(48,36,22,0.07)",
                shadowPopover = "0 12px 36px rgba(48,36,22,0.13)",
                rcShadow = "0 10px 28px rgba(48,36,22,0.08)",
            ),
            dark = SurfaceColors(
                bgPrimary = "#181614",
                bgSidebar = "#1f1c19",
                bgComposer = "#25221e",
                bgTray = "#1e1b18",
                bgElevated = "#2b2722",
                bgHover = "#322d27",
                bgActive = "#3c362f",
                bgMutedBtn = "#4e473f",
                bgCode = "#1b1815",
                bgUserBubble = "#2c2722",
                textPrimary = "rgba(245,239,230,0.88)",
                textStrong = "#faf5ed",
                textSecondary = "rgba(235,226,214,0.6)",
                textTertiary = "rgba(235,226,214,0.4)",
                borderSubtle = "rgba(245,235,220,0.08)",
                borderDefault = "rgba(245,235,220,0.13)",
                borderStrong = "rgba(245,235,220,0.21)",
                accent = "#e0825a",
                accentHover = "#ea9672",
                accentFg = "#181614",
                accentSoft = "rgba(224,130,90,0.14)",
                rcHover = "rgba(245,235,220,0.065)",
                rcUserBubbleBorder = "rgba(245,235,220,0.11)",
                rcAssistantShadow = "none",
                shadowComposer = "0 8px 28px rgba(0,0,0,0.46)",
                shadowPopover = "0 12px 36px rgba(0,0,0,0.6)",
                rcShadow = "0 16px 40px rgba(0,0,0,0.58)",
            ),
        ),
        PaletteSpec(
            id = PALETTE_SLATE_COBALT,
            name = "北欧青蓝",
            tagline = "精密冷灰与钴蓝",
            light = SurfaceColors(
                bgPrimary = "#f8fafc",
                bgSidebar = "#f1f5f9",
                bgComposer = "#ffffff",
                bgTray = "#eff3f8",
                bgElevated = "#e8eef5",
                bgHover = "#e2e8f0",
                bgActive = "#d5dee9",
                bgMutedBtn = "#cbd5e1",
                bgCode = "#f1f5f9",
                bgUserBubble = "#eaf0f8",
                textPrimary = "rgba(15,23,42,0.88)",
                textStrong = "#0f172a",
                textSecondary = "rgba(30,41,59,0.62)",
                textTertiary = "rgba(51,65,85,0.46)",
                borderSubtle = "rgba(15,23,42,0.08)",
                borderDefault = "rgba(15,23,42,0.13)",
                borderStrong = "rgba(15,23,42,0.22)",
                accent = "#2558d4",
                accentHover = "#1d47b0",
                accentFg = "#ffffff",
                accentSoft = "rgba(37,88,212,0.1)",
                rcHover = "rgba(15,23,42,0.055)",
                rcUserBubbleBorder = "rgba(37,88,212,0.22)",
                rcAssistantShadow = "0 1px 2px rgba(15,23,42,0.04)",
                shadowComposer = "0 8px 28px rgba(15,23,42,0.07)",
                shadowPopover = "0 12px 36px rgba(15,23,42,0.13)",
                rcShadow = "0 10px 28px rgba(15,23,42,0.08)",
            ),
            dark = SurfaceColors(
                bgPrimary = "#0e131b",
                bgSidebar = "#131924",
                bgComposer = "#18202d",
                bgTray = "#141b26",
                bgElevated = "#1d2736",
                bgHover = "#232e40",
                bgActive = "#2b384d",
                bgMutedBtn = "#3e4d64",
                bgCode = "#111722",
                bgUserBubble = "#1d2738",
                textPrimary = "rgba(226,234,246,0.89)",
                textStrong = "#f1f5fb",
                textSecondary = "rgba(186,202,224,0.62)",
                textTertiary = "rgba(164,182,206,0.42)",
                borderSubtle = "rgba(196,214,240,0.08)",
                borderDefault = "rgba(196,214,240,0.13)",
                borderStrong = "rgba(196,214,240,0.22)",
                accent = "#6ea1ff",
                accentHover = "#88b3ff",
                accentFg = "#0b1018",
                accentSoft = "rgba(110,161,255,0.14)",
                rcHover = "rgba(196,214,240,0.065)",
                rcUserBubbleBorder = "rgba(196,214,240,0.11)",
                rcAssistantShadow = "none",
                shadowComposer = "0 8px 28px rgba(0,0,0,0.48)",
                shadowPopover = "0 12px 36px rgba(0,0,0,0.64)",
                rcShadow = "0 16px 40px rgba(0,0,0,0.62)",
            ),
        ),
        PaletteSpec(
            id = PALETTE_MOSS_STUDIO,
            name = "松烟苔绿",
            tagline = "沉静松烟护眼绿",
            light = SurfaceColors(
                bgPrimary = "#f7f9f7",
                bgSidebar = "#eff3ef",
                bgComposer = "#ffffff",
                bgTray = "#ecf1ec",
                bgElevated = "#e5ece6",
                bgHover = "#dce6dd",
                bgActive = "#cedbce",
                bgMutedBtn = "#c2cfc3",
                bgCode = "#eff3ef",
                bgUserBubble = "#e7efe8",
                textPrimary = "rgba(22,34,27,0.89)",
                textStrong = "#132018",
                textSecondary = "rgba(34,52,41,0.62)",
                textTertiary = "rgba(34,52,41,0.45)",
                borderSubtle = "rgba(22,42,30,0.08)",
                borderDefault = "rgba(22,42,30,0.14)",
                borderStrong = "rgba(22,42,30,0.22)",
                accent = "#256b4e",
                accentHover = "#1d563e",
                accentFg = "#ffffff",
                accentSoft = "rgba(37,107,78,0.1)",
                rcHover = "rgba(22,42,30,0.055)",
                rcUserBubbleBorder = "rgba(37,107,78,0.22)",
                rcAssistantShadow = "0 1px 2px rgba(18,36,25,0.04)",
                shadowComposer = "0 8px 28px rgba(18,36,25,0.07)",
                shadowPopover = "0 12px 36px rgba(18,36,25,0.13)",
                rcShadow = "0 10px 28px rgba(18,36,25,0.08)",
            ),
            dark = SurfaceColors(
                bgPrimary = "#111714",
                bgSidebar = "#161e1a",
                bgComposer = "#1c2621",
                bgTray = "#17201c",
                bgElevated = "#222e28",
                bgHover = "#28362f",
                bgActive = "#314139",
                bgMutedBtn = "#43564c",
                bgCode = "#141b17",
                bgUserBubble = "#212e27",
                textPrimary = "rgba(229,239,232,0.89)",
                textStrong = "#f1f7f3",
                textSecondary = "rgba(194,212,200,0.61)",
                textTertiary = "rgba(174,194,181,0.41)",
                borderSubtle = "rgba(205,228,214,0.08)",
                borderDefault = "rgba(205,228,214,0.13)",
                borderStrong = "rgba(205,228,214,0.21)",
                accent = "#63c296",
                accentHover = "#7ad0a8",
                accentFg = "#0e1511",
                accentSoft = "rgba(99,194,150,0.14)",
                rcHover = "rgba(205,228,214,0.065)",
                rcUserBubbleBorder = "rgba(205,228,214,0.11)",
                rcAssistantShadow = "none",
                shadowComposer = "0 8px 28px rgba(0,0,0,0.48)",
                shadowPopover = "0 12px 36px rgba(0,0,0,0.62)",
                rcShadow = "0 16px 40px rgba(0,0,0,0.6)",
            ),
        ),
        PaletteSpec(
            id = PALETTE_NEBULA_IRIS,
            name = "星岚鸢尾",
            tagline = "淡雾黑曜与星紫",
            light = SurfaceColors(
                bgPrimary = "#faf9fc",
                bgSidebar = "#f3f1f8",
                bgComposer = "#ffffff",
                bgTray = "#f0eef6",
                bgElevated = "#eae6f3",
                bgHover = "#e3def0",
                bgActive = "#d7d0e8",
                bgMutedBtn = "#cbc4dc",
                bgCode = "#f3f1f8",
                bgUserBubble = "#eeebf6",
                textPrimary = "rgba(26,22,38,0.89)",
                textStrong = "#181326",
                textSecondary = "rgba(42,36,62,0.62)",
                textTertiary = "rgba(42,36,62,0.45)",
                borderSubtle = "rgba(34,24,62,0.08)",
                borderDefault = "rgba(34,24,62,0.14)",
                borderStrong = "rgba(34,24,62,0.22)",
                accent = "#6046c7",
                accentHover = "#4f37ae",
                accentFg = "#ffffff",
                accentSoft = "rgba(96,70,199,0.1)",
                rcHover = "rgba(34,24,62,0.055)",
                rcUserBubbleBorder = "rgba(96,70,199,0.22)",
                rcAssistantShadow = "0 1px 2px rgba(28,20,56,0.04)",
                shadowComposer = "0 8px 28px rgba(28,20,56,0.08)",
                shadowPopover = "0 12px 36px rgba(28,20,56,0.14)",
                rcShadow = "0 10px 28px rgba(28,20,56,0.08)",
            ),
            dark = SurfaceColors(
                bgPrimary = "#121118",
                bgSidebar = "#181620",
                bgComposer = "#1e1c28",
                bgTray = "#191722",
                bgElevated = "#252232",
                bgHover = "#2c293b",
                bgActive = "#363248",
                bgMutedBtn = "#49445e",
                bgCode = "#15131d",
                bgUserBubble = "#262335",
                textPrimary = "rgba(236,233,246,0.89)",
                textStrong = "#f5f3fc",
                textSecondary = "rgba(202,196,224,0.62)",
                textTertiary = "rgba(182,174,206,0.42)",
                borderSubtle = "rgba(218,210,248,0.08)",
                borderDefault = "rgba(218,210,248,0.13)",
                borderStrong = "rgba(218,210,248,0.22)",
                accent = "#a592ff",
                accentHover = "#b8a9ff",
                accentFg = "#12101a",
                accentSoft = "rgba(165,146,255,0.15)",
                rcHover = "rgba(218,210,248,0.065)",
                rcUserBubbleBorder = "rgba(218,210,248,0.11)",
                rcAssistantShadow = "none",
                shadowComposer = "0 8px 28px rgba(0,0,0,0.48)",
                shadowPopover = "0 12px 36px rgba(0,0,0,0.64)",
                rcShadow = "0 16px 40px rgba(0,0,0,0.62)",
            ),
        ),
        PaletteSpec(
            id = PALETTE_GRAPHITE_AMBER,
            name = "石墨琥珀",
            tagline = "工业石墨与黄铜",
            light = SurfaceColors(
                bgPrimary = "#fafafa",
                bgSidebar = "#f3f3f1",
                bgComposer = "#ffffff",
                bgTray = "#f0efea",
                bgElevated = "#ebeae4",
                bgHover = "#e3e2db",
                bgActive = "#d8d6cd",
                bgMutedBtn = "#cccac0",
                bgCode = "#f4f3ee",
                bgUserBubble = "#efece4",
                textPrimary = "rgba(24,24,22,0.89)",
                textStrong = "#141412",
                textSecondary = "rgba(38,37,33,0.6)",
                textTertiary = "rgba(38,37,33,0.43)",
                borderSubtle = "rgba(24,24,20,0.08)",
                borderDefault = "rgba(24,24,20,0.14)",
                borderStrong = "rgba(24,24,20,0.22)",
                accent = "#9a5b08",
                accentHover = "#7e4a06",
                accentFg = "#ffffff",
                accentSoft = "rgba(154,91,8,0.1)",
                rcHover = "rgba(24,24,20,0.055)",
                rcUserBubbleBorder = "rgba(154,91,8,0.22)",
                rcAssistantShadow = "0 1px 2px rgba(24,22,16,0.04)",
                shadowComposer = "0 8px 28px rgba(24,22,16,0.07)",
                shadowPopover = "0 12px 36px rgba(24,22,16,0.13)",
                rcShadow = "0 10px 28px rgba(24,22,16,0.08)",
            ),
            dark = SurfaceColors(
                bgPrimary = "#131312",
                bgSidebar = "#191917",
                bgComposer = "#20201d",
                bgTray = "#1a1a18",
                bgElevated = "#272623",
                bgHover = "#2e2d29",
                bgActive = "#383631",
                bgMutedBtn = "#4b4942",
                bgCode = "#161614",
                bgUserBubble = "#292722",
                textPrimary = "rgba(242,240,234,0.88)",
                textStrong = "#f7f5ee",
                textSecondary = "rgba(218,214,202,0.59)",
                textTertiary = "rgba(198,193,180,0.39)",
                borderSubtle = "rgba(242,238,224,0.08)",
                borderDefault = "rgba(242,238,224,0.12)",
                borderStrong = "rgba(242,238,224,0.2)",
                accent = "#e2a84b",
                accentHover = "#ecb966",
                accentFg = "#141310",
                accentSoft = "rgba(226,168,75,0.15)",
                rcHover = "rgba(242,238,224,0.065)",
                rcUserBubbleBorder = "rgba(242,238,224,0.11)",
                rcAssistantShadow = "none",
                shadowComposer = "0 8px 28px rgba(0,0,0,0.46)",
                shadowPopover = "0 12px 36px rgba(0,0,0,0.6)",
                rcShadow = "0 16px 40px rgba(0,0,0,0.58)",
            ),
        ),
    )

    private val PALETTE_MAP: Map<String, PaletteSpec> =
        (listOf(PWA_CLASSIC_SPEC) + PALETTES).associateBy { it.id }

    fun normalizeMode(raw: String?): String = when (raw?.trim()?.lowercase()) {
        MODE_LIGHT -> MODE_LIGHT
        MODE_DARK -> MODE_DARK
        else -> MODE_SYSTEM
    }

    fun normalizePalette(raw: String?): String {
        val clean = raw?.trim()?.lowercase().orEmpty()
        return if (PALETTE_MAP.containsKey(clean)) clean else PALETTE_MONOCHROME
    }

    fun resolvePalette(paletteId: String?): PaletteSpec =
        PALETTE_MAP[normalizePalette(paletteId)] ?: PALETTES.first()

    fun resolveColors(context: Context, mode: String, paletteId: String): SurfaceColors =
        resolvePalette(paletteId).colors(isNight(context, mode))

    fun nightModeFor(mode: String): Int = when (normalizeMode(mode)) {
        MODE_LIGHT -> AppCompatDelegate.MODE_NIGHT_NO
        MODE_DARK -> AppCompatDelegate.MODE_NIGHT_YES
        else -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
    }

    fun isNight(context: Context, mode: String): Boolean = when (normalizeMode(mode)) {
        MODE_LIGHT -> false
        MODE_DARK -> true
        else -> (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
    }

    private fun buildCssVarMap(c: SurfaceColors, night: Boolean): Map<String, String> = linkedMapOf(
        // AGY Remote web tokens
        "--bg-primary" to c.bgPrimary,
        "--bg-sidebar" to c.bgSidebar,
        "--bg-composer" to c.bgComposer,
        "--bg-composer-tray" to c.bgTray,
        "--bg-elevated" to c.bgElevated,
        "--bg-hover" to c.bgHover,
        "--bg-active" to c.bgActive,
        "--bg-muted-btn" to c.bgMutedBtn,
        "--bg-code" to c.bgCode,
        "--bg-user-bubble" to c.bgUserBubble,
        "--text-primary" to c.textPrimary,
        "--text-strong" to c.textStrong,
        "--text-secondary" to c.textSecondary,
        "--text-tertiary" to c.textTertiary,
        "--border-subtle" to c.borderSubtle,
        "--border-default" to c.borderDefault,
        "--border-strong" to c.borderStrong,
        "--accent" to c.accent,
        "--accent-hover" to c.accentHover,
        "--accent-fg" to c.accentFg,
        "--accent-soft" to c.accentSoft,
        "--shadow-composer" to c.shadowComposer,
        "--shadow-popover" to c.shadowPopover,
        // AGY Studio PWA tokens
        "--rc-bg" to c.bgPrimary,
        "--rc-chat-bg" to c.bgPrimary,
        "--rc-sidebar-bg" to c.bgSidebar,
        "--rc-surface" to c.bgComposer,
        "--rc-subtle" to if (night) c.bgElevated else c.bgTray,
        "--rc-hover" to c.rcHover,
        "--rc-user-bubble" to c.bgUserBubble,
        "--rc-user-bubble-border" to c.rcUserBubbleBorder,
        "--rc-user-meta" to c.textSecondary,
        "--rc-assistant-bubble" to if (night) "transparent" else c.bgComposer,
        "--rc-assistant-bubble-border" to if (night) "transparent" else c.borderSubtle,
        "--rc-assistant-shadow" to c.rcAssistantShadow,
        "--rc-border" to c.borderSubtle,
        "--rc-fg" to c.textPrimary,
        "--rc-muted" to c.textSecondary,
        "--rc-accent" to c.accent,
        "--rc-accent-soft" to c.accentSoft,
        "--rc-accent-fg" to c.accentFg,
        "--rc-code-bg" to c.bgCode,
        "--rc-shadow" to c.rcShadow,
    )

    private const val WEB_OVERRIDE_RULE =
        ".rc-btn.is-primary,.rc-inbox-topbar-badge{color:var(--rc-accent-fg,#ffffff)!important}"

    private val TAP_FIX_RULES = listOf(
        "button,a,[role=\"button\"],.rc-mobile-nav-btn{-webkit-tap-highlight-color:transparent!important}",
        ".rc-mobile-nav-btn{outline:none!important;touch-action:manipulation;user-select:none}",
        ".rc-mobile-nav-btn:focus-visible{outline:2px solid var(--rc-accent,currentColor)!important;outline-offset:-2px!important}",
        ".rc-mobile-nav-btn:active:not([aria-pressed=\"true\"]){background:var(--rc-hover,transparent)!important}",
    )

    fun webTapFixScript(): String = buildString {
        append("(function(){if(window.__agyTapFixApplied)return;var rules=[")
        TAP_FIX_RULES.forEachIndexed { idx, rule ->
            if (idx > 0) append(',')
            append(JSONObject.quote(rule))
        }
        append("];var inserted=false;try{for(var i=0;i<document.styleSheets.length;i++){var ss=document.styleSheets[i];try{for(var r=0;r<rules.length;r++){ss.insertRule(rules[r],ss.cssRules.length);}inserted=true;break;}catch(e){}}}catch(e){}")
        append("if(!inserted){var apply=function(){var els=document.querySelectorAll('button,a,[role=\"button\"],.rc-mobile-nav-btn');for(var j=0;j<els.length;j++){els[j].style.webkitTapHighlightColor='transparent';}};apply();if(!window.__agyTapFixObs){window.__agyTapFixObs=new MutationObserver(apply);window.__agyTapFixObs.observe(document.documentElement,{childList:true,subtree:true});}}")
        append("window.__agyTapFixApplied=true;})();")
    }

    fun webThemeScript(
        night: Boolean,
        paletteId: String = PALETTE_MONOCHROME,
        mode: String = MODE_SYSTEM,
    ): String {
        val normPalette = normalizePalette(paletteId)
        val normMode = normalizeMode(mode)
        val colors = resolvePalette(normPalette).colors(night)
        val vars = buildCssVarMap(colors, night)
        val scheme = JSONObject.quote(if (night) "dark" else "light")
        val pwaMode = JSONObject.quote(if (normMode == MODE_SYSTEM) "auto" else normMode)
        val quotedPalette = JSONObject.quote(normPalette)
        val quotedMode = JSONObject.quote(normMode)
        val quotedBg = JSONObject.quote(colors.bgPrimary)

        return buildString {
            append("(function(){var r=document.documentElement;var s=r.style;")
            append("if(typeof window.__agyNativeThemeSync==='function'){try{window.__agyNativeThemeSync(")
                .append(pwaMode).append(',').append(quotedPalette).append(");return;}catch(e){}}")
            append("if(typeof window.__agyRemoteNativeThemeSync==='function'){try{window.__agyRemoteNativeThemeSync(")
                .append(quotedMode).append(',').append(quotedPalette).append(");return;}catch(e){}}")
            for ((name, value) in vars) {
                append("s.setProperty(")
                    .append(JSONObject.quote(name))
                    .append(',')
                    .append(JSONObject.quote(value))
                    .append(");")
            }
            append("s.setProperty(\"color-scheme\",").append(scheme).append(");")
            append("try{var m=document.querySelector('meta[name=\"color-scheme\"]');if(m)m.content=").append(scheme).append(";}catch(e){}")
            append("try{var t=document.getElementById('rc-theme-color-live')||document.querySelector('meta[name=\"theme-color\"]');if(t)t.content=").append(quotedBg).append(";}catch(e){}")
            append("var css=").append(JSONObject.quote(WEB_OVERRIDE_RULE)).append(";")
            append("var done=false;")
            append("try{for(var i=0;i<document.styleSheets.length;i++){try{document.styleSheets[i].insertRule(css,document.styleSheets[i].cssRules.length);done=true;break;}catch(e){}}}catch(e){}")
            append("if(!done){var fix=function(){var n=document.querySelectorAll(\".rc-btn.is-primary,.rc-inbox-topbar-badge\");for(var j=0;j<n.length;j++){n[j].style.setProperty(\"color\",\"var(--rc-accent-fg,#ffffff)\",\"important\");}};fix();if(!window.__agyNativeThemeObserver){window.__agyNativeThemeObserver=new MutationObserver(fix);window.__agyNativeThemeObserver.observe(r,{childList:true,subtree:true});}}")
            append("})();")
        }
    }
}
