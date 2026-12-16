/* Проверка чистой логики очереди и Shuffle: node tests/queue_order.test.js */
"use strict";

const assert = require("node:assert/strict");
const QueueOrder = require("../web/queue.js");

const {
  buildShuffleOrder,
  extendShuffleOrder,
  removeIndex,
  nextIndex,
  prevIndex,
  upcomingOrder,
  isPermutation,
} = QueueOrder;

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    throw error;
  }
}

test("buildShuffleOrder returns a permutation with the current track first", () => {
  for (const seed of [1, 2, 17, 123456]) {
    const order = buildShuffleOrder(8, 3, seed);
    assert.ok(isPermutation(order, 8));
    assert.equal(order[0], 3);
  }
});

test("buildShuffleOrder is deterministic for the same seed and varies by seed", () => {
  const a = buildShuffleOrder(10, 2, 42);
  const b = buildShuffleOrder(10, 2, 42);
  assert.deepEqual(a, b);
  const variants = new Set([1, 2, 3, 4, 5].map((seed) => buildShuffleOrder(10, 2, seed).join(",")));
  assert.ok(variants.size > 1, "different seeds should produce different permutations");
});

test("buildShuffleOrder handles empty, single and invalid current indices", () => {
  assert.deepEqual(buildShuffleOrder(0, 0, 1), []);
  assert.deepEqual(buildShuffleOrder(1, 0, 9), [0]);
  const order = buildShuffleOrder(5, 99, 7);
  assert.ok(isPermutation(order, 5));
  assert.equal(order[0] === 99, false);
});

test("linear next/prev semantics match existing player behavior", () => {
  const order = [0, 1, 2, 3];
  assert.equal(nextIndex(order, 0, { auto: true, repeat: "off" }), 1);
  assert.equal(nextIndex(order, 2, { auto: true, repeat: "off" }), 3);
  assert.equal(nextIndex(order, 3, { auto: true, repeat: "off" }), null);
  assert.equal(nextIndex(order, 3, { auto: true, repeat: "one" }), null);
  assert.equal(nextIndex(order, 3, { auto: true, repeat: "all" }), 0);
  assert.equal(nextIndex(order, 3, { auto: false, repeat: "off" }), 0);
  assert.equal(prevIndex(order, 0), 3);
  assert.equal(prevIndex(order, 2), 1);
  assert.equal(nextIndex([], 0, { auto: false, repeat: "off" }), null);
  assert.equal(prevIndex([], 0), null);
});

test("shuffle next walks the stored permutation without repeats until the end", () => {
  const order = buildShuffleOrder(6, 4, 19);
  assert.equal(order[0], 4);
  const visited = [4];
  let current = 4;
  while (true) {
    const next = nextIndex(order, current, { auto: true, repeat: "off" });
    if (next === null) break;
    assert.notEqual(next, current, "next must not repeat the current track");
    visited.push(next);
    current = next;
  }
  assert.deepEqual(visited, order);
  assert.equal(visited.length, 6);
});

test("shuffle next wraps only for manual next or repeat all", () => {
  const order = buildShuffleOrder(5, 0, 11);
  const last = order[order.length - 1];
  assert.equal(nextIndex(order, last, { auto: true, repeat: "off" }), null);
  assert.equal(nextIndex(order, last, { auto: false, repeat: "off" }), order[0]);
  assert.equal(nextIndex(order, last, { auto: true, repeat: "all" }), order[0]);
  assert.equal(order[0] === last, false, "wrapping order must start with another track");
});

test("shuffle prev walks backwards through the same permutation and wraps", () => {
  const order = buildShuffleOrder(5, 2, 23);
  assert.equal(order[0], 2);
  assert.equal(prevIndex(order, 2), order[order.length - 1]);
  const forward = nextIndex(order, 2, { auto: false, repeat: "off" });
  assert.equal(prevIndex(order, forward), 2);
  const last = order[order.length - 1];
  assert.equal(prevIndex(order, last), order[order.length - 2]);
});

