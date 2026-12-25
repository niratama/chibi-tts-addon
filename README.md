# Chibi TTS (Home Assistant add-on)

[日本語版 README](README.ja.md)

Japanese text-to-speech with [chibi-tts](https://github.com/simulacra-inc/chibi-tts)
(voices: **yamato**, **mio**), served from one small Node process over two
interfaces:

- **Wyoming protocol** (TCP 10200) — for Home Assistant Assist and the
  Wyoming integration. Creates a TTS entity with yamato/mio voices.
- **HTTP synthesis API** (TCP 10201) — `POST /synthesize` returns MP3 or WAV.
  The MP3 shape (MPEG-2, 48 kbps, stereo, 22050 Hz) matches what Echo SSML
  `<audio>` accepts.

Models (about 10 MB) and npm dependencies are vendored in this folder, so
the add-on image build needs no network access. Everything runs locally;
no text leaves the machine.

## Install as a local add-on

1. Copy this whole folder to the Home Assistant host as
   `/addons/chibi-tts/` (via the Samba or SSH add-on; the folder must
   contain `config.yaml` and `Dockerfile` at its top level).
2. In Home Assistant: **Settings → Apps → Install app**
   （設定 → アプリ → アプリをインストール; older versions call these
   Add-ons / Add-on Store), then the **⋮** menu → **Check for updates**.
   A **Local apps** section appears at the top with **Chibi TTS**.
3. Open it, **Install**, then **Start**. Check the log for
   `wyoming listening` / `http listening` lines.
4. (Optional) In the add-on **Configuration** tab, set the default
   `voice` (`yamato` or `mio`), `reader` (`chibi-yomi` default, `lexibit`,
   or `mecari` — the reading/accent frontend; all models are vendored,
   restart to switch), and an `http_token` if you want the HTTP
   API to require `Authorization: Bearer <token>`. Restart the add-on
   after changing options.

## Connect Home Assistant (Wyoming)

1. **Settings → Devices & Services → Add Integration → Wyoming Protocol**.
2. Host: `local-chibi-tts`, Port: `10200`.
   (Local add-ons are reachable on HA's internal network as
   `local-<slug>`; the slug here is `chibi-tts`.)
3. A TTS entity appears. Pick voice **yamato** or **mio** in your Assist
   pipeline (**Settings → Voice assistants**) or use it from automations
   with `tts.speak` targeting a media player.

Note: `tts.speak` to an Echo does not work (Amazon does not accept MP3
URLs via `media_player.play_media`). For Echo announcements, use
`POST /announce`: the add-on synthesizes an MP3, uploads it to a
Cloudflare R2 bucket, and returns the public URL to play with SSML
`<audio src="..."/>` through a notify entity. Configure the R2 options
(`r2_account_id`, `r2_access_key_id`, `r2_secret_access_key`,
`r2_bucket`) with a bucket-scoped Object Read & Write
token; bucket-scoped tokens only work with the S3-compatible API, which
is what the add-on uses. Uploaded announcements under `announce/` are
deleted after 3 days. The returned URL is a presigned GET URL
(valid 10 minutes), so the bucket can stay private with no custom domain.
Full setup walkthrough: [docs/echo-r2.md](docs/echo-r2.md).

## HTTP API

```bash
# Health check
curl http://<ha-host>:10201/health

# Synthesize MP3 (default format)
curl -X POST http://<ha-host>:10201/synthesize \
  -H 'Content-Type: application/json' \
  -d '{"text":"おはようございます。","voice":"yamato"}' \
  -o out.mp3

# WAV instead
curl -X POST http://<ha-host>:10201/synthesize \
  -H 'Content-Type: application/json' \
  -d '{"text":"おはようございます。","format":"wav"}' \
  -o out.wav

# With http_token set in the add-on options
curl -X POST http://<ha-host>:10201/synthesize \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <token>' \
  -d '{"text":"おはようございます。"}' \
  -o out.mp3
```

Request body: `text` (required, max 500 characters), `voice`
(`yamato`/`mio`, default from add-on options), `format` (`mp3`/`wav`,
default `mp3`). The response carries an `X-Audio-Duration-Ms` header.
`/health` is always open (used by the add-on watchdog); `/synthesize`
and `/announce` require the bearer token only when `http_token` is set.

```bash
# Synthesize + upload to R2, returns {"url": "https://<account>.r2.cloudflarestorage.com/...mp3?X-Amz-...", ...}
curl -X POST http://<ha-host>:10201/announce \
  -H 'Content-Type: application/json' \
  -d '{"text":"おはようございます。","voice":"yamato"}'
```

Text is normalized before synthesis (Markdown decorations stripped,
`H:MM` times, `〜` ranges, and `YYYY/MM/DD` dates converted to natural
Japanese readings).

Ports 10200/10201 are also published on the HA host by default; you can
unpublish them in the add-on's Network settings if you only use the
internal hostname. Wyoming has no authentication by design — keep it on
the trusted LAN and do not expose it to the internet.

## Performance

Measured on a shared-CPU VM (Node 24): model load ~0.2 s, synthesis of a
7.9 s announcement in ~0.5 s over Wyoming, ~0.6 s including MP3 encoding
over HTTP. Resident memory roughly 130 MB. Synthesis is synchronous, so
simultaneous requests serialize; the 500-character cap keeps each request
well under a second of CPU.

## Development

```bash
npm install        # only needed if you change dependencies
node src/server.mjs
node test/wyoming-client.mjs   # raw-protocol test client
```

Environment overrides for local runs: `WYOMING_PORT`, `HTTP_PORT`,
`HOST`, `CHIBI_VOICE`, `CHIBI_HTTP_TOKEN`, `MODELS_BASE`,
`OPTIONS_PATH`.

When changing anything in this add-on, bump `version` in both
`config.yaml` and `package.json` — Home Assistant detects local add-on
updates by the version number.

## Licenses

- chibi-tts, chibi-yomi, chibi-runtime: Apache-2.0 (simulacra-inc).
  Model weights are vendored under `models/` in Hugging Face layout.
- LexiBit-Yomi reader (optional): model and dictionary CC BY-SA 4.0
  (sizumita), runtime package chibi-runtime-lexibit.
- Mecari reader (optional): Apache-2.0 (Google), package
  chibi-runtime-mecari; not made or endorsed by Google.
- wasm-media-encoders: MIT (bundles the LAME MP3 encoder, LGPL).
- This add-on's own code: Apache-2.0.
