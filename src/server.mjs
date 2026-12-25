// Chibi TTS add-on server.
//
// One Node process serving chibi-tts (yamato/mio voices) over:
//   - Wyoming protocol (TCP, default port 10200) for Home Assistant Assist /
//     the Wyoming integration.
//   - A small HTTP synthesis API (default port 10201) returning MP3 or WAV.
//
// Options come from /data/options.json when running as a Home Assistant
// add-on, otherwise from environment variables (CHIBI_VOICE,
// CHIBI_HTTP_TOKEN, WYOMING_PORT, HTTP_PORT, HOST, MODELS_BASE).
//
// Models are vendored in ../models (Hugging Face layout) and loaded once at
// startup; no network access is needed at runtime.

import net from "node:net";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { load, limitPeak } from "chibi-runtime/tts";
import { createMp3Encoder } from "wasm-media-encoders";
import { normalizeForSpeech } from "./normalize.mjs";
import { R2Client } from "./r2.mjs";
import { createHash, randomBytes } from "node:crypto";

const VERSION = "0.1.11";
const MAX_TEXT_CHARS = 500;
const MAX_HTTP_BODY = 64 * 1024;
const WYOMING_CHUNK_SAMPLES = 2048;

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

function loadOptions() {
  const optionsPath = process.env.OPTIONS_PATH || "/data/options.json";
  let fileOptions = {};
  if (existsSync(optionsPath)) {
    try {
      fileOptions = JSON.parse(readFileSync(optionsPath, "utf8"));
    } catch (err) {
      console.error(`WARNING: could not read ${optionsPath} (${err.message}); add-on options are being ignored`);
    }
  }
  return {
    voice: fileOptions.voice || process.env.CHIBI_VOICE || "yamato",
    reader: fileOptions.reader || process.env.CHIBI_READER || "chibi-yomi",
    httpToken: fileOptions.http_token ?? process.env.CHIBI_HTTP_TOKEN ?? "",
    wyomingPort: Number(process.env.WYOMING_PORT || 10200),
    httpPort: Number(process.env.HTTP_PORT || 10201),
    host: process.env.HOST || "0.0.0.0",
    modelsBase:
      process.env.MODELS_BASE || new URL("../models/", import.meta.url).href,
    r2AccountId: fileOptions.r2_account_id || process.env.R2_ACCOUNT_ID || "",
    r2AccessKeyId:
      fileOptions.r2_access_key_id || process.env.R2_ACCESS_KEY_ID || "",
    r2SecretAccessKey:
      fileOptions.r2_secret_access_key || process.env.R2_SECRET_ACCESS_KEY || "",
    r2Bucket: fileOptions.r2_bucket || process.env.R2_BUCKET || "goma-voice",
    r2PublicBase:
      fileOptions.r2_public_base ||
      process.env.R2_PUBLIC_BASE ||
      "https://voice.poi.jp",
  };
}

const options = loadOptions();

// ---------------------------------------------------------------------------
// Synthesis
// ---------------------------------------------------------------------------

const loadStart = performance.now();
// Reader (reading/accent frontend): chibi-yomi (default, bundled with
// chibi-runtime), or the alternative readers vendored alongside it.
// All model files live under ../models, so no network is needed.
let reader;
if (options.reader === "lexibit") {
  const { loadLexiBit } = await import("chibi-runtime-lexibit");
  reader = await loadLexiBit({ base: options.modelsBase });
} else if (options.reader === "mecari") {
  const { loadMecari } = await import("chibi-runtime-mecari");
  reader = await loadMecari({ base: options.modelsBase });
} else if (options.reader !== "chibi-yomi") {
  console.error(
    `unknown reader "${options.reader}", falling back to chibi-yomi`,
  );
  options.reader = "chibi-yomi";
}
const speaker = await load("chibi-tts", {
  base: options.modelsBase,
  ...(reader ? { reader } : {}),
});
const voices = speaker.voices;
const sampleRate = speaker.sampleRate;
if (!voices.includes(options.voice)) {
  console.error(
    `configured voice "${options.voice}" not in ${JSON.stringify(voices)}, falling back to ${voices[0]}`,
  );
  options.voice = voices[0];
}
console.log(
  `chibi-tts loaded in ${(performance.now() - loadStart).toFixed(0)} ms, ` +
    `voices=${JSON.stringify(voices)} sampleRate=${sampleRate} defaultVoice=${options.voice} reader=${options.reader}`,
);

