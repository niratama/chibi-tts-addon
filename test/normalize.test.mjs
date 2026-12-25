// Unit tests for src/normalize.mjs. Cases mirror the Rust tests in
// chibi-tts-android (frontend.rs, commit b59a475).
// Run: node --test test/normalize.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeForSpeech } from "../src/normalize.mjs";

test("markdown, times, ranges", () => {
  assert.equal(
    normalizeForSpeech("**睡眠**\n- 2:55〜10:03、総睡眠時間6時間43分"),
    "睡眠\n2時55分から10時3分、総睡眠時間6時間43分",
  );
});

test("heading, date, range, link", () => {
  assert.equal(
    normalizeForSpeech(
      "### 予定\n- 2026/12/21 07:00〜09:30 [詳細](https://example.com)",
    ),
    "予定\n2026年12月21日 7時から9時30分 詳細",
  );
});

test("ratios and H:MM:SS are not mangled", () => {
  assert.equal(
    normalizeForSpeech("比率 1:2 と 12:34:56"),
    "比率 1:2 と 12:34:56",
  );
});

test("ISO date and inline decorations", () => {
  assert.equal(
    normalizeForSpeech("2026-12-21に`code`と__強調__と~~取消~~"),
    "2026年12月21日にcodeと強調と取消",
  );
});

test("plain text passes through", () => {
  assert.equal(
    normalizeForSpeech("朝食前の薬の時間です。"),
    "朝食前の薬の時間です。",
  );
});

test("mecari reading fix for 朝食前", () => {
  assert.equal(
    normalizeForSpeech("朝食前の薬の時間です。", "mecari"),
    "チョウショクマエの薬の時間です。",
  );
  assert.equal(
    normalizeForSpeech("朝食前の薬の時間です。", "chibi-yomi"),
    "朝食前の薬の時間です。",
  );
});
