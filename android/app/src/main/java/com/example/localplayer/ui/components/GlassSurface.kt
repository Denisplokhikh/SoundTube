package com.example.localplayer.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.dp
import com.example.localplayer.ui.theme.SoundTubeTheme
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.HazeStyle
import dev.chrisbanes.haze.HazeTint
import dev.chrisbanes.haze.hazeChild

@Composable
internal fun Modifier.glassSurface(
    shape: Shape,
    fill: Color,
    edge: Color = SoundTubeTheme.colors.borderStrong,
    backdrop: HazeState? = null,
): Modifier {
    val background = SoundTubeTheme.colors.background
    val highlightAlpha = if (backdrop == null) 0.13f else 0.055f
    val highlight = remember(highlightAlpha) {
        Brush.verticalGradient(listOf(Color.White.copy(alpha = highlightAlpha), Color.Transparent))
    }
    val rim = remember(edge) {
        Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.40f), edge))
    }
    val base = if (backdrop == null) {
        Modifier.background(fill)
    } else {
        val style = remember(background, fill) {
            HazeStyle(
                backgroundColor = background,
                tint = HazeTint(fill.copy(alpha = 0.88f)),
                blurRadius = 16.dp,
                noiseFactor = 0f,
                fallbackTint = HazeTint(fill),
            )
        }
        Modifier.hazeChild(backdrop, style)
    }
    return clip(shape)
        .then(base)
        .background(highlight)
        .border(1.dp, rim, shape)
}