// One MP3 encoder instance, reconfigured per request. Synthesis and encoding
// are synchronous CPU work, so requests naturally serialize on the event
// loop; the 500-character cap keeps each block well under a second.
const mp3Encoder = await createMp3Encoder();

const r2Client =
  options.r2AccountId && options.r2AccessKeyId && options.r2SecretAccessKey
    ? new R2Client({
        accountId: options.r2AccountId,
        accessKeyId: options.r2AccessKeyId,
        secretAccessKey: options.r2SecretAccessKey,
        bucket: options.r2Bucket,
      })
    : null;
console.log(
  r2Client
    ? `r2 announce upload enabled bucket=${options.r2Bucket} publicBase=${options.r2PublicBase}`
    : "r2 announce upload disabled (options not set)",
);

function synthesize(text, voice) {
  const { audio } = speaker.speak(normalizeForSpeech(text, options.reader), {
    voice,
  });
  const floats = Float32Array.from(audio);
  limitPeak(floats);
  const pcm = new Int16Array(floats.length);
  for (let i = 0; i < floats.length; i++) {
    const s = Math.max(-1, Math.min(1, floats[i]));
    pcm[i] = Math.round(s * 32767);
  }
  return { floats, pcm, durationMs: Math.round((floats.length / sampleRate) * 1000) };
}

// MP3 in the shape Echo SSML <audio> accepts: MPEG-2, 48 kbps, stereo.
// LAME picks a 22050 Hz output rate for 48 kbps stereo (input is 24000 Hz);
// it resamples properly, so pitch and duration are preserved.
function encodeMp3(floats) {
  mp3Encoder.configure({ sampleRate, channels: 2, bitrate: 48 });
  const parts = [];
  const BLOCK = 8192;
  for (let i = 0; i < floats.length; i += BLOCK) {
    const slice = floats.subarray(i, i + BLOCK);
    const out = mp3Encoder.encode([slice, slice]);
    if (out.length) parts.push(Buffer.from(out));
  }
  const fin = mp3Encoder.finalize();
  if (fin.length) parts.push(Buffer.from(fin));
  return Buffer.concat(parts);
}

