/* =========================================================
   SoundTube — детерминированный порядок очереди.
   Чистые функции без DOM: используются в app.js и в Node-тестах.
   state.queue всегда хранит исходный порядок, shuffleOrder —
   перестановку индексов state.queue для воспроизведения.
   ========================================================= */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.QueueOrder = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** 32-битный FNV-1a — стабильный seed из строки. */
  function hashString(value) {
    const text = String(value ?? "");
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  /** Детерминированный ГПСЧ (mulberry32): одинаковый seed — одинаковая перестановка. */
  function mulberry32(seed) {
    let state = (Number(seed) >>> 0) || 1;
    return function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Проверяет, что order — перестановка всех индексов 0..length-1. */
  function isPermutation(order, length) {
    if (!Array.isArray(order) || !Number.isInteger(length) || length < 0) return false;
    if (order.length !== length) return false;
    const seen = new Array(length).fill(false);
    for (const value of order) {
      if (!Number.isInteger(value) || value < 0 || value >= length || seen[value]) return false;
      seen[value] = true;
    }
    return true;
  }

  function shuffleInPlace(values, rng) {
    for (let i = values.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const swap = values[i];
      values[i] = values[j];
      values[j] = swap;
    }
    return values;
  }

  /**
   * Строит перемешанную перестановку 0..length-1.
   * Текущий трек (currentIndex) всегда стоит первым, остальные
   * перемешиваются детерминированно по seed.
   */
  function buildShuffleOrder(length, currentIndex, seed = 1) {
    const size = Math.max(0, Math.floor(Number(length) || 0));
    if (!size) return [];
    const hasCurrent = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < size;
    const rest = [];
    for (let i = 0; i < size; i += 1) {
      if (!hasCurrent || i !== currentIndex) rest.push(i);
    }
    shuffleInPlace(rest, mulberry32(seed));
    return hasCurrent ? [currentIndex, ...rest] : rest;
  }

  /**
   * Оставляет уже перемешанный порядок нетронутым и добавляет в конец
   * новые индексы oldLength..newLength-1 (перемешанными детерминированно).
   * Нужен, когда в очередь что-то добавили (music.enqueue).
   */
  function extendShuffleOrder(order, newLength, seed = 1) {
    const existing = Array.isArray(order) ? order.slice() : [];
    const oldLength = existing.length;
    const size = Math.max(oldLength, Math.floor(Number(newLength) || 0));
    if (!isPermutation(existing, oldLength)) {
      return buildShuffleOrder(size, -1, seed);
    }
    const added = [];
    for (let i = oldLength; i < size; i += 1) added.push(i);
    shuffleInPlace(added, mulberry32((Number(seed) >>> 0) + oldLength * 7919 + 17));
    return existing.concat(added);
  }

  /** Удаляет элемент исходной очереди и сдвигает оставшиеся индексы. */
  function removeIndex(order, removedIndex) {
    if (!Array.isArray(order)) return [];
    const result = [];
    for (const value of order) {
      if (value === removedIndex) continue;
      result.push(value > removedIndex ? value - 1 : value);
    }
    return result;
  }

  /**
   * Следующий индекс в порядке воспроизведения.
   * auto=true и repeat!=="all" останавливаются в конце (null);
   * ручной next и repeat="all" заворачивают в начало.
   * Для очереди из 2+ треков следующий индекс никогда не равен текущему.
   */
  function nextIndex(order, currentIndex, options = {}) {
    if (!Array.isArray(order) || !order.length) return null;
    const auto = Boolean(options.auto);
    const repeat = options.repeat || "off";
    const position = order.indexOf(currentIndex);
    let nextPosition = position < 0 ? 0 : position + 1;
    if (nextPosition >= order.length) {
      if (auto && repeat !== "all") return null;
      nextPosition = 0;
    }
    let result = order[nextPosition];
    if (order.length > 1 && result === currentIndex) {
      result = order[(nextPosition + 1) % order.length];
    }
    return result;
  }

  /** Предыдущий индекс в порядке воспроизведения (всегда заворачивает). */
  function prevIndex(order, currentIndex) {
    if (!Array.isArray(order) || !order.length) return null;
    const position = order.indexOf(currentIndex);
    if (position < 0) return order[order.length - 1];
    const prevPosition = position === 0 ? order.length - 1 : position - 1;
    return order[prevPosition];
  }

  /**
   * Порядок строк для панели очереди: текущий трек первым, затем
   * следующие в реальном порядке воспроизведения. При repeat="all"
   * в конец добавляются уже проигранные в этом цикле треки (wrapped: true),
   * потому что после конца очередь завернётся к ним.
   */
  function upcomingOrder(order, currentIndex, options = {}) {
    if (!Array.isArray(order) || !order.length) return [];
    const repeat = options.repeat || "off";
    const found = order.indexOf(currentIndex);
    const start = found < 0 ? 0 : found;
    const entries = [];
    for (let i = start; i < order.length; i += 1) {
      const index = order[i];
      entries.push({
        index,
        current: found >= 0 && index === currentIndex,
        wrapped: false,
      });
    }
    if (repeat === "all" && start > 0) {
      for (let i = 0; i < start; i += 1) {
        entries.push({ index: order[i], current: false, wrapped: true });
      }
    }
    return entries;
  }

  return {
    hashString,
    mulberry32,
    isPermutation,
    buildShuffleOrder,
    extendShuffleOrder,
    removeIndex,
    nextIndex,
    prevIndex,
    upcomingOrder,
  };
});
