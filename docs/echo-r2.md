# Speaking on Echo via Cloudflare R2

How this add-on makes an Amazon Echo speak synthesized audio, and how to
set it up end to end. 日本語版は [README.ja.md](../README.ja.md) の
「Echo に喋らせる（Cloudflare R2）」を参照。

## Why this route exists

An Echo cannot play an arbitrary MP3 URL through Home Assistant's
`media_player.play_media` — Amazon does not accept it. What does work is
SSML inside a TTS notify message:

```xml
<audio src="https://example.com/announcement.mp3"/>
```

Amazon's servers fetch that URL themselves. Consequences:

- The URL must be **public HTTPS** with a valid certificate. LAN
  addresses, self-signed certificates, and URLs needing auth headers do
  not work. A **presigned URL** works, because the signature travels in
  the query string.
- The audio must be **MP3, MPEG version 2, 48 kbps, sample rate
  16000 / 22050 / 24000 Hz, at most 240 seconds**. This add-on's MP3
  output (48 kbps, stereo, 22050 Hz) already matches.
- `<audio>` only works in notify messages of type **tts**, not
  **announce**.
- SSML is XML: an `&` in the URL must be escaped as `&amp;`, or Alexa
  rejects the whole message (you hear a generic "skill unavailable"
  error in Alexa's voice instead of your audio). Presigned URLs always
  contain `&`, so this step is not optional.

So something has to host each announcement MP3 at a public HTTPS URL for
the few seconds until Amazon fetches it. This add-on uses a **private
Cloudflare R2 bucket** and hands out **presigned GET URLs valid for
10 minutes**. No custom domain and no public bucket are needed.

## What the add-on does

`POST /announce` with `{"text": "...", "voice": "yamato"}`:

1. Normalizes the text (Markdown stripped, times/dates/ranges converted
   to natural readings, per-reader reading fixes).
2. Synthesizes MP3 with chibi-tts.
3. Uploads it to the R2 bucket as
   `announce/<yyyymmdd-HHMMSS>-<12 hex chars>.mp3` via the
   S3-compatible API (SigV4).
4. Best-effort deletes `announce/` objects older than 3 days.
5. Returns JSON: `{"url": "<presigned URL>", "key": "...", "durationMs": ...}`.

The caller then sends the URL to an Echo notify entity as SSML (below).

## Cloudflare setup

1. **Enable R2** on your Cloudflare account (dashboard → R2 Object
   Storage). R2 requires a payment method on file even within the free
   tier (10 GB-month storage, 1M Class A / 10M Class B operations per
   month, no egress fees — announcement MP3s are tens of KB and deleted
   after 3 days, so this stays at $0 in practice).
2. **Create a bucket**, e.g. `goma-voice`. Leave it **private**: do not
   connect a custom domain and do not enable the Public Development URL
   (r2.dev). Presigned URLs are the only way in.
3. **Create a bucket-scoped API token**: R2 → Manage API Tokens →
   Create API Token, permission **Object Read & Write**, scoped to just
   this bucket. Note the values shown at creation:
   - **Access Key ID** (32 characters) — this is the token ID.
   - **Secret Access Key** — shown once. (If you lose it, it equals the
     SHA-256 hex digest of the token value:
     `printf %s '<token>' | sha256sum`.)

   Important: bucket-scoped (object-level) tokens work **only with the
   S3-compatible API**, not the Cloudflare REST API — the REST API
   returns `403 {"code":10000,"message":"Authentication error"}` for
   them. This add-on speaks S3, so the narrow token is enough; do not
   widen it to account-level permissions.

## Add-on options

In the add-on Configuration tab:

| Option | Value |
| --- | --- |
| `r2_account_id` | Your Cloudflare account ID |
| `r2_access_key_id` | Access Key ID from the token |
| `r2_secret_access_key` | Secret Access Key from the token |
| `r2_bucket` | Bucket name (default `goma-voice`) |
| `r2_public_base` | Unused since presigned URLs; leave as-is |

Restart the add-on and check the log for
`r2 announce upload enabled bucket=...`. If the options are missing,
`/announce` returns 501 with an explanation and the log says
`r2 announce upload disabled`.

## Calling it from Home Assistant

Add a REST command to `configuration.yaml` (the add-on is reachable from
HA core as `local-chibi-tts`):

```yaml
rest_command:
  chibi_announce:
    url: "http://local-chibi-tts:10201/announce"
    method: POST
    content_type: "application/json"
    payload: '{"text": "{{ text }}", "voice": "yamato"}'
```

Reload REST commands (Developer Tools → YAML → RESTful Commands), then
use it in an automation. The second action sends the SSML to an Echo
notify entity — note the `&` → `&amp;` escaping:

```yaml
actions:
  - action: rest_command.chibi_announce
    data:
      text: "洗濯が終わりました"
    response_variable: announce
  - action: notify.send_message
    target:
      entity_id: notify.<your_echo>_speak
    data:
      message: '<audio src="{{ announce.content.url | replace("&", "&amp;") }}"/>'
```

Which notify entity? With the Alexa Devices integration, each Echo has
a `notify.<device>_speak` entity; that is the one that accepts SSML.
(The legacy Alexa Media Player notify entities may silently do nothing
depending on which integration owns the media player — if nothing plays
and no error appears, try the other integration's entity.)

If `/announce` fails (network, R2), `announce.content.url` is empty and
the second action fails without speaking. Add a `choose` branch with a
plain-text notify as fallback if you want the announcement to survive
R2 outages, at the cost of hearing Alexa's voice instead.

## Calling it from outside Home Assistant

Anything that can reach the add-on's HTTP port can do the same two
steps: `POST /announce` to get the presigned URL, then deliver
`<audio src="..."/>` (with `&amp;` escaping) to an Echo notify entity
through HA's API. Set `http_token` in the add-on options if the port is
reachable from machines you do not fully trust; `/announce` and
`/synthesize` then require `Authorization: Bearer <token>`.

## Privacy and retention

- Announcement audio sits in a private bucket; the only access is a
  presigned URL that expires in 10 minutes and is handed to Amazon for
  playback.
- Objects under `announce/` are deleted after 3 days (best-effort, on
  each new announcement).
- The bucket-scoped token can read/write only this bucket. Revoking it
  stops announcements; nothing else depends on it.
- Keep personal information out of announcement text anyway: the audio
  exists on R2 and transits Amazon's servers by design.