function encodeWav(pcm) {
  const buf = Buffer.alloc(44 + pcm.length * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + pcm.length * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) {
    buf.writeInt16LE(pcm[i], 44 + i * 2);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Wyoming protocol server
//
// Framing: a JSON header line, then data_length bytes of JSON (merged over
// the header's data), then payload_length bytes of binary payload. Any of
// these may arrive split across TCP packets.
// ---------------------------------------------------------------------------

function wyomingInfoData() {
  const attribution = {
    name: "simulacra-inc",
    url: "https://github.com/simulacra-inc/chibi-tts",
  };
  return {
    asr: [],
    tts: [
      {
        name: "chibi-tts",
        attribution,
        installed: true,
        description: "Japanese text-to-speech (chibi-tts) with yamato/mio voices",
        version: VERSION,
        voices: voices.map((name) => ({
          name,
          attribution,
          installed: true,
          description: `chibi-tts voice ${name}`,
          version: null,
          languages: ["ja"],
          speakers: null,
        })),
        supports_synthesize_streaming: false,
      },
    ],
    handle: [],
    intent: [],
    wake: [],
    mic: [],
    snd: [],
  };
}

function writeEvent(socket, type, data, payload) {
  const header = { type };
  if (data !== undefined) header.data = data;
  if (payload !== undefined) header.payload_length = payload.length;
  socket.write(JSON.stringify(header) + "\n");
  if (payload !== undefined && payload.length > 0) socket.write(payload);
}

function sendAudio(socket, pcm) {
  const format = { rate: sampleRate, width: 2, channels: 1 };
  writeEvent(socket, "audio-start", { ...format, timestamp: 0 });
  for (let i = 0; i < pcm.length; i += WYOMING_CHUNK_SAMPLES) {
    const slice = pcm.subarray(i, i + WYOMING_CHUNK_SAMPLES);
    const payload = Buffer.alloc(slice.length * 2);
    for (let j = 0; j < slice.length; j++) payload.writeInt16LE(slice[j], j * 2);
    writeEvent(
      socket,
      "audio-chunk",
      { ...format, timestamp: Math.round((i / sampleRate) * 1000) },
      payload,
    );
  }
  writeEvent(socket, "audio-stop", {
    timestamp: Math.round((pcm.length / sampleRate) * 1000),
  });
}

function pickVoice(requested) {
  if (requested && voices.includes(requested)) return requested;
  return options.voice;
}

function handleSynthesize(socket, data) {
  const rawText = typeof data?.text === "string" ? data.text : "";
  const text = rawText.trim().slice(0, MAX_TEXT_CHARS);
  const voice = pickVoice(data?.voice?.name || data?.voice?.speaker);
  if (!text) {
    // Complete the stream with no audio so the client does not hang.
    sendAudio(socket, new Int16Array(0));
    return;
  }
  const t = performance.now();
  const { pcm, durationMs } = synthesize(text, voice);
  sendAudio(socket, pcm);
  console.log(
    `wyoming synthesize voice=${voice} chars=${text.length} ` +
      `audio=${durationMs}ms synth=${(performance.now() - t).toFixed(0)}ms`,
  );
}

const MAX_HEADER_BYTES = 64 * 1024;
const MAX_DATA_BYTES = 1024 * 1024;
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

function handleWyomingConnection(socket) {
  const peer = `${socket.remoteAddress}:${socket.remotePort}`;
  let buffer = Buffer.alloc(0);
  // Streaming synthesize state (not advertised, handled for robustness).
  let streamText = null;
  let streamVoice = null;

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const newline = buffer.indexOf(0x0a);
      if (newline === -1) {
        if (buffer.length > MAX_HEADER_BYTES) {
          console.error(`wyoming ${peer}: header too large, closing`);
          socket.destroy();
        }
        return;
      }
      let header;
      try {
        header = JSON.parse(buffer.subarray(0, newline).toString("utf8"));
      } catch {
        console.error(`wyoming ${peer}: invalid header JSON, closing`);
        socket.destroy();
        return;
      }
      const dataLength = header.data_length || 0;
      const payloadLength = header.payload_length || 0;
      if (dataLength > MAX_DATA_BYTES || payloadLength > MAX_PAYLOAD_BYTES) {
        console.error(`wyoming ${peer}: event too large, closing`);
        socket.destroy();
        return;
      }
      const total = newline + 1 + dataLength + payloadLength;
      if (buffer.length < total) return; // wait for the rest
      let data = header.data || {};
      if (dataLength > 0) {
        try {
          const extra = JSON.parse(
            buffer.subarray(newline + 1, newline + 1 + dataLength).toString("utf8"),
          );
          data = { ...data, ...extra };
        } catch {
          console.error(`wyoming ${peer}: invalid data JSON, closing`);
          socket.destroy();
          return;
        }
      }
      buffer = buffer.subarray(total);

      try {
        switch (header.type) {
          case "describe":
            writeEvent(socket, "info", wyomingInfoData());
            break;
          case "synthesize":
            if (streamText !== null) {
              // Backwards-compatibility copy inside a streaming request;
              // the accumulated chunks are authoritative.
              if (!streamText && typeof data.text === "string") {
                streamText = data.text;
              }
            } else {
              handleSynthesize(socket, data);
            }
            break;
          case "synthesize-start":
            streamText = "";
            streamVoice = data?.voice?.name || data?.voice?.speaker || null;
            break;
          case "synthesize-chunk":
            if (streamText !== null && typeof data.text === "string") {
              streamText += data.text;
            }
            break;
          case "synthesize-stop": {
            const text = streamText ?? "";
            const voice = streamVoice;
            streamText = null;
            streamVoice = null;
            handleSynthesize(socket, { text, voice: { name: voice } });
            writeEvent(socket, "synthesize-stopped", {});
            break;
          }
          case "select-program":
            break; // only one program; nothing to select
          default:
            // Drop unrecognized events, per protocol expectations.
            break;
        }
      } catch (err) {
        console.error(`wyoming ${peer}: error handling ${header.type}: ${err.stack}`);
      }
    }
  });
  socket.on("error", (err) => {
    console.error(`wyoming ${peer}: socket error: ${err.message}`);
  });
}

const wyomingServer = net.createServer(handleWyomingConnection);

