import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { AudioPlayer, AudioStreamer } from "../src/lib/gemini-live/mediaUtils.js";

function processor(name) {
  const url = new URL(`../public/audio-processors/${name}.worklet.js`, import.meta.url);
  let Processor;
  runInNewContext(readFileSync(url, "utf8"), {
    Float32Array,
    AudioWorkletProcessor: class {
      messages = [];
      port = { postMessage: (data, transfer) => this.messages.push(structuredClone(data, { transfer })) };
    },
    registerProcessor: (_, ctor) => { Processor = ctor; },
  });
  return new Processor();
}

test("capture sends 40 ms PCM frames and discards partial speech on mute", () => {
  const mic = processor("capture");
  const feed = (size, value) => mic.process([[new Float32Array(size).fill(value)]]);
  feed(128, 1);
  mic.port.onmessage({ data: { muted: true } });
  feed(1024, 2);
  mic.port.onmessage({ data: { muted: false } });
  feed(639, 3);
  assert.equal(mic.messages.length, 0);
  feed(641, 4);
  assert.equal(mic.messages.length, 2);
  assert.equal(mic.messages[0].data.length, 640);
  assert.equal(mic.messages[0].data[0], 3);
  assert.equal(mic.messages[0].data[639], 4);
  assert.equal(mic.messages[1].data[0], 4);
});

test("playback crosses packet boundaries, interrupts mid-buffer and fills silence", () => {
  const player = processor("playback");
  const send = (...values) => player.port.onmessage({ data: new Float32Array(values) });
  const render = () => {
    const channel = new Float32Array(3).fill(-1);
    player.process([], [[channel]]);
    return [...channel];
  };
  send(1, 2, 3, 4);
  send(5, 6, 7, 8);
  assert.deepEqual(render(), [1, 2, 3]);
  assert.deepEqual(render(), [4, 5, 6]);
  player.port.onmessage({ data: "interrupt" });
  send(9);
  assert.deepEqual(render(), [9, 0, 0]);
});

function mockAudio(t) {
  const contexts = [];
  const track = { stop: t.mock.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const mediaDevices = { getUserMedia: async () => stream };
  class Node {
    connect() {}
    disconnect() {}
    gain = {};
    messages = [];
    port = { postMessage: (value) => this.messages.push(value), close: t.mock.fn() };
  }
  class AudioContext {
    constructor({ sampleRate }) {
      this.sampleRate = sampleRate;
      contexts.push(this);
    }
    state = "suspended";
    async resume() { this.state = "running"; }
    async close() { this.state = "closed"; }
    audioWorklet = { addModule: async () => {} };
    createGain() { return new Node(); }
    createMediaStreamSource() { return new Node(); }
  }
  const globals = { window: { AudioContext }, AudioWorkletNode: Node, navigator: { mediaDevices } };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  return { contexts, track };
}

test("permission granted after exit releases the microphone without starting", async (t) => {
  const { contexts, track } = mockAudio(t);
  const mic = new AudioStreamer();
  const pending = mic.start();
  mic.stop();
  assert.equal(await pending, false);
  assert.equal(contexts[0].state, "closed");
  assert.equal(track.stop.mock.callCount(), 1);
  assert.equal(mic.isStreaming, false);
});

test("capture startup failure releases resources and allows a muted retry", async (t) => {
  const { contexts, track } = mockAudio(t);
  const sendAudioMessage = t.mock.fn();
  const mic = new AudioStreamer({ connected: true, sendAudioMessage });
  const pending = mic.start();
  contexts[0].audioWorklet.addModule = async () => { throw new Error("load failed"); };
  await assert.rejects(pending, /load failed/);
  assert.equal(track.stop.mock.callCount(), 1);
  assert.equal(contexts[0].state, "closed");
  mic.setMuted(true);
  await Promise.all([mic.start(), mic.start()]);
  assert.equal(contexts.length, 2);
  assert.equal(contexts[1].sampleRate, 16000);
  assert.equal(track.enabled, false);
  const port = mic.audioWorklet.port;
  const audio = { data: { type: "audio", data: new Float32Array([-2, 0, 2]) } };
  port.onmessage(audio);
  assert.equal(sendAudioMessage.mock.callCount(), 0);
  mic.setMuted(false);
  port.onmessage(audio);
  assert.equal(sendAudioMessage.mock.callCount(), 1);
  assert.deepEqual([...new Int16Array(sendAudioMessage.mock.calls[0].arguments[0])], [-32767, 0, 32767]);
  mic.stop();
  mic.stop();
  assert.equal(port.close.mock.callCount(), 1);
  assert.equal(track.stop.mock.callCount(), 2);
});

test("overlapping playback shares one context and drops packets interrupted during setup", async (t) => {
  const { contexts } = mockAudio(t);
  const player = new AudioPlayer();
  const packet = new Int16Array([16384, -32768]).buffer;
  const first = player.play(packet);
  player.interrupt();
  await Promise.all([first, player.play(packet)]);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].sampleRate, 24000);
  assert.equal(contexts[0].state, "running");
  const node = player.workletNode;
  assert.deepEqual(node.messages, [new Float32Array([0.5, -1])]);
  player.destroy();
  player.destroy();
  assert.equal(contexts[0].state, "closed");
  assert.equal(node.port.close.mock.callCount(), 1);
  const restart = player.play(packet);
  player.destroy();
  await restart;
  assert.equal(player.workletNode, null);
  assert.equal(contexts[1].state, "closed");
});
