package com.example.localplayer.ui.components

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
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
    edge: Color = Color.White,
    backdrop: HazeState? = null,
    refract: Boolean = true,
): Modifier {
    val background = SoundTubeTheme.colors.background
    val highlight = remember {
        Brush.verticalGradient(0f to Color.White.copy(alpha = 0.10f), 0.65f to Color.Transparent)
    }
    val glints = remember(edge) {
        Brush.linearGradient(
            0f to Color.White.copy(alpha = 0.55f),
            0.20f to edge.copy(alpha = 0.16f),
            0.43f to Color.Transparent,
            0.78f to Color.Transparent,
            1f to Color.White.copy(alpha = 0.25f),
            start = Offset.Zero,
            end = Offset.Infinite,
        )
    }
    val base = when {
        backdrop == null -> Modifier.background(fill)
        refract && Build.VERSION.SDK_INT >= 33 -> Modifier
            .background(background)
            .refractedBackdrop(backdrop, shape)
            .background(fill.copy(alpha = 0.72f))
        else -> {
            val style = remember(background, fill) {
                HazeStyle(
                    backgroundColor = background,
                    tint = HazeTint(fill.copy(alpha = 0.76f)),
                    blurRadius = if (refract) 12.dp else 20.dp,
                    noiseFactor = 0f,
                    fallbackTint = HazeTint(fill),
                )
            }
            Modifier.hazeChild(backdrop, style)
        }
    }
    return clip(shape).then(base).background(highlight).border(1.dp, glints, shape)
}
