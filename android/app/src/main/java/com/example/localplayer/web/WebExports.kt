package com.example.localplayer.web

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.OutputStream

internal object WebExports {
    data class Document(val name: String, val mime: String, val write: (OutputStream) -> Unit)

    suspend fun write(resolver: ContentResolver, uri: Uri, document: Document) = withContext(Dispatchers.IO) {
        requireNotNull(resolver.openOutputStream(uri)).use(document.write)
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    suspend fun publishAudio(resolver: ContentResolver, file: File) = withContext(Dispatchers.IO) {
        val metadata = ContentValues().apply {
            put(MediaStore.Audio.Media.DISPLAY_NAME, file.name)
            put(MediaStore.Audio.Media.MIME_TYPE, "audio/mp4")
            put(MediaStore.Audio.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MUSIC}/SoundTube")
            put(MediaStore.Audio.Media.IS_PENDING, 1)
        }
        val uri = requireNotNull(resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, metadata))
        var published = false
        try {
            requireNotNull(resolver.openOutputStream(uri)).use { output ->
                file.inputStream().use { it.copyTo(output) }
            }
            check(resolver.update(uri, ContentValues().apply {
                put(MediaStore.Audio.Media.IS_PENDING, 0)
            }, null, null) == 1)
            published = true
        } finally {
            if (!published) resolver.delete(uri, null, null)
        }
    }
}
