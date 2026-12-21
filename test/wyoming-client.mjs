// Raw Wyoming protocol test client (no library): verifies framing, info
// shape, synthesis audio integrity, sequential + concurrent requests,
// split-packet delivery, and empty-text handling.
import net from "node:net";
import { writeFileSync } from "node:fs";

const HOST = process.env.WYOMING_HOST || "127.0.0.1";
const PORT = Number(process.env.WYOMING_PORT || 10200);

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!cond) failures++;
}

class WyomingClient {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.waiters = [];
    this.events = [];
    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.pump();
    });
  }
  static connect() {
    return new Promise((resolve, reject) => {
      const socket = net.connect(PORT, HOST, () => resolve(new WyomingClient(socket)));
      socket.on("error", reject);
    });
  }
  pump() {
    for (;;) {
      const nl = this.buffer.indexOf(0x0a);
      if (nl === -1) return;
      const header = JSON.parse(this.buffer.subarray(0, nl).toString("utf8"));
      const dataLen = header.data_length || 0;
      const payloadLen = header.payload_length || 0;
      const total = nl + 1 + dataLen + payloadLen;
      if (this.buffer.length < total) return;
      let data = header.data || {};
      if (dataLen > 0) {
        data = {
          ...data,
          ...JSON.parse(this.buffer.subarray(nl + 1, nl + 1 + dataLen).toString("utf8")),
        };
      }
      const payload = this.buffer.subarray(nl + 1 + dataLen, total);
      this.buffer = this.buffer.subarray(total);
      const event = { type: header.type, data, payload: Buffer.from(payload) };
      const waiter = this.waiters.shift();
      if (waiter) waiter(event);
      else this.events.push(event);
    }
  }
  nextEvent(timeoutMs = 15000) {
    if (this.events.length) return Promise.resolve(this.events.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout waiting for event")), timeoutMs);
      this.waiters.push((ev) => {
        clearTimeout(timer);
        resolve(ev);
      });
    });
  }
  send(type, data) {
    const header = { type };
    if (data !== undefined) header.data = data;
    this.socket.write(JSON.stringify(header) + "\n");
  }
  // Send using data_length framing, split into small pieces with delays.
  async sendSplit(type, data) {
    const dataBuf = Buffer.from(JSON.stringify(data), "utf8");
    const header = Buffer.from(
      JSON.stringify({ type, data_length: dataBuf.length }) + "\n",
      "utf8",
    );
    const all = Buffer.concat([header, dataBuf]);
    for (let i = 0; i < all.length; i += 7) {
      this.socket.write(all.subarray(i, i + 7));
      await new Promise((r) => setTimeout(r, 5));
    }
  }
  async synthesize(text, voice) {
    const t = performance.now();
    this.send("synthesize", { text, voice: { name: voice } });
    return this.collectAudio(t);
  }
  async collectAudio(startedAt) {
    const start = await this.nextEvent();
    if (start.type !== "audio-start") throw new Error(`expected audio-start, got ${start.type}`);
    const chunks = [];
    for (;;) {
      const ev = await this.nextEvent();
      if (ev.type === "audio-stop") break;
      if (ev.type !== "audio-chunk") throw new Error(`expected audio-chunk, got ${ev.type}`);
      chunks.push(ev);
    }
    const pcm = Buffer.concat(chunks.map((c) => c.payload));
    return {
      format: start.data,
      chunks: chunks.length,
      pcm,
      durationSec: pcm.length / 2 / start.data.rate,
      latencyMs: performance.now() - startedAt,
    };
  }
  close() {
    this.socket.end();
  }
}

function writeWav(path, pcm, rate) {
  const buf = Buffer.alloc(44 + pcm.length);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + pcm.length, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(pcm.length, 40);
  pcm.copy(buf, 44);
  writeFileSync(path, buf);
}

const client = await WyomingClient.connect();

// 1. describe -> info
client.send("describe");
const info = await client.nextEvent();
check("info event type", info.type === "info");
const program = info.data?.tts?.[0];
check("tts program name", program?.name === "chibi-tts", JSON.stringify(program?.name));
check("program installed", program?.installed === true);
const voiceNames = (program?.voices || []).map((v) => v.name);
check("voices yamato/mio", JSON.stringify(voiceNames) === JSON.stringify(["yamato", "mio"]), voiceNames.join(","));
check(
  "voice languages ja + installed",
  program.voices.every((v) => v.installed === true && JSON.stringify(v.languages) === '["ja"]'),
);
writeFileSync(new URL("./out-info.json", import.meta.url), JSON.stringify(info.data, null, 2));

// 2. synthesize yamato
const r1 = await client.synthesize("おはようございます。", "yamato");
check("audio format 24k/16bit/mono", r1.format.rate === 24000 && r1.format.width === 2 && r1.format.channels === 1, JSON.stringify(r1.format));
check("audio duration > 1s", r1.durationSec > 1, `${r1.durationSec.toFixed(2)}s, ${r1.chunks} chunks, latency ${r1.latencyMs.toFixed(0)}ms`);
const maxAmp = Math.max(...Array.from({ length: r1.pcm.length / 2 }, (_, i) => Math.abs(r1.pcm.readInt16LE(i * 2))));
check("audio not silent", maxAmp > 1000, `max amplitude ${maxAmp}`);
writeWav(new URL("./out-wyoming.wav", import.meta.url), r1.pcm, r1.format.rate);

// 3. second request on same connection (mio)
const r2 = await client.synthesize("こんにちは。", "mio");
check("sequential request (mio)", r2.durationSec > 0.5, `${r2.durationSec.toFixed(2)}s`);

// 4. split-packet framing with data_length
{
  const t = performance.now();
  await client.sendSplit("synthesize", { text: "テストです。", voice: { name: "yamato" } });
  const r = await client.collectAudio(t);
  check("split-packet data_length framing", r.durationSec > 0.5, `${r.durationSec.toFixed(2)}s`);
}

// 5. empty text -> start/stop, no chunks
const rEmpty = await client.synthesize("   ", "yamato");
check("empty text -> no audio", rEmpty.pcm.length === 0 && rEmpty.chunks === 0);

// 6. concurrent connection + long announcement latency
const client2 = await WyomingClient.connect();
const medText =
  "朝食前の薬の時間です。バルサルタン160ミリグラム1錠と、フェブキソスタット10ミリグラム1錠を飲んでください。";
const [rMed, rConc] = await Promise.all([
  client.synthesize(medText, "yamato"),
  client2.synthesize("同時接続のテストです。", "mio"),
]);
check("medication text (~8s audio)", rMed.durationSec > 6, `${rMed.durationSec.toFixed(2)}s audio, latency ${rMed.latencyMs.toFixed(0)}ms`);
check("concurrent connection", rConc.durationSec > 0.5, `${rConc.durationSec.toFixed(2)}s`);

client.close();
client2.close();
console.log(failures === 0 ? "ALL WYOMING TESTS PASSED" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
