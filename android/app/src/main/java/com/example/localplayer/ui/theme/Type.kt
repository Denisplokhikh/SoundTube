package com.example.localplayer.ui.theme

import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

private fun uiText(
    size: Int,
    lineHeight: Int,
    weight: FontWeight = FontWeight.Normal,
) = TextStyle(
    fontFamily = FontFamily.SansSerif,
    fontWeight = weight,
    fontSize = size.sp,
    lineHeight = lineHeight.sp,
    letterSpacing = 0.sp,
)

val SoundTubeTypography = Typography(
    displayLarge = uiText(34, 40, FontWeight.Bold),
    displayMedium = uiText(30, 36, FontWeight.Bold),
    displaySmall = uiText(26, 32, FontWeight.Bold),

    headlineLarge = uiText(26, 32, FontWeight.Bold),
    headlineMedium = uiText(24, 30, FontWeight.Bold),
    headlineSmall = uiText(22, 28, FontWeight.Bold),

    titleLarge = uiText(26, 32, FontWeight.Bold),
    titleMedium = uiText(15, 20, FontWeight.SemiBold),
    titleSmall = uiText(13, 18, FontWeight.SemiBold),

    bodyLarge = uiText(14, 20),
    bodyMedium = uiText(15, 20),
    bodySmall = uiText(12, 16, FontWeight.Normal),

    labelLarge = uiText(13, 18, FontWeight.Medium),
    labelMedium = uiText(12, 16),
    labelSmall = uiText(12, 16),
)
