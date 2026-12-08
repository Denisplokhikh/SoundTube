package com.example.localplayer.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

val Background = Color(0xFF10141C)
val Surface = Color(0xFF1A212D)
val Border = Color(0xFF323D4D)
val Primary = Color(0xFFA1F1CB)
val OnPrimary = Color(0xFF10281F)
val StatusGreen = Color(0xFF4ADE80)
val TextPrimary = Color(0xFFF3F6FC)
val TextSecondary = Color(0xFFB3BDD0)

// --- Производные оттенки: поля ввода, второстепенные кнопки, плеер ---
val SurfaceInput = Color(0xFF202938)
val SurfaceRaised = Color(0xFF253040)
val BorderStrong = Color(0xFF516176)
val PlayerSurface = Color(0xFF1B2533)
val Divider = Color(0xFF2B3544)
val NavActive = Color(0xFF29473F)
val ErrorRed = Color(0xFFCF766F)
val WarnAmber = Color(0xFFCDB26A)

// Светлая палитра
val LightBackground = Color(0xFFF2F5FA)
val LightSurface = Color(0xFFFFFFFF)
val LightBorder = Color(0xFFCED7E4)
val LightPrimary = Color(0xFF146148)
val LightOnPrimary = Color(0xFFFFFFFF)
val LightStatusGreen = Color(0xFF187A38)
val LightTextPrimary = Color(0xFF172332)
val LightTextSecondary = Color(0xFF49596C)
val LightSurfaceInput = Color(0xFFEDF2F8)
val LightSurfaceRaised = Color(0xFFE7EEF7)
val LightBorderStrong = Color(0xFF9CAEC3)
val LightPlayerSurface = Color(0xFFF7FAFF)
val LightDivider = Color(0xFFD9E2EE)
val LightNavActive = Color(0xFFD3EDE2)
val LightErrorRed = Color(0xFFB3261E)
val LightWarnAmber = Color(0xFF8A6B12)

/**
 * Набор токенов, которого нет в [androidx.compose.material3.ColorScheme]:
 * [borderStrong], [statusGreen], [divider] и т. п. Компоненты берут цвета
 * отсюда, а не из сырых констант, — иначе светлая тема перестала бы работать.
 */
@Immutable
data class SoundTubeColors(
    val background: Color,
    val surface: Color,
    val surfaceInput: Color,
    val surfaceRaised: Color,
    val border: Color,
    val borderStrong: Color,
    val primary: Color,
    val onPrimary: Color,
    val statusGreen: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val playerSurface: Color,
    val divider: Color,
    val navActive: Color,
    val error: Color,
    val warning: Color,
)

val DarkSoundTubeColors = SoundTubeColors(
    background = Background,
    surface = Surface,
    surfaceInput = SurfaceInput,
    surfaceRaised = SurfaceRaised,
    border = Border,
    borderStrong = BorderStrong,
    primary = Primary,
    onPrimary = OnPrimary,
    statusGreen = StatusGreen,
    textPrimary = TextPrimary,
    textSecondary = TextSecondary,
    playerSurface = PlayerSurface,
    divider = Divider,
    navActive = NavActive,
    error = ErrorRed,
    warning = WarnAmber,
)

val LightSoundTubeColors = SoundTubeColors(
    background = LightBackground,
    surface = LightSurface,
    surfaceInput = LightSurfaceInput,
    surfaceRaised = LightSurfaceRaised,
    border = LightBorder,
    borderStrong = LightBorderStrong,
    primary = LightPrimary,
    onPrimary = LightOnPrimary,
    statusGreen = LightStatusGreen,
    textPrimary = LightTextPrimary,
    textSecondary = LightTextSecondary,
    playerSurface = LightPlayerSurface,
    divider = LightDivider,
    navActive = LightNavActive,
    error = LightErrorRed,
    warning = LightWarnAmber,
)

val LocalSoundTubeColors = staticCompositionLocalOf { DarkSoundTubeColors }

/** Точка входа к токенам темы: `SoundTubeTheme.colors.border`. */
object SoundTubeTheme {
    val colors: SoundTubeColors
        @Composable
        @ReadOnlyComposable
        get() = LocalSoundTubeColors.current
}