test("single track queue wraps only when allowed", () => {
  const order = [0];
  assert.equal(nextIndex(order, 0, { auto: true, repeat: "off" }), null);
  assert.equal(nextIndex(order, 0, { auto: true, repeat: "all" }), 0);
  assert.equal(nextIndex(order, 0, { auto: false, repeat: "off" }), 0);
  assert.equal(prevIndex(order, 0), 0);
});

test("upcomingOrder shows current first and matches real playback order", () => {
  const order = buildShuffleOrder(6, 3, 5);
  const entries = upcomingOrder(order, 3, { repeat: "off" });
  assert.equal(entries.length, 6);
  assert.equal(entries[0].current, true);
  assert.equal(entries[0].index, 3);
  assert.deepEqual(entries.map((entry) => entry.index), order);

  let current = 3;
  for (const entry of entries.slice(1)) {
    current = nextIndex(order, current, { auto: true, repeat: "off" });
    assert.equal(current, entry.index);
  }
});

test("upcomingOrder is cyclic for repeat all and wraps already played tracks", () => {
  const order = buildShuffleOrder(5, 0, 31);
  // Move to the third position in the shuffle order.
  const current = order[2];
  const entries = upcomingOrder(order, current, { repeat: "all" });
  assert.equal(entries.length, 5);
  assert.equal(entries[0].index, current);
  assert.equal(entries[0].current, true);
  const expected = [...order.slice(2), ...order.slice(0, 2)];
  assert.deepEqual(entries.map((entry) => entry.index), expected);
  assert.deepEqual(entries.map((entry) => entry.wrapped), [false, false, false, true, true]);

  // Upcoming rows are exactly what nextTrack will play from here.
  const played = [current];
  let cursor = current;
  for (let i = 0; i < 4; i += 1) {
    cursor = nextIndex(order, cursor, { auto: true, repeat: "all" });
    played.push(cursor);
  }
  assert.deepEqual(played, expected);
});

test("extendShuffleOrder keeps existing order when music.enqueue appends tracks", () => {
  const before = buildShuffleOrder(4, 1, 13);
  const after = extendShuffleOrder(before, 7, 13);
  assert.ok(isPermutation(after, 7));
  assert.deepEqual(after.slice(0, 4), before);
  assert.deepEqual(after.slice(4).sort((a, b) => a - b), [4, 5, 6]);
  assert.deepEqual(extendShuffleOrder(before, 7, 13), after, "extension must be deterministic");
});

test("removeIndex shifts remaining indices and keeps current track valid", () => {
  const order = buildShuffleOrder(5, 2, 3);
  const currentPosition = order.indexOf(2);
  const removed = order.find((index) => index !== 2);
  const nextOrder = removeIndex(order, removed);
  assert.ok(isPermutation(nextOrder, 4));
  // Original current index 2 becomes 1 if something before it was removed, else stays 2.
  const expectedCurrent = removed < 2 ? 1 : 2;
  assert.notEqual(nextOrder.indexOf(expectedCurrent), -1);
  assert.equal(
    nextOrder.indexOf(expectedCurrent),
    currentPosition - (order.indexOf(removed) < currentPosition ? 1 : 0),
  );
});

test("turning shuffle off restores original linear order from the same current track", () => {
  let seed = 1;
  let order = buildShuffleOrder(5, 2, seed);
  while (order[1] === 3) {
    seed += 1;
    order = buildShuffleOrder(5, 2, seed);
  }
  assert.equal(order[0], 2);
  assert.equal(nextIndex(order, 2, { auto: true, repeat: "off" }), order[1]);
  assert.notEqual(order[1], 3, "pick a seed where shuffled next differs from linear next");

  // Выключили Shuffle: исходный линейный порядок с тем же текущим треком.
  const linear = [0, 1, 2, 3, 4];
  assert.equal(nextIndex(linear, 2, { auto: true, repeat: "off" }), 3);
  assert.equal(prevIndex(linear, 2), 1);
});

console.log("All queue order tests passed.");
