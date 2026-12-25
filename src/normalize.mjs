// Normalize Markdown decorations, time expressions (`H:MM`), numeric/time
// ranges (`〜`), and ISO/slash dates (`YYYY/MM/DD`, `YYYY-MM-DD`) into
// natural Japanese before chibi-yomi reads the text.
//
// Ported from chibi-tts-android (native/src/frontend.rs,
// normalize_for_speech, commit b59a475) where the same misreadings were
// found on the Atom gadget: e.g. "2:55〜10:03" and "**睡眠**" were spoken
// incorrectly without this preprocessing.

// Per-reader reading fixes: words a specific reader misreads, replaced
// with katakana before it sees the text. Mecari reads 朝食前 as
// アサショクゼン (verified 2026-12-25). Replacing with 朝食まえ keeps
// the natural accent チョーショクマ'エ; the katakana form shifts it to
// チョーショ'クマエ. chibi-yomi and LexiBit read 朝食前 correctly, so
// the fix is applied only for mecari.
const READING_FIXES = {
  mecari: [["朝食前", "朝食まえ"]],
};

export function normalizeForSpeech(text, reader) {
  for (const [word, reading] of READING_FIXES[reader] || []) {
    text = text.split(word).join(reading);
  }
  const linesOut = [];
  for (const rawLine of text.split("\n")) {
    let line = rawLine.replace(/\r$/, "").trimStart();
    // Strip Markdown headings (# ## ### ...)
    if (line.startsWith("#")) {
      const trimmed = line.replace(/^#+/, "");
      if (trimmed.startsWith(" ") || trimmed.startsWith("\t")) {
        line = trimmed.trimStart();
      }
    }
    // Strip Markdown bullet markers at line start (- , * , + , • )
    for (const prefix of ["- ", "* ", "+ ", "• "]) {
      if (line.startsWith(prefix)) {
        line = line.slice(prefix.length).trimStart();
        break;
      }
    }
    const cleaned = stripInlineMarkdown(line);
    const dated = normalizeDates(cleaned);
    const timed = normalizeTimes(dated);
    const ranged = normalizeRanges(timed);
    linesOut.push(ranged);
  }
  return linesOut.join("\n");
}

function stripInlineMarkdown(s) {
  // Convert [label](http...) -> label; strip **, __, ~~, and backticks.
  const chars = [...s];
  let out = "";
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === "[") {
      const closeBracket = chars.indexOf("]", i + 1);
      if (closeBracket !== -1 && chars[closeBracket + 1] === "(") {
        const closeParen = chars.indexOf(")", closeBracket + 2);
        if (closeParen !== -1) {
          const url = chars.slice(closeBracket + 2, closeParen).join("");
          if (url.startsWith("http://") || url.startsWith("https://")) {
            out += chars.slice(i + 1, closeBracket).join("");
            i = closeParen + 1;
            continue;
          }
        }
      }
    }
    if (
      i + 1 < chars.length &&
      ((chars[i] === "*" && chars[i + 1] === "*") ||
        (chars[i] === "_" && chars[i + 1] === "_") ||
        (chars[i] === "~" && chars[i + 1] === "~"))
    ) {
      i += 2;
      continue;
    }
    if (chars[i] === "`") {
      i += 1;
      continue;
    }
    out += chars[i];
    i += 1;
  }
  return out;
}

// Convert `YYYY/MM/DD` and `YYYY-MM-DD` into `YYYY年M月D日`.
function normalizeDates(s) {
  return s.replace(
    /(?<!\d)(\d{4})([/-])(\d{1,2})\2(\d{1,2})(?!\d)/g,
    (match, year, _sep, month, day) => {
      const y = Number(year);
      const m = Number(month);
      const d = Number(day);
      if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return `${y}年${m}月${d}日`;
      }
      return match;
    },
  );
}

// Convert `H:MM` / `HH:MM` (0..=29 : 00..=59) into `H時` or `H時M分`.
// Ratios (1:2) and H:MM:SS are left alone: minutes must be exactly two
// digits and not be followed by a digit or another colon.
function normalizeTimes(s) {
  return s.replace(
    /(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/g,
    (match, hour, minute) => {
      const h = Number(hour);
      const m = Number(minute);
      if (h <= 29 && m <= 59) {
        return m === 0 ? `${h}時` : `${h}時${m}分`;
      }
      return match;
    },
  );
}

// Convert range wave dash (`〜` / `~`) between numeric/time expressions
// into `から`.
function normalizeRanges(s) {
  const chars = [...s];
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if ((ch === "〜" || ch === "~") && i > 0 && i + 1 < chars.length) {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      const prevOk =
        /[0-9]/.test(prev) || "時分秒日月年度%円".includes(prev);
      const nextOk = /[0-9]/.test(next);
      if (prevOk && nextOk) {
        out += "から";
        continue;
      }
    }
    out += ch;
  }
  return out;
}
