/* Pure performance helpers shared by the browser UI and Node regression tests. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PerfUtils = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ARTWORK_SIZES = [96, 128, 320, 512];

  /** Map a CSS size / requested number to one of the supported cover tiers. */
  function normalizeArtworkSize(size) {
    const value = Number(size);
    if (!Number.isFinite(value) || value <= 0) return 512;
    if (value <= 96) return 96;
    if (value <= 128) return 128;
    if (value <= 320) return 320;
    return 512;
  }

  /** Pick a cache-friendly cover tier from the rendered width/height. */
  function artworkSizeForWidth(width, height = width) {
    return normalizeArtworkSize(Math.max(Number(width) || 0, Number(height) || 0));
  }

  /**
   * Last index whose time <= current. Lines are sorted by time; returns -1
   * when current is before the first line. startHint narrows normal playback
   * lookups (usually only a few lines per advance).
   */
  function findActiveLyricIndex(lines, current, startHint = 0) {
    if (!Array.isArray(lines) || !lines.length) return -1;
    const timeOf = (index) =>
      typeof lines[index] === "number" ? lines[index] : Number(lines[index]?.time);
    // Normal playback advances one line at a time; the hint answers in O(1).
    if (Number.isInteger(startHint) && startHint >= 0 && startHint < lines.length) {
      const hinted = timeOf(startHint);
      const after = startHint + 1 < lines.length ? timeOf(startHint + 1) : Infinity;
      if (Number.isFinite(hinted) && hinted <= current && !(after <= current)) {
        return startHint;
      }
    }
    let low = 0;
    let high = lines.length - 1;
    let answer = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const time = timeOf(mid);
      if (Number.isFinite(time) && time <= current) {
        answer = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return answer;
  }

  return {
    ARTWORK_SIZES,
    normalizeArtworkSize,
    artworkSizeForWidth,
    findActiveLyricIndex,
  };
});
