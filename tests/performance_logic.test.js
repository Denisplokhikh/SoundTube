// node --test tests/performance_logic.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { ARTWORK_SIZES, normalizeArtworkSize, artworkSizeForWidth, findActiveLyricIndex } =
  require("../web/perf.js");

test("cover tiers cover list, mini player, cards and fullscreen", () => {
  assert.deepEqual(ARTWORK_SIZES, [96, 128, 320, 512]);
  assert.equal(normalizeArtworkSize(38), 96);
  assert.equal(normalizeArtworkSize(128), 128);
  assert.equal(normalizeArtworkSize(320), 320);
  assert.equal(normalizeArtworkSize(380), 512);
  assert.equal(normalizeArtworkSize(null), 512);
  assert.equal(artworkSizeForWidth(46, 46), 96);
  assert.equal(artworkSizeForWidth(220, 220), 320);
});

test("active lyric search is O(log n) and matches linear scan", () => {
  const lines = Array.from({ length: 5000 }, (_, index) => ({
    time: index * 1.25,
    text: `line ${index}`,
  }));
  const times = lines.map((line) => line.time);
  for (const current of [-1, 0, 0.1, 1.25, 100.4, 3123.9, 99999]) {
    let expected = -1;
    for (let i = 0; i < times.length; i += 1) {
      if (times[i] <= current) expected = i;
      else break;
    }
    assert.equal(findActiveLyricIndex(times, current), expected);
  }
  // Hint answers normal one-line playback advances without a binary search.
  assert.equal(findActiveLyricIndex(times, 20.2, 16), 16);
  assert.equal(findActiveLyricIndex(times, 0, 0), 0);
  assert.equal(findActiveLyricIndex([], 10), -1);
});
