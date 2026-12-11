package com.example.localplayer.sound

import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import com.example.localplayer.data.local.db.AppDatabase
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class SoundMigrationTest {
    @Test fun upgradePreservesLibraryAndPlaylist() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val name = "test-migration.db"
        val schema = instrumentation.context.assets
            .open("${AppDatabase::class.java.name}/1.json").bufferedReader().use { it.readText() }
        val entities = JSONObject(schema).getJSONObject("database").getJSONArray("entities")
        context.deleteDatabase(name)
        try {
            context.openOrCreateDatabase(name, 0, null).use { db ->
                for (index in 0 until entities.length()) {
                    val entity = entities.getJSONObject(index)
                    fun create(entry: JSONObject) {
                        db.execSQL(entry.getString("createSql").replace("\${TABLE_NAME}", entity.getString("tableName")))
                    }
                    create(entity)
                    val indices = entity.getJSONArray("indices")
                    for (i in 0 until indices.length()) create(indices.getJSONObject(i))
                }
                db.execSQL("INSERT INTO tracks VALUES ('yt:1','Track','Artist',1000,'url','youtube','file',null,null,1,1,0)")
                db.execSQL("INSERT INTO playlists VALUES ('p','Playlist',1,1,0)")
                db.execSQL("INSERT INTO playlist_tracks VALUES ('p','yt:1',0,1,0)")
                db.version = 1
            }
            val database = Room.databaseBuilder(context, AppDatabase::class.java, name).addMigrations(SOUND_MIGRATION)
                .build()
            try {
                    val db = database.openHelper.writableDatabase
                    assertEquals(2, db.version)
                    db.query("SELECT title FROM tracks JOIN playlist_tracks ON id=trackId WHERE playlistId='p'").use {
                        it.moveToFirst()
                        assertEquals("Track", it.getString(0))
                    }
                } finally {
                database.close()
            }
        } finally {
            context.deleteDatabase(name)
        }
    }
}
