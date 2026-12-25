# Chibi TTS（Home Assistant アドオン）

[chibi-tts](https://github.com/simulacra-inc/chibi-tts)（声：**yamato**、
**mio**）による日本語音声合成を、小さな Node プロセス1つで2つの
インターフェースから提供します。

- **Wyoming プロトコル**（TCP 10200）— Home Assistant の Assist /
  Wyoming 統合用。yamato / mio の声を持つ TTS エンティティができます。
- **HTTP 合成 API**（TCP 10201）— `POST /synthesize` で MP3 または WAV
  を返します。MP3 の形式（MPEG-2、48 kbps、ステレオ、22050 Hz）は
  Echo の SSML `<audio>` が受け付ける形に合わせてあります。

モデル（約10MB）と npm 依存はこのフォルダに同梱しているので、
アドオンのイメージビルドにネットワークは不要です。処理はすべて
ローカルで完結し、テキストが外部に出ることはありません
（Echo 連携で R2 を使う場合を除く。下記）。

## ローカルアドオンとしてインストール

1. このフォルダ全体を Home Assistant ホストの `/addons/chibi-tts/` に
   コピーします（Samba や SSH アドオン経由。フォルダ直下に
   `config.yaml` と `Dockerfile` がある形にしてください）。
2. Home Assistant で **設定 → アプリ → アプリをインストール**
   （旧バージョンではアドオン / アドオンストア）、**⋮** メニュー →
   **アップデートを確認**。「ローカルアプリ」欄に **Chibi TTS** が
   現れます。
3. 開いて **インストール**、次に **開始**。ログに `wyoming listening` /
   `http listening` が出ることを確認してください。
4. （任意）アドオンの **設定** タブで、既定の `voice`（`yamato` /
   `mio`）、`reader`（読み・アクセントのフロントエンド。`chibi-yomi`
   既定、`lexibit`、`mecari`。モデルは全て同梱、切り替えは再起動）、
   HTTP API に `Authorization: Bearer <token>` を要求させたい場合は
   `http_token` を設定します。オプション変更後はアドオンを再起動して
   ください。

## Home Assistant と接続（Wyoming）

1. **設定 → デバイスとサービス → 統合を追加 → Wyoming Protocol**。
2. ホスト：`local-chibi-tts`、ポート：`10200`。
   （ローカルアドオンは HA の内部ネットワークから `local-<slug>` で
   到達できます。ここの slug は `chibi-tts` です。）
3. TTS エンティティが現れます。Assist パイプライン
   （**設定 → 音声アシスタント**）で声 **yamato** / **mio** を選ぶか、
   オートメーションから `tts.speak` でメディアプレーヤーを対象に
   使ってください。

注意：Echo への `tts.speak` は動きません（Amazon は
`media_player.play_media` 経由の MP3 URL を受け付けません）。
Echo に喋らせるには `POST /announce` を使います。次節を参照。

## Echo に喋らせる（Cloudflare R2）

Echo が再生できるのは、TTS 通知メッセージ内の SSML
`<audio src="https://..."/>` で、URL は Amazon のサーバが取得しに
行きます。そのため URL は**公開 HTTPS** である必要があり、LAN 内
アドレスや認証ヘッダ必須の URL は使えません。署名がクエリ文字列に
入る**署名付き URL（presigned URL）**なら通ります。

このアドオンの `POST /announce` は、テキストを合成して MP3 を
**非公開の Cloudflare R2 バケット**にアップロードし、**10分間有効な
署名付き GET URL** を返します。カスタムドメインも公開バケットも
不要です。`announce/` 配下のオブジェクトは3日後に削除されます。

セットアップの要点：

1. Cloudflare で **R2 を有効化**し（無料枠内でも支払い方法の登録が
   必要。告知 MP3 は数十KBで3日後削除なので実質 $0）、バケット
   （例：`goma-voice`）を作成。**非公開のまま**にし、カスタム
   ドメイン接続も Public Development URL（r2.dev）も有効化しない。
2. **バケット限定の API トークン**を作成（権限：Object Read & Write、
   対象はそのバケットのみ）。作成時に表示される **Access Key ID** と
   **Secret Access Key** を控える。バケット限定トークンは
   S3 互換 API でのみ使え、Cloudflare REST API では
   `403 Authentication error` になります。このアドオンは S3 で話す
   ので、権限をアカウント全体に広げる必要はありません。
3. アドオンのオプションに `r2_account_id`、`r2_access_key_id`、
   `r2_secret_access_key`、`r2_bucket` を設定して再起動。ログに
   `r2 announce upload enabled` が出れば有効です。
4. HA 側は `configuration.yaml` に REST コマンドを追加し、
   オートメーションから呼んで、返ってきた URL を Echo の notify
   エンティティへ SSML で送ります。**URL 内の `&` は `&amp;` に
   エスケープ必須**です（怠ると Alexa がメッセージ全体を拒否し、
   代わりにエラー文が Alexa の声で流れます）。

```yaml
# configuration.yaml
rest_command:
  chibi_announce:
    url: "http://local-chibi-tts:10201/announce"
    method: POST
    content_type: "application/json"
    payload: '{"text": "{{ text }}", "voice": "yamato"}'
```

```yaml
# オートメーションのアクション
actions:
  - action: rest_command.chibi_announce
    data:
      text: "洗濯が終わりました"
    response_variable: announce
  - action: notify.send_message
    target:
      entity_id: notify.<echo>_speak
    data:
      message: '<audio src="{{ announce.content.url | replace("&", "&amp;") }}"/>'
```

MP3 の形式制約、notify エンティティの選び方、フォールバック、
プライバシーと保持期間などの詳細は
[docs/echo-r2.md](docs/echo-r2.md) にまとめています。

## HTTP API

```bash
# ヘルスチェック
curl http://<ha-host>:10201/health

# MP3 合成（既定形式）
curl -X POST http://<ha-host>:10201/synthesize \
  -H 'Content-Type: application/json' \
  -d '{"text":"おはようございます。","voice":"yamato"}' \
  -o out.mp3

# WAV で
curl -X POST http://<ha-host>:10201/synthesize \
  -H 'Content-Type: application/json' \
  -d '{"text":"おはようございます。","format":"wav"}' \
  -o out.wav

# http_token 設定時
curl -X POST http://<ha-host>:10201/synthesize \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <token>' \
  -d '{"text":"おはようございます。"}' \
  -o out.mp3
```

リクエストボディ：`text`（必須、最大500文字）、`voice`
（`yamato`/`mio`、既定はアドオンオプション）、`format`
（`mp3`/`wav`、既定 `mp3`）。応答には `X-Audio-Duration-Ms`
ヘッダが付きます。`/health` は常に開いています（アドオンの
ウォッチドッグ用）。`/synthesize` と `/announce` は `http_token`
設定時のみ Bearer トークンを要求します。

```bash
# 合成＋R2 アップロード。{"url": "https://<account>.r2.cloudflarestorage.com/...mp3?X-Amz-...", ...} を返す
curl -X POST http://<ha-host>:10201/announce \
  -H 'Content-Type: application/json' \
  -d '{"text":"おはようございます。","voice":"yamato"}'
```

テキストは合成前に正規化されます（Markdown 装飾の除去、`H:MM`
時刻、`〜` 範囲、`YYYY/MM/DD` 日付を自然な読みに変換。リーダー
ごとの読み修正も含みます）。

ポート 10200/10201 は既定で HA ホストにも公開されます。内部
ホスト名だけで使うなら、アドオンのネットワーク設定で非公開に
できます。Wyoming には仕様上認証がありません。信頼できる LAN 内に
留め、インターネットに晒さないでください。

## 性能

共有 CPU の VM（Node 24）での実測：モデル読み込み約0.2秒、7.9秒の
告知文の合成は Wyoming 経由で約0.5秒、HTTP の MP3 エンコード込みで
約0.6秒。常駐メモリは約130MB。合成は同期処理なので同時リクエストは
直列化されますが、500文字上限により1件あたりの CPU は1秒未満です。

## 開発

```bash
npm install        # 依存を変えたときだけ必要
node src/server.mjs
node test/wyoming-client.mjs   # 生プロトコルのテストクライアント
```

ローカル実行時の環境変数上書き：`WYOMING_PORT`、`HTTP_PORT`、
`HOST`、`CHIBI_VOICE`、`CHIBI_READER`、`CHIBI_HTTP_TOKEN`、
`MODELS_BASE`、`OPTIONS_PATH`。

このアドオンを変更したら、`config.yaml` と `package.json` の
`version` を両方上げてください。Home Assistant はローカル
アドオンの更新をバージョン番号で検出します。

## ライセンス

- chibi-tts、chibi-yomi、chibi-runtime：Apache-2.0（simulacra-inc）。
  モデルの重みは `models/` に Hugging Face のレイアウトで同梱。
- LexiBit-Yomi リーダー（任意）：モデルと辞書は CC BY-SA 4.0
  （sizumita）、ランタイムは chibi-runtime-lexibit。
- Mecari リーダー（任意）：Apache-2.0（Google）、パッケージは
  chibi-runtime-mecari。Google が作成・承認したものではありません。
- wasm-media-encoders：MIT（LAME MP3 エンコーダ、LGPL を同梱）。
- このアドオン自体のコード：Apache-2.0。
