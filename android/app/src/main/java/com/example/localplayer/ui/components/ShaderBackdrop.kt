package com.example.localplayer.ui.components

import android.os.Build
import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.graphics.Shader
import androidx.annotation.RequiresApi
import androidx.compose.foundation.background
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.CacheDrawScope
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import dev.chrisbanes.haze.HazeState
import kotlin.math.ceil

private const val LensShader = """
uniform shader backdrop;
uniform float2 center;
uniform float2 halfSize;
uniform float corner;
uniform float band;
uniform float bend;

half4 main(float2 p) {
    float2 q = p - center;
    float2 rounded = abs(q) - (halfSize - corner);
    float d = length(max(rounded, 0.0)) + min(max(rounded.x, rounded.y), 0.0) - corner;
    float2 normal;
    if (max(rounded.x, rounded.y) > 0.0) {
        normal = normalize(max(rounded, 0.0)) * sign(q);
    } else if (rounded.x > rounded.y) {
        normal = float2(sign(q.x), 0.0);
    } else {
        normal = float2(0.0, sign(q.y));
    }
    float strength = smoothstep(-band, 0.0, d);
    return backdrop.eval(p - normal * bend * strength * strength);
}
"""

@RequiresApi(33)
@Composable
internal fun Modifier.refractedBackdrop(state: HazeState, shape: Shape): Modifier {
    return shaderBackdrop(state, paddingSize = 20.dp) { padding ->
        val outline = shape.createOutline(size, layoutDirection, this)
        val radius = (outline as? Outline.Rounded)?.roundRect?.topLeftCornerRadius?.x ?: 0f
        val shader = RuntimeShader(LensShader).apply {
            setFloatUniform("center", padding + size.width / 2f, padding + size.height / 2f)
            setFloatUniform("halfSize", size.width / 2f, size.height / 2f)
            setFloatUniform("corner", radius)
            setFloatUniform("band", 18.dp.toPx())
            setFloatUniform("bend", 12.dp.toPx())
        }
        val blur = RenderEffect.createBlurEffect(5.dp.toPx(), 5.dp.toPx(), Shader.TileMode.CLAMP)
        val lens = RenderEffect.createRuntimeShaderEffect(shader, "backdrop")
        RenderEffect.createChainEffect(lens, blur)
    }
}

@Composable
internal fun Modifier.libraryHeaderSurface(shape: Shape, fill: Color, backdrop: HazeState?): Modifier {
    // Keep an opaque base visible until a blurred source frame is ready.
    val surface = clip(shape).background(fill)
    if (backdrop == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return surface
    return surface
        .shaderBackdrop(backdrop, paddingSize = 40.dp) {
            val radius = 22.dp.toPx()
            RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP)
        }
        .background(fill.copy(alpha = 0.62f))
}

@RequiresApi(31)
@Composable
private fun Modifier.shaderBackdrop(
    state: HazeState,
    paddingSize: Dp,
    createEffect: CacheDrawScope.(padding: Float) -> RenderEffect,
): Modifier {
    val layer = rememberGraphicsLayer()
    val coordinates = remember { mutableStateOf<LayoutCoordinates?>(null) }
    return onGloballyPositioned { coordinates.value = it }.drawWithCache {
        val pad = ceil(paddingSize.toPx()).toInt()
        val padding = pad.toFloat()
        val bufferSize = IntSize(ceil(size.width).toInt() + 2 * pad, ceil(size.height).toInt() + 2 * pad)
        val effect = createEffect(padding).asComposeRenderEffect()
        onDrawWithContent {
            val source = state.contentLayer
            val position = coordinates.value?.takeIf { it.isAttached }?.localToScreen(Offset.Zero)
            val origin = state.positionOnScreen
            if (source != null && !source.isReleased && position?.isSpecified == true &&
                origin.isSpecified && drawContext.canvas.nativeCanvas.isHardwareAccelerated
            ) {
                val offset = origin - position
                layer.record(size = bufferSize) {
                    translate(offset.x + padding, offset.y + padding) { drawLayer(source) }
                }
                layer.renderEffect = effect
                translate(-padding, -padding) { drawLayer(layer) }
            }
            drawContent()
        }
    }
}
