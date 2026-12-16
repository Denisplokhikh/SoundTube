// node --test tests/wave.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");

const song = id => ({ id, key: id, title: id, artist: id });
const settle = () => new Promise(resolve => setImmediate(resolve));

function player(next) {
  const state = {queue: [], queueIndex: -1};
  const events = [];
  const context = {
    state, crypto: {randomUUID}, AbortController, music: {enabled:true},
    window: {addEventListener() {}}, navigator: {onLine:true},
    localStorage: {getItem() {}, setItem() {}}, soundUI: {sync() {}},
    audio: {pause() {}}, renderQueue() {}, setPlaying() {}, crossfade:null,
    currentTrack: () => state.queue[state.queueIndex],
    playbackTime: () => context.position, position:0,
    startTrack: t => context.wave.started(t),
    showToast: message => assert.fail(message),
    api: async (path, {body}) => {
      const data = JSON.parse(body);
      if (path.endsWith("/event")) events.push(data);
      if (path.endsWith("/rate")) return {key:data.track.key, rating:data.rating};
      if (path.endsWith("/next")) return next(data);
    },
  };
  context.wave = vm.runInNewContext(fs.readFileSync(require.resolve("../web/wave.js"), "utf8") + "\nsoundWave", context);
  return {...context, events, seek: pos => {context.position = pos; context.wave.tick();}};
}

test("a late result cannot take over a manual queue", async () => {
  let resolve;
  const {wave, state} = player(() => new Promise(done => { resolve = done; }));
  wave.toggle();
  wave.stop();
  state.queue = [song("manual")];
  resolve({tracks:[song("late")]});
  await settle();
  assert.equal(state.queue[0].id, "manual");
  assert.equal(wave.active, false);
});

test("start locally before discovery completes, never replay a track skipped meanwhile", async () => {
  let done;
  const {wave, currentTrack, state} = player(({discover}) => discover
    ? new Promise(resolve => {done = resolve;})
    : {tracks:["one", "two", "three"].map(song)});
  wave.toggle();
  await settle();
  assert.equal(currentTrack().id, "one");
  wave.advance();
  wave.advance();
  done({tracks:["two", "three", "four"].map(song)});
  await settle();
  assert.equal(currentTrack().id, "three");
  assert.equal(state.queue.map(t => t.id).join(), "one,two,three,four");
});

test("empty discovery leaves the existing queue untouched", async () => {
  const {wave, state} = player(() => ({tracks:[]}));
  state.queue = [song("manual")];
  wave.toggle();
  await settle();
  assert.equal(wave.status, "empty");
  assert.equal(state.queue[0].id, "manual");
});

test("a single file does not loop forever", async () => {
  const {wave} = player(() => ({tracks:[song("only")]}));
  wave.toggle();
  await settle();
  wave.advance();
  assert.equal(wave.active, false);
  assert.equal(wave.status, "empty");
});

test("mode changes keep current and manually added songs, hiding advances", async () => {
  const {wave, state, currentTrack} = player(({mode}) => ({tracks:[song("a"), song(mode)]}));
  wave.toggle();
  await settle();
  state.queue.push({id:"manual"});
  wave.setMode("new");
  await settle();
  assert.equal(currentTrack().id, "a");
  assert.equal(state.queue.map(t => t.id).join(), "a,manual,new");
  await wave.rate(-1);
  await settle();
  assert.equal(currentTrack().id, "manual");
});

test("seek does not count as listening, checkpoints use the same play ID", () => {
  const {wave, events, seek} = player();
  wave.started(song("a"));
  seek(1);
  seek(110);
  wave.save();
  seek(111);
  wave.finish(true);
  assert.equal(events[1].played, 2);
  assert.equal(events[1].skipped, true);
  assert.equal(events[1].play_id, events[0].play_id);
});

test("three network errors switch to local playback", async () => {
  const local = {...song("file"), relative_path:"file.wav"};
  const {wave, currentTrack} = player(({local_only}) => ({tracks:local_only ? [local] : ["a","b","c","d"].map(song)}));
  wave.toggle();
  await settle();
  for (let i = 0; i < 3; i++) wave.failed(currentTrack());
  await settle();
  assert.equal(currentTrack().id, "file");
  assert.equal(wave.status, "offline");
});

test("continuous playback bounds the queue and passes the absolute offset", async () => {
  const {wave, state} = player(({offset}) => ({tracks:Array.from({length:20}, (_,i) => song(String(offset+i)))}));
  wave.toggle();
  await settle();
  for (let i = 1; i <= 100; i++) {
    wave.advance();
    await settle();
    assert.equal(state.queue[state.queueIndex].id, String(i));
    assert.ok(state.queue.length <= 71);
  }
});
