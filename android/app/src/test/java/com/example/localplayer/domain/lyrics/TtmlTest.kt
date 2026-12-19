package com.example.localplayer.domain.lyrics

import com.example.localplayer.data.lyrics.ttmlToLrc
import org.junit.Assert.assertEquals
import org.junit.Test

class TtmlTest {
    @Test fun preservesWordSpacingAndMilliseconds() {
        val xml = """<tt xmlns="http://www.w3.org/ns/ttml"><body><div>
            <p begin="1:02.345"><span>A</span> <span>B</span></p>
            <p><span begin="64000ms">C</span></p>
        </div></body></tt>"""
        assertEquals("[01:02.345]A B\n[01:04.000]C", ttmlToLrc(xml))
        assertEquals("", ttmlToLrc("<!DOCTYPE tt><tt/>"))
    }
}
