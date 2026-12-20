import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  FunctionCallDefinition, GeminiLiveAPI, MultimodalLiveResponseType as Type,
} from "../src/lib/gemini-live/geminilive.js";

function mockClient(t, fetch = async () => ({
  ok: true, json: async () => ({ session_token: "test/token" }),
})) {
  class Socket {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 0;
    messages = [];
    constructor(url) { this.url = url; }
    open() { this.readyState = Socket.OPEN; this.onopen({}); }
    emit(message) { this.onmessage({ data: JSON.stringify(message) }); }
    send(data) { this.messages.push(data); }
    close() { this.readyState = 3; }
  }
  const window = { location: { protocol: "https:", host: "example.test" } };
  for (const [key, value] of Object.entries({ WebSocket: Socket, fetch, window })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  const client = new GeminiLiveAPI();
  t.after(() => client.disconnect());
  client.onReceiveResponse = t.mock.fn();
  client.onClose = t.mock.fn();
  client.onError = t.mock.fn();
  return client;
}

async function start(client) {
  const pending = client.connect(null);
  await setImmediate();
  const socket = client.webSocket;
  socket.open();
  return { socket, pending };
}

test("only setup is sent until the SDK is ready, then audio and text stream", async t => {
  const client = mockClient(t);
  client.setInputAudioTranscription(true);
  client.setOutputAudioTranscription(true);
  const { socket, pending } = await start(client);
  let ready = false;
  pending.then(() => { ready = true; });
  const audio = new ArrayBuffer(32);
  client.sendAudioMessage(audio);
  client.sendTextMessage("Not yet");
  await setImmediate();
  assert.equal(ready, false);
  assert.equal(client.connected, false);
  assert.equal(socket.url, "wss://example.test/ws?token=test%2Ftoken");
  assert.equal(socket.binaryType, "arraybuffer");
  assert.equal(socket.messages.length, 1);
  const { setup } = JSON.parse(socket.messages[0]);
  assert.deepEqual(setup.input_audio_transcription, {});
  assert.deepEqual(setup.output_audio_transcription, {});

  socket.emit({ setupComplete: true });
  await pending;
  assert.equal(client.connected, true);
  client.sendAudioMessage(audio);
  client.sendTextMessage("Hello");
  assert.equal(socket.messages[1], audio);
  assert.equal(client.getBytesSent(), 32);
  assert.equal(JSON.parse(socket.messages[2]).client_content.turns[0].parts[0].text, "Hello");

  socket.onmessage({ data: audio });
  socket.emit({ serverContent: { inputTranscription: { text: " test", finished: false } } });
  socket.emit({ serverContent: { interrupted: true } });
  socket.emit({ serverContent: { turnComplete: true } });
  const events = client.onReceiveResponse.mock.calls.map(call => call.arguments[0]);
  assert.deepEqual(events.map(event => event.type), [
    Type.SETUP_COMPLETE, Type.AUDIO, Type.INPUT_TRANSCRIPTION, Type.INTERRUPTED, Type.TURN_COMPLETE,
  ]);
  assert.equal(events[1].data, audio);
  assert.equal(events[2].data.text, " test");
  assert.equal(events[2].data.finished, false);
});

test("auth rejection preserves status and never creates a socket", async t => {
  const client = mockClient(t, async () => ({ ok: false, status: 429 }));
  await assert.rejects(client.connect(null), { status: 429 });
  assert.equal(client.webSocket, null);
});

test("exit during auth ignores a late response", async t => {
  let finish;
  const client = mockClient(t, () => new Promise(resolve => { finish = resolve; }));
  const pending = client.connect(null);
  client.disconnect();
  finish({ ok: true, json: async () => ({ session_token: "expired" }) });
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(client.webSocket, null);
});

test("a stalled handshake expires and closes the socket", async t => {
  const timer = t.mock.method(globalThis, "setTimeout", () => 0);
  const client = mockClient(t);
  const { socket, pending } = await start(client);
  timer.mock.calls[0].arguments[0]();
  await assert.rejects(pending, { name: "TimeoutError" });
  assert.equal(socket.readyState, 3);
  assert.equal(client.connected, false);
});

test("reconnect cancels pending setup and ignores stale responses and close events", async t => {
  const client = mockClient(t);
  const old = await start(client);
  const staleClose = old.socket.onclose;
  const staleMessage = old.socket.onmessage;
  const aborted = assert.rejects(old.pending, { name: "AbortError" });
  const next = await start(client);
  await aborted;
  staleMessage({ data: '{"setupComplete":true}' });
  assert.equal(client.connected, false);
  next.socket.emit({ setupComplete: true });
  await next.pending;
  staleClose({});
  assert.equal(client.connected, true);
  assert.equal(client.onClose.mock.callCount(), 0);
  next.socket.onclose({ code: 1000 });
  assert.equal(client.connected, false);
  assert.equal(client.onClose.mock.callCount(), 1);
});

test("early close rejects setup, invalid data ends an active session only once", async t => {
  const client = mockClient(t);
  const first = await start(client);
  first.socket.onclose({ code: 1011 });
  await assert.rejects(first.pending, /closed/);
  assert.equal(client.onClose.mock.callCount(), 0);
  const { socket, pending } = await start(client);
  socket.emit({ setupComplete: true });
  await pending;
  const close = socket.onclose;
  socket.onmessage({ data: "not JSON" });
  close({});
  assert.equal(client.onError.mock.callCount(), 1);
  assert.equal(client.onClose.mock.callCount(), 0);
  assert.equal(client.connected, false);
});

test("unknown tools and invalid calls do not invoke handlers", t => {
  const client = mockClient(t);
  const tool = new FunctionCallDefinition("complete_mission", "Save", { type: "OBJECT" }, []);
  tool.functionToCall = t.mock.fn();
  client.addFunction(tool);
  assert.equal(client.callFunction("constructor", {}), false);
  assert.equal(client.callFunction("unknown", {}), false);
  assert.equal(client.callFunction("complete_mission", null), false);
  assert.equal(client.callFunction("complete_mission", []), false);
  client.callFunction("complete_mission", { score: 5 });
  assert.equal(tool.functionToCall.mock.callCount(), 1);
});
