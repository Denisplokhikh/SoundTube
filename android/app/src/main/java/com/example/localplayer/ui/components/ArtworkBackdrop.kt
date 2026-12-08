package com.example.localplayer.ui.components

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import coil.size.Size
import coil.transform.Transformation
import com.example.localplayer.ui.theme.SoundTubeTheme

private object BackdropArtwork : Transformation {
    override val cacheKey = "soundtube.artwork-backdrop.v1"

    override suspend fun transform(input: Bitmap, size: Size): Bitmap =
        Bitmap.createScaledBitmap(input, 12, 12, true)
}

@Composable
internal fun ArtworkBackdrop(artwork: String?, modifier: Modifier = Modifier) {
    val background = SoundTubeTheme.colors.background
    val context = LocalContext.current
    val request = remember(context, artwork) {
        artworkModel(artwork)?.let { model ->
            ImageRequest.Builder(context)
                .data(model)
                .size(64)
                .transformations(BackdropArtwork)
                .crossfade(350)
                .build()
        }
    }

    Box(modifier.background(background)) {
        if (request != null) {
            AsyncImage(
                model = request,
                contentDescription = null,
                modifier = Modifier.matchParentSize().blur(36.dp),
                contentScale = ContentScale.Crop,
            )
            Box(Modifier.matchParentSize().background(background.copy(alpha = 0.80f)))
        }
    }
}