// ---------------------------------------------------------------------------
// HTTP synthesis API
// ---------------------------------------------------------------------------

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": body.length,
  });
  res.end(body);
}

const httpServer = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, {
      ok: true,
      version: VERSION,
      voices,
      defaultVoice: options.voice,
      reader: options.reader,
      sampleRate,
    });
    return;
  }
  if (url.pathname !== "/synthesize" && url.pathname !== "/announce") {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" });
    return;
  }
  if (options.httpToken) {
    const auth = req.headers.authorization || "";
    if (auth !== `Bearer ${options.httpToken}`) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
  }
  const chunks = [];
  let size = 0;
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_HTTP_BODY) {
      sendJson(res, 413, { error: "request body too large" });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", async () => {
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      sendJson(res, 400, { error: "invalid JSON" });
      return;
    }
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) {
      sendJson(res, 400, { error: "text is required" });
      return;
    }
    if (text.length > MAX_TEXT_CHARS) {
      sendJson(res, 400, { error: `text exceeds ${MAX_TEXT_CHARS} characters` });
      return;
    }
    const voice = body.voice ?? options.voice;
    if (!voices.includes(voice)) {
      sendJson(res, 400, { error: `unknown voice: ${voice}`, voices });
      return;
    }
    const t = performance.now();
    try {
      const { floats, pcm, durationMs } = synthesize(text, voice);
      if (url.pathname === "/announce") {
        // Synthesize, upload the MP3 to R2, return its public URL for
        // Echo SSML <audio> playback.
        if (!r2Client) {
          sendJson(res, 501, {
            error:
              "R2 is not configured (set r2_account_id, r2_access_key_id, r2_secret_access_key in add-on options)",
          });
          return;
        }
        const audio = encodeMp3(floats);
        const stamp = new Date()
          .toISOString()
          .replace(/[-:]/g, "")
          .replace(/\..+/, "")
          .replace("T", "-");
        const suffix = createHash("sha256")
          .update(text)
          .update(randomBytes(8))
          .digest("hex")
          .slice(0, 12);
        const key = `announce/${stamp}-${suffix}.mp3`;
        await r2Client.putObject(key, audio);
        const deleted = await r2Client.cleanupOld("announce/", 3);
        // Presigned URL (10 min): bucket can stay private, no custom
        // domain needed. r2_public_base is kept for compatibility only.
        const publicUrl = r2Client.presignGet(key, 600);
        sendJson(res, 200, { url: publicUrl, key, durationMs });
        console.log(
          `http announce voice=${voice} chars=${text.length} ` +
            `audio=${durationMs}ms bytes=${audio.length} key=${key} ` +
            `cleaned=${deleted} took=${(performance.now() - t).toFixed(0)}ms`,
        );
        return;
      }
      const format = body.format ?? "mp3";
      if (format !== "mp3" && format !== "wav") {
        sendJson(res, 400, { error: `unknown format: ${format}` });
        return;
      }
      const audio = format === "mp3" ? encodeMp3(floats) : encodeWav(pcm);
      res.writeHead(200, {
        "Content-Type": format === "mp3" ? "audio/mpeg" : "audio/wav",
        "Content-Length": audio.length,
        "X-Audio-Duration-Ms": String(durationMs),
      });
      res.end(audio);
      console.log(
        `http synthesize voice=${voice} format=${format} chars=${text.length} ` +
          `audio=${durationMs}ms bytes=${audio.length} ` +
          `took=${(performance.now() - t).toFixed(0)}ms`,
      );
    } catch (err) {
      console.error(`http ${url.pathname} error: ${err.stack}`);
      sendJson(res, 500, { error: "synthesis or upload failed" });
    }
  });
});

// ---------------------------------------------------------------------------
// Startup / shutdown
// ---------------------------------------------------------------------------

wyomingServer.listen(options.wyomingPort, options.host, () => {
  console.log(`wyoming listening on ${options.host}:${options.wyomingPort}`);
});
httpServer.listen(options.httpPort, options.host, () => {
  console.log(
    `http listening on ${options.host}:${options.httpPort} ` +
      `(auth ${options.httpToken ? "bearer token required" : "disabled"})`,
  );
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    console.log(`received ${signal}, shutting down`);
    wyomingServer.close();
    httpServer.close();
    process.exit(0);
  });
}
