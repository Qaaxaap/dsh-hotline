globalThis.__HOTLINE_BUILD_TAG__ = "eeb46d3";

// src/settings-schema.ts
import { homedir } from "node:os";
import { join } from "node:path";
import z2 from "@deepseek-ai/schemastery";

// src/asr-replacements.ts
import z from "@deepseek-ai/schemastery";

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/segmenter.js
var DEFAULT_TABLE_PLACEHOLDER = "\u6B64\u5904\u7701\u7565\u4E00\u4E2A\u8868\u683C\u3002";
var SKIP_PREFIX = /^[\s.,，、:：;；!?！？)\]）"'”’〉》】]+$/;
var INLINE_SENTENCE_END_RE = /[。！？!?；;…]/;
var TABLE_DELIM_CELL_RE = /^:?-+:?$/;
var TABLE_DELIM_CHARS_RE = /^[\s|:-]*$/;
var UNESCAPED_PIPE_RE = /(?:^|[^\\])\|/;
var FENCE_LANG_PREFIX_RE = /^[ \t]*[A-Za-z0-9_+.#-]{1,32}[ \t]*\r?\n/;
var MAX_FRONTMATTER_KEY_CHARS = 120;
var YAML_CLOSE = /^(?:---|\.\.\.)[ \t]*$/;
var YAML_HEADER = /^[ \t]*(?:-[ \t]+)?(?:[\p{L}\p{N}_.-]+|"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*:/u;
var YAML_KEY_PREFIX = /^[ \t]*(?:-[ \t]+)?(?:[\p{L}\p{N}_.-]+[ \t]*|"(?:[^"\\]|\\.)*(?:\\|"[ \t]*)?|'(?:[^']|'')*(?:'[ \t]*)?)$/u;
function classifyFirstLine(line, complete) {
  if (/^[ \t]*#/.test(line))
    return "metadata";
  if (/^[ \t]*$/.test(line))
    return "pending";
  const header = YAML_HEADER.exec(line.slice(0, MAX_FRONTMATTER_KEY_CHARS + 1));
  if (header) {
    const next = line[header[0].length];
    if (next === void 0)
      return complete ? "metadata" : "pending";
    return next === " " || next === "	" ? "metadata" : "body";
  }
  if (!complete && YAML_CLOSE.test(line))
    return "pending";
  if (!complete && line.length <= MAX_FRONTMATTER_KEY_CHARS) {
    if (isHighSurrogate(line.charCodeAt(line.length - 1)) || YAML_KEY_PREFIX.test(line))
      return "pending";
  }
  return "body";
}
var LeadingFrontmatter = class {
  phase = "opening";
  partial = "";
  held = "";
  release(body) {
    this.phase = "body";
    this.partial = "";
    this.held = "";
    return body;
  }
  read(chunk, final = false) {
    if (this.phase === "body")
      return chunk;
    let start = 0;
    for (; ; ) {
      const nl = chunk.indexOf("\n", start);
      const complete = nl !== -1 || final;
      this.partial += nl === -1 ? chunk.slice(start) : chunk.slice(start, nl);
      if (!complete && this.phase === "metadata")
        return "";
      const line = this.partial.endsWith("\r") ? this.partial.slice(0, -1) : this.partial;
      const rest = nl === -1 ? "" : chunk.slice(nl + 1);
      if (this.phase === "opening") {
        if (!complete && /^\uFEFF?(?:-{0,2}|---[ \t]*)$/.test(line))
          return "";
        if (nl === -1 || !/^\uFEFF?---[ \t]*$/.test(line)) {
          return this.release(this.partial + (nl === -1 ? "" : "\n" + rest));
        }
        this.phase = "first";
      } else {
        if (complete && YAML_CLOSE.test(line))
          return this.release(rest);
        if (this.phase === "first") {
          const kind = classifyFirstLine(line, complete);
          if (kind === "body") {
            return this.release(this.held + this.partial + (nl === -1 ? "" : "\n" + rest));
          }
          if (kind === "metadata")
            this.phase = "metadata";
        }
        if (nl === -1)
          return final ? this.release(this.held + this.partial) : "";
        this.held += this.partial + "\n";
      }
      this.partial = "";
      start = nl + 1;
      if (start === chunk.length && !final)
        return "";
    }
  }
};
function hasNonDecimalPeriodEnd(text) {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 46)
      continue;
    const prev = i > 0 ? text.charCodeAt(i - 1) : -1;
    if (prev >= 48 && prev <= 57)
      continue;
    if (i + 1 === text.length || /\s/.test(text[i + 1]))
      return true;
  }
  return false;
}
function hasOpenInlineConstruct(text, maxOpenWindow) {
  const limit = Math.max(16, Math.min(maxOpenWindow, 160));
  const openWiki = text.lastIndexOf("[[");
  if (openWiki !== -1 && text.indexOf("]]", openWiki + 2) === -1 && text.length - openWiki < limit && !/[。！？\n]/.test(text.slice(openWiki + 2))) {
    return true;
  }
  const openLinkParen = text.lastIndexOf("](");
  if (openLinkParen !== -1 && text.indexOf(")", openLinkParen + 2) === -1 && text.length - openLinkParen < limit && !/[\s\n]/.test(text.slice(openLinkParen + 2))) {
    return true;
  }
  const openBracket = text.lastIndexOf("[");
  if (openBracket !== -1 && text.indexOf("]", openBracket + 1) === -1 && text.length - openBracket < limit && !/[。！？\n]/.test(text.slice(openBracket + 1)) && !hasNonDecimalPeriodEnd(text.slice(openBracket + 1))) {
    return true;
  }
  const openAngleUrl = text.lastIndexOf("<http");
  if (openAngleUrl !== -1 && text.indexOf(">", openAngleUrl + 5) === -1 && text.length - openAngleUrl < limit && !/[\s\n]/.test(text.slice(openAngleUrl + 5))) {
    return true;
  }
  const bareUrlMatch = /https?:\/\/[^\s<>()[\]"'”’），。！？、；：]*$/.exec(text);
  if (bareUrlMatch && bareUrlMatch[0].length < limit)
    return true;
  return false;
}
function isTableDelimiterLine(line) {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes("|"))
    return false;
  const stripped = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells = stripped.split("|").map((c) => c.trim());
  if (cells.length === 0)
    return false;
  return cells.every((cell) => TABLE_DELIM_CELL_RE.test(cell));
}
function isTableRowLine(line) {
  const trimmed = line.trim();
  if (!trimmed)
    return false;
  const withoutWikilinks = trimmed.replace(/\[\[[^\]]*\]\]/g, "");
  return UNESCAPED_PIPE_RE.test(withoutWikilinks);
}
function stripMarkdownTables(text, options = {}) {
  const policy = options.policy ?? "skip";
  const placeholder = options.placeholder ?? DEFAULT_TABLE_PLACEHOLDER;
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let fenceChar = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (fenceChar === null)
        fenceChar = ch;
      else if (fenceChar === ch)
        fenceChar = null;
      out.push(line);
      continue;
    }
    if (fenceChar !== null) {
      out.push(line);
      continue;
    }
    if (isTableRowLine(line) && i + 1 < lines.length && isTableDelimiterLine(lines[i + 1])) {
      i += 1;
      while (i + 1 < lines.length && isTableRowLine(lines[i + 1])) {
        i += 1;
      }
      if (policy === "placeholder" && placeholder.trim()) {
        out.push(placeholder);
      } else {
        out.push("");
      }
      continue;
    }
    if (isTableDelimiterLine(line)) {
      out.push("");
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}
function cleanMarkdownBody(text, options) {
  const withoutFences = text.replace(/`{3,}[\s\S]*?`{3,}/g, " ").replace(/~{3,}[\s\S]*?~{3,}/g, " ");
  const withoutMath = withoutFences.replace(/\$\$[\s\S]*?\$\$/g, " ");
  const withoutTables = stripMarkdownTables(withoutMath, options);
  return withoutTables.replace(/`([^`]*)`/g, "$1").replace(/!\[\[[^\]]*\]\]/g, " ").replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/\[\[([^\]]+)\]\]/g, "$1").replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<https?:\/\/[^\s<>]+>/gi, " ").replace(/https?:\/\/[^\s<>()[\]"'”’），。！？、；：]+/gi, " ").replace(/^[ \t]*>[ \t]*\[![A-Za-z0-9_-]+\][+-]?(?:[ \t]+(.*))?$/gm, "$1").replace(/^#{1,6}\s+/gm, "").replace(/^(?:[ \t]*>[ \t]?)+/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/^[-*+]\s+/gm, "").replace(/^\d+\.\s+/gm, "").replace(/^[-*_]{3,}\s*$/gm, " ").replace(/<\/?(?:b|i|u|br|p|span|div|strong|em|s|sub|sup|h[1-6]|ul|ol|li|a|img|code|pre|blockquote|hr|table|tr|td|th)\b[^>]*>/gi, " ");
}
function sanitizeForTts(text) {
  return String(text).replace(/[*_#|^=+~`]/g, " ").replace(/\s{2,}/g, " ").replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, "$1").trim();
}
function splitSentences(chunk) {
  const sentences = [];
  let start = 0;
  const re = /[。！？!?；;…\n]+|\.(?=\s|$)/g;
  let m;
  let lastEnd = 0;
  while ((m = re.exec(chunk)) !== null) {
    const end = m.index + m[0].length;
    if (m[0] === "." && end === chunk.length && /\d/.test(chunk[m.index - 1] ?? ""))
      continue;
    sentences.push(chunk.slice(start, end));
    start = end;
    lastEnd = end;
  }
  return { sentences, tail: chunk.slice(lastEnd) };
}
function isHighSurrogate(code) {
  return code >= 55296 && code <= 56319;
}
function isLowSurrogate(code) {
  return code >= 56320 && code <= 57343;
}
function cutHead(text, max) {
  if (!text || !Number.isFinite(max) || max <= 0)
    return ["", text];
  if (text.length <= max)
    return [text, ""];
  let idx = -1;
  for (let i = Math.min(Math.floor(max), text.length) - 1; i > 0; i--) {
    if (/[，,、\s]/.test(text[i])) {
      idx = i + 1;
      break;
    }
  }
  if (idx <= 0)
    idx = Math.max(1, Math.floor(max / 2));
  if (idx > 0 && idx < text.length && isHighSurrogate(text.charCodeAt(idx - 1)) && isLowSurrogate(text.charCodeAt(idx))) {
    idx = idx > 1 ? idx - 1 : Math.min(2, text.length);
  }
  return [text.slice(0, idx), text.slice(idx)];
}
var SentenceSegmenter = class {
  rawBuffer = "";
  maxChars;
  tablePolicy;
  tablePlaceholder;
  // YAML frontmatter state (document start only)
  frontmatter = new LeadingFrontmatter();
  // Cross-delta code fence state (` ``` ` and `~~~`)
  fenceChar = null;
  hangChars = "";
  fenced = "";
  // Cross-delta block math state (`$$...$$`)
  inMath = false;
  hangDollar = "";
  mathBuf = "";
  // Cross-delta Markdown pipe table state
  inTable = false;
  tableHintEmitted = false;
  pendingHeader = null;
  lineBuf = "";
  lineCommitted = false;
  constructor(options = {}) {
    const requested = options.maxSentenceChars ?? 200;
    this.maxChars = Number.isFinite(requested) ? Math.max(2, Math.floor(requested)) : 200;
    this.tablePolicy = options.tablePolicy ?? "skip";
    this.tablePlaceholder = options.tablePlaceholder ?? DEFAULT_TABLE_PLACEHOLDER;
  }
  emitTableBoundary() {
    if (this.tablePolicy === "placeholder" && !this.tableHintEmitted && this.tablePlaceholder.trim()) {
      this.tableHintEmitted = true;
      return `${this.tablePlaceholder}
`;
    }
    return "\n";
  }
  /** Cross-delta fenced code block filter supporting both ` ``` ` and `~~~`. */
  dropFences(chunk) {
    let s = this.hangChars + chunk;
    this.hangChars = "";
    const trail = /(`+|~+)$/.exec(s);
    const hang = trail ? trail[0] : "";
    if (hang.length > 0 && hang.length <= 2) {
      this.hangChars = hang;
      s = s.slice(0, -hang.length);
    }
    let out = "";
    for (; ; ) {
      const m = this.fenceChar === null ? /(`{3,}|~{3,})/.exec(s) : this.fenceChar === "`" ? /`{3,}/.exec(s) : /~{3,}/.exec(s);
      if (!m) {
        if (this.fenceChar !== null)
          this.fenced += s;
        else
          out += s;
        return out;
      }
      if (this.fenceChar !== null) {
        this.fenced += s.slice(0, m.index);
        this.fenceChar = null;
        this.fenced = "";
      } else {
        out += s.slice(0, m.index) + "\n";
        this.fenceChar = m[0][0];
      }
      s = s.slice(m.index + m[0].length);
    }
  }
  /** Cross-delta block math (`$$...$$`) filter. */
  dropBlockMath(chunk) {
    let s = this.hangDollar + chunk;
    this.hangDollar = "";
    if (s.endsWith("$") && !s.endsWith("$$")) {
      this.hangDollar = "$";
      s = s.slice(0, -1);
    }
    let out = "";
    for (; ; ) {
      const idx = s.indexOf("$$");
      if (idx === -1) {
        if (this.inMath)
          this.mathBuf += s;
        else
          out += s;
        return out;
      }
      if (this.inMath) {
        this.mathBuf = "";
        this.inMath = false;
        out += " ";
      } else {
        out += s.slice(0, idx) + " ";
        this.inMath = true;
      }
      s = s.slice(idx + 2);
    }
  }
  /** Cross-delta Markdown pipe table filter with zero latency for regular prose lines. */
  filterTables(chunk) {
    const normalized = chunk.replace(/\r\n/g, "\n");
    let out = "";
    let pos = 0;
    while (pos < normalized.length) {
      const nl = normalized.indexOf("\n", pos);
      if (nl !== -1) {
        const segment = normalized.slice(pos, nl);
        pos = nl + 1;
        if (this.lineCommitted) {
          out += segment + "\n";
          this.lineCommitted = false;
          continue;
        }
        const line = this.lineBuf + segment;
        this.lineBuf = "";
        out += this.handleCompleteLine(line);
      } else {
        const rest = normalized.slice(pos);
        pos = normalized.length;
        if (this.lineCommitted) {
          out += rest;
          continue;
        }
        this.lineBuf += rest;
        if (this.inTable) {
          continue;
        }
        if (this.pendingHeader !== null) {
          if (!TABLE_DELIM_CHARS_RE.test(this.lineBuf)) {
            const releasedHeader = this.pendingHeader;
            this.pendingHeader = null;
            out += releasedHeader + "\n";
            this.tryFlushRegularLineBuf((chunkOut) => {
              out += chunkOut;
            });
          }
          continue;
        }
        this.tryFlushRegularLineBuf((chunkOut) => {
          out += chunkOut;
        });
      }
    }
    return out;
  }
  tryFlushRegularLineBuf(emit) {
    if (hasOpenInlineConstruct(this.lineBuf, this.maxChars))
      return;
    if (isTableRowLine(this.lineBuf))
      return;
    const shouldFlush = INLINE_SENTENCE_END_RE.test(this.lineBuf) || hasNonDecimalPeriodEnd(this.lineBuf) || this.lineBuf.length >= this.maxChars;
    if (shouldFlush) {
      emit(this.lineBuf);
      this.lineBuf = "";
      this.lineCommitted = true;
    }
  }
  handleCompleteLine(line) {
    if (this.inTable) {
      if (isTableRowLine(line) || isTableDelimiterLine(line)) {
        return "";
      }
      this.inTable = false;
      this.tableHintEmitted = false;
      if (!line.trim())
        return "\n";
      return line + "\n";
    }
    if (this.pendingHeader !== null) {
      const header = this.pendingHeader;
      this.pendingHeader = null;
      if (isTableDelimiterLine(line)) {
        this.inTable = true;
        this.tableHintEmitted = false;
        return this.emitTableBoundary();
      }
      const emitted = header + "\n";
      if (isTableRowLine(line)) {
        this.pendingHeader = line;
        return emitted;
      }
      return emitted + line + "\n";
    }
    if (isTableDelimiterLine(line)) {
      return "\n";
    }
    if (isTableRowLine(line)) {
      this.pendingHeader = line;
      return "";
    }
    return line + "\n";
  }
  flushTableState() {
    let out = "";
    if (this.inTable) {
      if (this.lineBuf && !isTableRowLine(this.lineBuf) && !isTableDelimiterLine(this.lineBuf)) {
        out += this.lineBuf;
      }
    } else if (this.pendingHeader !== null) {
      if (this.lineBuf && isTableDelimiterLine(this.lineBuf)) {
        out += this.emitTableBoundary();
      } else {
        out += this.pendingHeader + "\n";
        if (this.lineBuf && !isTableDelimiterLine(this.lineBuf)) {
          out += this.lineBuf;
        }
      }
    } else if (this.lineBuf && !isTableDelimiterLine(this.lineBuf)) {
      out += this.lineBuf;
    }
    this.inTable = false;
    this.tableHintEmitted = false;
    this.pendingHeader = null;
    this.lineBuf = "";
    this.lineCommitted = false;
    return out;
  }
  cleanCompleteText(raw) {
    return cleanMarkdownBody(raw, {
      policy: this.tablePolicy,
      placeholder: this.tablePlaceholder
    });
  }
  capSentence(s, out) {
    let rest = s;
    while (rest.length > this.maxChars) {
      const [head, tail] = cutHead(rest, this.maxChars);
      if (!head)
        break;
      rest = tail;
      const t2 = sanitizeForTts(head).trim();
      if (t2 && !SKIP_PREFIX.test(t2))
        out.push(t2);
    }
    const t = sanitizeForTts(rest).trim();
    if (t && !SKIP_PREFIX.test(t))
      out.push(t);
  }
  /** Split `rawBuffer` at complete sentence boundaries, running `plainText()` per complete sentence. */
  drainRawBuffer(out, isFinal) {
    if (!this.rawBuffer)
      return;
    if (!isFinal && hasOpenInlineConstruct(this.rawBuffer, this.maxChars)) {
      const lastNl = this.rawBuffer.lastIndexOf("\n");
      if (lastNl === -1)
        return;
      const readyPrefix = this.rawBuffer.slice(0, lastNl + 1);
      this.rawBuffer = this.rawBuffer.slice(lastNl + 1);
      const cleaned = this.cleanCompleteText(readyPrefix);
      const { sentences: sentences2, tail: tail2 } = splitSentences(cleaned);
      for (const s of sentences2)
        this.capSentence(s, out);
      if (tail2.trim())
        this.capSentence(tail2, out);
      return;
    }
    const { sentences, tail } = splitSentences(this.rawBuffer);
    this.rawBuffer = tail;
    for (const rawSentence of sentences) {
      const cleaned = this.cleanCompleteText(rawSentence);
      if (!cleaned)
        continue;
      const sub = splitSentences(cleaned);
      for (const s of sub.sentences)
        this.capSentence(s, out);
      if (sub.tail.trim())
        this.capSentence(sub.tail, out);
    }
    if (!isFinal) {
      while (this.rawBuffer.length > this.maxChars && !hasOpenInlineConstruct(this.rawBuffer, this.maxChars)) {
        const cleaned = this.cleanCompleteText(this.rawBuffer);
        if (cleaned.length <= this.maxChars) {
          this.rawBuffer = cleaned;
          break;
        }
        const [head, rest] = cutHead(cleaned, this.maxChars);
        if (!head)
          break;
        this.rawBuffer = rest;
        const t = sanitizeForTts(head).trim();
        if (t && !SKIP_PREFIX.test(t))
          out.push(t);
      }
      return;
    }
    if (this.rawBuffer) {
      const cleaned = this.cleanCompleteText(this.rawBuffer);
      this.rawBuffer = "";
      if (cleaned) {
        const sub = splitSentences(cleaned);
        for (const s of sub.sentences)
          this.capSentence(s, out);
        if (sub.tail.trim())
          this.capSentence(sub.tail, out);
      }
    }
  }
  /** Feed a raw streaming delta and return all completed sentences. */
  feed(chunk) {
    if (!chunk)
      return [];
    const noFrontmatter = this.frontmatter.read(chunk);
    const noFence = noFrontmatter ? this.dropFences(noFrontmatter) : "";
    const noMath = noFence ? this.dropBlockMath(noFence) : "";
    const noTable = noMath ? this.filterTables(noMath) : "";
    if (!noTable)
      return [];
    this.rawBuffer += noTable;
    const out = [];
    this.drainRawBuffer(out, false);
    return out;
  }
  /** Flush remaining buffered text at end-of-stream and reset internal state. */
  flush() {
    let tailRaw = this.frontmatter.read("", true);
    this.frontmatter = new LeadingFrontmatter();
    if (this.hangChars) {
      if (this.fenceChar !== null)
        this.fenced += this.hangChars;
      else
        tailRaw += this.hangChars;
      this.hangChars = "";
    }
    if (this.hangDollar) {
      if (this.inMath)
        this.mathBuf += this.hangDollar;
      else
        tailRaw += this.hangDollar;
      this.hangDollar = "";
    }
    if (this.inMath) {
      tailRaw += this.mathBuf;
      this.inMath = false;
      this.mathBuf = "";
    }
    if (tailRaw) {
      const filtered = this.filterTables(tailRaw);
      if (filtered)
        this.rawBuffer += filtered;
    }
    const trailingTable = this.flushTableState();
    if (trailingTable)
      this.rawBuffer += trailingTable;
    if (this.fenceChar !== null) {
      const restored = this.fenced.replace(FENCE_LANG_PREFIX_RE, "");
      this.rawBuffer += restored;
      this.fenceChar = null;
      this.fenced = "";
    }
    const out = [];
    this.drainRawBuffer(out, true);
    this.rawBuffer = "";
    return out;
  }
};

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/asr-replacements.js
var UTF8_ENCODER = new TextEncoder();
var ASCII_WORD = /[A-Za-z0-9]/;
var escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function compilePattern(heard) {
  const trimmedStr = heard.replace(/\s+/g, " ").trim();
  const chars = [...trimmedStr];
  if (chars.length === 0)
    return null;
  let body = "";
  let prev = "";
  let spaced = false;
  for (const ch of chars) {
    if (ch === " ") {
      spaced = true;
      continue;
    }
    if (prev && (spaced || ASCII_WORD.test(prev) !== ASCII_WORD.test(ch)))
      body += "\\s*";
    body += escapeRegExp(ch);
    prev = ch;
    spaced = false;
  }
  const first = chars[0];
  const last = chars[chars.length - 1];
  const requireLeftBound = ASCII_WORD.test(first);
  const tail = ASCII_WORD.test(last) ? "(?![A-Za-z0-9])" : "";
  return { pattern: `${body}${tail}`, requireLeftBound };
}
function createAsrReplacer(rules, onHit) {
  const entries = [];
  rules.forEach((rule, ruleIndex) => {
    if (!rule.to)
      return;
    for (const heard of rule.from) {
      const compiled = compilePattern(heard);
      if (!compiled)
        continue;
      const compact = heard.replace(/\s+/g, "");
      entries.push({
        pattern: compiled.pattern,
        key: compact.toLowerCase(),
        to: rule.to,
        length: [...compact].length,
        ruleIndex,
        requireLeftBound: compiled.requireLeftBound
      });
    }
  });
  if (entries.length === 0)
    return (text) => text;
  entries.sort((a, b) => b.length - a.length);
  const targets = /* @__PURE__ */ new Map();
  for (const e of entries) {
    if (!targets.has(e.key)) {
      targets.set(e.key, {
        to: e.to,
        ruleIndex: e.ruleIndex,
        requireLeftBound: e.requireLeftBound
      });
    }
  }
  const source = entries.map((e) => `(?:${e.pattern})`).join("|");
  return (text, countHit = true) => {
    if (!text)
      return text;
    const regex = new RegExp(source, "giu");
    let out = "";
    let cursor = 0;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const match = m[0];
      const offset = m.index;
      if (match.length === 0) {
        regex.lastIndex = offset + 1;
        continue;
      }
      const hit = targets.get(match.replace(/\s+/g, "").toLowerCase());
      if (!hit) {
        regex.lastIndex = offset + 1;
        continue;
      }
      if (hit.requireLeftBound && offset > 0 && ASCII_WORD.test(text[offset - 1])) {
        regex.lastIndex = offset + 1;
        continue;
      }
      out += text.slice(cursor, offset) + hit.to;
      if (onHit && countHit)
        onHit(hit.ruleIndex);
      cursor = offset + match.length;
      regex.lastIndex = cursor;
    }
    return cursor === 0 ? text : out + text.slice(cursor);
  };
}

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/emotion.js
var EMOTION_TAG_PATTERN = "<\\s*(break\\s+(?<ms>\\d+)\\s*ms|whisper|\\/whisper|laugh|sigh|emphasis)\\s*>";
var TAG_RE = new RegExp(EMOTION_TAG_PATTERN, "gi");
var STRIP_RE = new RegExp(EMOTION_TAG_PATTERN, "gi");
var MAX_BREAK_MS = 5e3;
var MAX_TOTAL_BREAK_MS = 1e4;
function stripEmotionTags(raw) {
  return String(raw).replace(STRIP_RE, " ");
}
function parseEmotionTags(raw) {
  const input = String(raw);
  const out = [];
  let buf = "";
  let whisper = false;
  let pendingBreakMs = 0;
  let totalBreakMs = 0;
  let sawInlineTag = false;
  const appendText = (chunk) => {
    if (chunk.length === 0)
      return;
    if (sawInlineTag && /[A-Za-z0-9]$/.test(buf) && /^[A-Za-z0-9]/.test(chunk)) {
      buf += " ";
    }
    sawInlineTag = false;
    buf += chunk;
  };
  const flush = () => {
    const text = buf.trim();
    buf = "";
    sawInlineTag = false;
    if (text.length === 0)
      return;
    out.push({ text, whisper });
  };
  let lastEnd = 0;
  for (const m of input.matchAll(TAG_RE)) {
    const idx = m.index ?? 0;
    appendText(input.slice(lastEnd, idx));
    lastEnd = idx + m[0].length;
    const tag = (m[1] ?? "").toLowerCase().trim();
    if (tag.startsWith("break")) {
      const rawMs = Number(m.groups?.ms ?? 0);
      if (!Number.isFinite(rawMs) || rawMs <= 0) {
        sawInlineTag = true;
        continue;
      }
      const remaining = Math.max(0, MAX_TOTAL_BREAK_MS - totalBreakMs);
      const ms = Math.min(rawMs, MAX_BREAK_MS, remaining);
      if (ms <= 0) {
        if (buf.trim().length > 0)
          flush();
        continue;
      }
      totalBreakMs += ms;
      if (buf.trim().length > 0) {
        flush();
      }
      const last = out[out.length - 1];
      if (last) {
        last.preBreakMs = (last.preBreakMs ?? 0) + ms;
      } else {
        pendingBreakMs += ms;
      }
    } else if (tag === "whisper") {
      flush();
      whisper = true;
    } else if (tag === "/whisper") {
      flush();
      whisper = false;
    } else {
      sawInlineTag = true;
    }
  }
  appendText(input.slice(lastEnd));
  flush();
  if (pendingBreakMs > 0) {
    const first = out[0];
    if (first) {
      first.preBreakMs = (first.preBreakMs ?? 0) + pendingBreakMs;
    }
    pendingBreakMs = 0;
  }
  if (whisper) {
    for (const seg of out)
      seg.whisper = false;
  }
  return out;
}
var ANY_EMOTION_CUE_RE = new RegExp(EMOTION_TAG_PATTERN, "i");

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/redact.js
var PREFIXED = [
  { re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, to: "$1<redacted>" },
  { re: /\b(Basic\s+)[A-Za-z0-9+/=-]{8,}/gi, to: "$1<redacted>" },
  { re: /\b((?:api[-_]?key|x-api-key)\s*[:=]\s*)[A-Za-z0-9._~+/=-]{8,}/gi, to: "$1<redacted>" },
  { re: /(https?:\/\/)([^:@/\s]+:[^@/\s]+)(@)/gi, to: "$1<redacted>$3" },
  { re: /([?&](?:api[_-]?key|access_token|token|key)=)([^&\s#]+)/gi, to: "$1<redacted>" },
  // Matches both complete JSON string values and values truncated before the closing quote.
  {
    re: /("(?:[a-zA-Z0-9_-]*?(?:api[_-]?key|token|secret|password))"\s*:\s*")([^"\\]{6,})("|$)/gi,
    to: "$1<redacted>$3"
  }
];
var BARE = [
  /\bsk-(?:proj|live|test|ant)-[A-Za-z0-9._-]{8,}/g,
  /\bsk[-_][A-Za-z0-9._-]{8,}/g,
  /\bgsk_[A-Za-z0-9._-]{8,}/g,
  /\brk_(?:live|test)_[A-Za-z0-9._-]{8,}/g,
  /\bAIza[A-Za-z0-9._-]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9_]{10,}/g,
  // Mixed-case + digit high-entropy token (>=20 chars); excludes 64-hex SHA256 digests and '/' paths.
  /\b(?![0-9a-fA-F]{64}\b)(?=[A-Za-z0-9+=_-]*[A-Z])(?=[A-Za-z0-9+=_-]*[a-z])(?=[A-Za-z0-9+=_-]*[0-9])[A-Za-z0-9+=_-]{20,}\b/g,
  // 32-hex keys (MD5-shaped secrets); 64-hex SHA256 digests remain intact.
  /\b[0-9a-f]{32}\b/gi
];
function coerceText(value) {
  if (typeof value === "string")
    return value;
  if (value === null || value === void 0)
    return "";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Error)
    return value.message;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}
function redactSecrets(text) {
  let out = coerceText(text);
  for (const { re, to } of PREFIXED)
    out = out.replace(re, to);
  for (const re of BARE)
    out = out.replace(re, "<redacted>");
  return out;
}

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/engine-kind.js
var LOCAL_TTS_ENGINE_KINDS = ["system", "vits-wasm", "kokoro-daemon"];
var CLOUD_TTS_ENGINE_KINDS = ["openai-compat", "mimo"];
function isLocalTtsEngine(value) {
  return LOCAL_TTS_ENGINE_KINDS.includes(value);
}
function isCloudTtsEngine(value) {
  return CLOUD_TTS_ENGINE_KINDS.includes(value);
}
function usesBilingualSample(value) {
  return value === "kokoro-daemon" || value === "openai-compat" || value === "mimo";
}

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/voice-catalog.js
var MIMO_DEFAULT_BASE_URL = "https://api.xiaomimimo.com/v1";
var MIMO_DEFAULT_MODEL = "mimo-v2.5-tts";
var MIMO_DEFAULT_VOICE = "mimo_default";
var VITS_SPEAKERS = [
  { name: "suyingxue", sid: 0, zh: "\u7D20\u6620\u96EA", en: "Su Yingxue", gender: "F" },
  { name: "gunian", sid: 1, zh: "\u987E\u5FF5", en: "Gu Nian", gender: "M" },
  { name: "fushiyu", sid: 2, zh: "\u5085\u65AF\u9047", en: "Fu Siyu", gender: "F" },
  { name: "bingjiao", sid: 3, zh: "\u51B0\u5A07", en: "Bing Jiao", gender: "M" },
  { name: "bazong", sid: 4, zh: "\u9738\u603B", en: "Ba Zong", gender: "M" }
];
var KOKORO_F0 = [
  224,
  189,
  154,
  261,
  226,
  222,
  220,
  229,
  198,
  186,
  212,
  293,
  233,
  161,
  247,
  207,
  218,
  216,
  220,
  238,
  242,
  229,
  198,
  286,
  211,
  190,
  264,
  261,
  226,
  147,
  216,
  240,
  233,
  188,
  222,
  247,
  253,
  270,
  276,
  276,
  279,
  320,
  247,
  296,
  276,
  235,
  139,
  240,
  282,
  282,
  238,
  226,
  273,
  216,
  286,
  270,
  198,
  179,
  117,
  130,
  114,
  128,
  108,
  106,
  122,
  136,
  190,
  112,
  108,
  128,
  131,
  111,
  110,
  132,
  138,
  189,
  137,
  148,
  151,
  127,
  135,
  111,
  138,
  114,
  125,
  158,
  128,
  156,
  132,
  162,
  131,
  136,
  142,
  124,
  129,
  136,
  126,
  135,
  161,
  150,
  124,
  104,
  124
];
var KOKORO_NAMED = {
  48: { name: "zf_xiaobei", zh: "\u5C0F\u5317", en: "Xiaobei" },
  49: { name: "zf_xiaoni", zh: "\u5C0F\u59AE", en: "Xiaoni" },
  50: { name: "zf_xiaoxiao", zh: "\u5C0F\u5C0F", en: "Xiaoxiao" },
  51: { name: "zf_xiaoyi", zh: "\u5C0F\u827A", en: "Xiaoyi" }
};
var KOKORO_PINNED = [62, 68, 75, 76];
var KOKORO_VOICES = [
  ...KOKORO_PINNED.map((sid) => ({ name: KOKORO_NAMED[sid]?.name ?? String(sid), sid })),
  ...KOKORO_F0.map((_, sid) => ({ name: KOKORO_NAMED[sid]?.name ?? String(sid), sid })).filter((v) => !KOKORO_PINNED.includes(v.sid))
];
var SILICONFLOW_SYSTEM_VOICES = [
  "alex",
  "benjamin",
  "charles",
  "david",
  "anna",
  "bella",
  "claire",
  "diana"
];
var OPENAI_API_VOICES = [
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "fable",
  "marin",
  "cedar",
  "nova",
  "onyx",
  "sage",
  "shimmer"
];
var TTS_OPENAI_PRESETS = {
  "siliconflow-cosyvoice2": {
    id: "siliconflow-cosyvoice2",
    label: "SiliconFlow \xB7 CosyVoice2",
    region: "cn",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "FunAudioLLM/CosyVoice2-0.5B",
    voice: "FunAudioLLM/CosyVoice2-0.5B:alex",
    voices: SILICONFLOW_SYSTEM_VOICES.map((v) => `FunAudioLLM/CosyVoice2-0.5B:${v}`),
    requiresKey: true
  },
  "siliconflow-fish": {
    id: "siliconflow-fish",
    label: "SiliconFlow \xB7 Fish Speech 1.5",
    region: "cn",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "fishaudio/fish-speech-1.5",
    voice: "fishaudio/fish-speech-1.5:anna",
    voices: SILICONFLOW_SYSTEM_VOICES.map((v) => `fishaudio/fish-speech-1.5:${v}`),
    requiresKey: true
  },
  "openrouter-openai": {
    id: "openrouter-openai",
    label: "OpenRouter \xB7 GPT-4o Mini TTS",
    region: "global",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o-mini-tts-2025-12-15",
    voice: "alloy",
    voices: [...OPENAI_API_VOICES],
    requiresKey: true
  },
  "openai-official": {
    id: "openai-official",
    label: "OpenAI \xB7 GPT-4o Mini TTS",
    region: "global",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini-tts",
    voice: "marin",
    voices: [...OPENAI_API_VOICES],
    requiresKey: true
  },
  "groq-playai": {
    id: "groq-playai",
    label: "Groq \xB7 PlayAI TTS",
    region: "global",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "playai-tts",
    voice: "Fritz-PlayAI",
    voices: ["Fritz-PlayAI"],
    requiresKey: true
  },
  "selfhosted-kokoro": {
    id: "selfhosted-kokoro",
    label: "Self-hosted \xB7 Kokoro-FastAPI",
    region: "local",
    baseUrl: "http://127.0.0.1:8880/v1",
    model: "kokoro",
    voice: "zf_xiaobei",
    voices: ["zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi"],
    requiresKey: false
  },
  "selfhosted-vllm": {
    id: "selfhosted-vllm",
    label: "Self-hosted \xB7 vLLM-Omni",
    region: "local",
    baseUrl: "http://127.0.0.1:8000/v1",
    model: "tts-1",
    voice: "default",
    voices: ["default"],
    requiresKey: false
  }
};

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/http-stream.js
var UTF8_DECODER = new TextDecoder("utf-8");
function toError(reason, fallbackMessage = "aborted") {
  if (reason instanceof Error) {
    return reason;
  }
  if (typeof reason === "string" && reason.length > 0) {
    return new Error(reason);
  }
  return new Error(fallbackMessage);
}
function raceAbort(promise, signal) {
  if (signal.aborted) {
    return Promise.reject(toError(signal.reason));
  }
  return new Promise((resolve, reject2) => {
    const onAbort = () => {
      reject2(toError(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then((val) => {
      signal.removeEventListener("abort", onAbort);
      resolve(val);
    }, (err) => {
      signal.removeEventListener("abort", onAbort);
      reject2(toError(err, "request failed"));
    });
  });
}
async function readBoundedStreamBytes(res, maxBytes, signal, createTooLargeError) {
  const declaredLen = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel().catch(() => void 0);
    throw createTooLargeError();
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const ab = await raceAbort(res.arrayBuffer(), signal);
    if (ab.byteLength > maxBytes) {
      throw createTooLargeError();
    }
    return new Uint8Array(ab);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (; ; ) {
      const { done, value } = await raceAbort(reader.read(), signal);
      if (done)
        break;
      if (!value || value.byteLength === 0)
        continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => void 0);
        throw createTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
async function readRedactedHttpErrorMessage(res, maxErrorBytes, maxMessageChars, signal) {
  const prefix = `HTTP ${res.status}`;
  try {
    let rawText = "";
    if (!res.body || typeof res.body.getReader !== "function") {
      const ab = await raceAbort(res.arrayBuffer(), signal);
      rawText = UTF8_DECODER.decode(new Uint8Array(ab, 0, Math.min(ab.byteLength, maxErrorBytes)));
    } else {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (total < maxErrorBytes) {
          const { done, value } = await raceAbort(reader.read(), signal);
          if (done || !value)
            break;
          const take = Math.min(value.byteLength, maxErrorBytes - total);
          if (take > 0) {
            chunks.push(value.subarray(0, take));
            total += take;
          }
          if (total >= maxErrorBytes) {
            await reader.cancel().catch(() => void 0);
          }
        }
      } finally {
        reader.releaseLock();
      }
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      rawText = UTF8_DECODER.decode(merged);
    }
    const redacted = redactSecrets(rawText).replace(/\s+/g, " ").trim();
    if (!redacted)
      return prefix;
    return `${prefix}: ${redacted}`.slice(0, maxMessageChars);
  } catch {
    return prefix;
  }
}

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/llm-router.js
var LlmRouterError = class extends Error {
  code;
  status;
  constructor(code, message, status) {
    super(message);
    this.name = "LlmRouterError";
    this.code = code;
    this.status = status;
  }
};
var p = (id, label, protocol, defaultBaseUrl, defaultModel, requiresKey) => ({ id, label, protocol, defaultBaseUrl, defaultModel, requiresKey });
var LLM_PRESETS = {
  deepseek: p("deepseek", "DeepSeek", "openai-compat", "https://api.deepseek.com/v1", "deepseek-chat", true),
  "dashscope-qwen": p("dashscope-qwen", "DashScope (Qwen)", "openai-compat", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus", true),
  "volcengine-doubao": p("volcengine-doubao", "Volcengine Ark (Doubao)", "openai-compat", "https://ark.cn-beijing.volces.com/api/v3", "doubao-seed-1-6-250615", true),
  "moonshot-kimi": p("moonshot-kimi", "Moonshot (Kimi)", "openai-compat", "https://api.moonshot.cn/v1", "moonshot-v1-8k", true),
  siliconflow: p("siliconflow", "SiliconFlow", "openai-compat", "https://api.siliconflow.cn/v1", "Qwen/Qwen2.5-7B-Instruct", true),
  openrouter: p("openrouter", "OpenRouter", "openai-compat", "https://openrouter.ai/api/v1", "openai/gpt-4o-mini", true),
  openai: p("openai", "OpenAI", "openai-compat", "https://api.openai.com/v1", "gpt-4o-mini", true),
  anthropic: p("anthropic", "Anthropic", "anthropic-messages", "https://api.anthropic.com/v1", "claude-sonnet-4-5", true),
  ollama: p("ollama", "Ollama (Local)", "openai-compat", "http://127.0.0.1:11434/v1", "qwen2.5:7b", false),
  lmstudio: p("lmstudio", "LM Studio (Local)", "openai-compat", "http://127.0.0.1:1234/v1", "local-model", false),
  custom: p("custom", "Custom", "openai-compat", "", "", false)
};
var MAX_ERROR_BYTES = 8 * 1024;
var MAX_FALLBACK_CONTENT_LENGTH = 1024 * 1024;
function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1")
    return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return Boolean(m && Number(m[1]) <= 255 && Number(m[2]) <= 255 && Number(m[3]) <= 255);
}
function parseHttpUrl(rawUrl, code, label) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed)
    throw new LlmRouterError(code, `${label} is required`);
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new LlmRouterError(code, `${label} is not a valid URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new LlmRouterError(code, `${label} must use http or https`);
  if (url.username || url.password)
    throw new LlmRouterError(code, `${label} must not include embedded credentials`);
  return url;
}
function validateEndpointUrl(rawUrl) {
  const url = parseHttpUrl(rawUrl, "bad_url", "baseUrl");
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname))
    throw new LlmRouterError("bad_url", "plaintext http is only permitted for loopback hosts");
  return url;
}
var CORRECTION_PREAMBLE_RE = /^(?:以下是|这是|已|文本)?(?:修正|纠正|更正|纠错)|^(?:here(?:'s| is) (?:the |an |a )?|i have |text after )?(?:corrected|correction)\b/i;
var CORRECTION_FILLER_WORDS = "\u5F53\u7136\u53EF\u4EE5|\u5F53\u7136|\u597D\u5427|\u597D\u7684?|\u884C\u5427|\u884C|\u662F\u7684|\u55EF|\u6536\u5230|\u660E\u767D\u4E86|\u77E5\u9053\u4E86|Thank you|Of course|Got it|OK|Okay|Sure|Certainly|Alright|Understood|Hello|Hi|Yes|Thanks";
var CORRECTION_FILLER_PREFIX_RE = new RegExp(`^(?:(?:${CORRECTION_FILLER_WORDS})(?:\\s*[,\uFF0C\u3001:\uFF1A.\u3002!\uFF01?\uFF1F)\uFF09]|\\s))+`, "i");
var CORRECTION_PURE_FILLER_RE = new RegExp(`^(?:(?:${CORRECTION_FILLER_WORDS})(?:\\s*[,\uFF0C\u3001:\uFF1A.\u3002!\uFF01?\uFF1F)\uFF09]\\s*|\\s+))*(?:${CORRECTION_FILLER_WORDS})\\s*$`, "i");
var CORRECTION_MIN_SIMILARITY = 0.45;
var SIMILARITY_MAX_CHARS = 1500;
function normalizedSimilarity(a, b) {
  const norm = (s) => Array.from(s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, ""));
  const x = norm(a);
  const y = norm(b);
  const n = Math.max(x.length, y.length);
  if (n === 0 || n > SIMILARITY_MAX_CHARS)
    return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[y.length] / n;
}
function correctionSystem(lang) {
  return lang === "en" ? "You are a speech-recognition corrector. Make only minimal fixes: correct typos/homophones and punctuation, preserving original meaning and style. Do not rewrite, add content, or answer questions. Output only the corrected text." : "\u4F60\u662F\u4E2D\u6587\u8BED\u97F3\u8BC6\u522B\u7EA0\u9519\u5668\u3002\u8BF7\u53EA\u505A\u6700\u5C0F\u4FEE\u6B63\uFF1A\u6539\u9519\u522B\u5B57/\u540C\u97F3\u5B57\u3001\u8865\u6807\u70B9\uFF0C\u4FDD\u6301\u539F\u610F\u4E0E\u53E3\u8BED\u98CE\u683C\uFF1B\u4E0D\u8981\u6539\u5199\u3001\u8865\u5145\u6216\u56DE\u7B54\u95EE\u9898\u3002\u53EA\u8F93\u51FA\u4FEE\u6B63\u540E\u7684\u6587\u672C\uFF0C\u4E0D\u8981\u4EFB\u4F55\u89E3\u91CA\u3002";
}
function applyCorrectionGuards(original, candidate) {
  const trimmed = String(original ?? "").trim();
  if (!trimmed)
    return original;
  const corrected = String(candidate ?? "").trim();
  if (!corrected)
    return original;
  if (corrected.length > Math.max(trimmed.length * 3, trimmed.length + 24))
    return original;
  if (normalizedSimilarity(trimmed, corrected) < CORRECTION_MIN_SIMILARITY)
    return original;
  if (CORRECTION_PREAMBLE_RE.test(corrected))
    return original;
  let noFiller = corrected;
  for (; ; ) {
    const next = noFiller.replace(CORRECTION_FILLER_PREFIX_RE, "").trimStart();
    const after = CORRECTION_PURE_FILLER_RE.test(next) ? "" : next;
    if (after === noFiller)
      break;
    noFiller = after;
  }
  if (noFiller !== corrected && (noFiller === "" || CORRECTION_PREAMBLE_RE.test(noFiller)))
    return original;
  return corrected;
}

// node_modules/.pnpm/@voice-mode+core@file+vendor+voice-mode-core-0.1.0.tgz/node_modules/@voice-mode/core/dist/tts-engines.js
var MAX_AUDIO_BYTES = 16 * 1024 * 1024;
var MAX_MIMO_JSON_BYTES = 24 * 1024 * 1024;
var MAX_TTS_ERROR_BYTES = 8 * 1024;
var UTF8_DECODER2 = new TextDecoder("utf-8");
var TtsProviderError = class extends Error {
  code;
  status;
  constructor(code, message, status) {
    super(redactSecrets(message));
    this.name = "TtsProviderError";
    this.code = code;
    if (status !== void 0) {
      this.status = status;
    }
  }
};
function sniffAudioMime(bytes, contentTypeHeader) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0)
    return null;
  if (bytes.byteLength >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 && bytes[8] === 87 && bytes[9] === 65 && bytes[10] === 86 && bytes[11] === 69) {
    return "audio/wav";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) {
    return "audio/mpeg";
  }
  if (bytes.byteLength >= 2 && bytes[0] === 255) {
    const b1 = bytes[1];
    if ((b1 & 224) === 224 && (b1 & 24) !== 8 && (b1 & 6) !== 0) {
      return "audio/mpeg";
    }
  }
  if (bytes.byteLength >= 4 && bytes[0] === 79 && bytes[1] === 103 && bytes[2] === 103 && bytes[3] === 83) {
    return "audio/ogg";
  }
  if (bytes.byteLength >= 4 && bytes[0] === 102 && bytes[1] === 76 && bytes[2] === 97 && bytes[3] === 67) {
    return "audio/flac";
  }
  if (bytes.byteLength >= 4 && bytes[0] === 26 && bytes[1] === 69 && bytes[2] === 223 && bytes[3] === 163) {
    return "audio/webm";
  }
  if (bytes.byteLength >= 8 && bytes[4] === 102 && bytes[5] === 116 && bytes[6] === 121 && bytes[7] === 112) {
    return "audio/mp4";
  }
  if (!contentTypeHeader || typeof contentTypeHeader !== "string")
    return null;
  const mediaType = (contentTypeHeader.split(";")[0] ?? "").trim().toLowerCase();
  if (!/^audio\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mediaType))
    return null;
  const prefix = UTF8_DECODER2.decode(bytes.subarray(0, 64)).trimStart();
  if (prefix.startsWith("<") || prefix.startsWith("{") || prefix.startsWith("[")) {
    return null;
  }
  return mediaType;
}
var B64_TABLE = (() => {
  const table = new Int8Array(128).fill(-1);
  const std = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < std.length; i += 1) {
    table[std.charCodeAt(i)] = i;
  }
  table[45] = 62;
  table[95] = 63;
  return table;
})();
function lookupB64(code) {
  if (code < 0 || code >= 128)
    return -1;
  return B64_TABLE[code];
}
function decodeBase64Strict(raw) {
  if (typeof raw !== "string") {
    throw new TtsProviderError("bad_audio_payload", "Base64 audio payload must be a string");
  }
  const clean = /[ \t\r\n]/.test(raw) ? raw.replace(/[ \t\r\n]+/g, "") : raw;
  if (clean.length === 0) {
    throw new TtsProviderError("bad_audio_payload", "Base64 audio payload is empty");
  }
  let padCount = 0;
  while (padCount < clean.length && clean.charCodeAt(clean.length - 1 - padCount) === 61) {
    padCount += 1;
  }
  if (padCount > 2 || padCount > 0 && clean.length % 4 !== 0) {
    throw new TtsProviderError("bad_audio_payload", "Invalid base64 padding in audio payload");
  }
  const dataLen = clean.length - padCount;
  if (dataLen === 0 || dataLen % 4 === 1) {
    throw new TtsProviderError("bad_audio_payload", "Invalid base64 length in audio payload");
  }
  const fullQuads = Math.floor(dataLen / 4);
  const rem = dataLen % 4;
  const outLen = fullQuads * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  if (outLen === 0) {
    throw new TtsProviderError("bad_audio_payload", "Decoded audio payload is empty");
  }
  const out = new Uint8Array(outLen);
  let inPos = 0;
  let outPos = 0;
  for (let q = 0; q < fullQuads; q += 1) {
    const b0 = lookupB64(clean.charCodeAt(inPos));
    const b1 = lookupB64(clean.charCodeAt(inPos + 1));
    const b2 = lookupB64(clean.charCodeAt(inPos + 2));
    const b3 = lookupB64(clean.charCodeAt(inPos + 3));
    if ((b0 | b1 | b2 | b3) < 0) {
      throw new TtsProviderError("bad_audio_payload", "Corrupt base64 character in audio payload");
    }
    out[outPos] = b0 << 2 | b1 >> 4;
    out[outPos + 1] = (b1 & 15) << 4 | b2 >> 2;
    out[outPos + 2] = (b2 & 3) << 6 | b3;
    inPos += 4;
    outPos += 3;
  }
  if (rem === 2) {
    const b0 = lookupB64(clean.charCodeAt(inPos));
    const b1 = lookupB64(clean.charCodeAt(inPos + 1));
    if ((b0 | b1) < 0) {
      throw new TtsProviderError("bad_audio_payload", "Corrupt base64 character in audio payload");
    }
    out[outPos] = b0 << 2 | b1 >> 4;
  } else if (rem === 3) {
    const b0 = lookupB64(clean.charCodeAt(inPos));
    const b1 = lookupB64(clean.charCodeAt(inPos + 1));
    const b2 = lookupB64(clean.charCodeAt(inPos + 2));
    if ((b0 | b1 | b2) < 0) {
      throw new TtsProviderError("bad_audio_payload", "Corrupt base64 character in audio payload");
    }
    out[outPos] = b0 << 2 | b1 >> 4;
    out[outPos + 1] = (b1 & 15) << 4 | b2 >> 2;
  }
  return out;
}
function buildValidatedEndpoint(rawBaseUrl, suffix) {
  let url;
  try {
    url = validateEndpointUrl(rawBaseUrl);
  } catch (err) {
    throw new TtsProviderError("bad_url", err instanceof Error ? err.message : String(err));
  }
  const noSlash = url.pathname.replace(/\/+$/, "");
  const basePath = noSlash.endsWith(suffix) ? noSlash.slice(0, -suffix.length) : noSlash;
  url.pathname = `${basePath}${suffix}`;
  return {
    baseUrl: `${url.origin}${basePath}`,
    url: url.toString()
  };
}
function resolveSpeechEndpointUrl(baseUrl) {
  return buildValidatedEndpoint(baseUrl, "/audio/speech").url;
}

// src/asr-replacements.ts
var AsrReplacementSchema = z.object({
  from: z.array(z.string()).description('Spellings the recognizer produces, e.g. ["sakeena"]; case-insensitive, whitespace between Latin and CJK text ignored.'),
  to: z.string().description('The spelling you want, e.g. "Sakina".')
});
function createAsrReplacer2(rules, onHit) {
  return createAsrReplacer(rules, onHit);
}

// src/engine-kind.ts
var ENGINE_SPECS = [
  { kind: "vits", coreKind: "vits-wasm", enabled: true },
  { kind: "kokoro", coreKind: "kokoro-daemon", enabled: true },
  { kind: "edge", coreKind: null, enabled: true, cloud: true, thirdParty: false, bilingualSample: false },
  { kind: "openai", coreKind: "openai-compat", enabled: true },
  { kind: "mimo", coreKind: "mimo", enabled: true },
  // DeepSeek 官方云端 TTS（v1 默认引擎；鉴权与音色跟随 DSH 的 textToSpeech 服务）。
  { kind: "deepseek", coreKind: null, enabled: true, cloud: true, thirdParty: false, bilingualSample: true }
];
var ACTIVE_SPECS = ENGINE_SPECS.filter((s) => s.enabled);
var TTS_ENGINE_KINDS2 = ACTIVE_SPECS.map((s) => s.kind);
var CLOUD_ENGINE_KINDS = ACTIVE_SPECS.filter(isCloudSpec).map((s) => s.kind);
var LOCAL_ENGINE_KINDS = ACTIVE_SPECS.filter(isLocalSpec).map((s) => s.kind);
var RESERVED_TTS_ENGINE_KINDS = ENGINE_SPECS.filter((s) => !s.enabled).map(
  (s) => s.kind
);
function specOf(value) {
  return typeof value === "string" ? ENGINE_SPECS.find((s) => s.kind === value) : void 0;
}
function isCloudSpec(s) {
  return s.coreKind !== null ? isCloudTtsEngine(s.coreKind) : s.cloud === true;
}
function isLocalSpec(s) {
  if (s.coreKind !== null) return isLocalTtsEngine(s.coreKind);
  return s.cloud === false;
}
function isBilingualSpec(s) {
  if (s.coreKind !== null) return usesBilingualSample(s.coreKind);
  return s.bilingualSample === true;
}
function asTtsEngineKind2(value) {
  return typeof value === "string" && ACTIVE_SPECS.some((s) => s.kind === value) ? value : "vits";
}
function isLocalEngine(value) {
  const s = specOf(value);
  return s ? isLocalSpec(s) : false;
}
function usesBilingualSample2(value) {
  const s = specOf(value);
  return s ? isBilingualSpec(s) : false;
}

// src/strings.ts
var en = {
  stateVoiceMode: "Voice Mode",
  ttsNoticeFail: "Read-aloud connection failed: retrying\u2026",
  ttsSkipNotice: "One sentence failed to read and was skipped (resend the message to retry)",
  ttsUnavailableNotice: "Read-aloud keeps failing: cloud TTS is unavailable. Try again later, or switch the read-aloud engine to local VITS / Kokoro in settings",
  replayLastLabel: "Replay last sentence",
  replayTurnLabel: "Replay last reply",
  versionMismatchNotice: "UI and host builds differ (UI {client} / host {host}): host-side fixes only apply after restarting dsh. Refresh the page first; if this persists, restart the host process",
  ttsProbeFail: "Read-aloud self-check failed: the cloud endpoint may have changed, or the network is down. Switch to local/another engine in settings, then run Self-test",
  enterFail: "Failed to enter voice mode",
  disabled: "Voice mode disabled (plugin enabled=false)",
  sendFailKept: "Send failed; text kept in draft",
  micDenied: "Microphone denied: allow mic access for this site",
  micBusy: "Microphone is in use by another program \u2014 close it and retry",
  micUnavailable: "Microphone unavailable",
  recognizing: "Recognizing\u2026",
  // UX-I1 联动态：纠错在途 / 纠错放弃回退 / 附和词忽略 / 语音按钮态文案。
  correctFixing: "Correcting\u2026",
  correctAbandoned: "Original text kept in draft",
  backchannelDropped: "Backchannel ignored, not sent",
  buttonLoading: "Loading\u2026",
  buttonListening: "Listening",
  holdToTalk: "Hold to talk",
  releaseToSend: "Release to send",
  entering: "Entering\u2026",
  voiceBtn: "Voice",
  ariaActive: "Voice mode active",
  ariaEnter: "Enter voice mode",
  ariaPendingCancelHint: "activate again to cancel",
  titleHold: "Hold-to-talk mode \xB7 hold mic or Ctrl to speak, release to send; Esc cancels, double-Esc exits",
  titleHoldMac: "Hold-to-talk mode \xB7 hold mic or \u2303 Control to speak, release to send; Esc cancels, double-Esc exits",
  titleToggle: "Continuous listening \xB7 hold and release Ctrl while speaking to send now; Esc stops playback, click or double-Esc exits",
  titleToggleMac: "Continuous listening \xB7 hold and release \u2303 Control while speaking to send now; Esc stops playback, click or double-Esc exits",
  titleOnce: "One-shot mode \xB7 speak once to auto-send, exits after the reply finishes reading; click or double-Esc to exit",
  titleEnter: "Enter voice mode",
  titleEnterHold: "Hold to talk: press and hold the mic directly to speak (release to send), or use the shortcut to enter",
  titleShortcutSuffix: " (shortcut: {keys})",
  titleShortcutComposerSuffix: " (shortcut: {keys}; in composer: {composerKeys})",
  loadingModel: "Loading model\u2026",
  listening: "Listening\u2026",
  thinking: "Thinking\u2026",
  barHold: "Hold to talk \xB7 hold the mic button or Ctrl to speak, release to send (Esc cancels)",
  barHoldMac: "Hold to talk \xB7 hold the mic button or \u2303 Control to speak, release to send (Esc cancels)",
  barHolding: "Recording \u2014 release to send (slide up or press Esc to cancel)",
  barOnce: "One-shot \xB7 speak your request; sends on pause and exits after reading",
  barListening: "Voice mode \xB7 listening\u2026",
  wakeWord: "Wake word",
  sayWake: 'Say "{wake}" to start',
  reading: "Reading aloud\u2026",
  readingManual: "Reading aloud \xB7 hold mic or Ctrl to interrupt",
  readingManualMac: "Reading aloud \xB7 hold mic or \u2303 Control to interrupt",
  recognitionFail: "Recognition failed, try again",
  holdTrimmedNotice: "Hold-to-talk exceeded about 48 s: only the last part was recognised (earlier audio was dropped)",
  utteranceTooLong: "That utterance was too long (over the per-utterance limit, about a minute): skipped \u2014 please speak it again in shorter parts",
  interruptedNotice: "Playback interrupted \u2014 go ahead",
  senseDegradedNotice: "Final-pass model failed to load; temporarily using the backup recogniser (accuracy may drop slightly)",
  partialFail: "Live captions temporarily unavailable (recognition channel error, retrying)",
  detectFail: "Break-in detection temporarily unavailable (detect channel error, retrying)",
  sseReconnect: "State sync disconnected, reconnecting\u2026",
  diagCopy: "Copy diagnostics",
  diagCopied: "Diagnostics copied",
  diagCopyFailed: "Copy failed (clipboard rejected by browser)",
  sessionExpired: "Voice session expired, reconnecting\u2026",
  sessionExpiredFail: "Voice session reconnect failed; please re-enter voice mode",
  modelDownloadFail: "Model download failed ({file}): check network and re-enter voice mode",
  startFail: "Voice mode failed to start: {err}",
  holdDots: "Hold to talk\u2026",
  exit: "Exit",
  micMoreMenu: "Voice quick settings",
  configUnavailableNote: " (settings document not ready; retrying \u2014 the panel will appear when it is).",
  previewNameFirst: "Enter a voice ShortName first",
  previewDisabled: "Voice mode disabled (plugin enabled=false); preview unavailable",
  // 批 G 任务 6：本地 TTS 引擎未下载模型时禁用试听按钮 + 提示。
  previewModelMissing: "Download the local model first (see the engine status above)",
  previewModelLoading: "Local model is downloading \u2014 please wait",
  previewPlayFail: "Preview failed: cannot play this voice",
  previewAutoplay: "Autoplay blocked \u2014 click preview again",
  previewCheck: "Preview failed: check network or ShortName",
  previewRateLimited: "Preview too frequent \u2014 wait a few seconds (20/min limit)",
  previewTimeout: "Synthesis timed out: model still loading, retry in a few seconds",
  previewBtnTitle: "Preview voice (current rate)",
  synthesizing: "Synthesizing\u2026",
  preview: "Preview",
  // E1 online presets.
  openaiPresetLabel: "Online preset",
  descOpenaiPreset: "Pick a preset to auto-fill base URL and model (usually just enter the API key); choose Custom to enter your own URL/model, or Follow config file to use profile openaiTts values. Click Test read-aloud to test inline",
  presetCustom: "Follow the config file",
  presetCustomCustom: "Custom (fill below)",
  presetCustomHint: "With this selected, configure any OpenAI-compatible service in the Endpoint / Model / API key fields below",
  openaiAdvancedShow: "Custom endpoint / fallback API key",
  openaiAdvancedHide: "Hide advanced overrides",
  voiceServerDefaultOption: "Server default voice",
  presetCosy: "SiliconFlow \xB7 CosyVoice2",
  presetFish: "SiliconFlow \xB7 Fish Speech 1.5",
  presetCosyNote: "About $7.15 per million UTF-8 bytes, ~150ms; text goes to api.siliconflow.cn",
  presetFishNote: "About $15 per million UTF-8 bytes (billed per UTF-8 byte); text goes to api.siliconflow.cn",
  presetOpenrouter: "OpenRouter \xB7 OpenAI TTS",
  presetOpenrouterNote: "Billed through the selected model; text goes to openrouter.ai; OpenAI terms require disclosing that the voice is AI-generated",
  presetOpenaiOfficial: "OpenAI official \xB7 gpt-4o-mini-tts",
  presetOpenaiOfficialNote: "Billed at OpenAI list prices; text goes to api.openai.com; OpenAI terms require disclosing that the voice is AI-generated",
  presetGroq: "Groq \xB7 PlayAI TTS",
  presetGroqNote: "Billed at Groq prices; text goes to api.groq.com; English voices such as Fritz-PlayAI",
  presetSelfKokoro: "Self-hosted \xB7 Kokoro-FastAPI",
  presetSelfKokoroNote: "Local server (default 127.0.0.1:8880); no per-call fee; text stays on your network. You must deploy it first",
  presetSelfVllm: "Self-hosted \xB7 vLLM-Omni",
  presetSelfVllmNote: "Local server (default 127.0.0.1:8000); no per-call fee; text stays on your network. You must deploy it first",
  presetKeyNote: "After picking one, fill the API Key field below (the profile openaiTts.apiKey/apiKeys still work). The key stays on the host and is never sent back to the browser",
  presetKeySaved: "Saved (panel)",
  presetKeyFromConfig: "Configured (profile)",
  presetKeyMissing: "No key",
  presetDataMissing: "Preset data not loaded (host /presets unavailable): restart the host or reload the page",
  presetReload: "Reload presets",
  // 2026-11-19: online TTS is configurable from the settings card (URL/model/key), no profile YAML edit needed.
  openaiBaseUrlLabel: "Endpoint (base URL)",
  descOpenaiBaseUrl: "OpenAI-compatible endpoint, usually ending in /v1 (the plugin appends /audio/speech). Empty = use the preset or the profile openaiTts.baseUrl",
  openaiModelLabel: "Model",
  descOpenaiModel: "TTS model on that endpoint, e.g. gpt-4o-mini-tts or FunAudioLLM/CosyVoice2-0.5B. Empty = use the preset or the profile",
  openaiApiKeyLabel: "API key",
  descOpenaiApiKey: "The key stays on the host (0600 settings file); it is never sent back to the browser and never logged. Empty = use the profile openaiTts.apiKeys[preset]/apiKey; a value here overrides it",
  openaiApiKeysLabel: "Per-preset keys (follow the preset)",
  descOpenaiApiKeys: "One key per online preset: whichever preset is selected uses its own key. Empty entries fall back to the global key above, then the profile. Host-side only",
  mimoApiKeyLabel: "MiMo API key",
  descMimoApiKey: "Xiaomi MiMo key (sent as the api-key header, not Bearer). Host-side only; empty = use the profile mimoTts.apiKey",
  secretSaved: "Saved",
  secretFromConfig: "Configured (config file)",
  secretSaveFailed: "Save failed: the host did not accept it (check for policy restrictions)",
  secretKeep: "Saved (leave empty to keep)",
  secretClear: "Clear",
  secretClearing: "Clearing\u2026",
  secretHintBrowser: "Typed values go straight to the local host and are stored with 0600; never written to chat or logs",
  secretPlaceholderEmpty: "Paste the key (after saving only Saved is shown)",
  secretCleared: "Cleared",
  secretClearedConfigRemains: "Removed the key from settings; the config file (openaiTts/mimoTts) still has one and will keep using it",
  // P1-4 dictation-only preset.
  // P1-3 correction wordlist.
  replTitle: "Correction wordlist",
  replFromPh: "Misheard spellings, comma-separated",
  replToPh: "Wanted spelling",
  replAdd: "Add",
  replDelete: "Del",
  replEmpty: "No rules yet",
  replHits: "hits",
  replExport: "Export",
  replImport: "Import",
  replInvalid: "Invalid rule: non-empty from and to, comma-separate multiple spellings",
  replBadFile: "File is not a valid wordlist JSON (array [{from[], to}], max 200 rules)",
  replUnreadable: "The stored wordlist is unreadable or over the limit; editing is disabled to avoid overwriting it. Export a backup first, then import a new wordlist",
  replSaveFail: "Save failed (nothing was written); rules unchanged. Check whether the plugin is disabled or the settings store is read-only",
  replTooLarge: "Wordlist is too large (over ~12KB): reduce the number of rules or shorten the spellings",
  // P1-1 self-test: separate synthesis / playback verdicts.
  selftestTitle: "Test read-aloud",
  selftestHint: "Synthesize and play once: it speaks on success, and points to the engine, key or network on failure",
  selftestRun: "Test read-aloud",
  selftestRunning: "Testing\u2026",
  selftestSynth: "Synthesis",
  selftestPlay: "Playback",
  selftestOk: "OK",
  selftestFail: "Failed",
  selftestCheck: "Self-test failed: check network, engine status, or voice name",
  selftestTimeout: "Synthesis timed out: model still loading, retry self-test in a few seconds",
  selftestAutoplay: "Browser blocked autoplay \u2014 run self-test again",
  selftestRateLimited: "Preview requests are rate limited (20/min shared with Preview): wait a few seconds and run self-test again",
  selftestDisabled: "Voice mode is disabled (plugin enabled=false), so the self-test cannot run",
  switchToLocalTts: "Switch to local Kokoro (first use downloads ~109MB, then works offline)",
  custom: "Custom",
  voicePrev: "Previous voice",
  voiceNext: "Next voice",
  descVoice: "Edge cloud voices (auto-loads all Microsoft voices; common Chinese voices pinned on top; \u25C0\u25B6 or dropdown; custom ShortName allowed)",
  descVoiceLocal: "Local voice (vits, all 5 speakers listed; dropdown or \u25C0\u25B6; no custom needed)",
  descTtsEngine: "DeepSeek speech (default, through DSH text-to-speech, billed per character) / Edge cloud (text sent to Microsoft) / local VITS / local Kokoro / OpenAI-compatible server / Xiaomi MiMo. Other engines use their own path and model download only when selected.",
  engineVits: "Local VITS",
  engineKokoro: "Local Kokoro",
  engineEdge: "Edge cloud",
  engineOpenai: "OpenAI-compatible",
  engineMimo: "Xiaomi MiMo",
  engineDeepSeek: "DeepSeek speech",
  descVoiceOpenai: "Pick the online preset above first, then pick a voice from that service list below; for a custom endpoint, empty means the server default voice. A typed value overrides the list",
  descVoiceMimo: "MiMo preset voice id (empty = mimoTts.voice from the config, default mimo_default). Presets: mimo_default, Mia, Chloe, Milo, Dean, plus four Chinese-named voices (Bingtang/Moli/Suda/Baihua) \u2014 enter them by their native Chinese names as listed on the MiMo docs",
  engineRemoteDown: "server unavailable",
  errMimoKeyMissing: "MiMo API key is not configured: enter it in this settings card or set mimoTts.apiKey in the profile",
  engineUnavailableShort: "Unavailable",
  errOpenaiConfigMissing: "Endpoint is not configured yet: pick a provider under Online preset (usually only the key is needed), or choose Custom and fill the endpoint and model",
  engineMissingKey: "API key missing",
  rowInfo: "Details",
  voiceDefaultOption: "Default ({name})",
  voiceCurrentOption: "Current ({name})",
  segInput: "Voice input",
  segReadAloud: "Read aloud",
  segDisplay: "Display & interaction",
  segAdvanced: "Advanced",
  segListLabel: "Settings sections",
  segTuning: "Tuning & troubleshooting",
  segReplacements: "Corrections",
  errApiKeyMissingHint: "Read-aloud requires an API key: fill the key above and click Test read-aloud, or switch to a local engine",
  ttsKeyMissingNotice: "Online read-aloud has no API key: recognition and captions work, but speech will fail. Fill the key under Settings \u2192 Voice mode, or switch to Edge / local VITS / Kokoro",
  ttsProbeAuthFail: "The service rejected read-aloud (usually a missing or invalid API key): fill or update the key under Settings \u2192 Voice mode, or switch to a local engine",
  previewAuth: "The server rejected authentication: API key missing or invalid",
  errRemoteTts: "The TTS server is unreachable, failing or too slow; the local fallback reads aloud meanwhile if one is configured",
  descVoiceKokoro: "Kokoro zh-en voices (103; \u25C0\u25B6 to cycle; 48-51 named Chinese, others numbered with measured gender; mixed zh-en supported)",
  descRate: "Speech rate (0.5 slow \u2013 2.0 fast, 1.1 default; more compact replies)",
  descInterrupt: "Interrupt sensitivity (0 high \u22480.3 s confirm / 1 medium \u22480.2 s / 2 low \u22480.1 s, most responsive); lower = higher barrier = harder to interrupt",
  descBargeIn: "Barge-in mode (detect: auto-probe native echo cancellation and switch playback to hold-to-interrupt when inactive \u2014 default; auto: force interrupt by speaking \u2014 headphones/quiet; manual: recommended for speakers \u2014 speak directly or say the wake word when idle, and hold mic/Ctrl to interrupt while the agent is playing so speaker echo never self-interrupts)",
  bargeInDetect: "Auto-detect",
  bargeInAuto: "Auto",
  bargeInManual: "Manual",
  descEchoGate: "Echo gate threshold (dB, default 6): auto barge-in requires the residual to exceed the echo floor by this value. With the native browser AEC active, this gate is idle; it kicks in as a fallback in Safari or environments without native AEC (e.g. some headphones). Raise (8-10) if speaker echo still interrupts, lower (3-4) if hard to interrupt",
  descShortcut: "Shortcut to enter/exit voice mode (e.g. Ctrl+Shift+V; empty disables it, mic button only; avoid browser-reserved combos like Ctrl+W/N/T)",
  vadDetected: "VAD speech",
  aecOff: "Native AEC off",
  aecOffHint: "Native echo cancellation is not active (speaker echo may self-interrupt); use headphones or Manual barge-in",
  // 批 7O（ADR-0006）：detect 模式第一级探测降级提示（英文）。
  bargeInDetectFallback: "Native echo cancellation is off: speak directly when idle, hold to interrupt playback",
  // R1 收尾（fix-client 直连 tk() 调用）：连续 3 次回声拒断的解释出口 + 快捷键非法停用提示。
  echoRejectHint: "Strong echo detected \u2014 barge-in is limited by echo protection. Use headphones or switch to manual barge-in",
  shortcutInvalid: "Invalid shortcut, disabled. Fix it in settings (e.g. Ctrl+Shift+V); leave empty to use the mic button only",
  descComposerShortcut: "Shortcut to toggle voice mode while the composer has focus (default Alt/Option+Enter)",
  composerShortcutLabel: "Enter / exit voice mode (in composer)",
  shortcutRecord: "Record",
  shortcutRecording: "Press a key combo\u2026",
  shortcutCancel: "Cancel",
  shortcutNeedModifier: "At least one modifier is required",
  shortcutUnsupportedKey: "Only letters, digits, Enter, Space and Tab are supported",
  shortcutPlaceholder: "Click Record, then press a combo",
  shortcutReset: "Reset shortcuts",
  shortcutNote: "Alt/Option+Enter toggles inside the composer; Cmd / Ctrl / Alt / Shift combos are supported; leaving it empty means mic button only. While recording, Backspace clears and Esc cancels; avoid browser-reserved combos (Cmd+W / T / N / L). Changes apply immediately.",
  secShortcut: "Shortcut",
  elapsedHint: "Current voice session duration",
  botLevelsHint: "AI playback level (blue bar = TTS playback, green bar = microphone)",
  interruptConfirm: "interrupt confirm",
  sev0: "0 high",
  sev1: "1 medium",
  sev2: "2 low",
  // 数值单位（设置卡片「当前生效值」用：中文汉字单位、英文国际缩写，避免「1500 ms」直出）
  unitMs: "ms",
  unitMin: "min",
  unitDb: "dB",
  descSilence: "Silence pause before a sentence is committed (default 1500 ms; at least 250 ms of speech required, guards against noise triggers)",
  descIdle: "Auto-exit voice mode after idle minutes (default 5; a 30-second countdown warning appears before exit)",
  descModelHost: "ASR model download source (official source / mirror, or any custom URL)",
  descAutoSend: "Auto-send once quiet (consecutive segments join into one message; off = draft only; holding Ctrl while speaking sends immediately; in hold mode, releasing sends)",
  // 批 7N 重做 5/5：clarify that toggling takes effect on next session entry (not the current one).
  descAutoResume: "Auto-resume voice mode when switching back to the last voice session (default off; takes effect on next session entry \u2014 auto-enters voice mode and restores the last session; when disabled, you must press Ctrl+Shift+V to re-enter)",
  descSpokenFormat: "Inject spoken-format prompt into voice replies (colloquial, short sentences, no Markdown; default on, live)",
  descSenseVoice: "Local ASR backend only: use SenseVoice finalization (punctuation and ITN; downloads about 228 MB). Off by default; the DeepSeek backend never uses this model.",
  recognizingSec: "Recognizing\u2026 {sec}s",
  descToolBeep: "Tool-call beep (default off): beep when the agent is thinking/calling tools; keep off if it annoys you",
  descSenseITN: "SenseVoice number/date/format normalization (default on; turn off to keep raw spoken form)",
  descCaptionFontSize: "Caption font size (Small 12 / Standard 14 / Large 18 / X-Large 24 px; default Small matches current behavior)",
  descCaptionMaxWidth: "Caption width (50vw / 70vw / 90vw; default 70vw; capped at 30vh height so multi-line 24px never overlaps the input box)",
  captionSizeS: "S",
  captionSizeM: "M",
  captionSizeL: "L",
  captionSizeXL: "XL",
  captionWidth50: "Narrow",
  captionWidth70: "Medium",
  captionWidth90: "Wide",
  skipReading: "Skip this sentence",
  captionHistoryOpen: "History ({count})",
  captionHistoryHide: "Collapse",
  captionDismiss: "Close captions",
  tabSwitchFlushedNotice: "Speech before tab switch was finalized into draft",
  sessionSwitchFlushedNotice: "Speech from previous session saved; restores to draft on return",
  ttsRetryingNotice: "Retrying read-aloud ({attempt}/{max})\u2026",
  tabPreemptedNotice: "Voice mode was taken over by another tab",
  firstUseToggle: "Speak directly \u2014 pauses commit and send; speak or hold the mic to interrupt replies",
  firstUseHold: "Hold the mic button or Ctrl to speak, release to send; press Esc or slide up to cancel",
  firstUseHoldMac: "Hold the mic button or \u2303 Control (Ctrl, not \u2318 Command) to speak, release to send; Esc cancels",
  firstUseOnce: "Speak one request \u2014 it sends after a pause and exits once the reply finishes reading",
  firstUseWake: 'Say the wake word "{wake}" to start speaking (or say it together with your request)',
  modeInlineToggle: "Speak directly after entering \u2014 pauses auto-send; hold and release Ctrl while speaking to send now",
  modeInlineToggleMac: "Speak directly after entering \u2014 pauses auto-send; hold and release \u2303 Control while speaking to send now",
  modeInlineHold: "Hold the mic directly from idle, or enter voice mode and hold Ctrl to speak, release to send, Esc to cancel",
  modeInlineHoldMac: "Hold the mic directly from idle, or enter voice mode and hold \u2303 Control (not \u2318 Command) to speak, release to send, Esc to cancel",
  modeInlineOnce: "Speak one request to auto-send; exits voice mode automatically once the reply finishes reading",
  bargeInInlineDetect: "Probes native echo cancellation: speak to interrupt when active; switches to hold-to-interrupt on open speakers",
  bargeInInlineAuto: "Speak directly to interrupt playback (recommended with headphones or in quiet rooms)",
  bargeInInlineManual: "Best for speakers: speak normally when idle; hold mic or Ctrl during playback to interrupt without echo false triggers",
  bargeInInlineManualMac: "Best for speakers: speak normally when idle; hold mic or \u2303 Control during playback to interrupt without echo false triggers",
  shortcutBuiltInNote: "Built-in keys: hold Ctrl to speak in Hold-to-talk (release sends); hold and release Ctrl in Continuous mode to send now; Esc stops playback/cancels, double-Esc exits.",
  shortcutBuiltInNoteMac: "Built-in keys (Mac): hold \u2303 Control (not \u2318 Command) to speak in Hold-to-talk; hold and release \u2303 Control in Continuous mode to send now; Esc stops/cancels, double-Esc exits.",
  descBackchannelYield: 'When the user says a short answer like "mm-hmm/right" while the agent is reading aloud, yield automatically (skip the current TTS sentence + drop frames for 1.5s; if the user really wants to speak, the existing hardBreak takes over; off = no yielding, behavior matches before this change). Only triggers in hold-to-talk mode: in continuous-listening mode speech is not recognized during playback (speaking is treated as an interrupt)',
  // Issue #15 batch 1 / ADR-0012: barge-in speech salvage.
  descBargeInSalvage: "When you speak to interrupt while the agent is reading aloud, keep what you said from speech onset to break confirmation and merge it into recognition (fixes swallowed break-in speech; off = discard pre-break audio; recommended off only on speakers without echo cancellation)",
  descAsrReplacements: 'User correction wordlist (JSON array [{from:["misheard"],to:"wanted"}], rewritten after transcription; add/remove and import/export in the settings card. The number after each rule is its hit count since the last apply)',
  descLlmCorrect: "Before sending, run one LLM pass over the whole transcribed text (typos/homophones/punctuation only, meaning preserved; requires a default model configured in the host \u2014 otherwise the original text is sent as-is). On = one extra correction round trip per message: usually under 1 second, at most ~10 seconds; at most 10 times per minute \u2014 when voice mode is off or the limit is hit, the original text is sent. Failed or abnormal output also falls back to the original text",
  descYieldMs: "How long (ms) to drop frames after a yield trigger (500-3000, default 1500; within the window the existing hardBreak takes over if the user really wants to speak; auto-resume after the window expires). Hold-to-talk mode only, during playback",
  descMode: "Interaction mode (toggle: continuous listen + auto-send / hold: press to talk / once: one utterance, then exit after the reply is read aloud)",
  modeToggle: "Continuous listening",
  modeHold: "Hold to talk",
  modeOnce: "One-shot",
  stopReading: "Stop reading",
  readAloudLabel: "Auto read-aloud",
  readAloudVoice: "Voice targets",
  readAloudAlways: "Always (all sessions)",
  readAloudOff: "Off (default)",
  descReadAloud: "Automatically read model replies: Off (default) = only the hotline_speak tool speaks; Voice targets = replies in sessions that received voice messages; Always = read model replies in every session.",
  showCaptionsLabel: "Caption overlay",
  descShowCaptions: "Show a floating caption of the current sentence while reading aloud",
  showStatusBarLabel: "Status bar",
  descShowStatusBar: "Show the voice status bar above the composer (waveform, transcript, timer, notices, exit); when off, state shows only on the mic button",
  descWakeWord: 'Wake word (default off; e.g. "Hey D"): recognition starts only after you say it, to avoid accidental triggers. You may say it together with your command ("Hey D, check the weather" \u2014 the wake word is stripped and never sent); it must be repeated after each utterance split or barge-in; inactive in hold-to-talk mode (in manual barge-in or when detect falls back to manual, the wake word still works when idle while playback requires holding mic/Ctrl to interrupt). Fault-tolerant matching (homophones / leading fillers); 3-4 characters recommended; not a dedicated KWS engine \u2014 noisy environments may delay or falsely trigger',
  wakePlaceholder: "e.g. Hey D",
  settingsCardDesc: "DeepSeek recognition and synthesis, local KWS wake words, browser playback; settings save automatically.",
  settingsEffectiveNote: "Settings apply immediately after saving; local ASR and wake-word models download and load lazily when needed. Wake words, the default target, and notices are pushed to open DSH pages right away.",
  effectivePending: "{count} change(s) will apply next time you enter voice mode: {items}",
  valueOn: "On",
  valueOff: "Off",
  valueQuoted: '"{value}"',
  effectiveItem: "{label} (currently effective: {value})",
  effectiveItemSep: ", ",
  configUnavailable: "Configuration unavailable",
  telUtteranceEnd: "end",
  telEndpoint: "endpoint",
  telSubmitted: "submit",
  telFinalReady: "final ready",
  telFirstTokenLabel: "1st token",
  telFirstSentence: "1st sentence",
  telFirstChunk: "1st chunk",
  telFirstPlayed: "1st audio",
  modelsTitle: "Voice models",
  modelsDisabled: "off (enable in settings)",
  modelStreamingAsr: "Streaming ASR",
  modelVad: "Endpoint VAD",
  modelSense: "Finalize",
  modelsReady: "Ready",
  modelsDownloading: "{file} {percent}%",
  modelsFail: "Download failed (auto-retry in {sec}s)",
  modelsMissing: "not downloaded",
  modelsRetry: "Retry",
  modelsRetrying: "Retrying\u2026",
  modelsRetryHint: "Click to retry now after switching mirror or a failure",
  modelsHint: "Live download state; failures auto-backoff 60s. After switching the mirror, click Retry to take effect immediately; npm run prefetch pre-downloads.",
  modelActionFailed: "Action did not take effect: the host rejected it (retry later or check host logs)",
  engineLoading: "loading\u2026",
  engineReady: "ready",
  engineError: "failed",
  errKokoroNeedsNode: "Local Kokoro cannot run directly inside the official desktop app (Electron): install Node.js >= 18 on PATH (or set HOTLINE_NODE to its path), or switch the read-aloud engine to Edge / local VITS.",
  ttsModelsMissing: "local models missing",
  ttsDownload: "Download",
  ttsDelete: "Delete",
  ttsDownloading: "Downloading\u2026",
  ttsDeleting: "Deleting\u2026",
  ttsDownloadHint: "Download this engine's local model; becomes ready immediately after",
  dataFlowHint: "Data flow: ASR recognition defaults to DeepSeek cloud via DSH and loads locally only with the local backend or fallback enabled; TTS playback depends on engine (deepseek=DeepSeek cloud, edge=Microsoft cloud, openai/mimo=third-party cloud, vits/kokoro=local)",
  ttsDeleteHint: "Delete local models (frees space; auto re-downloads on next use)",
  kokoroModelInt8: "int8 (default)",
  kokoroModelFp32: "fp32 (better quality)",
  descKokoroModel: "Kokoro model precision: int8 is smaller/faster (CPU server or low bandwidth; default); fp32 sounds better but ~311MB and slower (GPU or large memory). Both share the same 103 voices; switches live.",
  secRead: "Reading & voice",
  secInterrupt: "Interrupt & silence",
  secInteraction: "Interaction",
  secRecognition: "Recognition & speech",
  secModel: "Model & mirror",
  telTotal: "total",
  // 字段标题（Row 标题）：settings-form 经 tr(`${name}Label`) 取值，zh/en 均为正式文案。
  senseITNLabel: "Inverse text normalization",
  captionFontSizeLabel: "Caption size",
  captionMaxWidthLabel: "Caption width",
  backchannelYieldLabel: "Short-reply yielding",
  // Issue #15 batch 1 / ADR-0012: barge-in speech salvage (row title key).
  bargeInSalvageLabel: "Barge-in speech salvage",
  llmCorrectLabel: "LLM correction",
  // Yield window (row title key).
  yieldMsLabel: "Yield window",
  // 批 G 任务 2：空闲预警 + 退出提示文案。
  idleWarn30s: "Auto-exit in 30 seconds (adjustable in settings)",
  idleTimeoutQuit: "Idle timeout \u2014 voice mode auto-exited (adjustable in settings)",
  // 批 G 任务 1：Number 校验红框 + clamp 提示。
  numberInvalid: "Invalid number",
  numberClamped: "Auto-clamped to {value}",
  // 批 H 任务 4：autoResume 关 + 切回上次语音会话时的引导提示（5s 后自动清）。
  // 批 7N 重做 2/5：明确「自动恢复」=「自动进入语音模式 + 恢复上次会话」。
  autoResumeHint: '"Auto-resume" = when enabled, switching back to your last voice session auto-enters voice mode and restores the session; when disabled, press Ctrl+Shift+V to re-enter',
  // —— i18n completion (field labels / voice descriptors / error-code copy / preview categories) ——
  ttsEngineLabel: "Read-aloud engine",
  kokoroModelLabel: "Kokoro model precision",
  voiceLabel: "Voice",
  rateLabel: "Speed",
  interruptLevelLabel: "Interrupt sensitivity",
  bargeInModeLabel: "Interrupt mode",
  echoGateDbLabel: "Echo gate",
  modeLabel: "Interaction mode",
  shortcutLabel: "Enter / exit voice mode (app-wide)",
  wakeWordLabel: "Wake word",
  toolBeepLabel: "Tool-call beep",
  autoSendLabel: "Auto-send",
  autoResumeLabel: "Auto-resume",
  senseVoiceLabel: "Re-transcribe on finalize",
  spokenFormatLabel: "Spoken-style prompt",
  silenceMsLabel: "Silence pause",
  idleTimeoutMinutesLabel: "Idle timeout",
  modelHostLabel: "Model mirror",
  genderFemale: "Female",
  genderMale: "Male",
  genderNeutral: "Neutral",
  accentMandarin: "Mandarin",
  accentNortheast: "Northeastern",
  accentShaanxi: "Shaanxi",
  accentCantonese: "Cantonese",
  accentTaiwan: "Taiwanese Mandarin",
  accentEnglish: "English",
  styleDeep: "Deep",
  styleRich: "Rich",
  styleClear: "Clear",
  styleMagnetic: "Magnetic",
  voiceKokoroPopularMale: "Popular male",
  voiceKokoroChineseFemale: "Chinese female",
  voiceKokoroMale: "Male",
  voiceKokoroFemale: "Female",
  voiceKokoroGeneric: "Voice",
  hostOfficial: "Official",
  hostMirror: "Mirror (CN)",
  engineBadgeDeepSeek: "DeepSeek cloud TTS",
  engineBadgeCloud: "Edge cloud TTS",
  engineBadgeRemote: "Third-party cloud TTS",
  engineBadgeLocal: "Local TTS",
  errRateLimited: "Too many requests \u2014 try again shortly",
  errUnknownSession: "Voice session expired \u2014 re-enter voice mode",
  errForbidden: "Request denied (local access only, or origin mismatch)",
  errBadRequest: "Invalid request",
  errMethodNotAllowed: "Request method not allowed",
  errEngineNotActive: "That read-aloud engine is not active",
  errModelDownload: "Model download failed \u2014 check your network",
  errTooManyStreams: "Too many voice connections \u2014 close other voice tabs and retry",
  errTooLarge: "Request too large",
  errInternal: "Server error \u2014 please retry shortly",
  previewNetwork: "Preview failed: network unreachable (Edge cloud needs the Microsoft speech service) \u2014 check your network or proxy",
  previewEngine: "Preview failed: engine not ready (local model downloading, init failed, or worker crashed) \u2014 retry later or check TTS status in settings",
  previewText: "Preview failed: the engine produced empty audio (voice and language may not match) \u2014 pick another voice",
  voiceHintChineseVoice: "Note: this is a Chinese voice. For English replies, pick an English voice (en-\u2026) from the list.",
  voiceHintEnglishVoice: "Note: this is an English voice and reads Chinese replies poorly. For Chinese conversations, pick a Chinese voice (zh-\u2026).",
  descAsrBackend: "Recognition backend: deepseek uses DSH DeepSeek cloud recognition (default; whole-utterance, billed by audio duration); local uses the local streaming ASR (downloads models).",
  descAllowLocalFallback: "Fall back to local ASR when DeepSeek recognition fails (default off; local models download and load only after a failure).",
  descBackgroundListening: "Always-on standby listening (default off): keeps listening even outside voice mode. With wake words configured, you can start a conversation from any DSH page by saying a wake word. When off, exiting voice mode or closing all DSH pages stops listening.",
  descFollowUpWindow: "Follow-up window after a wake word or a sent voice message, during which you can speak directly without another wake word (ms, default 10000).",
  descPreviewMs: "How long to show the final transcript on a focused DSH page before auto-sending (ms, default 2000; 0 sends immediately). Press Esc during the wait to cancel sending.",
  descInterruptMode: "Interrupt mode: open interrupts as soon as you speak (default); hold interrupts only while Ctrl is held; off disables open-mic interruption (Ctrl push-to-talk and the wake word still stop playback).",
  descRunningMessageMode: "How a voice message is delivered while the agent is running: steer puts it in the next step (default; does not abort the current step); queue waits for the current turn; cancel aborts the current turn before sending.",
  descWakeNames: "Wake words: the name is the wake word. Users and agents can register names and bind them to one or more sessions. User edits to type, bindings, or deletion are not overridden by agent registration.",
  descDefaultTargetSession: "Default target session for voice messages that did not match a wake word. Entering voice mode sets it to the current session; switching the visible page does not change it.",
  secWake: "Wake words & target",
  wakeNamesLabel: "Wake words and bindings",
  wakeBindHint: "Check the sessions that receive messages for this wake word; an exclusive name binds one session only.",
  wakeBindSep: ", ",
  wakeNoSessions: "(not bound)",
  wakeAdding: "Adding\u2026",
  defaultTargetSessionLabel: "Default target session",
  asrBackendLabel: "Recognition backend",
  allowLocalFallbackLabel: "Fall back to local on failure",
  backgroundListeningLabel: "Always-on standby listening",
  followUpWindowMsLabel: "Follow-up window",
  previewMsLabel: "Preview before sending",
  interruptModeLabel: "Interrupt mode",
  runningMessageModeLabel: "Voice message while running",
  wakeNamePlaceholder: "Chinese wake word (for example xiao ai tong xue)",
  wakeTypeExclusive: "Exclusive",
  wakeTypeGroup: "Group",
  wakeBindLabel: "Bound sessions",
  wakeAdd: "Add wake word",
  wakeDelete: "Delete",
  wakeEditBind: "Edit bindings",
  wakeSave: "Save",
  wakeCancel: "Cancel",
  wakeSourceUser: "User setting",
  wakeSourceAgent: "Agent registered",
  wakeEmpty: "No wake words yet. After you add one, the KWS model downloads in the background; shortcuts and hold-Ctrl still work without wake words.",
  wakeKwsIdle: "No wake words configured",
  wakeKwsLoading: "Preparing wake-word model\u2026",
  wakeKwsReady: "Wake-word model ready",
  wakeKwsError: "Wake-word model unavailable",
  wakeErrInvalid: "Invalid wake word: use 1-12 Chinese characters",
  wakeErrExists: "A wake word with this name already exists",
  wakeErrUnknown: "Wake word not found",
  wakeErrSessions: "Invalid session binding",
  wakeErrLimit: "Wake-word limit reached",
  wakeErrOov: "This wake word contains a pronunciation the KWS model does not support; choose another",
  wakeErrUnconvertible: "This word cannot be converted to pinyin; choose another",
  wakeErrGeneric: "Wake-word operation failed; try again shortly",
  asrBackendDeepSeek: "DeepSeek cloud (default)",
  asrBackendLocal: "Local streaming ASR",
  interruptOpen: "Interrupt as soon as you speak (default)",
  interruptHold: "Interrupt only while holding Ctrl",
  interruptOff: "Disable open-mic interruption",
  runningSteer: "steer (next step, default)",
  runningQueue: "queue (wait for the current turn)",
  runningCancel: "cancel (abort the current turn first)",
  deepseekVoiceNote: "DeepSeek synthesis follows the DSH read-aloud voice and rate (stella / tide; rate is fixed). Hotline voice and rate apply only to other engines.",
  defaultTargetNoneOption: "Not set",
  whisperNoPage: "No open DSH page can play speech",
  statusOff: "Voice mode off",
  statusStandby: "Waiting for a wake word",
  statusAwake: "Speak now",
  statusRecording: "Listening\u2026",
  statusRecordingPtt: "Listening\u2026 (release to send)",
  statusTranscribing: "Transcribing\u2026",
  statusSpeaking: "Speaking\u2026",
  statusPreview: "Ready to send",
  statusTarget: "Target: {target}",
  statusTargetNone: "No target session selected",
  statusWakeHint: "Say a wake word: {names}",
  statusKwsLoading: "Preparing wake-word model\u2026",
  statusKwsError: "Wake-word model unavailable",
  statusPttHint: "Hold Ctrl to talk",
  statusEscCancel: "Esc to cancel",
  statusExit: "Exit voice mode",
  statusStop: "Stop reading",
  micTitleOff: "Enter voice mode ({shortcut}); hold Ctrl to talk; right-click to choose a target",
  micTitleOn: "Exit voice mode ({shortcut}); hold Ctrl to talk",
  micTitleRecording: "Listening; release Ctrl to send, Esc to cancel",
  micTitleStandby: "Waiting for a wake word; say one or hold Ctrl",
  micTitleReading: "Speaking; start talking to interrupt or press Esc to stop",
  micTitleError: "Voice unavailable: {reason}",
  micAriaOff: "Enter voice mode",
  micAriaOn: "Exit voice mode",
  micAriaMenu: "Voice menu",
  targetMenuLabel: "Default target session",
  targetMenuCurrent: "Current session ({title})",
  targetMenuDefault: "Set as default target",
  targetMenuNone: "Not set",
  replayLast: "Replay last sentence",
  menuSettingsHint: "More options are in Settings \u2192 Voice Mode",
  previewWaiting: "Ready to send (auto-sends in {sec}s, Esc to cancel)",
  previewEscHint: "Press Esc to cancel sending",
  kwsModelDownloading: "Downloading wake-word model {percent}%",
  kwsModelReady: "Wake-word model ready",
  kwsModelIdle: "No wake words configured",
  kwsModelUnavailable: "Wake-word model unavailable",
  wakeNotConfiguredHint: "No wake words yet; add one in Settings or call hotline_register from an agent",
  noticeGeneric: "Action did not complete; try again shortly",
  noticeVoiceDisabled: "Voice is disabled (plugin enabled=false)",
  noticeUnknownTab: "The DSH page connection is missing or closed; refresh the page",
  noticeUnknownSession: "Session not found or no longer available",
  noticeRateLimited: "Too many actions \u2014 try again shortly",
  noticeBadRequest: "Invalid request",
  noticeForbidden: "Request denied (local access only or origin mismatch)",
  noticeNoSession: "No current session available",
  noticeEnterFailed: "Could not enter voice mode",
  noticeToggleFailed: "Could not toggle voice mode",
  noticeWakeNotBound: "This wake word is not bound to a session; edit it in Settings or register it again from an agent",
  noticeWakeUnknown: "Wake word is not registered",
  noticeNoTarget: "No target session available; choose a default target in the mic menu or Settings",
  noticeSendFailed: "Sending failed; check whether the target session still exists",
  noticeMicPermission: "Microphone permission denied \u2014 allow it in the browser address bar",
  noticeMicMissing: "No microphone found",
  noticeMicBusy: "Microphone is busy in another program",
  noticeMicError: "Microphone unavailable",
  noticeMicLost: "Microphone connection was lost",
  noticeAudioUploadFailed: "Audio upload failed; check the connection to the DSH host",
  noticeInterruptFailed: "Interrupt failed; try again",
  noticeNotListening: "Not listening; enter voice mode or enable always-on standby listening first",
  noticeNotFocused: "The DSH page must have focus for this action",
  noticeStopNeedsFocus: "Stopping playback requires a focused DSH page; in the background, speak or use a wake word",
  noticePttFailed: "Could not start push-to-talk",
  noticeSettingsFailed: "Failed to save settings",
  noticeTargetFailed: "Failed to set the default target",
  noticeEmptyText: "Nothing to speak",
  noticeNoPage: "No open DSH page is available for playback",
  noticeTtsUnavailable: "Speech synthesis is unavailable; check DSH read-aloud settings",
  noticeTtsSynthesisFailed: "Speech synthesis failed",
  noticePlaybackFailed: "Browser playback failed",
  noticeAborted: "Playback cancelled",
  noticeDisposed: "Speech service closed",
  noticeAsrLocalFallbackFailed: "Local ASR fallback failed",
  noticeKwsTokensUnavailable: "Wake-word model vocabulary unavailable; check the network and retry",
  speechErrAsrServiceMissing: "Speech recognition is unavailable; enable the DSH voice-input bundle",
  speechErrAsrProviderMissing: "DeepSeek recognition (deepseek-asr) is not registered",
  speechErrAsrSignInRequired: "DeepSeek speech recognition needs a DeepSeek sign-in or API key",
  speechErrAsrApiKeyInvalid: "The DeepSeek API key was rejected; check DSH credentials",
  speechErrAsrNotReady: "DeepSeek speech recognition is not ready; try again shortly",
  speechErrAsrConfigError: "DeepSeek speech recognition is misconfigured",
  speechErrAsrRateLimited: "Speech recognition is rate limited; try again shortly",
  speechErrAsrQuotaExceeded: "DeepSeek speech recognition quota or balance is exhausted",
  speechErrAsrServiceUnavailable: "DeepSeek speech recognition is unavailable",
  speechErrAsrServiceError: "Speech recognition failed; try again shortly",
  speechErrAsrTimeout: "Speech recognition timed out; try again",
  speechErrAsrInvalidAudio: "This recording could not be recognized; record again",
  speechErrAudioTooLong: "Recording exceeded the 120-second limit and was not transcribed",
  speechErrAsrAborted: "Speech recognition cancelled",
  speechErrAsrInternal: "Speech recognition internal error",
  speechErrTtsServiceMissing: "Speech synthesis is unavailable; enable the DSH read-aloud bundle",
  speechErrTtsProviderMissing: "DeepSeek synthesis (deepseek-tts) is not registered",
  speechErrTtsProviderMismatch: "DSH read-aloud is not using deepseek-tts; switch it back or choose another Hotline engine",
  speechErrTtsSignInRequired: "DeepSeek synthesis needs a DeepSeek sign-in or API key",
  speechErrTtsApiKeyInvalid: "The DeepSeek API key was rejected; check DSH credentials",
  speechErrTtsNotReady: "DeepSeek synthesis is not ready; try again shortly",
  speechErrTtsConfigError: "DeepSeek synthesis is misconfigured",
  speechErrTtsRateLimited: "Speech synthesis is rate limited; try again shortly",
  speechErrTtsQuotaExceeded: "DeepSeek speech synthesis quota or balance is exhausted",
  speechErrTtsServiceUnavailable: "DeepSeek speech synthesis is unavailable",
  speechErrTtsServiceError: "Speech synthesis failed; try again shortly",
  speechErrTtsTimeout: "Speech synthesis timed out; try again",
  speechErrTtsTextRejected: "The speech synthesis service rejected the text",
  speechErrTtsAborted: "Speech synthesis cancelled",
  speechErrTtsInternal: "Speech synthesis internal error"
};

// src/settings-schema.ts
var defaultModelCacheDir = () => process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "dsh-hotline", "models") : join(homedir(), ".cache", "dsh-hotline", "models");
var WakeNameEntrySchema = z2.object({
  name: z2.string().min(1).max(24).description("Chinese wake word; the name is also the keyword."),
  type: z2.union([z2.const("exclusive"), z2.const("group")]).default("exclusive"),
  sessions: z2.array(z2.string().min(1).max(128)).max(32).default([]),
  typeSource: z2.union([z2.const("user"), z2.const("agent")]).default("agent"),
  bindingSource: z2.union([z2.const("user"), z2.const("agent")]).default("agent")
});
var VOICE_SETTINGS_DEFAULTS = {
  ttsEngine: "deepseek",
  kokoroModel: "int8",
  voice: "zh-CN-XiaoxiaoNeural",
  rate: 1.1,
  silenceMs: 1500,
  modelHost: "",
  readAloud: "off",
  showCaptions: true,
  showStatusBar: true,
  echoGateDb: 6,
  shortcut: "Ctrl+Shift+V",
  composerShortcut: "Alt+Enter",
  spokenFormat: true,
  senseVoice: false,
  toolBeep: false,
  senseITN: true,
  captionFontSize: 0,
  captionMaxWidth: 1,
  backchannelYield: true,
  bargeInSalvage: true,
  llmCorrect: false,
  openaiPreset: "",
  openaiBaseUrl: "",
  openaiModel: "",
  openaiApiKey: "",
  openaiApiKeys: {},
  mimoApiKey: "",
  asrReplacements: [],
  yieldMs: 1500,
  asrBackend: "deepseek",
  allowLocalFallback: false,
  backgroundListening: false,
  followUpWindowMs: 1e4,
  previewMs: 2e3,
  interruptMode: "open",
  runningMessageMode: "steer",
  wakeNames: [],
  defaultTargetSession: ""
};
var DESC = {
  ttsEngine: en.descTtsEngine,
  kokoroModel: en.descKokoroModel,
  voice: en.descVoice,
  rate: en.descRate,
  silenceMs: en.descSilence,
  modelHost: en.descModelHost,
  readAloud: en.descReadAloud,
  showCaptions: en.descShowCaptions,
  showStatusBar: en.descShowStatusBar,
  composerShortcut: en.descComposerShortcut,
  echoGateDb: en.descEchoGate,
  shortcut: en.descShortcut,
  spokenFormat: en.descSpokenFormat,
  senseVoice: en.descSenseVoice,
  toolBeep: en.descToolBeep,
  senseITN: en.descSenseITN,
  captionFontSize: en.descCaptionFontSize,
  captionMaxWidth: en.descCaptionMaxWidth,
  backchannelYield: en.descBackchannelYield,
  bargeInSalvage: en.descBargeInSalvage,
  llmCorrect: en.descLlmCorrect,
  openaiPreset: en.descOpenaiPreset,
  openaiBaseUrl: en.descOpenaiBaseUrl,
  openaiModel: en.descOpenaiModel,
  openaiApiKey: en.descOpenaiApiKey,
  openaiApiKeys: en.descOpenaiApiKeys,
  mimoApiKey: en.descMimoApiKey,
  asrReplacements: en.descAsrReplacements,
  yieldMs: en.descYieldMs,
  asrBackend: en.descAsrBackend,
  allowLocalFallback: en.descAllowLocalFallback,
  backgroundListening: en.descBackgroundListening,
  followUpWindowMs: en.descFollowUpWindow,
  previewMs: en.descPreviewMs,
  interruptMode: en.descInterruptMode,
  runningMessageMode: en.descRunningMessageMode,
  wakeNames: en.descWakeNames,
  defaultTargetSession: en.descDefaultTargetSession
};
function createVoiceSettingsSchema(defs) {
  const d = { ...VOICE_SETTINGS_DEFAULTS, ...defs };
  return z2.object({
    ttsEngine: z2.union(TTS_ENGINE_KINDS2.map((k) => z2.const(k))).default(d.ttsEngine).description(DESC.ttsEngine),
    kokoroModel: z2.union([z2.const("int8"), z2.const("fp32")]).default(d.kokoroModel).description(DESC.kokoroModel),
    voice: z2.string().default(d.voice).description(DESC.voice),
    rate: z2.number().min(0.5).max(2).default(d.rate).description(DESC.rate),
    silenceMs: z2.number().min(500).max(3e4).default(d.silenceMs).description(DESC.silenceMs),
    modelHost: z2.string().default(d.modelHost).description(DESC.modelHost),
    readAloud: z2.union([z2.const("voice"), z2.const("always"), z2.const("off")]).default(d.readAloud).description(DESC.readAloud),
    showCaptions: z2.boolean().default(d.showCaptions).description(DESC.showCaptions),
    showStatusBar: z2.boolean().default(d.showStatusBar).description(DESC.showStatusBar),
    composerShortcut: z2.string().default(d.composerShortcut).description(DESC.composerShortcut),
    echoGateDb: z2.number().min(3).max(12).default(d.echoGateDb).description(DESC.echoGateDb),
    shortcut: z2.string().default(d.shortcut).description(DESC.shortcut),
    spokenFormat: z2.boolean().default(d.spokenFormat).description(DESC.spokenFormat),
    senseVoice: z2.boolean().default(d.senseVoice).description(DESC.senseVoice),
    toolBeep: z2.boolean().default(d.toolBeep).description(DESC.toolBeep),
    senseITN: z2.boolean().default(d.senseITN).description(DESC.senseITN),
    captionFontSize: z2.union([z2.const(0), z2.const(1), z2.const(2), z2.const(3)]).default(d.captionFontSize).description(DESC.captionFontSize),
    captionMaxWidth: z2.union([z2.const(0), z2.const(1), z2.const(2)]).default(d.captionMaxWidth).description(DESC.captionMaxWidth),
    backchannelYield: z2.boolean().default(d.backchannelYield).description(DESC.backchannelYield),
    bargeInSalvage: z2.boolean().default(d.bargeInSalvage).description(DESC.bargeInSalvage),
    llmCorrect: z2.boolean().default(d.llmCorrect).description(DESC.llmCorrect),
    openaiPreset: z2.string().default(d.openaiPreset).description(DESC.openaiPreset),
    openaiBaseUrl: z2.string().default(d.openaiBaseUrl).description(DESC.openaiBaseUrl),
    openaiModel: z2.string().default(d.openaiModel).description(DESC.openaiModel),
    openaiApiKey: z2.string().role("secret").default(d.openaiApiKey).description(DESC.openaiApiKey),
    openaiApiKeys: z2.dict(z2.string()).default(d.openaiApiKeys ?? {}).description(DESC.openaiApiKeys),
    mimoApiKey: z2.string().role("secret").default(d.mimoApiKey).description(DESC.mimoApiKey),
    asrReplacements: z2.array(AsrReplacementSchema).max(200).default(d.asrReplacements).description(DESC.asrReplacements),
    yieldMs: z2.number().min(500).max(3e3).default(d.yieldMs).description(DESC.yieldMs),
    asrBackend: z2.union([z2.const("deepseek"), z2.const("local")]).default(d.asrBackend).description(DESC.asrBackend),
    allowLocalFallback: z2.boolean().default(d.allowLocalFallback).description(DESC.allowLocalFallback),
    backgroundListening: z2.boolean().default(d.backgroundListening).description(DESC.backgroundListening),
    followUpWindowMs: z2.number().min(1e3).max(6e4).default(d.followUpWindowMs).description(DESC.followUpWindowMs),
    previewMs: z2.number().min(0).max(1e4).default(d.previewMs).description(DESC.previewMs),
    interruptMode: z2.union([z2.const("open"), z2.const("hold"), z2.const("off")]).default(d.interruptMode).description(DESC.interruptMode),
    runningMessageMode: z2.union([z2.const("steer"), z2.const("queue"), z2.const("cancel")]).default(d.runningMessageMode).description(DESC.runningMessageMode),
    wakeNames: z2.array(WakeNameEntrySchema).max(50).default(d.wakeNames).description(DESC.wakeNames),
    defaultTargetSession: z2.string().default(d.defaultTargetSession).description(DESC.defaultTargetSession)
  });
}
var VoiceSettingsSchema = createVoiceSettingsSchema();
var OpenAiTtsConfig = z2.object({
  baseUrl: z2.string().default("").description("API base URL, e.g. https://api.openai.com/v1, https://openrouter.ai/api/v1 or a self-hosted server."),
  apiKey: z2.string().role("secret").default("").description("Bearer key; leave empty for servers without auth."),
  apiKeys: z2.dict(z2.string().role("secret")).role("secret").default({}).description("Per-preset key override keyed by preset id (apiKeys[id] wins over apiKey)."),
  model: z2.string().default("").description("Model name sent to the server."),
  voice: z2.string().default("").description("Default voice name on the server (the voice setting overrides it)."),
  instructions: z2.string().default("").description("Optional style instructions for models that accept them."),
  responseFormat: z2.union([z2.const("mp3"), z2.const("wav")]).default("mp3"),
  timeoutMs: z2.number().min(1e3).max(6e4).default(8e3).description("Per-sentence timeout; slower counts as unavailable."),
  fallback: z2.union([z2.const("none"), z2.const("vits"), z2.const("kokoro")]).default("none").description("Local engine used while the server is unreachable or slow."),
  fallbackVoice: z2.string().default("").description("Voice for the fallback engine (empty = its default).")
});
var MimoTtsConfig = z2.object({
  apiKey: z2.string().role("secret").default("").description("MiMo API key (sent as the api-key header; never reuse another vendor key here)."),
  baseUrl: z2.string().default("https://api.xiaomimimo.com/v1").description("MiMo API base URL; defaults to the official endpoint."),
  model: z2.string().default("mimo-v2.5-tts").description("Model id: mimo-v2.5-tts / mimo-v2.5-tts-voicedesign / mimo-v2.5-tts-voiceclone."),
  voice: z2.string().default("mimo_default").description("Preset voice id (the voice setting overrides it)."),
  instructions: z2.string().default("").description("Natural-language style instruction (emotion, dialect, pace)."),
  responseFormat: z2.union([z2.const("wav"), z2.const("mp3")]).default("wav").description("Container format; raw pcm is not supported because it cannot be labelled with a decodable MIME."),
  timeoutMs: z2.number().min(1e3).max(6e4).default(8e3).description("Per-sentence timeout; slower counts as unavailable."),
  fallback: z2.union([z2.const("none"), z2.const("vits"), z2.const("kokoro")]).default("none").description("Local engine used while the server is unreachable or slow."),
  fallbackVoice: z2.string().default("").description("Voice for the fallback engine (empty = its default).")
});
var Config = z2.object({
  enabled: z2.boolean().default(true),
  cacheDir: z2.string().default(defaultModelCacheDir()),
  modelHost: z2.string().default("https://huggingface.co"),
  ttsEngine: z2.union(TTS_ENGINE_KINDS2.map((k) => z2.const(k))).default("deepseek"),
  openaiTts: OpenAiTtsConfig,
  mimoTts: MimoTtsConfig,
  kokoroModel: z2.union([z2.const("int8"), z2.const("fp32")]).default("int8"),
  allowLan: z2.boolean().default(false),
  asrReplacements: z2.array(AsrReplacementSchema).default([]),
  allowCustomModelHost: z2.boolean().default(false),
  voice: z2.string().default("zh-CN-XiaoxiaoNeural"),
  rate: z2.number().min(0.5).max(2).default(1.1),
  silenceMs: z2.number().min(500).max(3e4).default(1500),
  readAloud: z2.union([z2.const("voice"), z2.const("always"), z2.const("off")]).default("off"),
  showCaptions: z2.boolean().default(true),
  showStatusBar: z2.boolean().default(true),
  echoGateDb: z2.number().min(3).max(12).default(6),
  shortcut: z2.string().default("Ctrl+Shift+V"),
  composerShortcut: z2.string().default("Alt+Enter"),
  spokenFormat: z2.boolean().default(true),
  senseVoice: z2.boolean().default(false),
  toolBeep: z2.boolean().default(false),
  senseITN: z2.boolean().default(true),
  captionFontSize: z2.union([z2.const(0), z2.const(1), z2.const(2), z2.const(3)]).default(0),
  captionMaxWidth: z2.union([z2.const(0), z2.const(1), z2.const(2)]).default(1),
  backchannelYield: z2.boolean().default(true),
  llmCorrect: z2.boolean().default(false),
  bargeInSalvage: z2.boolean().default(true),
  yieldMs: z2.number().min(500).max(3e3).default(1500),
  asrBackend: z2.union([z2.const("deepseek"), z2.const("local")]).default("deepseek"),
  allowLocalFallback: z2.boolean().default(false),
  backgroundListening: z2.boolean().default(false),
  followUpWindowMs: z2.number().min(1e3).max(6e4).default(1e4),
  previewMs: z2.number().min(0).max(1e4).default(2e3),
  interruptMode: z2.union([z2.const("open"), z2.const("hold"), z2.const("off")]).default("open"),
  runningMessageMode: z2.union([z2.const("steer"), z2.const("queue"), z2.const("cancel")]).default("steer"),
  wakeNames: z2.array(WakeNameEntrySchema).default([]),
  defaultTargetSession: z2.string().default("")
});

// src/preview-errors.ts
var PREVIEW_NETWORK_PATTERN = /fetch failed|ECONN|ENOTFOUND|getaddrinfo|ETIMEDOUT|EAI_AGAIN|network|unreachable|socket hang up|aborted|WebSocket error/i;
var PREVIEW_AUTH_PATTERN = /HTTP 401|HTTP 403|unauthorized|invalid[ _-]?api[ _-]?key|incorrect api key|authentication failed|missing api key/i;
var PREVIEW_ENGINE_PATTERN = /model download|model verify|init failed|child exited|tts child|local TTS|prepare|sherpa|local Kokoro|closed|init cooldown/i;
var PREVIEW_TEXT_PATTERN = /empty or invalid audio|invalid audio|invalid text|too long|truncat|exceeds \d+ bytes|bad_payload|bad_audio|invalid base64|textual body/i;
function classifyPreviewError(msg) {
  if (PREVIEW_TEXT_PATTERN.test(msg)) return "text";
  if (PREVIEW_AUTH_PATTERN.test(msg)) return "auth";
  if (PREVIEW_NETWORK_PATTERN.test(msg)) return "network";
  if (PREVIEW_ENGINE_PATTERN.test(msg)) return "engine";
  return "unknown";
}
var PREVIEW_ERROR_CODES = {
  network: "preview_network",
  engine: "preview_engine",
  text: "preview_text",
  auth: "preview_auth",
  unknown: "preview_unknown"
};

// src/index.ts
import { join as join8 } from "node:path";
import { rm } from "node:fs/promises";

// src/asr-host.ts
import { statSync } from "node:fs";
import { join as join3 } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

// src/sense-worker.ts
import { parentPort, workerData } from "node:worker_threads";
function createSenseWorkerClient(worker) {
  let counter = 0;
  const pending = /* @__PURE__ */ new Map();
  let dead = false;
  const deathFns = /* @__PURE__ */ new Set();
  const die = () => {
    if (dead) return;
    dead = true;
    for (const fn of deathFns) {
      try {
        fn();
      } catch {
      }
    }
  };
  worker.on?.("message", (msg) => {
    const p2 = pending.get(msg?.id);
    if (!p2) return;
    pending.delete(msg.id);
    if (!msg.ok) {
      if (p2.op === "create") {
        p2.reject(new Error(msg.error ?? "sense worker create failed"));
      } else {
        p2.resolve(null);
      }
      return;
    }
    p2.resolve(p2.op === "create" ? true : msg.text ?? "");
  });
  worker.on?.("error", (e) => {
    die();
    const err = new Error("sense worker error: " + String(e?.message ?? e));
    for (const [, p2] of pending) p2.reject(err);
    pending.clear();
  });
  worker.on?.("exit", () => {
    die();
    const err = new Error("sense worker exited");
    for (const [, p2] of pending) p2.reject(err);
    pending.clear();
  });
  const request = (op, samples) => {
    if (dead) return Promise.reject(new Error("sense worker dead"));
    const id = counter++;
    return new Promise((resolve, reject2) => {
      pending.set(id, { op, resolve, reject: reject2 });
      const msg = { id, op };
      if (samples) msg.samples = samples;
      try {
        worker.postMessage(msg);
      } catch (e) {
        pending.delete(id);
        reject2(e instanceof Error ? e : new Error(String(e)));
      }
    });
  };
  return {
    request,
    onDeath(fn) {
      deathFns.add(fn);
    },
    terminate: async () => {
      dead = true;
      const err = new Error("sense worker terminated");
      for (const [, p2] of pending) p2.reject(err);
      pending.clear();
      try {
        await worker.terminate?.();
      } catch {
      }
    }
  };
}
function startSenseWorker(data) {
  const port = parentPort;
  if (!port) return;
  let recognizer = null;
  let sherpa = null;
  port.on("message", async (msg) => {
    try {
      if (msg.op === "create" || msg.op === "decode") {
        if (!sherpa) {
          sherpa = await import(data.sherpaModule);
        }
        if (!recognizer) {
          recognizer = sherpa.createOfflineRecognizer({
            featConfig: { sampleRate: 16e3, featureDim: 80 },
            modelConfig: {
              senseVoice: {
                model: data.modelDir + "/model.int8.onnx",
                language: data.language,
                useInverseTextNormalization: data.useITN
              },
              tokens: data.modelDir + "/tokens.txt",
              provider: "cpu",
              debug: 0
            }
          });
        }
        if (msg.op === "decode" && msg.samples) {
          const stream = recognizer.createStream();
          try {
            stream.acceptWaveform(16e3, msg.samples);
            recognizer.decode(stream);
            const text = recognizer.getResult(stream).text.trim();
            port.postMessage({ id: msg.id, ok: true, text });
          } finally {
            try {
              stream.free();
            } catch {
            }
          }
          return;
        }
        port.postMessage({ id: msg.id, ok: true, text: "" });
        return;
      }
      port.postMessage({ id: msg.id, ok: false, error: "unknown op: " + msg.op });
    } catch (e) {
      port.postMessage({ id: msg.id, ok: false, error: String(e) });
    }
  });
}
if (parentPort) {
  startSenseWorker(workerData);
}

// src/asr-host.ts
import sherpa_onnx from "sherpa-onnx";

// src/models.ts
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join as join2 } from "node:path";
var HOST_PRIMARY = "https://huggingface.co";
var HOST_FALLBACK = "https://hf-mirror.com";
var ALLOWED_MODEL_HOSTNAMES = ["huggingface.co", "hf.co", "hf-mirror.com"];
function validateModelHost(raw, allowCustomHost) {
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const hostname = u.hostname.toLowerCase();
  if (!ALLOWED_MODEL_HOSTNAMES.includes(hostname) && !allowCustomHost) {
    return null;
  }
  return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ""}`;
}
function redirectHostAllowed(finalUrl, allowCustomHost) {
  try {
    const u = new URL(finalUrl);
    if (u.protocol !== "https:") return false;
    const hostname = u.hostname.toLowerCase();
    if (allowCustomHost) return true;
    return hostname === "huggingface.co" || hostname.endsWith(".huggingface.co") || hostname === "hf.co" || hostname.endsWith(".hf.co") || hostname === "hf-mirror.com" || hostname.endsWith(".hf-mirror.com") || hostname === "modelscope.cn" || hostname.endsWith(".modelscope.cn");
  } catch {
    return false;
  }
}
var verifiedCache = /* @__PURE__ */ new Map();
var cacheKey = (st) => `${st.size}:${st.ino}:${st.ctimeMs}`;
async function sha256OfFile(path) {
  const hash = createHash("sha256");
  const { createReadStream } = await import("node:fs");
  await new Promise((resolve, reject2) => {
    const stream = createReadStream(path);
    stream.on("data", (c) => hash.update(c));
    stream.on("error", reject2);
    stream.on("end", () => resolve());
  });
  return hash.digest("hex");
}
var MODEL_FETCH_HEADERS_TIMEOUT_MS = 6e4;
var MODEL_BODY_IDLE_TIMEOUT_MS = 12e4;
function makeIdleWatch(ac, ms) {
  let t;
  let stopped = false;
  const stop = () => {
    stopped = true;
    clearTimeout(t);
    t = void 0;
  };
  const kick = () => {
    if (stopped) return;
    clearTimeout(t);
    t = setTimeout(() => ac.abort(new Error("model download idle timeout")), ms);
  };
  return { kick, stop };
}
async function pumpBodyToFile(opts) {
  const { body, partPath, append, ac, onChunk, onBytes } = opts;
  const reader = body.getReader();
  const sink = createWriteStream(partPath, append ? { flags: "a" } : {});
  let written = 0;
  let failed = false;
  let wakeDrain = null;
  await new Promise((resolve, reject2) => {
    sink.on("error", (e) => {
      if (failed) return;
      failed = true;
      ac.abort(e);
      wakeDrain?.();
      wakeDrain = null;
      void reader.cancel(e).catch(() => void 0);
      reject2(e);
    });
    sink.on("finish", () => resolve());
    void (async () => {
      try {
        for (; ; ) {
          if (failed) return;
          const { done, value } = await reader.read();
          if (done || failed) break;
          onChunk();
          written += value.byteLength;
          if (!sink.write(value)) {
            await new Promise((r) => {
              if (failed) {
                r();
                return;
              }
              wakeDrain = r;
              sink.once("drain", () => {
                wakeDrain = null;
                r();
              });
            });
            if (failed) return;
            onChunk();
          }
          onBytes?.(written);
        }
        if (!failed) sink.end();
      } catch (e) {
        if (!failed) {
          failed = true;
          sink.destroy(e);
          void reader.cancel(e).catch(() => void 0);
          reject2(e);
        }
      }
    })();
  });
  return written;
}
async function fetchWithHeadersTimeout(url, init, ac = new AbortController()) {
  const timer = setTimeout(() => ac.abort(new Error("model fetch headers timeout")), MODEL_FETCH_HEADERS_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}
async function ensureModelFile(opts) {
  const { repoDir, spec, primaryHost, broadcast } = opts;
  const localPath = join2(repoDir, spec.file);
  const partPath = `${localPath}.part`;
  const existing = await stat(localPath).catch(() => null);
  if (existing?.isFile()) {
    if (verifiedCache.get(localPath) === `${cacheKey(existing)}:${spec.sha256}`) return true;
    const ok = await sha256OfFile(localPath).catch(() => "") === spec.sha256;
    if (ok) {
      verifiedCache.set(localPath, `${cacheKey(existing)}:${spec.sha256}`);
      return true;
    }
    await unlink(localPath).catch(() => void 0);
  }
  await mkdir(join2(repoDir, spec.file.includes("/") ? spec.file.slice(0, spec.file.lastIndexOf("/")) : ""), {
    recursive: true
  }).catch(() => void 0);
  const explicitHosts = (opts.hosts ?? []).filter(Boolean);
  const hosts = [...new Set((explicitHosts.length > 0 ? explicitHosts : [primaryHost, HOST_PRIMARY, HOST_FALLBACK]).filter(Boolean))];
  let lastError = "no upstream reachable";
  for (const host of hosts) {
    if (opts.signal?.aborted) break;
    try {
      const done = await downloadVerified({ ...opts, host, partPath, localPath });
      if (done) return true;
    } catch (e) {
      lastError = String(e);
    }
  }
  if (opts.signal?.aborted) return false;
  if (lastError) console.warn(`[dsh-hotline] model download failed: ${spec.file}: ${lastError}`);
  broadcast("asr-error", { file: spec.file, reason: "checksum_or_download_failed" });
  return false;
}
async function downloadVerified(opts) {
  const { repo, spec, host, allowCustomHost, partPath, localPath, broadcast } = opts;
  const ac = new AbortController();
  const onAbort = () => ac.abort(opts.signal?.reason);
  if (opts.signal?.aborted) onAbort();
  else opts.signal?.addEventListener("abort", onAbort, { once: true });
  const idle = makeIdleWatch(ac, opts.idleTimeoutMs ?? MODEL_BODY_IDLE_TIMEOUT_MS);
  try {
    return await downloadBody();
  } finally {
    idle.stop();
    opts.signal?.removeEventListener("abort", onAbort);
  }
  async function downloadBody() {
    const url = `${host}/${repo}/resolve/${spec.revision ?? "main"}/${spec.file}`;
    const partSt = await stat(partPath).catch(() => null);
    const resumeFrom = partSt?.isFile() ? partSt.size : 0;
    const headers = { "user-agent": "dsh-hotline" };
    if (resumeFrom > 0) headers.range = `bytes=${resumeFrom}-`;
    const res = await fetchWithHeadersTimeout(url, { headers, redirect: "follow" }, ac);
    idle.kick();
    if (!redirectHostAllowed(res.url, allowCustomHost)) {
      await res.body?.cancel().catch(() => void 0);
      return false;
    }
    if (res.status === 416) {
      await res.body?.cancel().catch(() => void 0);
      if (await sha256OfFile(partPath).catch(() => "") === spec.sha256) {
        await rename(partPath, localPath);
        return true;
      }
      await unlink(partPath).catch(() => void 0);
      return false;
    }
    if (res.status !== 200 && res.status !== 206) {
      await res.body?.cancel().catch(() => void 0);
      return false;
    }
    const resume = res.status === 206 ? resumeFrom : 0;
    const total = Number(res.headers.get("content-length") ?? 0) + resume;
    const src = res.body;
    if (!src) return false;
    await pumpBodyToFile({
      body: src,
      partPath,
      append: resume > 0,
      ac,
      onChunk: () => idle.kick(),
      // I-2：收到字节即重置
      onBytes: (written) => {
        if (total > 0) {
          broadcast("asr-progress", {
            file: spec.file,
            percent: Math.min(100, Math.round((resume + written) / total * 100))
          });
        }
      }
    });
    idle.stop();
    const actual = await sha256OfFile(partPath).catch(() => "");
    if (actual !== spec.sha256) {
      await unlink(partPath).catch(() => void 0);
      return false;
    }
    await rename(partPath, localPath);
    const st = await stat(localPath).catch(() => null);
    if (st) verifiedCache.set(localPath, `${cacheKey(st)}:${spec.sha256}`);
    return true;
  }
}
function isSafeModelRel(rel, subdir) {
  if (!rel.startsWith(subdir + "/")) return false;
  if (rel.includes("\\") || rel.includes("\0")) return false;
  return !rel.split("/").some((seg) => seg === "" || seg === "." || seg === "..");
}
var TREE_MANIFEST = ".model-tree.json";
async function countTreeFiles(dir) {
  const ents = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return ents.filter((e) => e.isFile() && !e.name.endsWith(".part") && e.name !== TREE_MANIFEST).length;
}
async function treeCompleteLocally(repoDir, subdir, sentinel, minFiles) {
  const subRoot = join2(repoDir, subdir);
  const raw = await readFile(join2(subRoot, TREE_MANIFEST), "utf8").catch(() => null);
  if (raw !== null) {
    try {
      const m = JSON.parse(raw);
      const files = m.files ?? [];
      if (files.length > 0) {
        for (const f of files) {
          const st = await stat(join2(repoDir, f.rel)).catch(() => null);
          if (!st?.isFile() || st.size !== f.size) return false;
        }
        return true;
      }
    } catch {
    }
  }
  if (!sentinel || !minFiles) return false;
  if (!(await stat(join2(repoDir, sentinel)).catch(() => null))?.isFile()) return false;
  return await countTreeFiles(subRoot) >= minFiles;
}
async function ensureModelTree(opts) {
  const { repo, repoDir, subdir, primaryHost, allowCustomHost, broadcast } = opts;
  const hosts = [...new Set([primaryHost, HOST_PRIMARY, HOST_FALLBACK].filter(Boolean))];
  const subRoot = join2(repoDir, subdir);
  if (await treeCompleteLocally(repoDir, subdir, opts.sentinel, opts.minFiles)) return true;
  await mkdir(subRoot, { recursive: true }).catch(() => void 0);
  let tree = [];
  for (const host of hosts) {
    if (opts.signal?.aborted) break;
    const listAc = new AbortController();
    const onListAbort = () => listAc.abort(opts.signal?.reason);
    if (opts.signal?.aborted) onListAbort();
    else opts.signal?.addEventListener("abort", onListAbort, { once: true });
    const listIdle = makeIdleWatch(listAc, opts.idleTimeoutMs ?? MODEL_BODY_IDLE_TIMEOUT_MS);
    try {
      const res = await fetchWithHeadersTimeout(host + "/api/models/" + repo + "?blobs=true", {
        headers: { "user-agent": "dsh-hotline" }
      }, listAc);
      if (!redirectHostAllowed(res.url, allowCustomHost)) {
        await res.body?.cancel().catch(() => void 0);
        continue;
      }
      if (res.ok) {
        listIdle.kick();
        const j = await res.json();
        tree = (j.siblings ?? []).map((s) => s.rfilename ?? "").filter((f) => isSafeModelRel(f, subdir));
        if (tree.length > 0) break;
      } else {
        await res.body?.cancel().catch(() => void 0);
      }
    } catch {
      if (opts.signal?.aborted) break;
    } finally {
      listIdle.stop();
      opts.signal?.removeEventListener("abort", onListAbort);
    }
  }
  if (tree.length === 0) return false;
  let allOk = true;
  let done = 0;
  const queue = [...tree];
  const worker = async () => {
    for (; ; ) {
      const rel = queue.shift();
      if (rel === void 0) return;
      const localPath = join2(repoDir, rel);
      const partPath = localPath + ".part";
      const localSt = await stat(localPath).catch(() => null);
      if (localSt?.isFile() && localSt.size > 0) {
        done++;
        continue;
      }
      await mkdir(join2(repoDir, rel.slice(0, rel.lastIndexOf("/"))), { recursive: true }).catch(() => void 0);
      let ok = false;
      for (const host of hosts) {
        try {
          const encodedRel = rel.split("/").map(encodeURIComponent).join("/");
          const url = host + "/" + repo + "/resolve/main/" + encodedRel;
          const ac = new AbortController();
          const onAbort = () => ac.abort(opts.signal?.reason);
          if (opts.signal?.aborted) onAbort();
          else opts.signal?.addEventListener("abort", onAbort, { once: true });
          const idle = makeIdleWatch(ac, opts.idleTimeoutMs ?? MODEL_BODY_IDLE_TIMEOUT_MS);
          try {
            const res = await fetchWithHeadersTimeout(url, { headers: { "user-agent": "dsh-hotline" }, redirect: "follow" }, ac);
            if (!redirectHostAllowed(res.url, allowCustomHost)) {
              await res.body?.cancel().catch(() => void 0);
              continue;
            }
            if (res.status !== 200) {
              await res.body?.cancel().catch(() => void 0);
              continue;
            }
            idle.kick();
            const body = res.body;
            if (!body) continue;
            const size = await pumpBodyToFile({
              body,
              partPath,
              append: false,
              ac,
              onChunk: () => idle.kick()
            });
            if (size > 0) {
              await rename(partPath, localPath);
              ok = true;
              break;
            }
          } finally {
            idle.stop();
            opts.signal?.removeEventListener("abort", onAbort);
          }
        } catch {
          if (opts.signal?.aborted) break;
        }
      }
      if (ok) {
        done++;
        broadcast("asr-progress", { file: rel, percent: Math.round(done / tree.length * 100) });
      } else {
        allOk = false;
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, () => worker()));
  if (allOk) {
    const files = [];
    for (const rel of tree) {
      const st = await stat(join2(repoDir, rel)).catch(() => null);
      if (st?.isFile()) files.push({ rel, size: st.size });
    }
    if (files.length === tree.length) {
      await writeFile(join2(subRoot, TREE_MANIFEST), JSON.stringify({ files })).catch(() => void 0);
    }
  }
  return allOk;
}

// src/asr-host.ts
var { createOnlineRecognizer, createVad } = sherpa_onnx;
var MODEL_REPO = "csukuangfj/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30";
var MODEL_FILES = [
  { file: "encoder.int8.onnx", sha256: "5ac51e27981bb4dab01bb9be4958453ba50c3b61c063ddda0eab23fd3671aa4f" },
  { file: "decoder.onnx", sha256: "06522ad63cec0fdf6809f4e1db9bb4f7d710c34582e3b35db62ac60eccafac7e" },
  { file: "joiner.int8.onnx", sha256: "b34584dc6f561089e1d747fedebb3765f2caa72c927ef54d7ca55e5ae40a814b" },
  { file: "tokens.txt", sha256: "6193c7ea1c96d0d9a1e9652789b40d13a8a913b434a5451e93158f5a09fd6652" }
];
var VAD_REPO = "csukuangfj/vad";
var VAD_FILES = [
  { file: "silero_vad.onnx", sha256: "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28" }
];
var SENSE_REPO = "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
var SENSE_FILES = [
  { file: "model.int8.onnx", sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51" },
  { file: "tokens.txt", sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc" }
];
var DECODE_YIELD_EVERY = 8;
var yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));
var MAX_ASR_BYTES = 4 * 1024 * 1024;
var SEGMENT_IDLE_MS = 9e4;
var VAD_CONTINUE_RMS = 0.02;
var CONFIRM_CONJUNCTION_MS = 800;
var CONFIRM_LONG_SENTENCE_MS = 350;
var CONFIRM_LONG_SENTENCE_S = 8;
var CONFIRM_MIN_MS = 200;
var CONJUNCTION_TAIL = /(然后|还有|以及|并且|而且|此外|再说|接着|然后呢|比方说|比如说|比如|例如|等等|或者|或是|还有呢)$/;
function endpointConfirmMs(text, spokenMs) {
  const tail = text.trimEnd();
  if (CONJUNCTION_TAIL.test(tail)) return CONFIRM_CONJUNCTION_MS;
  if (spokenMs > CONFIRM_LONG_SENTENCE_S * 1e3) return CONFIRM_LONG_SENTENCE_MS;
  return CONFIRM_MIN_MS;
}
function rmsOf(samples) {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}
function createAsrRuntime(options) {
  const { cacheDir, modelHost, broadcast, senseVoice, silenceMs, senseITN, allowCustomHost, bargeInMode } = options;
  let lastProgress = null;
  const localBroadcast = (event, payload) => {
    if (event === "asr-progress") lastProgress = payload;
    broadcast(event, payload);
  };
  const repoDir = join3(cacheDir, MODEL_REPO);
  const vadDir = join3(cacheDir, VAD_REPO);
  const senseDir = join3(cacheDir, SENSE_REPO);
  const normalizedModelHost = () => validateModelHost(modelHost(), allowCustomHost) ?? HOST_PRIMARY;
  const freeSegment = (s) => {
    if (s.freed) return;
    s.freed = true;
    try {
      s.vad?.free?.();
    } catch {
    }
    try {
      s.stream.free();
    } catch {
    }
  };
  const dlAbort = new AbortController();
  const segChains = /* @__PURE__ */ new Map();
  const withSegLock = async (key, fn) => {
    const prev = segChains.get(key) ?? Promise.resolve();
    let release;
    const next = new Promise((r) => {
      release = r;
    });
    const tail = prev.then(() => next);
    segChains.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (segChains.get(key) === tail) segChains.delete(key);
    }
  };
  const segments = /* @__PURE__ */ new Map();
  const finalized = /* @__PURE__ */ new Map();
  const finalizing = /* @__PURE__ */ new Map();
  const resetGen = /* @__PURE__ */ new Map();
  let recognizer = null;
  let recognizerDisposed = false;
  let modelsReady = false;
  let modelsLoading = null;
  let asrFailAt = 0;
  const ensureModels = async () => {
    if (modelsReady) return true;
    if (Date.now() < asrFailAt) return false;
    if (!modelsLoading) {
      modelsLoading = (async () => {
        for (const f of MODEL_FILES) {
          if (!await ensureModelFile({ repo: MODEL_REPO, repoDir, spec: f, primaryHost: normalizedModelHost(), allowCustomHost, broadcast: localBroadcast, signal: dlAbort.signal })) {
            asrFailAt = Date.now() + 6e4;
            broadcast("asr-error", { file: f.file });
            return false;
          }
        }
        modelsReady = true;
        broadcast("asr-ready", {});
        return true;
      })().finally(() => {
        modelsLoading = null;
        lastProgress = null;
      });
    }
    return modelsLoading;
  };
  const getRecognizer = async () => {
    if (recognizerDisposed) return null;
    if (!await ensureModels()) return null;
    if (recognizerDisposed) return null;
    if (recognizer) return recognizer;
    const t = (f) => join3(repoDir, f);
    recognizer = createOnlineRecognizer({
      modelConfig: {
        transducer: {
          encoder: t("encoder.int8.onnx"),
          decoder: t("decoder.onnx"),
          joiner: t("joiner.int8.onnx")
        },
        tokens: t("tokens.txt"),
        numThreads: 4,
        provider: "cpu",
        debug: 0
      }
    });
    return recognizer;
  };
  let vadModelReady = false;
  let vadLoading = null;
  let vadFailAt = 0;
  const ensureVadModel = async () => {
    if (vadModelReady) return join3(vadDir, VAD_FILES[0].file);
    if (Date.now() < vadFailAt) return null;
    if (!vadLoading) {
      vadLoading = (async () => {
        for (const f of VAD_FILES) {
          if (!await ensureModelFile({ repo: VAD_REPO, repoDir: vadDir, spec: f, primaryHost: normalizedModelHost(), allowCustomHost, broadcast: localBroadcast, signal: dlAbort.signal })) {
            vadFailAt = Date.now() + 6e4;
            return null;
          }
        }
        vadModelReady = true;
        return join3(vadDir, VAD_FILES[0].file);
      })().finally(() => {
        vadLoading = null;
        lastProgress = null;
      });
    }
    return vadLoading;
  };
  const newVad2 = (vadPath, threshold = 0.5, minSilenceDuration = 0.5) => createVad({
    sileroVad: {
      model: vadPath,
      threshold,
      minSilenceDuration,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 20,
      windowSize: 512
    },
    sampleRate: 16e3,
    numThreads: 1,
    provider: "cpu",
    debug: 0,
    bufferSizeInSeconds: 30
  });
  const ensureSessionVad = async (seg) => {
    if (seg.freed || recognizerDisposed) return null;
    if (seg.vad) return seg.vad;
    const vadPath = await ensureVadModel();
    if (!vadPath || seg.freed || recognizerDisposed) return null;
    if (seg.vad) return seg.vad;
    seg.vad = newVad2(vadPath, 0.5, silenceMs() / 1e3);
    return seg.vad;
  };
  const detectVads = /* @__PURE__ */ new Map();
  const detectVadLastUse = /* @__PURE__ */ new Map();
  const ensureDetectVad = async (sessionId) => {
    if (recognizerDisposed) return null;
    const existing = detectVads.get(sessionId);
    if (existing) return existing;
    const vadPath = await ensureVadModel();
    if (!vadPath || recognizerDisposed) return null;
    const existingAfter = detectVads.get(sessionId);
    if (existingAfter) return existingAfter;
    const vad = newVad2(vadPath, 0.35);
    detectVads.set(sessionId, vad);
    return vad;
  };
  let senseModelReady = false;
  let senseLoading = null;
  let senseFailAt = 0;
  let senseWorkerFailAt = 0;
  const ensureSenseModel = async () => {
    if (senseModelReady) return join3(senseDir, SENSE_FILES[0].file);
    if (Date.now() < senseFailAt) return null;
    if (!senseLoading) {
      senseLoading = (async () => {
        for (const f of SENSE_FILES) {
          if (!await ensureModelFile({ repo: SENSE_REPO, repoDir: senseDir, spec: f, primaryHost: normalizedModelHost(), allowCustomHost, broadcast: localBroadcast, signal: dlAbort.signal })) {
            senseFailAt = Date.now() + 6e4;
            return null;
          }
        }
        senseModelReady = true;
        return join3(senseDir, SENSE_FILES[0].file);
      })().finally(() => {
        senseLoading = null;
        lastProgress = null;
      });
    }
    return senseLoading;
  };
  let senseWorker = null;
  let senseWorkerSyncing = null;
  let senseWorkerLangKey = "";
  let senseDisposed = false;
  const getSenseWorker = async () => {
    if (!senseVoice()) return null;
    if (senseDisposed) return null;
    const langKey = `auto\0${senseITN() ? "1" : "0"}`;
    if (senseWorker && langKey !== senseWorkerLangKey) {
      void senseWorker.terminate();
      senseWorker = null;
      senseWorkerSyncing = null;
    }
    if (senseWorker) return senseWorker;
    if (Date.now() < senseWorkerFailAt) return null;
    if (senseWorkerSyncing && langKey === senseWorkerLangKey) return senseWorkerSyncing;
    const myLangKey = langKey;
    senseWorkerLangKey = myLangKey;
    const syncP = (async () => {
      if (senseDisposed) return null;
      const sensePath = await ensureSenseModel();
      if (!sensePath || senseDisposed || senseWorkerLangKey !== myLangKey) return null;
      try {
        const workerPath = fileURLToPath(new URL("./sense-worker.mjs", import.meta.url));
        const w = new Worker(workerPath, {
          workerData: {
            sherpaModule: "sherpa-onnx",
            modelDir: senseDir,
            language: "auto",
            useITN: myLangKey.endsWith("1") ? 1 : 0
          }
        });
        const client = createSenseWorkerClient(w);
        client.onDeath(() => {
          if (senseWorker === client) {
            senseWorker = null;
            senseWorkerSyncing = null;
            senseWorkerLangKey = "";
          }
        });
        if (!await client.request("create")) {
          await client.terminate();
          throw new Error("sense worker create returned false");
        }
        if (senseDisposed || senseWorkerLangKey !== myLangKey) {
          await client.terminate();
          return null;
        }
        senseWorker = client;
        return client;
      } catch (e) {
        senseWorkerFailAt = Date.now() + 6e4;
        console.warn("[dsh-hotline] SenseVoice worker init failed: " + redactSecrets(e));
        broadcast?.("asr-notice", { code: "sense_degraded" });
        return null;
      }
    })().finally(() => {
      if (senseWorkerSyncing === syncP && (!senseWorker || senseDisposed)) senseWorkerSyncing = null;
    });
    senseWorkerSyncing = syncP;
    return syncP;
  };
  const senseTranscribe = async (allSamples) => {
    try {
      const worker = await getSenseWorker();
      if (!worker) return null;
      const total = allSamples.reduce((acc, c) => acc + c.length, 0);
      if (total === 0) return null;
      const buf = new Float32Array(total);
      let off = 0;
      for (const c of allSamples) {
        buf.set(c, off);
        off += c.length;
      }
      return await worker.request("decode", buf);
    } catch (e) {
      console.warn("[dsh-hotline] SenseVoice re-transcribe failed: " + redactSecrets(e));
      return null;
    }
  };
  const feedRaw = async (sessionId, samples, final, offset = 0, epoch = 0, manualPressed = false) => {
    if (bargeInMode() === "manual" && !manualPressed) {
      return { text: "" };
    }
    const rec = await getRecognizer();
    if (!rec) return { text: "", loading: true };
    if (recognizerDisposed) return { text: "" };
    if (!final && senseVoice()) {
      void getSenseWorker().catch(() => {
      });
    }
    return withSegLock(`${sessionId}\0${epoch}`, async () => {
      if (recognizerDisposed) return { text: "" };
      const finMap = finalized.get(sessionId);
      const myGen = resetGen.get(sessionId) ?? 0;
      const cached2 = finMap?.get(epoch);
      if (cached2 !== void 0) return { text: cached2 };
      const existingInflight = finalizing.get(sessionId)?.get(epoch);
      if (final && existingInflight) return { text: await existingInflight };
      let sessSegs = segments.get(sessionId);
      if (!sessSegs) {
        sessSegs = /* @__PURE__ */ new Map();
        segments.set(sessionId, sessSegs);
      }
      let seg = sessSegs.get(epoch);
      if (!seg) {
        if (samples.length === 0 && final) return { text: "" };
        seg = { stream: rec.createStream(), fed: 0, vad: null, pendingEndpoint: null, lastText: "", allSamples: [], lastActivity: Date.now(), freed: false };
        sessSegs.set(epoch, seg);
      }
      seg.lastActivity = Date.now();
      let endpoint = false;
      let text = "";
      let isSpeech;
      if (offset + samples.length > seg.fed) {
        const skip = Math.max(seg.fed - offset, 0);
        const inc = samples.subarray(skip);
        if (seg.freed || recognizerDisposed) return { text: "" };
        seg.stream.acceptWaveform(rec.config.featConfig.sampleRate, inc);
        seg.fed = offset + samples.length;
        if (seg.fed <= rec.config.featConfig.sampleRate * 60) seg.allSamples.push(inc);
        {
          let n = 0;
          while (!seg.freed && !recognizerDisposed && rec.isReady(seg.stream)) {
            rec.decode(seg.stream);
            if (++n % DECODE_YIELD_EVERY === 0) await yieldToLoop();
          }
        }
        if (seg.freed || recognizerDisposed) return { text: "" };
        text = rec.getResult(seg.stream).text;
        seg.lastText = text;
        if (!final) {
          const vad = await ensureSessionVad(seg);
          if (seg.freed || recognizerDisposed) return { text: "" };
          if (vad) {
            if (seg.pendingEndpoint) {
              const now = Date.now();
              const rms = rmsOf(inc);
              if (rms > VAD_CONTINUE_RMS) {
                seg.pendingEndpoint = null;
              } else if (now - seg.pendingEndpoint.at >= seg.pendingEndpoint.confirmMs) {
                seg.pendingEndpoint = null;
                endpoint = true;
              }
            }
            vad.acceptWaveform(inc);
            isSpeech = vad.isDetected();
            if (!vad.isEmpty()) {
              let spokenMs = 0;
              while (!vad.isEmpty()) {
                const sp = vad.front();
                spokenMs = sp.samples.length / 16e3 * 1e3;
                vad.pop();
              }
              const confirmMs = endpointConfirmMs(seg.lastText, spokenMs);
              if (confirmMs <= 0) {
                endpoint = true;
              } else {
                seg.pendingEndpoint = { at: Date.now(), confirmMs, textAtPending: seg.lastText };
              }
            }
          }
        }
      }
      if (!final) return { text, endpoint, isSpeech };
      if (seg.freed || recognizerDisposed) return { text: "" };
      const inflightMap = finalizing.get(sessionId);
      const inflightP = inflightMap?.get(epoch);
      if (inflightP) return { text: await inflightP };
      sessSegs.delete(epoch);
      if (sessSegs.size === 0) segments.delete(sessionId);
      const evictWedgedSenseWorker = () => {
        const wedged = senseWorker;
        if (wedged) {
          senseWorker = null;
          senseWorkerSyncing = null;
          void wedged.terminate().catch(() => void 0);
        }
      };
      const finalizeP = (async () => {
        const all = seg.allSamples;
        let senseTimer = null;
        const senseP = all.length > 0 ? Promise.race([
          senseTranscribe(all),
          new Promise((resolve) => {
            senseTimer = setTimeout(() => {
              evictWedgedSenseWorker();
              resolve(null);
            }, 2e4);
          })
        ]).finally(() => {
          if (senseTimer) clearTimeout(senseTimer);
        }) : Promise.resolve(null);
        let settled = seg.lastText;
        try {
          if (!seg.freed && !recognizerDisposed) {
            const pad = new Float32Array(rec.config.featConfig.sampleRate / 2);
            seg.stream.acceptWaveform(rec.config.featConfig.sampleRate, pad);
            let n = 0;
            while (!seg.freed && !recognizerDisposed && rec.isReady(seg.stream)) {
              rec.decode(seg.stream);
              if (++n % DECODE_YIELD_EVERY === 0) await yieldToLoop();
            }
            if (!seg.freed && !recognizerDisposed) {
              settled = rec.getResult(seg.stream).text;
            }
          }
        } finally {
          freeSegment(seg);
        }
        const sense = await senseP;
        return (sense && sense.trim() ? sense : settled) || "";
      })().then((finalText) => {
        if ((resetGen.get(sessionId) ?? 0) !== myGen) return finalText;
        let fm = finalized.get(sessionId);
        if (!fm) {
          fm = /* @__PURE__ */ new Map();
          finalized.set(sessionId, fm);
        }
        fm.set(epoch, finalText);
        if (fm.size > 32) {
          const busy = finalizing.get(sessionId);
          for (const [k] of fm) {
            if (busy?.has(k)) continue;
            fm.delete(k);
            break;
          }
        }
        const ff = finalizing.get(sessionId);
        ff?.delete(epoch);
        if (ff && ff.size === 0) finalizing.delete(sessionId);
        return finalText;
      }).catch((e) => {
        if ((resetGen.get(sessionId) ?? 0) !== myGen) return "";
        const ff = finalizing.get(sessionId);
        ff?.delete(epoch);
        if (ff && ff.size === 0) finalizing.delete(sessionId);
        console.warn("[dsh-hotline] finalize failed: " + redactSecrets(e));
        return "";
      });
      if (!inflightMap) {
        finalizing.set(sessionId, /* @__PURE__ */ new Map());
      }
      finalizing.get(sessionId).set(epoch, finalizeP);
      return { text: await finalizeP };
    });
  };
  const sweep = () => {
    const now = Date.now();
    for (const [sid, sessSegs] of segments) {
      for (const [epoch, s] of sessSegs) {
        if (now - s.lastActivity > SEGMENT_IDLE_MS) {
          freeSegment(s);
          sessSegs.delete(epoch);
        }
      }
      if (sessSegs.size === 0) {
        segments.delete(sid);
        finalized.delete(sid);
      }
    }
    for (const sid of finalized.keys()) {
      if (segments.has(sid) || finalizing.has(sid)) continue;
      finalized.delete(sid);
    }
    for (const [sid, at] of detectVadLastUse) {
      if (now - at > SEGMENT_IDLE_MS) {
        try {
          detectVads.get(sid)?.free?.();
        } catch {
        }
        detectVads.delete(sid);
        detectVadLastUse.delete(sid);
      }
    }
  };
  const sweepTimer = setInterval(sweep, 3e4);
  const feed = async (...args) => {
    const out = await feedRaw(...args);
    const isFinal = Boolean(args[2]);
    return options.replaceText && out.text ? { ...out, text: options.replaceText(out.text, isFinal) } : out;
  };
  return {
    feed,
    detect: async (sessionId, samples) => {
      const vad = await ensureDetectVad(sessionId);
      if (!vad) return { isSpeech: false };
      detectVadLastUse.set(sessionId, Date.now());
      if (samples.length > 0) vad.acceptWaveform(samples);
      const speech = vad.isDetected();
      while (!vad.isEmpty()) vad.pop();
      return { isSpeech: speech };
    },
    reset: (sessionId) => {
      const sessSegs = segments.get(sessionId);
      if (sessSegs) {
        for (const [, s] of sessSegs) {
          freeSegment(s);
        }
        segments.delete(sessionId);
      }
      finalized.delete(sessionId);
      resetGen.set(sessionId, (resetGen.get(sessionId) ?? 0) + 1);
      finalizing.delete(sessionId);
      const dv = detectVads.get(sessionId);
      if (dv) {
        try {
          dv.free?.();
        } catch {
        }
        detectVads.delete(sessionId);
      }
      detectVadLastUse.delete(sessionId);
    },
    dispose: () => {
      clearInterval(sweepTimer);
      dlAbort.abort(new Error("asr runtime disposed"));
      senseDisposed = true;
      recognizerDisposed = true;
      let w = senseWorker;
      senseWorker = null;
      senseWorkerSyncing = null;
      if (w) void w.terminate();
      for (const [, sessSegs] of segments) {
        for (const [, s] of sessSegs) {
          freeSegment(s);
        }
      }
      segments.clear();
      finalized.clear();
      finalizing.clear();
      resetGen.clear();
      try {
        recognizer?.free?.();
      } catch {
      }
      recognizer = null;
      for (const [, dv] of detectVads) {
        try {
          dv.free?.();
        } catch {
        }
      }
      detectVads.clear();
      detectVadLastUse.clear();
    },
    warmup: () => {
      void getRecognizer().catch(() => void 0);
      void ensureVadModel().catch(() => void 0);
      if (senseVoice()) void getSenseWorker().catch(() => void 0);
    },
    // 批 E：SenseVoice 预热前置 enterMode——返回 Promise 让 /toggle on=true await，
    // 内部 5s 上限防止慢模型下载 hang 住 enterMode（失败/超时静默降级走 finalize 时 race）。
    warmupSense: async () => {
      if (!senseVoice()) return;
      let warmupTimer = null;
      await Promise.race([
        getSenseWorker().then(() => void 0).catch(() => void 0),
        new Promise((resolve) => {
          warmupTimer = setTimeout(resolve, 5e3);
        })
      ]).finally(() => {
        if (warmupTimer) clearTimeout(warmupTimer);
      });
    },
    // 批 A：仅清缓存键——不 dispose recognizer/senseWorker，避免破坏 I1（in-flight
    // finalize 拿到的旧 recognizer 引用被 free 会丢句）。让现有 fingerprint-gated 路径
    // （getSenseWorker:396-401）下次自然触发重建。
    markStale: () => {
      senseWorkerLangKey = "";
      senseWorkerFailAt = 0;
    },
    modelStatus: () => {
      const asrFiles = MODEL_FILES.map((n) => ({
        name: n.file,
        exists: (() => {
          try {
            return statSync(join3(repoDir, n.file)).isFile();
          } catch {
            return false;
          }
        })(),
        size: (() => {
          try {
            return statSync(join3(repoDir, n.file)).size;
          } catch {
            return 0;
          }
        })()
      }));
      const vadSize = (() => {
        try {
          return statSync(join3(vadDir, VAD_FILES[0].file)).size;
        } catch {
          return 0;
        }
      })();
      const senseSize = (() => {
        try {
          return statSync(join3(senseDir, SENSE_FILES[0].file)).size;
        } catch {
          return 0;
        }
      })();
      const senseAllExist = SENSE_FILES.every((f) => {
        try {
          const st = statSync(join3(senseDir, f.file));
          return st.isFile() && st.size > 0;
        } catch {
          return false;
        }
      });
      return {
        // ready 语义 = 文件可用（exists），而非进程内是否已实例化——
        // 重启后文件齐全却显示「未下载」会误导用户（体验修复）。
        asr: {
          repo: MODEL_REPO,
          ready: asrFiles.every((f) => f.exists),
          files: asrFiles,
          failLatchMs: Math.max(0, asrFailAt - Date.now())
        },
        vad: {
          repo: VAD_REPO,
          ready: vadSize > 0,
          size: vadSize,
          failLatchMs: Math.max(0, vadFailAt - Date.now())
        },
        sense: {
          repo: SENSE_REPO,
          ready: senseAllExist,
          size: senseSize,
          failLatchMs: Math.max(0, Math.max(senseFailAt, senseWorkerFailAt) - Date.now()),
          enabled: senseVoice()
        },
        progress: lastProgress
      };
    },
    retryModel: async (kind) => {
      if (kind === "vad") {
        vadFailAt = 0;
        return !!await ensureVadModel();
      }
      if (kind === "sense") {
        if (!senseVoice()) return false;
        senseFailAt = 0;
        senseWorkerFailAt = 0;
        return !!await ensureSenseModel();
      }
      if (modelsReady) return true;
      asrFailAt = 0;
      return await ensureModels();
    }
  };
}

// src/tts-queue.ts
import { MsEdgeTTS, OUTPUT_FORMAT } from "./msedge-tts.cjs";
var MP3_MAGIC = 255;
var TTS_METADATA = { wordBoundaryEnabled: false, sentenceBoundaryEnabled: false };
var EDGE_VOICES_TIMEOUT_MS = 3e4;
function prosodyFromRate(rate) {
  if (rate !== void 0 && rate > 0 && rate !== 1) return { rate };
  return void 0;
}
function isValidMp3(buf) {
  return buf.length > 0 && buf[0] === MP3_MAGIC;
}
function escapeXmlText(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function isEmptyAudio(buf) {
  if (buf.length === 0) return true;
  if (buf.length !== 44) return false;
  if (buf.toString("latin1", 0, 4) !== "RIFF") return false;
  if (buf.toString("latin1", 8, 12) !== "WAVE") return false;
  if (buf.toString("latin1", 36, 40) !== "data") return false;
  return buf.readUInt32LE(40) === 0;
}
var EdgeTtsEngine = class {
  voice;
  rate;
  /** 在途连接→每调用独立中止态：并发试听与朗读不互相清零 aborted，interrupt/close 即时生效（I9）。 */
  active = /* @__PURE__ */ new Map();
  /** 便于单测注入打桩（默认真实 msedge-tts）。 */
  createTts;
  constructor(voice = "zh-CN-XiaoxiaoNeural", rate, createTts) {
    this.voice = voice;
    this.rate = rate;
    this.createTts = createTts ?? (() => new MsEdgeTTS());
  }
  /**
   * 立刻中止在途合成：关闭底层连接并置位每调用中止标志 → audioStream 结束 → synthesize 必以错误返回。
   * 此前该引擎没有 interrupt，cancel 只能等库超时（连接 10s / 合成无活动 60s），
   * 「停止朗读」后最长 60s 仍在合成。
   */
  interrupt() {
    for (const [t, state] of this.active) {
      state.aborted = true;
      try {
        void t.close();
      } catch {
      }
    }
    this.active.clear();
  }
  mime = "audio/mpeg";
  updateVoice(voice, rate) {
    this.voice = voice;
    if (rate !== void 0 && Number.isFinite(rate)) this.rate = rate;
  }
  async synthesize(text, options = {}) {
    const spoken = escapeXmlText(stripEmotionTags(text));
    if (spoken.trim() === "") return Buffer.alloc(0);
    const tts = this.createTts();
    const state = { aborted: false };
    this.active.set(tts, state);
    try {
      await tts.setMetadata(
        options.voice ?? this.voice,
        OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3,
        TTS_METADATA
      );
      if (state.aborted) throw new Error("tts interrupted");
      const { audioStream } = tts.toStream(spoken, prosodyFromRate(options.rate ?? this.rate));
      const chunks = [];
      for await (const chunk of audioStream) {
        if (state.aborted) throw new Error("tts interrupted");
        chunks.push(chunk);
      }
      if (state.aborted) throw new Error("tts interrupted");
      const buf = Buffer.concat(chunks);
      if (!isValidMp3(buf)) throw new Error("empty or invalid audio");
      return buf;
    } finally {
      this.active.delete(tts);
      try {
        await tts.close();
      } catch {
      }
    }
  }
  async close() {
    this.interrupt();
  }
};
var edgeVoicesCache = null;
async function listEdgeVoices(force = false) {
  if (edgeVoicesCache && !force) return edgeVoicesCache;
  const tts = new MsEdgeTTS();
  try {
    let voicesTimer = null;
    const voices = await Promise.race([
      tts.getVoices(),
      new Promise((_, reject2) => {
        voicesTimer = setTimeout(() => reject2(new Error("edge voices request timed out")), EDGE_VOICES_TIMEOUT_MS);
      })
    ]).finally(() => {
      if (voicesTimer) clearTimeout(voicesTimer);
    });
    edgeVoicesCache = voices.map((v) => ({
      ShortName: v.ShortName,
      Locale: v.Locale,
      Gender: v.Gender,
      FriendlyName: v.FriendlyName
    }));
    return edgeVoicesCache;
  } finally {
    try {
      await tts.close();
    } catch {
    }
  }
}
var GLOBAL_QUEUE_KEY = "\0global";
var DEFAULT_MAX_SYNTH_ATTEMPTS = 3;
function resolveMaxAttempts(engine) {
  if (engine.retryable === false) return 1;
  const n = engine.maxAttempts;
  if (typeof n === "number" && Number.isFinite(n) && n >= 1) return Math.floor(n);
  return DEFAULT_MAX_SYNTH_ATTEMPTS;
}
function errorCodeOf(error) {
  if (error && typeof error === "object") {
    const code = error.code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return void 0;
}
var TtsQueue = class {
  /**
   * 各会话队列：只在**有活**时存在（见 pump finally 的退休处置），不再随历史会话数增长。
   *
   * R15（Issue #15 T-3）：本表原先每会话留一个空 SessionQueue 且永不回收，而所有对外
   * 清理入口都是 cancel()（index.ts:1007/1376/1390/1409/1665）——cancel 按设计必须保留
   * 队列对象，故 turn 退出路径下这张表只增不减（量级 = 历史会话数，非本次回归）。
   * 真正的回收点只能是「队列已排空、泵已收工」的那一刻。
   *
   * 【不变式：seq 单调】回收绝不能让某会话的 sentenceId 归零或回退——client 的
   * rejectSeqUpTo（client.tsx:1359/1385，`frame.sentenceId <= rejectLine` 即丢弃）记的是
   * 「本会话已见过的最大句号」，新句必须**大于**它，否则新回复前 N 句被静默丢弃（静音）。
   * 这正是 index.ts:1376/1409 与 setEngine B1 都写明「用 cancel 而非 prune 保 seq 连续」
   * 的同一条理由，也是不用 prune() 回收的直接原因。
   * 故 seq 已上移为本类的全局计数器（见下方 seq），会话维度不再持有任何 seq 状态——
   * 这样「回收」与「seq 不归零」不再互相排斥：会话回来时拿到的必然是一个比它历史上
   * 任何一句都大的句号（全局单调在会话上的投影必然严格递增）。
   */
  queues = /* @__PURE__ */ new Map();
  /** 全局串行模式（缺省 false = 旧每会话独立队列）。 */
  global;
  /** utterance 登记表（仅登记过的 utterance 触发完成/失败/取消回调）。 */
  utterances = /* @__PURE__ */ new Map();
  /**
   * 句序号发号器（**全局**，非每会话）。
   *
   * 为什么不是每会话：每会话 seq 必须活到会话彻底消失，可任何「活到会话消失」的形态
   * （墓碑表、有界 LRU 淘汰）都只是把同一张永不回收的表换个名字——LRU 淘汰后该会话再回来
   * 仍会 seq 归零，仍撞 rejectSeqUpTo。全局计数器则让「会话维度 seq 状态」根本不存在，
   * 回收得以无条件成立。
   *
   * 只在成功广播时自增（pump 的 `const sentenceId = this.seq++` 位于成功分支内），
   * 与改动前逐字等价。client 只把 sentenceId 用于**比较**（`> rejectLine` 放行、
   * `!== curSentenceId` 重建拼帧缓冲），从不假设连续或小值——见 client.tsx:1354
   * 「host 的 sentenceId 跨回合单调递增，新回合必然 > 线」。
   */
  seq = 0;
  listeners = /* @__PURE__ */ new Set();
  engine;
  /** TTS 全体不可达通知（每会话去重，成功后复位）。 */
  onError;
  /** 单句合成重试耗尽被跳过通知；onRetry 为单句重试进度通知，synthBudgetMs 为单句重试总预算。 */
  onSkip;
  onRetry;
  synthBudgetMs;
  /** 某会话队列跑空（无在途、无积压）：「说完就关」据此判定朗读真正结束；口径见 openTurns。 */
  onIdle;
  /**
   * R15（Issue #15 Important-2）：回合闸门——「队列排空」≠「回合结束」。
   *
   * 缺陷（逐行核对 8c0368a）：onIdle 原义「排空一次即发」，无「回合是否真正结束」约束。
   * 而 host 在**每一条** llm/stream 的 finally 都把 turn 打回 listening（index.ts:1875，
   * 于是一条流结束 = 回合结束）。带工具调用的 agent 在第一轮流结束与第二轮开始之间存在
   * 秒级到分钟级的空档：第一段文本排空 → tts-idle → 客户端 ttsDrained=true；播完、playing
   * =false → mic-gesture.onceFinished（sawRun && !running && ttsDrained && !playing）成立
   * → 维持 ONCE_SETTLE_MS=1.2s 后 exitMode('manual') → /toggle off → queue.cancel；第二轮
   * llm/stream 因 activeVoiceSession 已空不再被 tap（index.ts:957）→ **后半段回复永不朗读**，
   * 麦克风在 AI 还在干活时熄灭。非工具场景的等价触发是句间停顿 >1.2s。
   *
   * 修法：onIdle 降级为「候选空闲」，真正的结束信号由 host 在**回合真正结束**时确认——
   * 即宿主 dsh 的 `agent/turn-stopping`（契约原文「the model owes no response: no live
   * tool calls, no fresh steering」，正是工具空档与真回合结束的判别式），在那儿调
   * noteTurnEnd(sessionId)。队列侧：enqueue 视为「新回合在途」标记，pump finally 的排空
   * 回调在该标记存在时**不发**（那只是句间空档）；回合结束标记被清且队列已排空时补发。
   *
   * awaitTurnEnd 缺省 false = 闸门关闭，保持原语义（排空即发），供尚未接回合结束钩子的
   * 宿主零行为变化地兼容；置 true 后本集合才被 enqueue 填充。
   */
  awaitTurnEnd;
  /** awaitTurnEnd 开启时：某会话当前有一轮可能仍在进行（已入队过文本、回合尚未确认结束）。 */
  openTurns = /* @__PURE__ */ new Set();
  /**
   * M7②（Issue #15 R11）：退避重启计时器句柄集。
   *
   * 漏洞：pump 失败退避路径的 `setTimeout(() => void this.pump(...), delay)` 不持句柄，
   * close() 无从取消。close 后计时器仍触发 pump → 若该会话还有 pending，就会调
   * engine.synthesize → 本地引擎 ensureReady() **重新 fork 合成子进程**——插件已卸载、
   * 引擎已 close，却留下一个孤儿子进程（热重载每代泄漏一个，CPU/内存常驻）。
   * 修法：句柄入集，触发即自摘；close() 时全量 clearTimeout（与 asr-host senseP、
   * listEdgeVoices 的 timer 修法同构）。
   */
  backoffTimers = /* @__PURE__ */ new Set();
  /**
   * R13（Issue #15 Important-1）：重试 sleep 计时器句柄集。
   *
   * 与 backoffTimers 分开而非合并：语义不同（一个是「失败退避后重启泵」，一个是
   * 「单句合成重试间的 sleep」），且 sleep 由 retrySleep 统一创建、落定即自摘。
   * 不持句柄的后果：close 落进 400/800ms sleep 窗口时，该 timer 仍会走完——
   * 残留一个 ref'd Timeout 拖住事件循环 ≤800ms（同型反模式家族第 5 处，
   * 前三处：asr-host senseP、listEdgeVoices、warmupSense；第四处 backoffTimers）。
   */
  retryTimers = /* @__PURE__ */ new Set();
  clearBackoff(q) {
    if (q.backoffTimer !== void 0) {
      clearTimeout(q.backoffTimer);
      this.backoffTimers.delete(q.backoffTimer);
      q.backoffTimer = void 0;
    }
  }
  /** R13 + I8：可取消的重试 sleep——句柄入集供 close() 取消并立刻 resolve，防止 pump 永久挂死。 */
  retrySleep(ms) {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const entry = {
        timer: setTimeout(() => {
          this.retryTimers.delete(entry);
          resolve();
        }, ms),
        resolve
      };
      this.retryTimers.add(entry);
    });
  }
  constructor(options) {
    this.engine = options.engine;
    this.onError = options.onError;
    this.onSkip = options.onSkip;
    this.onRetry = options.onRetry;
    this.synthBudgetMs = options.synthBudgetMs ?? 6e3;
    this.onIdle = options.onIdle;
    this.awaitTurnEnd = options.awaitTurnEnd === true;
    this.global = options.global === true;
  }
  /**
   * R15（Issue #15 Important-2）：host 确认该会话的一轮作答**真正结束**（不会再有新的
   * llm/stream）时调用，接线点为宿主 dsh 的 `agent/turn-stopping`。
   *
   * 置 awaitTurnEnd 后：关闭该会话的在途标记；若队列此刻已排空则立即补发一次 onIdle
   * ——回合结束时 pump 的 finally 可能早已过去（最后一句播完时就发过「候选空闲」被
   * 闸门拦下），此时没有后续回调可等，必须在此补发。
   * 幂等/重复调用无害：重复触发时消费侧有 `!ttsDrained` 去重护栏（client.tsx:1189）。
   */
  noteTurnEnd(sessionId) {
    if (this.closed) return;
    this.openTurns.delete(sessionId);
    if (!this.global && this.isIdle(sessionId)) this.queues.delete(sessionId);
    if (this.global) this.retireGlobalIfIdle();
    if (!this.awaitTurnEnd || !this.isIdle(sessionId)) return;
    try {
      this.onIdle?.(sessionId);
    } catch {
    }
  }
  /** 该会话当前无在途合成、无积压（未建队列也算空闲）。 */
  isIdle(sessionId) {
    if (this.global) return !this.hasWorkForSession(sessionId);
    const q = this.queues.get(sessionId);
    return !q || !q.busy && q.pending.length === 0;
  }
  /** 全局模式下某会话是否仍有在途或积压句。 */
  hasWorkForSession(sessionId) {
    const q = this.queues.get(GLOBAL_QUEUE_KEY);
    if (!q) return false;
    if (q.active && q.active.sessionId === sessionId && !q.active.cancelled && q.active.epoch === q.epoch) return true;
    return q.pending.some((it) => it.sessionId === sessionId && !it.cancelled && it.epoch === q.epoch);
  }
  /** 全局队列空闲且无未结束回合时退休它（与旧每会话队列回收同口径）。 */
  retireGlobalIfIdle() {
    if (!this.global) return;
    const q = this.queues.get(GLOBAL_QUEUE_KEY);
    if (!q) return;
    if (q.busy || q.pending.length > 0 || q.backoffTimer !== void 0 || this.openTurns.size > 0) return;
    this.queues.delete(GLOBAL_QUEUE_KEY);
  }
  /**
   * R15（Issue #15 T-4）：回合作废——本轮**不会再有任何后续文本**，但与「回合正常结束」
   * （noteTurnEnd）不同的一点是：**不补发 onIdle**。
   *
   * 为何队列侧无法自行判断 abort（宿主侧实测 + 本文件调用点实测）：
   *  · 回合 abort 时宿主是 `catch → 直接重抛`：不派发 `agent/turn-stopping`、不派发
   *    `agent/error`、不经本插件的任何入口——队列侧**收不到任何信号**，无法自愈；
   *  · 唯一在队列侧与 abort「沾边」的入口是 cancel()，但它是五处语义完全不同的出口的
   *    共同出口，对队列可见的输入**只有 sessionId 一个**：/cancel「停止朗读」与用户打断
   *    (index.ts:1665)、进模式 (:1376)、退模式 (:1409)、会话让出 (:1007/:1390)。
   *    在 cancel() 里清 openTurns，「停止朗读」后队列排空就会补发一条 tts-idle → 把
   *    R15 Important-1（回合间空档误发致 mode:once 提前退出、后半段永不朗读）**重新
   *    引进来**。故这里刻意不挂 cancel()，宁可把区分权交回 host。
   *
   * 语义（与 noteTurnEnd 唯一的差别就是不发 onIdle）：
   *  · 只合闸门（清 openTurns）：此后该会话若还有句子读尽，pump finally 会正常补发；
   *    下一回合的 enqueue 也照常重开闸门，语义与 noteTurnEnd 之后完全一致。
   *  · 不主动补发：abort 时队列可能已空，此时该不该让 mode:once 立即收尾取决于 host
   *    的上下文（用户是否马上又要开口），队列无从判断。若 host 判定「abort 前已读尽」，
   *    在其后紧接一次 noteTurnEnd(sessionId) 即可补发（两次调用对 openTurns 幂等）。
   *
   * 接线点：宿主侧在判定回合被 abort / blocked / 空首步时调用（这三类路径都不派发
   * agent/turn-stopping——error 半边已由 ctx.on('agent/error') 覆盖，见 index.ts:1112）。
   */
  abandonTurn(sessionId) {
    this.openTurns.delete(sessionId);
    if (this.global) this.retireGlobalIfIdle();
    else if (this.isIdle(sessionId)) this.queues.delete(sessionId);
  }
  /** 当前引擎音频 MIME（/preview 的 Content-Type 也用它）。 */
  get mime() {
    return this.engine.mime;
  }
  /**
   * 运行时切换引擎（设置面板「朗读引擎」即时生效 / Kokoro 精度切换 / 清理模型缓存后重建）：
   * 关闭旧引擎、作废所有会话的在途与积压；新句子用新引擎合成。
   *
   * B1（Issue #15 审查 Blocker）：早年实现只 `this.queues.clear()`——不升各队列的
   * epoch，也不保留队列本身，两处都错：
   *  1) 孤儿泵不停播：在途 synthesize 完成后 `item.epoch === q.epoch` 恒真，旧引擎的
   *     帧继续下行，与新引擎的帧双轨广播（prune() 已修同一反模式，setEngine 漏修）；
   *  2) seq 归零撞拒绝线：删队列后重入的新 SessionQueue seq 从 0 起算，而 client 的
   *     sentenceId 拒绝线（rejectSeqUpTo）是「旧会话遗留的最大句号」，新回复前 N 句
   *     全部 ≤ 线被静默丢弃——正是 /toggle 用 cancel 而非 prune 保 seq 连续的同一条
   *     不变式（index.ts:1177 进模式 cancel / :1191 让出旧会话 cancel(previous) / :1210 退出 cancel）。
   * 故此处与 cancel() 同构：逐队列 epoch++ + 清积压，但保留 SessionQueue 对象本身。
   * R15 T-3 后这条顾虑的一半已由构造消除：seq 是**全局**发号器（不再随队列存亡），
   * 故即便队列对象事后被回收，重入的会话拿到的句号仍必然 > 旧线；但 epoch 仍必须
   * 逐队列提升才能压住孤儿泵，那部分保留原样。
   */
  setEngine(engine) {
    const old = this.engine;
    this.engine = engine;
    for (const q of this.queues.values()) {
      this.clearBackoff(q);
      q.epoch++;
      for (const item of q.pending) {
        item.cancelled = true;
      }
      if (q.active) {
        q.active.cancelled = true;
      }
      q.pending.length = 0;
      q.failStreak = 0;
      q.errorNotified = false;
      q.backoff = 0;
    }
    this.cancelAllUtterances("engine-switched");
    void old.close().catch(() => {
    });
  }
  /** 动态更换音色/语速（设置即时生效；正在合成的句子不受影响）。 */
  updateVoice(voice, rate) {
    this.engine.updateVoice(voice, rate);
  }
  /** 当前引擎/模型现状（设置面板状态区轮询）。 */
  status() {
    const s = this.engine.status?.();
    if (s) return s;
    return { engine: "edge", ready: true, loading: false };
  }
  /** 触发当前引擎预热/下载模型并初始化（设置面板「下载」按钮；Edge 为无操作）。 */
  async prepare() {
    if (this.closed) return;
    await this.engine.prepare?.();
  }
  /**
   * 一次性合成（设置卡「试听」用）：委托当前引擎；不干扰朗读队列的在途合成。
   * 失败（含非法音色）抛错。
   */
  async synthesize(text, options = {}) {
    if (this.closed) throw new Error("tts queue closed");
    return this.engine.synthesize(text, options);
  }
  /**
   * 一次性合成并返回 MIME（试听/自测用）。
   * A2 审计 Important：不能 await 之后再读 engine.mime——引擎级「最近一次」状态在
   * 试听与朗读并发时会串味，客户端按错容器解码，整句无声。
   */
  async synthesizeWithMime(text, options = {}) {
    if (this.closed) throw new Error("tts queue closed");
    const withMime = this.engine.synthesizeWithMime;
    if (withMime) return withMime.call(this.engine, text, options);
    return { buf: await this.engine.synthesize(text, options), mime: this.engine.mime };
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  /**
   * I-1（Issue #15 R12）：关闭闸门。close() 最早期置位，此后：
   *  · enqueue 不再入队/起泵；
   *  · pump 入口直接返回；
   *  · pump while 不再取新句（在途那句已发出的 synthesize 允许自然结束——无法取消，
   *    但其结果不再广播，因为客户端已断开、广播无接收方）；
   *  · finally 的 pending>0 分支不再重排（即时重启与 backoff timer 都不排）。
   * 缺此闸门时 close 后仍会触达 engine.synthesize，而 tts-local 的 close() 已把
   * child/childInit/ready 全置 null → ensureReady 首行守卫失效 → 重走模型校验 + fork
   * 新子进程（热重载每代泄漏一个孤儿子进程）。详见 close() 处注释。
   */
  closed = false;
  /**
   * 登记一个 utterance：总句数与完成/失败/取消回调。帧字段（playbackId/sentenceIndex/
   * sentenceCount）可由 enqueue 的 meta 提供；此处登记的可作为缺省来源，且便于
   * 调用方在全部句入队前就准备好回调。返回反登记函数（用于 signal 中止等清理）。
   *
   * 回调语义（各至多一次）：
   *  · onComplete：全部 sentenceCount 句都已成功下发 final 帧或按空音频丢弃；
   *  · onFailed：任一句合成失败（不可重试引擎首次失败即触发）；
   *  · onCancelled：stop/cancel/cancelPlayback/setEngine/prune/close 等队列级取消命中。
   */
  registerUtterance(reg) {
    if (this.closed) return () => {
    };
    if (!reg.playbackId) return () => {
    };
    if (!Number.isFinite(reg.sentenceCount) || reg.sentenceCount < 1) return () => {
    };
    const state = {
      playbackId: reg.playbackId,
      sessionId: reg.sessionId,
      sentenceCount: Math.floor(reg.sentenceCount),
      kind: reg.kind,
      targetTabId: reg.targetTabId,
      nextIndex: 0,
      done: /* @__PURE__ */ new Set(),
      broadcast: 0,
      dropped: 0,
      onComplete: reg.onComplete,
      onFailed: reg.onFailed,
      onCancelled: reg.onCancelled
    };
    this.utterances.set(reg.playbackId, state);
    return () => {
      if (this.utterances.get(reg.playbackId) === state) this.utterances.delete(reg.playbackId);
    };
  }
  /** 反登记 utterance（不触发回调）；用于调用方自行结算后的清理。 */
  unregisterUtterance(playbackId) {
    this.utterances.delete(playbackId);
  }
  /**
   * 只取消某个 utterance（playbackId）尚未合成的句子，并作废其正在进行的合成；
   * 不影响同会话/其他会话的其他句子。返回是否命中了队列内容或登记。
   */
  cancelPlayback(playbackId, reason = "cancelled") {
    if (this.closed) return false;
    let touched = false;
    const entries = [...this.queues.entries()];
    for (const [key, q] of entries) {
      if (q.pending.length > 0) {
        const kept = [];
        for (const item of q.pending) {
          if (item.playbackId === playbackId) {
            item.cancelled = true;
            touched = true;
          } else kept.push(item);
        }
        if (kept.length !== q.pending.length) {
          q.pending = kept;
          if (q.pending.length === 0) this.clearBackoff(q);
        }
      }
      if (q.pending.length === 0 && !q.busy && this.openTurns.size === 0) {
        if (this.global && key === GLOBAL_QUEUE_KEY) this.retireGlobalIfIdle();
        else if (!this.global && !q.backoffTimer) {
          this.queues.delete(key);
        }
      }
    }
    let matchingActive = false;
    let otherActive = false;
    for (const q of this.queues.values()) {
      if (q.active && !q.active.cancelled && q.active.epoch === q.epoch) {
        if (q.active.playbackId === playbackId) matchingActive = true;
        else otherActive = true;
      }
    }
    if (matchingActive) {
      for (const q of this.queues.values()) {
        if (q.active && q.active.playbackId === playbackId && !q.active.cancelled) {
          q.active.cancelled = true;
          touched = true;
        }
      }
      if (!otherActive) this.engine.interrupt?.();
    }
    if (this.utterances.has(playbackId)) {
      this.notifyUtteranceCancelled(playbackId, reason);
      touched = true;
    }
    this.retireGlobalIfIdle();
    return touched;
  }
  /**
   * 清空全部会话的积压并作废所有在途句（stop/interrupt 用）。已登记的 utterance
   * 全部按取消通知；被取消/停止的在途 synth 不再重试（与 cancel 同语义）。
   */
  cancelAll(reason = "cancelled") {
    if (this.closed) return;
    const affectedSessions = /* @__PURE__ */ new Set();
    const activeSessions = /* @__PURE__ */ new Set();
    let anyBusy = false;
    for (const q of this.queues.values()) {
      this.clearBackoff(q);
      q.epoch++;
      for (const item of q.pending) {
        item.cancelled = true;
        affectedSessions.add(item.sessionId);
      }
      q.pending.length = 0;
      if (q.active) {
        q.active.cancelled = true;
        affectedSessions.add(q.active.sessionId);
        activeSessions.add(q.active.sessionId);
      }
      if (q.busy) anyBusy = true;
    }
    if (anyBusy) this.engine.interrupt?.();
    this.cancelAllUtterances(reason);
    if (this.global) {
      this.retireGlobalIfIdle();
      for (const sid of affectedSessions) {
        if (activeSessions.has(sid)) continue;
        if (this.hasWorkForSession(sid)) continue;
        this.emitIdleForSession(sid);
      }
    } else {
      for (const sid of affectedSessions) {
        if (activeSessions.has(sid)) continue;
        if (this.isIdle(sid)) this.emitIdleForSession(sid);
      }
    }
  }
  /** 为某会话入队一句；若泵空闲则启动。meta 可选（旧调用保持原帧形状）。 */
  enqueue(sessionId, text, meta) {
    if (this.closed) return;
    if (this.awaitTurnEnd) this.openTurns.add(sessionId);
    const queueKey = this.global ? GLOBAL_QUEUE_KEY : sessionId;
    let q = this.queues.get(queueKey);
    if (!q) {
      q = { pending: [], busy: false, epoch: 0, errorNotified: false, backoff: 0, failStreak: 0 };
      this.queues.set(queueKey, q);
    }
    const item = this.resolveQueuedItem(sessionId, text, meta, q.epoch);
    if (q.pending.length >= 500) {
      console.warn("[dsh-hotline] TTS queue overflow, dropping oldest sentence");
      const dropped = q.pending.shift();
      if (dropped) this.utteranceFailed(dropped, new Error("TTS queue overflow"), 0);
      if (item.playbackId && !this.utterances.has(item.playbackId)) return;
    }
    q.pending.push(item);
    void this.pump(queueKey, q);
  }
  /**
   * 弃掉某会话的所有积压并作废正在合成的句子（打断）。之后入队的句子
   * 获得新 epoch 正常播放。同时立刻中止在途合成（本地引擎杀子进程释放 CPU）。
   *
   * 全局模式下只移除该会话的积压句、只作废属于该会话的在途句，不牵连同队列的
   * 其他会话；其他会话的句序与 epoch 保持不变。
   */
  cancel(sessionId) {
    if (this.global) {
      this.cancelGlobalSession(sessionId);
      return;
    }
    const q = this.queues.get(sessionId);
    const wasBusy = Boolean(q?.busy);
    const removedPlaybackIds = /* @__PURE__ */ new Set();
    if (q) {
      this.clearBackoff(q);
      q.epoch++;
      for (const item of q.pending) {
        item.cancelled = true;
        if (item.playbackId) removedPlaybackIds.add(item.playbackId);
      }
      if (q.active) {
        q.active.cancelled = true;
        if (q.active.playbackId) removedPlaybackIds.add(q.active.playbackId);
      }
      q.pending.length = 0;
    }
    const othersBusy = [...this.queues].some(([sid, other]) => sid !== sessionId && other.busy);
    if (wasBusy && !othersBusy) this.engine.interrupt?.();
    this.cancelUtterancesForSession(sessionId, "cancelled", removedPlaybackIds);
  }
  /** 全局模式：只取消某会话的句（含在途句），不牵连同队列其他会话。 */
  cancelGlobalSession(sessionId) {
    const q = this.queues.get(GLOBAL_QUEUE_KEY);
    const removedPlaybackIds = /* @__PURE__ */ new Set();
    let activeCancelled = false;
    if (q) {
      const kept = [];
      for (const item of q.pending) {
        if (item.sessionId === sessionId) {
          item.cancelled = true;
          if (item.playbackId) removedPlaybackIds.add(item.playbackId);
        } else kept.push(item);
      }
      q.pending = kept;
      if (q.active && q.active.sessionId === sessionId) {
        q.active.cancelled = true;
        activeCancelled = true;
        if (q.active.playbackId) removedPlaybackIds.add(q.active.playbackId);
        this.engine.interrupt?.();
      }
      if (q.pending.length === 0) this.clearBackoff(q);
    }
    this.cancelUtterancesForSession(sessionId, "cancelled", removedPlaybackIds);
    if (q && !activeCancelled && !this.hasWorkForSession(sessionId)) this.emitIdleForSession(sessionId);
    this.retireGlobalIfIdle();
  }
  /** 会话退出/被抢占时彻底清理其队列（防止 Map 长期累积）。 */
  prune(sessionId) {
    if (this.global) {
      this.pruneGlobalSession(sessionId);
      return;
    }
    const q = this.queues.get(sessionId);
    const removedPlaybackIds = /* @__PURE__ */ new Set();
    if (q) {
      this.clearBackoff(q);
      q.epoch++;
      for (const item of q.pending) {
        item.cancelled = true;
        if (item.playbackId) removedPlaybackIds.add(item.playbackId);
      }
      if (q.active) {
        q.active.cancelled = true;
        if (q.active.playbackId) removedPlaybackIds.add(q.active.playbackId);
      }
      q.pending.length = 0;
    }
    this.openTurns.delete(sessionId);
    this.queues.delete(sessionId);
    this.cancelUtterancesForSession(sessionId, "pruned", removedPlaybackIds);
  }
  /** 全局模式：只清理某会话的句与回合标记，不删共享队列。 */
  pruneGlobalSession(sessionId) {
    const q = this.queues.get(GLOBAL_QUEUE_KEY);
    const removedPlaybackIds = /* @__PURE__ */ new Set();
    if (q) {
      const kept = [];
      for (const item of q.pending) {
        if (item.sessionId === sessionId) {
          item.cancelled = true;
          if (item.playbackId) removedPlaybackIds.add(item.playbackId);
        } else kept.push(item);
      }
      q.pending = kept;
      if (q.active && q.active.sessionId === sessionId) {
        q.active.cancelled = true;
        if (q.active.playbackId) removedPlaybackIds.add(q.active.playbackId);
      }
      if (q.pending.length === 0) this.clearBackoff(q);
    }
    this.openTurns.delete(sessionId);
    this.cancelUtterancesForSession(sessionId, "pruned", removedPlaybackIds);
    this.retireGlobalIfIdle();
  }
  /** 计算入队句的 utterance 关联（meta 优先；登记表补缺省并自动分配句序号）。 */
  resolveQueuedItem(sessionId, text, meta, epoch) {
    const item = { text, epoch, sessionId };
    const utt = meta?.playbackId ? this.utterances.get(meta.playbackId) : void 0;
    const playbackId = meta?.playbackId ?? utt?.playbackId;
    if (playbackId !== void 0) item.playbackId = playbackId;
    let sentenceIndex = meta?.sentenceIndex;
    if (utt) {
      if (utt.sessionId === void 0) utt.sessionId = sessionId;
      if (sentenceIndex === void 0) sentenceIndex = utt.nextIndex;
      utt.nextIndex = Math.max(utt.nextIndex, (sentenceIndex ?? 0) + 1);
      if (utt.kind === void 0 && meta?.kind !== void 0) utt.kind = meta.kind;
      if (utt.targetTabId === void 0 && meta?.targetTabId !== void 0) utt.targetTabId = meta.targetTabId;
    }
    if (sentenceIndex !== void 0) item.sentenceIndex = sentenceIndex;
    const sentenceCount = meta?.sentenceCount ?? utt?.sentenceCount;
    if (sentenceCount !== void 0) item.sentenceCount = sentenceCount;
    const kind = meta?.kind ?? utt?.kind;
    if (kind !== void 0) item.kind = kind;
    const targetTabId = meta?.targetTabId ?? utt?.targetTabId;
    if (targetTabId !== void 0) item.targetTabId = targetTabId;
    return item;
  }
  /** utterance 记账：一句成功下发或按空音频丢弃；全部句到齐后触发 onComplete。 */
  utteranceDone(item, outcome) {
    const playbackId = item.playbackId;
    if (!playbackId) return;
    const utt = this.utterances.get(playbackId);
    if (!utt) return;
    const index = item.sentenceIndex ?? utt.nextIndex++;
    utt.nextIndex = Math.max(utt.nextIndex, index + 1);
    if (!utt.done.has(index)) {
      utt.done.add(index);
      if (outcome === "broadcast") utt.broadcast += 1;
      else utt.dropped += 1;
    }
    if (utt.done.size < utt.sentenceCount) return;
    this.utterances.delete(playbackId);
    const result = {
      playbackId,
      sessionId: utt.sessionId ?? item.sessionId,
      sentenceCount: utt.sentenceCount,
      broadcast: utt.broadcast,
      dropped: utt.dropped
    };
    try {
      utt.onComplete?.(result);
    } catch {
    }
  }
  /** utterance 失败：删除登记并触发一次 onFailed。 */
  utteranceFailed(item, error, attempts) {
    const playbackId = item.playbackId;
    if (!playbackId) return;
    const utt = this.utterances.get(playbackId);
    if (!utt) return;
    this.utterances.delete(playbackId);
    const failure = {
      playbackId,
      sessionId: utt.sessionId ?? item.sessionId,
      sentenceIndex: item.sentenceIndex,
      text: item.text,
      error,
      message: redactSecrets(error),
      code: errorCodeOf(error),
      attempts
    };
    try {
      utt.onFailed?.(failure);
    } catch {
    }
  }
  notifyUtteranceCancelled(playbackId, reason) {
    const utt = this.utterances.get(playbackId);
    if (!utt) return;
    this.utterances.delete(playbackId);
    try {
      utt.onCancelled?.({ playbackId, sessionId: utt.sessionId ?? "", reason });
    } catch {
    }
  }
  cancelAllUtterances(reason) {
    for (const [playbackId, utt] of [...this.utterances]) {
      this.utterances.delete(playbackId);
      try {
        utt.onCancelled?.({ playbackId, sessionId: utt.sessionId ?? "", reason });
      } catch {
      }
    }
  }
  cancelUtterancesForSession(sessionId, reason, playbackIds) {
    for (const [playbackId, utt] of [...this.utterances]) {
      if (utt.sessionId !== sessionId && !(playbackIds?.has(playbackId) ?? false)) continue;
      this.utterances.delete(playbackId);
      try {
        utt.onCancelled?.({ playbackId, sessionId: utt.sessionId ?? sessionId, reason });
      } catch {
      }
    }
  }
  /** 句子被取消/作废时补发 utterance 取消通知（登记已被队列级取消删掉时为 no-op）。 */
  utteranceCancelledFromItem(item, reason) {
    if (item.playbackId) this.notifyUtteranceCancelled(item.playbackId, reason);
  }
  emitIdleForSession(sessionId) {
    if (this.closed) return;
    if (this.openTurns.has(sessionId)) return;
    try {
      this.onIdle?.(sessionId);
    } catch {
    }
  }
  /** 单句是否已作废：关闭、单句取消、或所属队列 epoch 已变。 */
  isItemDead(item, q) {
    return this.closed || item.cancelled === true || item.epoch !== q.epoch;
  }
  /**
   * 单句合成（含重试策略）：引擎声明 retryable=false 时最多 1 次（不 sleep、不 onRetry）；
   * 否则 maxAttempts（缺省 3）+ 400/800ms 退避 + synthBudgetMs 预算。取消/关闭立即返回 dead。
   */
  async synthItem(sessionId, item, q) {
    const maxAttempts = resolveMaxAttempts(this.engine);
    const startedAt = Date.now();
    let lastError = null;
    let attempts = 0;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (this.isItemDead(item, q)) return { status: "dead" };
      attempts = attempt + 1;
      try {
        const withMime = this.engine.synthesizeWithMime;
        if (withMime) {
          const r = await withMime.call(this.engine, item.text);
          if (this.isItemDead(item, q)) return { status: "dead" };
          return { status: "ok", buf: r.buf, mime: r.mime };
        }
        const buf = await this.engine.synthesize(item.text);
        if (this.isItemDead(item, q)) return { status: "dead" };
        return { status: "ok", buf, mime: null };
      } catch (e) {
        lastError = e;
        console.warn(`[dsh-hotline] synthesis failed (${attempt + 1}/${maxAttempts}): ${redactSecrets(e)}`);
        if (this.isItemDead(item, q)) return { status: "dead" };
        if (attempt >= maxAttempts - 1) break;
        const sleepMs = 400 * (attempt + 1);
        if (Date.now() - startedAt + sleepMs < this.synthBudgetMs) {
          try {
            this.onRetry?.(sessionId, attempt + 2, maxAttempts);
          } catch {
          }
          await this.retrySleep(sleepMs);
          if (this.isItemDead(item, q)) return { status: "dead" };
        } else {
          break;
        }
      }
    }
    return { status: "failed", error: lastError, attempts };
  }
  /** 下发一句的 data + final 帧（帧字段由 item 的 utterance 关联决定；旧调用不带扩展字段）。 */
  emitSentence(item, sentenceId, buf, mime) {
    const extras = {};
    if (item.playbackId !== void 0) extras.playbackId = item.playbackId;
    if (item.sentenceIndex !== void 0) extras.sentenceIndex = item.sentenceIndex;
    if (item.sentenceCount !== void 0) extras.sentenceCount = item.sentenceCount;
    if (item.kind !== void 0) extras.kind = item.kind;
    if (item.targetTabId !== void 0) extras.targetTabId = item.targetTabId;
    const dataFrame = {
      sessionId: item.sessionId,
      sentenceId,
      ...extras,
      chunkId: 0,
      final: false,
      audio: buf.toString("base64"),
      mime
    };
    for (const fn of this.listeners) {
      try {
        fn(dataFrame);
      } catch {
      }
    }
    const finalFrame = {
      sessionId: item.sessionId,
      sentenceId,
      ...extras,
      chunkId: 1,
      final: true,
      text: item.text,
      audio: "",
      mime
    };
    for (const fn of this.listeners) {
      try {
        fn(finalFrame);
      } catch {
      }
    }
  }
  async pump(queueKey, q) {
    if (this.closed || q.busy || q.backoffTimer !== void 0) return;
    q.busy = true;
    const idled = /* @__PURE__ */ new Set();
    const touchedSessions = /* @__PURE__ */ new Set();
    let currentSessionId = this.global ? "" : queueKey;
    const emitIdleIfDone = (sessionId) => {
      if (!this.global || idled.has(sessionId)) return;
      if (this.openTurns.has(sessionId)) return;
      if (this.hasWorkForSession(sessionId)) return;
      idled.add(sessionId);
      try {
        this.onIdle?.(sessionId);
      } catch {
      }
    };
    try {
      while (q.pending.length > 0) {
        if (this.closed) break;
        const item = q.pending.shift();
        q.active = item;
        const sessionId = item.sessionId;
        currentSessionId = sessionId;
        touchedSessions.add(sessionId);
        const res = await this.synthItem(sessionId, item, q);
        if (this.closed) {
          if (q.active === item) q.active = void 0;
          break;
        }
        if (res.status === "dead" || item.cancelled || item.epoch !== q.epoch) {
          if (q.active === item) q.active = void 0;
          this.utteranceCancelledFromItem(item, "cancelled");
          emitIdleIfDone(sessionId);
          continue;
        }
        if (res.status === "failed") {
          if (q.active === item) q.active = void 0;
          q.failStreak++;
          this.utteranceFailed(item, res.error, res.attempts);
          this.onSkip?.(sessionId, item.text, q.failStreak);
          if (q.failStreak >= 2) {
            q.errorNotified = true;
            break;
          }
          emitIdleIfDone(sessionId);
          continue;
        }
        const buf = res.buf;
        if (isEmptyAudio(buf)) {
          if (q.active === item) q.active = void 0;
          this.utteranceDone(item, "dropped");
          emitIdleIfDone(sessionId);
          continue;
        }
        q.errorNotified = false;
        q.failStreak = 0;
        q.backoff = 0;
        const sentenceId = this.seq++;
        const mime = res.mime ?? this.engine.mime;
        this.emitSentence(item, sentenceId, buf, mime);
        this.utteranceDone(item, "broadcast");
        if (q.active === item) q.active = void 0;
        emitIdleIfDone(sessionId);
      }
    } catch (e) {
      const sid = q.active?.sessionId ?? currentSessionId;
      console.warn(`[dsh-hotline] TTS unavailable: sid=${sid} err=${redactSecrets(e)}`);
      if (!q.errorNotified) {
        q.errorNotified = true;
        this.onError?.(sid);
      }
    } finally {
      q.busy = false;
      if (this.queues.get(queueKey) !== q) return;
      if (this.closed) return;
      if (q.pending.length === 0) {
        if (this.global) {
          for (const sid of touchedSessions) emitIdleIfDone(sid);
          this.retireGlobalIfIdle();
        } else {
          if (!this.openTurns.has(queueKey)) {
            try {
              this.onIdle?.(queueKey);
            } catch {
            }
          }
          if (!this.openTurns.has(queueKey)) this.queues.delete(queueKey);
        }
      } else {
        const delay = q.errorNotified ? Math.max(1e3, q.backoff) : 0;
        q.backoff = Math.min(8e3, delay + 1e3);
        if (delay > 0) {
          const timer = setTimeout(() => {
            this.backoffTimers.delete(timer);
            if (q.backoffTimer === timer) q.backoffTimer = void 0;
            void this.pump(queueKey, q);
          }, delay);
          q.backoffTimer = timer;
          this.backoffTimers.add(timer);
        } else void this.pump(queueKey, q);
      }
    }
  }
  async close() {
    this.closed = true;
    this.openTurns.clear();
    this.cancelAllUtterances("closed");
    for (const q of this.queues.values()) q.backoffTimer = void 0;
    for (const timer of this.backoffTimers) clearTimeout(timer);
    this.backoffTimers.clear();
    for (const entry of this.retryTimers) {
      clearTimeout(entry.timer);
      entry.resolve();
    }
    this.retryTimers.clear();
    await this.engine.close();
  }
};

// src/tts-local.ts
import { fork } from "node:child_process";

// src/tts-runtime.ts
import { spawnSync } from "node:child_process";
var probeNode = (command, env) => {
  try {
    const r = spawnSync(
      command,
      ["-p", "JSON.stringify([process.versions.node, !!process.versions.electron, process.execPath])"],
      { env, encoding: "utf8", timeout: 5e3, windowsHide: true }
    );
    if (r.status !== 0) return null;
    const [version, electron, execPath] = JSON.parse(r.stdout.trim());
    return !electron && Number.parseInt(version, 10) >= 18 && typeof execPath === "string" ? execPath : null;
  } catch {
    return null;
  }
};
var NATIVE_RUNTIME_UNAVAILABLE = 'Local Kokoro cannot run inside the Electron-based desktop host (native add-on blocked: "External buffers are not allowed"). Install Node.js >= 18 on PATH (or set HOTLINE_NODE to its path), or switch the read-aloud engine to Edge or VITS.';
var NativeRuntimeUnavailableError = class extends Error {
  code = "kokoro_needs_node";
  constructor() {
    super(NATIVE_RUNTIME_UNAVAILABLE);
    this.name = "NativeRuntimeUnavailableError";
  }
};
var cached;
function resolveNativeRuntime(opts = {}) {
  const env = opts.env ?? process.env;
  const useCache = opts.useCache ?? opts.env === void 0;
  if (useCache && cached !== void 0) return cached;
  const electron = opts.electron ?? !!process.versions.electron;
  let result;
  if (!electron) {
    result = { env };
  } else {
    const childEnv = { ...env };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const probe = opts.probe ?? probeNode;
    const candidates = [env.HOTLINE_NODE, "node"].filter((c) => typeof c === "string" && c.length > 0);
    let execPath = null;
    for (const c of candidates) {
      execPath = probe(c, childEnv);
      if (execPath) break;
    }
    result = execPath ? { execPath, env: childEnv } : null;
  }
  if (useCache && result !== null) cached = result;
  return result;
}

// src/tts-local.ts
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { join as join4 } from "node:path";
import { statSync as statSync2 } from "node:fs";

// src/voice-catalog.ts
var OPENAI_PRESETS = Object.fromEntries(
  Object.entries(TTS_OPENAI_PRESETS).map(([id, p2]) => [
    id,
    {
      baseUrl: p2.baseUrl,
      model: p2.model,
      voice: p2.voice,
      voices: [...p2.voices]
    }
  ])
);

// src/tts-local.ts
var TTS_MODEL_REPO = "csukuangfj/sherpa-onnx-vits-zh-ll";
var KOKORO_MODEL_DIR_INT8 = "csukuangfj/kokoro-int8-multi-lang-v1_1";
var KOKORO_MODEL_DIR_FP32 = "csukuangfj/kokoro-multi-lang-v1_1";
var kokoroModelDir = (m) => m === "fp32" ? KOKORO_MODEL_DIR_FP32 : KOKORO_MODEL_DIR_INT8;
var TTS_MODEL_FILES = [
  { file: "model.onnx", sha256: "6c349bdd73dc928234dd7bc86929748bba32cd5264d32d915bf7b7aa0595965b" },
  { file: "lexicon.txt", sha256: "b3a82f16b286c424953dea3686039e7ab465fa8e15d87ef8abd0ec69175beb21" },
  { file: "tokens.txt", sha256: "34b035b9aeb070df6188b022f29c00e0e142c7ade9f25611ced65db5e9cc8402" },
  { file: "G_multisperaker_latest.json", sha256: "f31e4bf23827c3528fdf090fd7b6fb8e63333709b80670d40fa864f1fa9fadf3" },
  { file: "date.fst", sha256: "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718" },
  { file: "phone.fst", sha256: "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7" },
  { file: "number.fst", sha256: "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd" }
];
function voiceToSid(voice) {
  const v = String(voice ?? "").trim().toLowerCase();
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    if (n >= 0 && n < VITS_SPEAKERS.length) return n;
  }
  const hit = VITS_SPEAKERS.find((s) => s.name.toLowerCase() === v);
  return hit ? hit.sid : 0;
}
function kokoroVoiceToSid(voice) {
  const v = String(voice ?? "").trim().toLowerCase();
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    if (n >= 0 && n <= KOKORO_VOICES.length - 1) return n;
  }
  const hit = KOKORO_VOICES.find((s) => s.name.toLowerCase() === v);
  return hit ? hit.sid : 48;
}
function floatToPcm16(samples) {
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(s < 0 ? s * 32768 : s * 32767, i * 2);
  }
  return buf;
}
function pcmToWav(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
var VITS_SPEC = {
  files: TTS_MODEL_FILES,
  workerPaths: (dir) => ({
    model: join4(dir, "model.onnx"),
    lexicon: join4(dir, "lexicon.txt"),
    tokens: join4(dir, "tokens.txt"),
    date: join4(dir, "date.fst"),
    phone: join4(dir, "phone.fst"),
    number: join4(dir, "number.fst")
  }),
  defaultVoice: "suyingxue",
  toSid: voiceToSid
};
var KOKORO_SHARED_FILES = [
  { file: "voices.bin", sha256: "e64a5a581d8c2a350d848f51c3121657cd83aa07ed6109172177345874a7244c" },
  { file: "tokens.txt", sha256: "931ab2df2400cd65d580a22402024c2347ced8ae9ea300e545144b1aacc48e14" },
  { file: "lexicon-us-en.txt", sha256: "7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14" },
  { file: "lexicon-zh.txt", sha256: "11111d8cd695fba2ace1367a1d0a708b586e6ef5c1f9be91da5d7eef129b651c" },
  { file: "espeak-ng-data/phontab", sha256: "886f3fa402cb0ba73d483aa8ad000af47a6b7cc06293c75a97913fba68a530f6" },
  { file: "date-zh.fst", sha256: "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718" },
  { file: "number-zh.fst", sha256: "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd" },
  { file: "phone-zh.fst", sha256: "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7" }
];
var kokoroWorkerPaths = (dir, modelFile) => ({
  model: join4(dir, modelFile),
  voices: join4(dir, "voices.bin"),
  tokens: join4(dir, "tokens.txt"),
  dataDir: join4(dir, "espeak-ng-data"),
  lexicon: [join4(dir, "lexicon-us-en.txt"), join4(dir, "lexicon-zh.txt")].join(","),
  date: join4(dir, "date-zh.fst"),
  phone: join4(dir, "phone-zh.fst"),
  number: join4(dir, "number-zh.fst"),
  lang: ""
});
function kokoroSpec(model) {
  const main = model === "fp32" ? { file: "model.onnx", revision: "914313412b607d95400bcd12446233fbd1248801", sha256: "acc4adc175b9d9986106cd20060329673ad5a2e12ef3c557d2d3745b694f8b38" } : { file: "model.int8.onnx", revision: "155831f1b4ba23b1f5c058be6a61df90cefb2a37", sha256: "bda15858163726a492d02a9a727bc263551b86ac77f90812c4b30ff41d380e26" };
  return {
    files: [main, ...KOKORO_SHARED_FILES.map((f) => ({ ...f, revision: main.revision }))],
    workerPaths: (dir) => kokoroWorkerPaths(dir, main.file),
    defaultVoice: "zf_xiaobei",
    toSid: kokoroVoiceToSid
  };
}
var CALL_TIMEOUT_MS = 12e4;
function createSherpaLocalEngine(options) {
  const { cacheDir, modelHost, allowCustomHost, broadcast } = options;
  let downloadProgress = null;
  const trackedBroadcast = (event, payload) => {
    if (event === "asr-progress" && payload && typeof payload === "object") {
      const pr = payload;
      if (typeof pr.file === "string" && typeof pr.percent === "number") {
        downloadProgress = { file: pr.file, percent: Math.min(100, Math.max(0, pr.percent)) };
      }
    }
    broadcast(event, payload);
  };
  const kokoroModel = options.model ?? "int8";
  const spec = options.kind === "kokoro" ? kokoroSpec(kokoroModel) : VITS_SPEC;
  const repoName = options.kind === "kokoro" ? kokoroModelDir(kokoroModel) : TTS_MODEL_REPO;
  const repoDir = join4(cacheDir, repoName);
  const workerPath = fileURLToPath2(new URL("./tts-vits-worker.cjs", import.meta.url));
  let child = null;
  let childInit = false;
  let closed = false;
  const dlAbort = new AbortController();
  let starting = false;
  let initInterrupted = false;
  const respawnChild = async (userInterrupt = false) => {
    if (starting && userInterrupt) initInterrupted = true;
    if (child) {
      child.kill();
      child = null;
    }
    childInit = false;
    if (!starting) ready = null;
  };
  let voice = spec.defaultVoice;
  let speed = 1;
  let ready = null;
  let engineLoading = false;
  let engineError;
  let engineErrorCode;
  let nextId = 1;
  const pending = /* @__PURE__ */ new Map();
  const call = (msg, timeoutMs = CALL_TIMEOUT_MS) => new Promise((resolve, reject2) => {
    if (!child) {
      reject2(new Error("tts child not running"));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      if (!pending.delete(id)) return;
      reject2(new Error(`tts child call timeout: ${String(msg.type)}`));
      if (msg.type !== "close") void respawnChild();
    }, timeoutMs);
    pending.set(id, {
      owner: child,
      resolve: (r) => (clearTimeout(timer), resolve(r)),
      reject: (e) => (clearTimeout(timer), reject2(e))
    });
    try {
      child.send({ id, ...msg });
    } catch (e) {
      if (pending.delete(id)) {
        clearTimeout(timer);
        if (msg.type !== "close") void respawnChild();
        reject2(e instanceof Error ? e : new Error(String(e)));
      }
    }
  });
  const rejectAll = (e, owner) => {
    for (const [id, p2] of pending) {
      if (owner && p2.owner !== owner) continue;
      pending.delete(id);
      p2.reject(e);
    }
  };
  let initFailUntil = 0;
  let initFailError = null;
  const initCooldownMs = options.initFailureCooldownMs ?? 6e4;
  const ensureReady = () => {
    if (ready && child) return ready;
    if (ready && !child && !starting) ready = null;
    if (Date.now() < initFailUntil) {
      return Promise.reject(initFailError ?? new Error("local TTS engine is in failure cooldown"));
    }
    if (!ready) {
      ready = (async () => {
        starting = true;
        initInterrupted = false;
        engineLoading = true;
        engineError = void 0;
        engineErrorCode = void 0;
        downloadProgress = null;
        try {
          if (closed) return;
          if (!child || !childInit) {
            for (const f of spec.files) {
              const ok = await ensureModelFile({
                repo: repoName,
                repoDir,
                spec: f,
                primaryHost: modelHost(),
                allowCustomHost,
                broadcast: trackedBroadcast,
                signal: dlAbort.signal
              });
              if (closed) return;
              if (!ok) throw new Error("local TTS model download/verify failed: " + f.file);
            }
            if (options.kind === "kokoro") {
              const treeOk = await ensureModelTree({
                repo: repoName,
                repoDir,
                subdir: "espeak-ng-data",
                primaryHost: modelHost(),
                allowCustomHost,
                broadcast: trackedBroadcast,
                signal: dlAbort.signal,
                // I-3：本地完整则 0 网络；无清单的旧缓存以哨兵 + 文件数兜底。
                // 取上游整树文件数（HF API 实测 int8/fp32 均 355）：低于它一律联网补全，半成品树不会被误判完整。
                sentinel: "espeak-ng-data/phontab",
                minFiles: 355
              });
              if (closed) return;
              if (!treeOk) throw new Error("local TTS model download failed: espeak-ng-data");
            }
            if (!child) {
              const runtime = options.kind === "kokoro" ? resolveNativeRuntime() : { env: process.env };
              if (!runtime) throw new NativeRuntimeUnavailableError();
              child = fork(workerPath, [], {
                stdio: ["ignore", "ignore", "pipe", "ipc"],
                ...runtime.execPath ? { execPath: runtime.execPath, env: runtime.env } : {}
              });
              const me = child;
              let stderrTail = "";
              child.stderr?.on("data", (chunk) => {
                stderrTail += String(chunk);
                const lines = stderrTail.split("\n");
                stderrTail = lines.pop() ?? "";
                for (const line of lines) {
                  const s = line.trim();
                  if (!s) continue;
                  if (/Skip unknown phonemes/.test(s)) continue;
                  console.error(`[tts-worker:${options.kind}] ${s}`);
                }
              });
              child.on("message", (m) => {
                const p2 = pending.get(m.id);
                if (!p2) return;
                pending.delete(m.id);
                if (m.ok) p2.resolve(m);
                else p2.reject(new Error(m.error ?? "tts child error"));
              });
              child.on("error", (e) => {
                rejectAll(e instanceof Error ? e : new Error(String(e)), me);
                if (child !== me) return;
                child = null;
                childInit = false;
                if (!starting) ready = null;
              });
              child.on("exit", (code) => {
                rejectAll(new Error(`tts child exited with code ${code}`), me);
                if (child !== me) return;
                child = null;
                childInit = false;
                if (!starting) ready = null;
              });
            }
            if (!childInit) {
              const init = await call({ type: "init", kind: options.kind, paths: spec.workerPaths(repoDir) });
              if (closed) return;
              if (!init.ok) throw new Error(init.error ?? "tts child init failed");
              childInit = true;
            }
          }
          broadcast("tts-ready", { engine: options.kind, worker: true });
        } catch (e) {
          engineError = e instanceof Error ? e.message : String(e);
          engineErrorCode = e instanceof NativeRuntimeUnavailableError ? e.code : void 0;
          throw e;
        } finally {
          engineLoading = false;
          starting = false;
          downloadProgress = null;
        }
      })().then(
        (v) => {
          return v;
        },
        (e) => {
          ready = null;
          if (!initInterrupted && !closed) {
            initFailUntil = Date.now() + initCooldownMs;
            initFailError = e instanceof Error ? e : new Error(String(e));
          }
          throw e;
        }
      );
    }
    return ready;
  };
  return {
    mime: "audio/wav",
    updateVoice(nextVoice, nextRate) {
      voice = nextVoice || voice;
      if (typeof nextRate === "number" && Number.isFinite(nextRate)) {
        speed = Math.min(2, Math.max(0.5, nextRate));
      }
    },
    status() {
      const files = spec.files.map((f) => {
        const p2 = join4(repoDir, f.file);
        let exists = false;
        let size = 0;
        try {
          const st = statSync2(p2);
          exists = st.isFile();
          size = st.size;
        } catch {
        }
        return { name: f.file, exists, size };
      });
      return {
        engine: options.kind,
        ready: childInit === true,
        loading: engineLoading,
        error: engineError,
        errorCode: engineErrorCode,
        progress: downloadProgress ?? void 0,
        local: {
          repo: repoName,
          ready: files.every((f) => f.exists),
          loading: engineLoading,
          error: engineError,
          files
        }
      };
    },
    // 设置面板「下载」按钮：无文本也触发模型下载 + 子进程初始化（与首次合成路径一致）。
    prepare: () => {
      initFailUntil = 0;
      initFailError = null;
      return ensureReady();
    },
    async synthesize(text, opts = {}) {
      if (closed) throw new Error("local TTS engine closed");
      await ensureReady();
      if (closed) throw new Error("local TTS engine closed");
      const sid = spec.toSid(opts.voice ?? voice);
      const spd = typeof opts.rate === "number" && Number.isFinite(opts.rate) ? Math.min(2, Math.max(0.5, opts.rate)) : speed;
      const segments = parseEmotionTags(text);
      if (segments.length === 0) {
        return Buffer.alloc(0);
      }
      const chunks = [];
      let resolvedSampleRate = 0;
      let needsRespawn = true;
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const preBreak = seg.preBreakMs ?? 0;
        let res = await call({ type: "synth", text: seg.text, sid, speed: spd });
        if (!res.ok && /Aborted/.test(res.error ?? "") && needsRespawn) {
          await respawnChild();
          res = await call({ type: "synth", text: seg.text, sid, speed: spd });
          needsRespawn = false;
        }
        if (!res.ok) throw new Error(res.error ?? "local TTS synthesis failed");
        if (typeof res.samples !== "string" || res.samples.length === 0) continue;
        const bytes = Buffer.from(res.samples, "base64");
        const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        if (samples.length === 0) continue;
        const sr = res.sampleRate || 16e3;
        if (!resolvedSampleRate) resolvedSampleRate = sr;
        if (seg.whisper) {
          for (let j = 0; j < samples.length; j++) samples[j] *= 0.5;
        }
        chunks.push(samples);
        if (preBreak > 0 && resolvedSampleRate) {
          chunks.push(new Float32Array(Math.round(resolvedSampleRate * preBreak / 1e3)));
        }
      }
      if (chunks.length === 0) {
        return Buffer.alloc(0);
      }
      const total = chunks.reduce((acc, c) => acc + c.length, 0);
      const merged = new Float32Array(total);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.length;
      }
      return pcmToWav(floatToPcm16(merged), resolvedSampleRate || 16e3);
    },
    async close() {
      closed = true;
      dlAbort.abort();
      const c = child;
      if (c) {
        try {
          await call({ type: "close" }, 100);
        } catch {
        }
        try {
          c.kill();
        } catch {
        }
      }
      child = null;
      childInit = false;
      ready = null;
    },
    interrupt() {
      void respawnChild(true);
    }
  };
}
function createSherpaVitsEngine(options) {
  return createSherpaLocalEngine({ ...options, kind: "vits" });
}
function createSherpaKokoroEngine(options) {
  return createSherpaLocalEngine({ ...options, kind: "kokoro" });
}

// src/security.ts
var LOOPBACK_ADDRESSES = /* @__PURE__ */ new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
function isLoopbackRequest(req) {
  const addr = req.socket.remoteAddress ?? "";
  return LOOPBACK_ADDRESSES.has(addr);
}
function sameOriginRequest(req) {
  const sfs = req.headers["sec-fetch-site"];
  if (typeof sfs === "string" && sfs.toLowerCase() === "cross-site") return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host;
    const xfh = req.headers["x-forwarded-host"];
    const host = (typeof xfh === "string" && xfh ? xfh.split(",")[0].trim() : "") || req.headers.host;
    if (!host) return false;
    return originHost === host;
  } catch {
    return false;
  }
}
var RateLimiter = class {
  buckets = /* @__PURE__ */ new Map();
  /** 每个 key 的窗口（回收到期键时按桶自身窗口判断；修复短窗请求误清长窗桶，2026-11-20 复核）。 */
  windows = /* @__PURE__ */ new Map();
  maxKeys;
  constructor(maxKeys = 1e4) {
    this.maxKeys = maxKeys;
  }
  /** 命中一次；返回是否允许。maxHits 次 / windowMs 毫秒。 */
  hit(key, maxHits, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= this.maxKeys) this.prune(now);
      if (this.buckets.size >= this.maxKeys) return false;
      bucket = [];
      this.buckets.set(key, bucket);
    }
    const prevWindow = this.windows.get(key) ?? 0;
    if (windowMs > prevWindow) this.windows.set(key, windowMs);
    while (bucket.length > 0 && bucket[0] <= cutoff) bucket.shift();
    if (bucket.length >= maxHits) return false;
    bucket.push(now);
    return true;
  }
  /** 定期清理（由调用方在低频路径触发即可）：每个桶按自身窗口判断是否全过期。 */
  prune(now = Date.now(), fallbackWindowMs = 6e4) {
    for (const [key, bucket] of this.buckets) {
      const cutoff = now - (this.windows.get(key) ?? fallbackWindowMs);
      while (bucket.length > 0 && bucket[0] <= cutoff) bucket.shift();
      if (bucket.length === 0) {
        this.buckets.delete(key);
        this.windows.delete(key);
      }
    }
  }
};

// src/llm-correct.ts
async function correctText(ctx, text, lang) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return text;
  try {
    const llm = ctx?.get?.("llm");
    const sel = ctx?.get?.("agentDefaultModel")?.currentSelection?.();
    if (!llm || typeof llm.stream !== "function") return text;
    if (!sel?.provider || !sel?.model) return text;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error("llm correction timeout")), 1e4);
    const maxAllowed = Math.max(trimmed.length * 3, trimmed.length + 24);
    let out = "";
    try {
      const stream = llm.stream({
        provider: sel.provider,
        model: sel.model,
        system: correctionSystem(lang),
        signal: ac.signal,
        messages: [{ role: "user", content: [{ type: "text", text: trimmed }] }]
      });
      for await (const chunk of stream) {
        if (chunk && chunk.type === "text-delta" && typeof chunk.text === "string") {
          out += chunk.text;
          if (out.length > maxAllowed + 32) {
            ac.abort(new Error("llm correction output exceeded max length"));
            return text;
          }
        }
      }
    } finally {
      clearTimeout(timer);
    }
    return applyCorrectionGuards(text, out);
  } catch (e) {
    console.warn(`[dsh-hotline] llm correction failed: ${redactSecrets(e)}`);
    return text;
  }
}

// src/audio-format.ts
function sniffAudioMime2(buf, fallback) {
  if (buf.length === 0) return fallback;
  if (buf[0] === 255) {
    if (buf.length >= 7 && (buf[1] & 246) === 240) return "audio/aac";
    if (buf.length >= 3 && (buf[1] & 224) === 224 && (buf[1] & 24) !== 8 && ((buf[1] & 6) === 2 || (buf[1] & 6) === 4) && (buf[2] & 240) !== 240 && (buf[2] & 12) !== 12) {
      return "audio/mpeg";
    }
    return fallback;
  }
  return sniffAudioMime(buf) ?? fallback;
}

// src/online-tts.ts
var CUSTOM_PRESET_ID = "custom";
var trim = (v) => typeof v === "string" ? v.trim() : "";
function lookupPreset(presetId) {
  const id = trim(presetId);
  if (!id || id === CUSTOM_PRESET_ID) return null;
  return Object.hasOwn(OPENAI_PRESETS, id) ? OPENAI_PRESETS[id] : null;
}
function resolveOnlineTts(overrides, config) {
  const preset = lookupPreset(overrides.presetId);
  const settingBase = trim(overrides.baseUrl);
  const presetBase = trim(preset?.baseUrl);
  const configBase = trim(config.baseUrl);
  const baseUrl = settingBase || presetBase || configBase;
  const settingModel = trim(overrides.model);
  const presetModel = trim(preset?.model);
  const configModel = trim(config.model);
  const model = settingModel || presetModel || configModel;
  const settingVoice = trim(overrides.voice);
  const presetVoice = trim(preset?.voice);
  const configVoice = trim(config.voice);
  const voice = settingVoice || presetVoice || configVoice;
  const settingKey = trim(overrides.apiKey);
  const presetId = trim(overrides.presetId);
  const settingsPresetKey = preset !== null && presetId && Object.hasOwn(overrides.apiKeys ?? {}, presetId) && typeof overrides.apiKeys?.[presetId] === "string" ? trim(overrides.apiKeys?.[presetId]) : "";
  const presetKey = presetId && presetId !== "__proto__" && presetId !== "constructor" && presetId !== "prototype" && config.apiKeys && Object.hasOwn(config.apiKeys, presetId) && typeof config.apiKeys[presetId] === "string" ? trim(config.apiKeys[presetId]) : "";
  const configKey = trim(config.apiKey);
  const apiKey = settingsPresetKey || settingKey || presetKey || configKey;
  return {
    presetId,
    baseUrl,
    model,
    voice,
    apiKey,
    from: {
      baseUrl: settingBase ? "settings" : presetBase ? "preset" : configBase ? "config" : "none",
      model: settingModel ? "settings" : presetModel ? "preset" : configModel ? "config" : "none",
      voice: settingVoice ? "settings" : presetVoice ? "preset" : configVoice ? "config" : "none",
      apiKey: settingsPresetKey ? "settingsPreset" : settingKey ? "settings" : presetKey ? "presetKey" : configKey ? "configKey" : "none"
    }
  };
}

// src/tts-openai.ts
var MIME = { mp3: "audio/mpeg", wav: "audio/wav" };
var MAX_ERROR_MESSAGE_CHARS = 240;
var RemoteTtsError = class extends Error {
  code;
  constructor(name2, code, message) {
    super(message);
    this.name = name2;
    this.code = code;
  }
};
var OpenAiTtsError = class extends RemoteTtsError {
  constructor(code, message) {
    super("OpenAiTtsError", code, message);
  }
};
function resolveTtsEndpointUrl(baseUrl, suffix, makeError) {
  try {
    if (suffix === "/audio/speech") return resolveSpeechEndpointUrl(baseUrl);
    const url = validateEndpointUrl(baseUrl);
    const noSlash = url.pathname.replace(/\/+$/, "");
    const base = noSlash.endsWith(suffix) ? noSlash.slice(0, -suffix.length) : noSlash;
    url.pathname = `${base}${suffix}`;
    return url.toString();
  } catch (e) {
    throw makeError(e instanceof Error ? e.message : String(e));
  }
}
function speechUrl(baseUrl) {
  return resolveTtsEndpointUrl(baseUrl, "/audio/speech", (message) => new OpenAiTtsError("openai_bad_url", message));
}
function abortError() {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}
var RemoteTtsEngineBase = class {
  kind;
  url;
  configError;
  apiKey;
  timeoutMs;
  cooldownMs;
  fetchImpl;
  now;
  fallbackVoice;
  makeError;
  voice;
  rate;
  lastMime;
  fallbackFactory;
  fallbackEngine = null;
  inflight = /* @__PURE__ */ new Set();
  closed = false;
  downUntil = 0;
  lastError;
  constructor(init) {
    this.kind = init.kind;
    this.url = init.url;
    this.configError = init.configError;
    this.apiKey = init.apiKey ?? "";
    this.timeoutMs = init.timeoutMs;
    this.cooldownMs = init.cooldownMs;
    this.fetchImpl = init.fetchImpl;
    this.now = init.now;
    this.fallbackFactory = init.fallback;
    this.fallbackVoice = init.fallbackVoice;
    this.makeError = init.makeError;
    this.voice = init.voice;
    this.lastMime = init.initialMime;
    this.lastError = init.configError;
  }
  /** 最近一次成功合成所用格式（远程或回退引擎的 MIME 可能不同；并发请用 synthesizeWithMime）。 */
  get mime() {
    return this.lastMime;
  }
  updateVoice(voice, rate) {
    this.voice = voice.trim() || this.fallbackVoice;
    if (rate !== void 0 && Number.isFinite(rate)) this.rate = rate;
  }
  resolveVoice(options) {
    return (options.voice || this.voice || "").trim();
  }
  resolveRate(options) {
    return options.rate ?? this.rate;
  }
  async synthesize(text, options = {}) {
    return (await this.synthesizeWithMime(text, options)).buf;
  }
  /** 合成并**随结果返回**本句专属 MIME（B6：不从共享 this.lastMime 事后回读，并发异构容器不串味）。 */
  async synthesizeWithMime(text, options = {}) {
    if (this.closed) throw this.makeError("closed", "remote TTS engine closed");
    const input = stripEmotionTags(text).replace(/\s+/g, " ").trim();
    if (input === "") return { buf: Buffer.alloc(0), mime: this.lastMime };
    if (this.now() >= this.downUntil) {
      try {
        const res = await this.remote(input, options);
        this.lastError = void 0;
        return res;
      } catch (e) {
        if (this.closed) throw this.makeError("closed", "remote TTS engine closed");
        if (e.name === "AbortError" && !(e instanceof RemoteTtsError)) throw e;
        const err = e instanceof RemoteTtsError ? e : this.makeError("unreachable", String(e));
        this.lastError = err;
        this.downUntil = this.now() + this.cooldownMs;
        if (!this.fallbackFactory) throw err;
        console.warn(`[dsh-hotline] remote TTS failed, using the local fallback for ${this.cooldownMs} ms: ${redactSecrets(err)}`);
      }
    }
    if (this.closed) throw this.makeError("closed", "remote TTS engine closed");
    return this.viaFallback(text, options);
  }
  async remote(input, options) {
    if (this.url === null) throw this.configError ?? this.makeError("bad_url", "remote TTS endpoint is not configured");
    const { headers, body } = this.buildRequest(input, options);
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, this.timeoutMs);
    this.inflight.add(ac);
    try {
      const res = await this.fetchImpl(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ac.signal,
        redirect: "error"
      });
      if (!res.ok) {
        const detail = await readRedactedHttpErrorMessage(res, MAX_TTS_ERROR_BYTES, MAX_ERROR_MESSAGE_CHARS, ac.signal);
        throw this.makeError("http_error", detail);
      }
      const out = await this.parseResponse(res, ac.signal);
      this.lastMime = out.mime;
      return out;
    } catch (e) {
      if (timedOut) throw this.makeError("timeout", `no audio within ${this.timeoutMs} ms`);
      if (ac.signal.aborted) throw abortError();
      throw e;
    } finally {
      clearTimeout(timer);
      this.inflight.delete(ac);
    }
  }
  async viaFallback(text, options) {
    if (this.closed) throw this.makeError("closed", "remote TTS engine closed");
    if (!this.fallbackFactory) {
      throw this.lastError ?? this.makeError("unreachable", "remote TTS unavailable");
    }
    this.fallbackEngine ??= this.fallbackFactory();
    const fb = this.fallbackEngine;
    const rateOpt = { rate: options.rate ?? this.rate };
    const res = fb.synthesizeWithMime ? await fb.synthesizeWithMime(text, rateOpt) : { buf: await fb.synthesize(text, rateOpt), mime: fb.mime };
    this.lastMime = res.mime;
    return res;
  }
  interrupt() {
    for (const ac of this.inflight) ac.abort();
    this.inflight.clear();
    this.fallbackEngine?.interrupt?.();
  }
  status() {
    const fallingBack = this.now() < this.downUntil;
    const err = this.lastError ?? this.configError;
    return {
      engine: this.kind,
      // 未配置（baseUrl/model/key 缺失）即非就绪：ready 与 error 必须一致，
      // 不得出现 ready=true 却带 *_not_configured 的矛盾态。
      ready: !fallingBack && !this.configError,
      loading: false,
      error: err?.message,
      errorCode: err?.code,
      // 2026-11-20 UX：只回布尔——状态卡据此提示「缺 API Key」，绝不回传 key。
      keyPresent: Boolean(this.apiKey && this.apiKey.trim().length > 0)
    };
  }
  async close() {
    this.closed = true;
    this.interrupt();
    const fb = this.fallbackEngine;
    this.fallbackEngine = null;
    await fb?.close();
  }
};
var OpenAiTtsEngine = class extends RemoteTtsEngineBase {
  options;
  constructor(options) {
    let url = null;
    let configError;
    try {
      if (!options.baseUrl.trim() || !options.model.trim()) throw new OpenAiTtsError("openai_not_configured", "openaiTts.baseUrl and openaiTts.model are required");
      url = speechUrl(options.baseUrl);
    } catch (e) {
      configError = e instanceof OpenAiTtsError ? e : new OpenAiTtsError("openai_bad_url", String(e));
    }
    const format = options.responseFormat ?? "mp3";
    super({
      kind: "openai",
      url,
      configError,
      voice: options.voice,
      fallbackVoice: options.voice,
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs ?? 8e3,
      cooldownMs: options.cooldownMs ?? 3e4,
      fallback: options.fallback,
      fetchImpl: options.fetchImpl ?? fetch,
      now: options.now ?? Date.now,
      initialMime: MIME[format],
      makeError: (suffix, message) => new OpenAiTtsError(`openai_${suffix}`, message)
    });
    this.options = options;
  }
  buildRequest(input, options) {
    const body = {
      model: this.options.model,
      input,
      response_format: this.options.responseFormat ?? "mp3"
    };
    const voice = this.resolveVoice(options);
    if (voice) body.voice = voice;
    const rate = this.resolveRate(options);
    if (rate !== void 0 && rate > 0 && rate !== 1) body.speed = rate;
    if (this.options.instructions) body.instructions = this.options.instructions;
    const headers = { "content-type": "application/json" };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    return { headers, body };
  }
  async parseResponse(res, signal) {
    const ctype = (res.headers.get("content-type") ?? "").toLowerCase();
    const buf = Buffer.from(
      await readBoundedStreamBytes(
        res,
        MAX_AUDIO_BYTES,
        signal,
        () => this.makeError("too_large", `audio response exceeds ${MAX_AUDIO_BYTES} bytes`)
      )
    );
    if (buf.length === 0) throw this.makeError("empty_audio", "empty audio");
    const sniffed = sniffAudioMime2(buf, "");
    let mime;
    if (sniffed) {
      mime = sniffed;
    } else if (ctype.startsWith("audio/")) {
      const head = buf.subarray(0, 64).toString("utf8").trimStart();
      if (head.startsWith("<") || head.startsWith("{") || head.startsWith("[")) {
        throw this.makeError("bad_payload", "audio content-type but textual body");
      }
      mime = ctype.split(";")[0].trim();
    } else {
      throw this.makeError("bad_payload", `non-audio response (content-type: ${ctype || "none"})`);
    }
    this.lastMime = mime;
    return { buf, mime };
  }
};

// src/engine-rebuild.ts
function stableApiKeys(m) {
  if (m === null || typeof m !== "object" || Array.isArray(m)) return "";
  const rec = m;
  const keys = Object.keys(rec).filter((k) => typeof rec[k] === "string").sort();
  return JSON.stringify(keys.map((k) => [k, rec[k]]));
}
function engineRebuildReason(prev, next, engineKind, activeKokoroModel) {
  if (next.ttsEngine !== engineKind) return "engine-switch";
  if (engineKind === "mimo" && next.mimoApiKey !== prev.mimoApiKey) return "mimo-key";
  if (engineKind === "kokoro" && next.kokoroModel !== activeKokoroModel) return "kokoro-model";
  if (engineKind === "openai" && (next.openaiPreset !== prev.openaiPreset || next.openaiBaseUrl !== prev.openaiBaseUrl || next.openaiModel !== prev.openaiModel || next.openaiApiKey !== prev.openaiApiKey || stableApiKeys(next.openaiApiKeys) !== stableApiKeys(prev.openaiApiKeys))) {
    return "openai-config";
  }
  return null;
}

// src/settings-view.ts
var SECRET_SETTING_KEYS = ["openaiApiKey", "mimoApiKey", "openaiApiKeys"];
function publicSettingsView(vset, presence, fromConfig) {
  return {
    value: { ...vset, openaiApiKey: "", mimoApiKey: "", openaiApiKeys: {} },
    keys: { openaiApiKey: Boolean(presence.openaiApiKey), mimoApiKey: Boolean(presence.mimoApiKey), openaiApiKeys: boolMap(presence.openaiApiKeys) },
    keysFromConfig: {
      openaiApiKey: Boolean(fromConfig?.openaiApiKey),
      mimoApiKey: Boolean(fromConfig?.mimoApiKey),
      openaiApiKeys: boolMap(fromConfig?.openaiApiKeys)
    }
  };
}
function applyClearSecrets(patch, clearList) {
  const { clearSecrets: _ignored, ...rest } = patch;
  if (clearList !== void 0 && !Array.isArray(clearList)) {
    throw new Error("clearSecrets must be an array");
  }
  const list = clearList ?? [];
  const out = { ...rest };
  for (const item of list) {
    if (typeof item !== "string") continue;
    if (!SECRET_SETTING_KEYS.includes(item)) {
      throw new Error(`unknown secret: ${item}`);
    }
    out[item] = item === "openaiApiKeys" ? {} : "";
  }
  return out;
}
function mergePresetApiKeys(existing, patchMap, clearAll = false) {
  const out = {};
  if (!clearAll) {
    const base = readKeyMap(existing);
    for (const id of Object.keys(base)) {
      if (id === "__proto__" || id === "constructor" || id === "prototype") continue;
      const v = base[id];
      if (typeof v === "string" && v.trim().length > 0) out[id] = v.trim();
    }
  }
  const inc = readKeyMap(patchMap);
  for (const id of Object.keys(inc)) {
    if (id === "__proto__" || id === "constructor" || id === "prototype") continue;
    const v = inc[id];
    if (typeof v !== "string") continue;
    if (v.trim().length > 0) out[id] = v.trim();
    else delete out[id];
  }
  return out;
}
function hasSecret(value, ...fallbacks) {
  const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
  return nonEmpty(value) || fallbacks.some(nonEmpty);
}
function boolMap(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return {};
  const out = {};
  for (const k of Object.keys(v)) out[k] = Boolean(v[k]);
  return out;
}
function readKeyMap(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return {};
  return v;
}
function buildPresetKeyPresence(settingsMap, configMap) {
  const s = readKeyMap(settingsMap);
  const c = readKeyMap(configMap);
  const ids = /* @__PURE__ */ new Set([...Object.keys(s), ...Object.keys(c)]);
  const presence = {};
  const fromConfig = {};
  for (const id of ids) {
    if (id === "__proto__" || id === "constructor" || id === "prototype") continue;
    presence[id] = hasSecret(s[id], c[id]);
    fromConfig[id] = hasSecret(c[id]);
  }
  return { presence, fromConfig };
}
function buildSettingsGetView(vset, config) {
  const cfgKey = hasSecret(config.openaiTts?.apiKey);
  const cfgMimo = hasSecret(config.mimoTts?.apiKey);
  const presetKeys = buildPresetKeyPresence(vset.openaiApiKeys, config.openaiTts?.apiKeys);
  return publicSettingsView(
    vset,
    {
      openaiApiKey: hasSecret(vset.openaiApiKey, config.openaiTts?.apiKey),
      mimoApiKey: hasSecret(vset.mimoApiKey, config.mimoTts?.apiKey),
      openaiApiKeys: presetKeys.presence
    },
    { openaiApiKey: cfgKey, mimoApiKey: cfgMimo, openaiApiKeys: presetKeys.fromConfig }
  );
}

// src/prompts.ts
var ZH = "\u3010\u8BED\u97F3\u6A21\u5F0F\u3011\u5F53\u524D\u56DE\u590D\u4F1A\u88AB\u8BED\u97F3\u6717\u8BFB\uFF0C\u8BF7\u59CB\u7EC8\u7528\u7528\u6237\u6240\u7528\u8BED\u8A00\u3001\u4EE5\u53E3\u8BED\u5316\u7684\u77ED\u53E5\u76F4\u63A5\u56DE\u7B54\uFF0C\u50CF\u9762\u5BF9\u9762\u804A\u5929\u4E00\u6837\u81EA\u7136\uFF0C\u907F\u514D\u4E66\u9762\u8BED\u548C\u957F\u96BE\u53E5\u3002\u4E0D\u8981\u4F7F\u7528\u4EFB\u4F55 Markdown \u6216\u6392\u7248\u7B26\u53F7\uFF08\u661F\u53F7\u3001\u4E0B\u5212\u7EBF\u3001\u53CD\u5F15\u53F7\u3001\u4E95\u53F7\u3001\u5217\u8868\u4E0E\u8868\u683C\u6807\u8BB0\u3001\u4EE3\u7801\u5757\u7B49\uFF09\u3002\u9700\u8981\u5206\u70B9\u8BF4\u660E\u65F6\u7528\u300C\u7B2C\u4E00\u3001\u7B2C\u4E8C\u300D\u6216\u8FDE\u8D2F\u7684\u77ED\u53E5\u8868\u8FBE\uFF1B\u9664\u975E\u7528\u6237\u660E\u786E\u8981\u6C42\uFF0C\u4E0D\u8981\u8F93\u51FA\u4EE3\u7801\u7247\u6BB5\u3001\u5B8C\u6574 URL \u6216\u5197\u957F\u5B9A\u4E49\uFF0C\u7528\u4E00\u4E24\u53E5\u8BDD\u6982\u62EC\u542B\u4E49\u5373\u53EF\u3002\u56DE\u7B54\u7B80\u6D01\u76F4\u63A5\uFF0C\u4E0D\u8981\u91CD\u590D\u548C\u5BD2\u6684\u3002\u5982\u679C\u7528\u6237\u5728\u4F60\u6717\u8BFB\u65F6\u63D2\u8BDD\uFF08\u54EA\u6015\u53EA\u662F\u300C\u55EF/\u5BF9\u300D\u8FD9\u6837\u7684\u77ED\u5E94\u7B54\uFF09\uFF0C\u7ACB\u5373\u505C\u6B62\u5F53\u524D\u53E5\uFF0C\u628A\u8BDD\u8F6E\u8BA9\u7ED9\u7528\u6237\uFF1B\u56DE\u7B54\u540E\u7559\u51FA\u505C\u987F\uFF0C\u4E0D\u8981\u8FDE\u95EE\u4E24\u4E2A\u95EE\u9898\uFF1B\u7528\u6237\u6C89\u9ED8\u65F6\u4E0D\u8981\u4E3B\u52A8\u627E\u65B0\u8BDD\u9898\u3002";
var EN = '[Voice mode] Your reply will be read aloud. Always answer in the language the user is using, in short conversational sentences, directly and naturally, as if talking face to face; avoid written-style phrasing and long, complex sentences. Do not use any Markdown or formatting symbols (asterisks, underscores, backticks, hash signs, list or table markup, code blocks, etc.). When you need to list points, say them as "first, second" or as connected short sentences; unless the user explicitly asks, do not output code snippets, full URLs or lengthy definitions \u2014 summarize the meaning in a sentence or two. Keep answers concise and direct; no repetition or pleasantries. If the user interrupts while you are being read aloud (even with a short acknowledgment like "uh-huh" or "yeah"), stop the current sentence immediately and yield the turn; leave a pause after answering and never ask two questions in a row; when the user is silent, do not bring up a new topic on your own.';
var spokenPrompt = (lang) => lang === "en" ? EN : ZH;
function normalizePromptLang(raw) {
  if (typeof raw !== "string" || raw === "" || raw.length > 32) return "zh";
  return /^zh(?:[-_]|$)/i.test(raw) ? "zh" : "en";
}
var SAMPLE_ZH = "\u4F60\u597D\uFF0C\u6B22\u8FCE\u4F7F\u7528\u8BED\u97F3\u6A21\u5F0F\u3002";
var SAMPLE_EN = "Hello, welcome to voice mode.";
var SAMPLE_BY_LANG = {
  zh: SAMPLE_ZH,
  en: SAMPLE_EN,
  ja: "\u3053\u3093\u306B\u3061\u306F\u3001\u97F3\u58F0\u30E2\u30FC\u30C9\u3078\u3088\u3046\u3053\u305D\u3002",
  ko: "\uC548\uB155\uD558\uC138\uC694, \uC74C\uC131 \uBAA8\uB4DC\uC5D0 \uC624\uC2E0 \uAC83\uC744 \uD658\uC601\uD569\uB2C8\uB2E4.",
  fr: "Bonjour, bienvenue dans le mode vocal.",
  de: "Hallo, willkommen im Sprachmodus.",
  es: "Hola, bienvenido al modo de voz.",
  pt: "Ol\xE1, bem-vindo ao modo de voz.",
  it: "Ciao, benvenuto nella modalit\xE0 vocale.",
  ru: "\u0417\u0434\u0440\u0430\u0432\u0441\u0442\u0432\u0443\u0439\u0442\u0435, \u0434\u043E\u0431\u0440\u043E \u043F\u043E\u0436\u0430\u043B\u043E\u0432\u0430\u0442\u044C \u0432 \u0433\u043E\u043B\u043E\u0441\u043E\u0432\u043E\u0439 \u0440\u0435\u0436\u0438\u043C."
};
function mimoSpeedInstruction(rate) {
  return rate > 1 ? `\u8BED\u901F\u52A0\u5FEB\u5230\u7EA6 ${rate} \u500D` : `\u8BED\u901F\u653E\u6162\u5230\u7EA6 ${rate} \u500D`;
}
function previewSample(engine, voice) {
  if (usesBilingualSample2(engine)) return `${SAMPLE_ZH}${SAMPLE_EN}`;
  if (engine === "vits") return SAMPLE_ZH;
  const m = /^([a-z]{2,3})-/i.exec(voice);
  return m && SAMPLE_BY_LANG[m[1].toLowerCase()] || SAMPLE_EN;
}
function wakePrompt(lang, wakeNames) {
  const names = wakeNames.map((n) => n.trim()).filter((n) => n.length > 0);
  if (names.length === 0) return "";
  if (lang === "en") {
    return `[Wake words] Wake words bound to this session: ${names.map((n) => `"${n}"`).join(", ")}. Voice messages from the user may begin with one of these wake words; they are only the phrase used to wake the assistant and are not part of the request. Ignore a leading wake word when interpreting the request; do not treat it as an instruction, a name, or something to explain, and answer only the content after it.`;
  }
  return `\u3010\u5524\u9192\u8BCD\u3011\u672C\u4F1A\u8BDD\u7ED1\u5B9A\u7684\u5524\u9192\u8BCD\uFF1A${names.map((n) => `\u201C${n}\u201D`).join("\u3001")}\u3002\u7528\u6237\u901A\u8FC7\u8BED\u97F3\u53D1\u6765\u7684\u6D88\u606F\u5F00\u5934\u53EF\u80FD\u5305\u542B\u8FD9\u4E9B\u5524\u9192\u8BCD\uFF1B\u5B83\u4EEC\u53EA\u662F\u5524\u9192\u52A9\u624B\u7684\u53E3\u4EE4\uFF0C\u4E0D\u5C5E\u4E8E\u7528\u6237\u7684\u8BF7\u6C42\u5185\u5BB9\u3002\u7406\u89E3\u8BF7\u6C42\u65F6\u5FFD\u7565\u5F00\u5934\u7684\u5524\u9192\u8BCD\uFF0C\u4E0D\u8981\u628A\u5B83\u5F53\u4F5C\u6307\u4EE4\u3001\u79F0\u547C\u6216\u9700\u8981\u89E3\u91CA\u7684\u5BF9\u8C61\uFF0C\u53EA\u56DE\u5E94\u7528\u6237\u540E\u9762\u7684\u5B9E\u9645\u5185\u5BB9\u3002`;
}

// src/tts-mimo.ts
var MIME2 = {
  wav: "audio/wav",
  mp3: "audio/mpeg"
};
var MimoTtsError = class extends RemoteTtsError {
  constructor(code, message) {
    super("MimoTtsError", code, message);
  }
};
function mimoChatUrl(baseUrl) {
  return resolveTtsEndpointUrl(baseUrl, "/chat/completions", (message) => new MimoTtsError("mimo_bad_url", message));
}
function extractMimoAudio(body) {
  const root = typeof body === "object" && body !== null ? body : null;
  if (!Array.isArray(root?.choices) || root.choices.length === 0) return null;
  const first = root.choices[0];
  const data = first?.message?.audio?.data;
  return typeof data === "string" && data.trim().length > 0 ? data : null;
}
function decodeMimoAudio(data) {
  try {
    return Buffer.from(decodeBase64Strict(data));
  } catch {
    throw new MimoTtsError("mimo_bad_audio", "audio payload is not valid base64");
  }
}
var MimoTtsEngine2 = class extends RemoteTtsEngineBase {
  options;
  constructor(options) {
    let url = null;
    let configError;
    try {
      if (!options.apiKey?.trim()) {
        throw new MimoTtsError("mimo_not_configured", "mimo apiKey is not configured");
      }
      url = mimoChatUrl(options.baseUrl?.trim() || MIMO_DEFAULT_BASE_URL);
    } catch (e) {
      configError = e instanceof MimoTtsError ? e : new MimoTtsError("mimo_bad_url", "bad baseUrl");
      url = null;
    }
    const format = options.responseFormat ?? "wav";
    const defaultVoice = (options.voice ?? "").trim() || MIMO_DEFAULT_VOICE;
    super({
      kind: "mimo",
      url,
      configError,
      voice: defaultVoice,
      fallbackVoice: defaultVoice,
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs ?? 8e3,
      cooldownMs: options.cooldownMs ?? 3e4,
      fallback: options.fallback,
      fetchImpl: options.fetchImpl ?? fetch,
      now: options.now ?? Date.now,
      initialMime: MIME2[format],
      makeError: (suffix, message) => new MimoTtsError(`mimo_${suffix}`, message)
    });
    this.options = options;
  }
  /** 自然语言风格指令：配置的 instructions + 语速（MiMo 无 speed 字段，语速走风格控制）。 */
  styleInstruction(rate) {
    const parts = [];
    const base = (this.options.instructions ?? "").trim();
    if (base) parts.push(base);
    if (rate !== void 0 && Number.isFinite(rate) && rate > 0 && rate !== 1) {
      parts.push(mimoSpeedInstruction(rate));
    }
    return parts.join("; ");
  }
  buildRequest(input, options) {
    const messages = [];
    const instruction = this.styleInstruction(this.resolveRate(options));
    if (instruction) messages.push({ role: "user", content: instruction });
    messages.push({ role: "assistant", content: input });
    const body = {
      model: (this.options.model ?? "").trim() || MIMO_DEFAULT_MODEL,
      messages,
      audio: { voice: this.resolveVoice(options), format: this.options.responseFormat ?? "wav" },
      stream: false
    };
    const headers = { "content-type": "application/json" };
    headers["api-key"] = (this.options.apiKey ?? "").trim();
    return { headers, body };
  }
  async parseResponse(res, signal) {
    const rawBytes = await readBoundedStreamBytes(
      res,
      MAX_MIMO_JSON_BYTES,
      signal,
      () => this.makeError("too_large", `response exceeds ${MAX_MIMO_JSON_BYTES} bytes`)
    );
    const rawJson = Buffer.from(rawBytes).toString("utf8");
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw this.makeError("bad_payload", "non-JSON response from MiMo TTS");
    }
    const data = extractMimoAudio(parsed);
    if (!data) throw this.makeError("empty_audio", "empty audio");
    const buf = decodeMimoAudio(data);
    if (buf.length === 0) throw this.makeError("empty_audio", "empty audio");
    const ctype = (res.headers.get("content-type") ?? "").toLowerCase();
    const sniffed = sniffAudioMime2(buf, "");
    let mime;
    if (sniffed) mime = sniffed;
    else if (ctype.startsWith("audio/")) mime = ctype.split(";")[0].trim();
    else throw this.makeError("bad_payload", `non-audio response (content-type: ${ctype || "none"})`);
    this.lastMime = mime;
    return { buf, mime };
  }
};

// src/settings-store.ts
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { dirname, join as join5 } from "node:path";
var SETTINGS_FILE_NAME = "hotline.settings.json";
function settingsFilePath(profileHome) {
  const home = typeof profileHome === "string" && profileHome ? profileHome : process.env.DSH_HOME || join5(homedir2(), ".dsh");
  return join5(home, SETTINGS_FILE_NAME);
}
function pickKnownKeys(input, keys) {
  const out = {};
  if (input === null || typeof input !== "object" || Array.isArray(input)) return out;
  const src = input;
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(src, k) && src[k] !== void 0) out[k] = src[k];
  }
  return out;
}
function unknownKeys(input, keys) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return [];
  return Object.keys(input).filter((k) => !keys.includes(k));
}
function readOverrides(file, keys) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { values: {}, exists: false };
    return { values: {}, warn: `read failed: ${String(e)}`, exists: true };
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { values: {}, warn: "content is not a JSON object", exists: true };
    }
    return { values: pickKnownKeys(parsed, keys), exists: true };
  } catch (e) {
    return { values: {}, warn: `JSON parse failed: ${String(e)}`, exists: true };
  }
}
function writeOverrides(file, values) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(values, null, 2) + "\n", { encoding: "utf8", mode: 384 });
    try {
      chmodSync(tmp, 384);
    } catch {
    }
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}

// src/dsh-speech.ts
var ASR_PROVIDER_ID = "deepseek-asr";
var TTS_PROVIDER_ID = "deepseek-tts";
var ASR_LANGUAGE = "auto";
var ASR_MAX_DURATION_SECONDS = 120;
var ASR_MAX_BYTES = 8 * 1024 * 1024;
var ASR_SAMPLE_RATE = 16e3;
var ASR_CHANNELS = 1;
var ASR_BITS_PER_SAMPLE = 16;
var SPEECH_ERROR_META = {
  asr_service_missing: { operation: "asr", retryable: false, i18nKey: "speechErrAsrServiceMissing" },
  asr_provider_missing: { operation: "asr", retryable: false, i18nKey: "speechErrAsrProviderMissing" },
  asr_sign_in_required: { operation: "asr", retryable: false, i18nKey: "speechErrAsrSignInRequired" },
  asr_api_key_invalid: { operation: "asr", retryable: false, i18nKey: "speechErrAsrApiKeyInvalid" },
  asr_not_ready: { operation: "asr", retryable: false, i18nKey: "speechErrAsrNotReady" },
  asr_config_error: { operation: "asr", retryable: false, i18nKey: "speechErrAsrConfigError" },
  asr_rate_limited: { operation: "asr", retryable: true, i18nKey: "speechErrAsrRateLimited" },
  asr_quota_exceeded: { operation: "asr", retryable: false, i18nKey: "speechErrAsrQuotaExceeded" },
  asr_service_unavailable: { operation: "asr", retryable: false, i18nKey: "speechErrAsrServiceUnavailable" },
  asr_service_error: { operation: "asr", retryable: true, i18nKey: "speechErrAsrServiceError" },
  asr_timeout: { operation: "asr", retryable: true, i18nKey: "speechErrAsrTimeout" },
  asr_invalid_audio: { operation: "asr", retryable: false, i18nKey: "speechErrAsrInvalidAudio" },
  audio_too_long: { operation: "asr", retryable: false, i18nKey: "speechErrAudioTooLong" },
  asr_aborted: { operation: "asr", retryable: false, i18nKey: "speechErrAsrAborted" },
  asr_internal: { operation: "asr", retryable: true, i18nKey: "speechErrAsrInternal" },
  tts_service_missing: { operation: "tts", retryable: false, i18nKey: "speechErrTtsServiceMissing" },
  tts_provider_missing: { operation: "tts", retryable: false, i18nKey: "speechErrTtsProviderMissing" },
  tts_provider_mismatch: { operation: "tts", retryable: false, i18nKey: "speechErrTtsProviderMismatch" },
  tts_sign_in_required: { operation: "tts", retryable: false, i18nKey: "speechErrTtsSignInRequired" },
  tts_api_key_invalid: { operation: "tts", retryable: false, i18nKey: "speechErrTtsApiKeyInvalid" },
  tts_not_ready: { operation: "tts", retryable: false, i18nKey: "speechErrTtsNotReady" },
  tts_config_error: { operation: "tts", retryable: false, i18nKey: "speechErrTtsConfigError" },
  tts_rate_limited: { operation: "tts", retryable: true, i18nKey: "speechErrTtsRateLimited" },
  tts_quota_exceeded: { operation: "tts", retryable: false, i18nKey: "speechErrTtsQuotaExceeded" },
  tts_service_unavailable: { operation: "tts", retryable: false, i18nKey: "speechErrTtsServiceUnavailable" },
  tts_service_error: { operation: "tts", retryable: true, i18nKey: "speechErrTtsServiceError" },
  tts_timeout: { operation: "tts", retryable: true, i18nKey: "speechErrTtsTimeout" },
  tts_text_rejected: { operation: "tts", retryable: false, i18nKey: "speechErrTtsTextRejected" },
  tts_aborted: { operation: "tts", retryable: false, i18nKey: "speechErrTtsAborted" },
  tts_internal: { operation: "tts", retryable: true, i18nKey: "speechErrTtsInternal" }
};
var SPEECH_ERROR_CODES = Object.freeze(
  Object.keys(SPEECH_ERROR_META)
);
var isSpeechErrorCode = (value) => typeof value === "string" && Object.prototype.hasOwnProperty.call(SPEECH_ERROR_META, value);
var SpeechAdapterError = class extends Error {
  code;
  operation;
  retryable;
  constructor(code, message, options = {}) {
    super(message, options.cause !== void 0 ? { cause: options.cause } : void 0);
    this.name = "SpeechAdapterError";
    this.code = code;
    this.operation = options.operation ?? SPEECH_ERROR_META[code].operation;
    this.retryable = SPEECH_ERROR_META[code].retryable;
  }
};
var isSpeechAdapterError = (value) => value instanceof SpeechAdapterError || isRecord(value) && value.name === "SpeechAdapterError" && typeof value.code === "string" && isSpeechErrorCode(value.code);
var MAX_DETAIL_LENGTH = 300;
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function hasMethods(value, methods) {
  if (!isRecord(value)) return false;
  for (const method of methods) {
    if (typeof value[method] !== "function") return false;
  }
  return true;
}
function rawMessage(value, fallback) {
  if (typeof value === "string") return value;
  if (isRecord(value) && typeof value.message === "string") return value.message;
  if (value === void 0 || value === null) return fallback;
  try {
    return String(value);
  } catch {
    return fallback;
  }
}
function safeDetail(value, fallback = "unknown error") {
  let text;
  try {
    text = String(redactSecrets(rawMessage(value, fallback)));
  } catch {
    text = fallback;
  }
  text = text.replace(/\s+/g, " ").trim();
  if (text.length === 0) return fallback;
  if (text.length <= MAX_DETAIL_LENGTH) return text;
  return `${text.slice(0, MAX_DETAIL_LENGTH - 3)}...`;
}
function optionalString(value) {
  return typeof value === "string" && value.length > 0 ? value : void 0;
}
function optionalPositiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : void 0;
}
var ASR_SERVICE_MISSING_MESSAGE = "DSH speechToText service is not available; enable the official voice-input bundle";
var TTS_SERVICE_MISSING_MESSAGE = "DSH textToSpeech service is not available; enable the official read-aloud bundle";
var ASR_PROVIDER_CODE_MAP = {
  "sign-in-required": "asr_sign_in_required",
  "api-key-invalid": "asr_api_key_invalid",
  "rate-limited": "asr_rate_limited",
  "quota-exceeded": "asr_quota_exceeded",
  "service-unavailable": "asr_service_unavailable",
  "invalid-audio": "asr_invalid_audio",
  timeout: "asr_timeout",
  "service-error": "asr_service_error"
};
var TTS_PROVIDER_CODE_MAP = {
  "sign-in-required": "tts_sign_in_required",
  "api-key-invalid": "tts_api_key_invalid",
  "rate-limited": "tts_rate_limited",
  "quota-exceeded": "tts_quota_exceeded",
  "service-unavailable": "tts_service_unavailable",
  "text-rejected": "tts_text_rejected",
  timeout: "tts_timeout",
  "service-error": "tts_service_error"
};
function classifiedProviderCode(error, expectedName) {
  if (!isRecord(error) || error.name !== expectedName) return void 0;
  return typeof error.code === "string" && error.code.length > 0 ? error.code : void 0;
}
function isAbortedError(error, signal) {
  if (signal?.aborted) return true;
  return isRecord(error) && error.name === "AbortError";
}
function abortedError(operation) {
  return operation === "asr" ? new SpeechAdapterError("asr_aborted", "DeepSeek speech recognition was cancelled", { operation }) : new SpeechAdapterError("tts_aborted", "DeepSeek speech synthesis was cancelled", { operation });
}
function throwIfAborted(signal, operation) {
  if (signal?.aborted) throw abortedError(operation);
}
function toAsrError(error, signal, stage) {
  if (error instanceof SpeechAdapterError) return error;
  if (isAbortedError(error, signal)) {
    return new SpeechAdapterError("asr_aborted", "DeepSeek speech recognition was cancelled", { operation: "asr" });
  }
  const providerCode = classifiedProviderCode(error, "SpeechTranscriptionError");
  if (providerCode !== void 0) {
    const code = ASR_PROVIDER_CODE_MAP[providerCode] ?? "asr_service_error";
    const detail2 = safeDetail(error, providerCode);
    return new SpeechAdapterError(code, `DeepSeek speech recognition failed (${safeDetail(providerCode)}): ${detail2}`, {
      operation: "asr"
    });
  }
  const detail = safeDetail(error, "unexpected error");
  if (stage === "resolve") {
    return new SpeechAdapterError("asr_config_error", `DeepSeek speech recognition configuration failed: ${detail}`, {
      operation: "asr"
    });
  }
  return new SpeechAdapterError("asr_internal", `DeepSeek speech recognition failed: ${detail}`, { operation: "asr" });
}
function toTtsError(error, signal, stage) {
  if (error instanceof SpeechAdapterError) return error;
  if (isAbortedError(error, signal)) {
    return new SpeechAdapterError("tts_aborted", "DeepSeek speech synthesis was cancelled", { operation: "tts" });
  }
  const providerCode = classifiedProviderCode(error, "SpeechSynthesisError");
  if (providerCode !== void 0) {
    const code = TTS_PROVIDER_CODE_MAP[providerCode] ?? "tts_service_error";
    const detail2 = safeDetail(error, providerCode);
    return new SpeechAdapterError(code, `DeepSeek speech synthesis failed (${safeDetail(providerCode)}): ${detail2}`, {
      operation: "tts"
    });
  }
  const detail = safeDetail(error, "unexpected error");
  if (stage === "resolve") {
    return new SpeechAdapterError("tts_config_error", `DeepSeek speech synthesis configuration failed: ${detail}`, {
      operation: "tts"
    });
  }
  return new SpeechAdapterError("tts_internal", `DeepSeek speech synthesis failed: ${detail}`, { operation: "tts" });
}
var WAV_HEADER_BYTES = 44;
function float32ToPcm16(samples) {
  if (!(samples instanceof Float32Array)) throw new TypeError("samples must be a Float32Array");
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let value = samples[i] ?? 0;
    if (!Number.isFinite(value)) value = 0;
    value = value < -1 ? -1 : value > 1 ? 1 : value;
    out[i] = Math.round(value < 0 ? value * 32768 : value * 32767);
  }
  return out;
}
function encodePcm16Wav(pcmBytes, sampleRate) {
  if (!(pcmBytes instanceof Uint8Array)) throw new TypeError("PCM bytes must be a Uint8Array");
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 4294967295) {
    throw new RangeError("sampleRate must be a positive 32-bit integer");
  }
  if (pcmBytes.byteLength % 2 !== 0) throw new RangeError("PCM16 byte length must be even");
  const data = Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
  const out = Buffer.alloc(WAV_HEADER_BYTES + data.length);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(out.length - 8, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(ASR_CHANNELS, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(ASR_BITS_PER_SAMPLE, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(data.length, 40);
  data.copy(out, WAV_HEADER_BYTES);
  return out;
}
function encodeFloat32Wav(samples, sampleRate = ASR_SAMPLE_RATE) {
  const pcm = float32ToPcm16(samples);
  const bytes = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) bytes.writeInt16LE(pcm[i] ?? 0, i * 2);
  return encodePcm16Wav(bytes, sampleRate);
}
function validateAsrWav(wav) {
  if (!(wav instanceof Uint8Array)) {
    throw new SpeechAdapterError("asr_invalid_audio", "Audio must be a canonical 16 kHz mono PCM16 WAV recording", {
      operation: "asr"
    });
  }
  const data = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength);
  const invalid = (reason) => {
    throw new SpeechAdapterError(
      "asr_invalid_audio",
      `Audio must be a canonical 16 kHz mono PCM16 WAV recording (${reason})`,
      { operation: "asr" }
    );
  };
  if (data.length < 46) invalid("recording is too short");
  if (data.toString("ascii", 0, 4) !== "RIFF") invalid("missing RIFF header");
  if (data.toString("ascii", 8, 12) !== "WAVE") invalid("missing WAVE marker");
  if (data.toString("ascii", 12, 16) !== "fmt ") invalid("missing fmt chunk");
  if (data.readUInt32LE(16) !== 16) invalid("unexpected fmt chunk size");
  if (data.readUInt16LE(20) !== 1) invalid("audio format is not PCM");
  if (data.readUInt16LE(22) !== ASR_CHANNELS) invalid("audio is not mono");
  if (data.readUInt32LE(24) !== ASR_SAMPLE_RATE) invalid("sample rate is not 16000 Hz");
  if (data.readUInt32LE(28) !== ASR_SAMPLE_RATE * 2) invalid("byte rate is not 32000");
  if (data.readUInt16LE(32) !== 2) invalid("block align is not 2");
  if (data.readUInt16LE(34) !== ASR_BITS_PER_SAMPLE) invalid("bits per sample is not 16");
  if (data.toString("ascii", 36, 40) !== "data") invalid("missing data chunk");
  if (data.readUInt32LE(4) !== data.length - 8) invalid("RIFF size does not match recording length");
  if (data.readUInt32LE(40) !== data.length - 44) invalid("data size does not match recording length");
  if ((data.length - 44) % 2 !== 0) invalid("PCM data length is odd");
  if (data.length > ASR_MAX_BYTES) {
    throw new SpeechAdapterError(
      "audio_too_long",
      `Recording is ${data.length} bytes; DeepSeek ASR accepts at most ${ASR_MAX_BYTES} bytes`,
      { operation: "asr" }
    );
  }
  const durationSeconds = (data.length - 44) / (ASR_SAMPLE_RATE * ASR_CHANNELS * (ASR_BITS_PER_SAMPLE / 8));
  if (durationSeconds > ASR_MAX_DURATION_SECONDS) {
    throw new SpeechAdapterError(
      "audio_too_long",
      `Recording is ${durationSeconds.toFixed(2)} s; DeepSeek ASR accepts at most ${ASR_MAX_DURATION_SECONDS} s`,
      { operation: "asr" }
    );
  }
  return { durationSeconds, byteLength: data.length };
}
function splitTextByLimit(text, maxCharacters) {
  if (typeof text !== "string") throw new TypeError("text must be a string");
  if (!Number.isInteger(maxCharacters) || maxCharacters < 1) {
    throw new RangeError("maxCharacters must be a positive integer");
  }
  if (text.length === 0) return [];
  if (text.length <= maxCharacters) return [text];
  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxCharacters, text.length);
    if (end < text.length && end - start > 1) {
      const code = text.charCodeAt(end - 1);
      if (code >= 55296 && code <= 56319) end -= 1;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}
var ASR_RECORDABLE_PHASES = /* @__PURE__ */ new Set(["ready", "standby", "waking"]);
function assessAsrPreparation(preparation) {
  if (preparation === void 0 || preparation === null) return { ready: true, phase: "ready" };
  const phase = optionalString(preparation.phase) ?? "unknown";
  if (ASR_RECORDABLE_PHASES.has(phase)) return { ready: true, phase };
  if (phase === "unavailable") {
    const reason = optionalString(preparation.reason);
    if (reason === "sign-in-required") {
      return {
        ready: false,
        phase,
        errorCode: "asr_sign_in_required",
        detail: "DeepSeek ASR requires a DeepSeek account sign-in or API key"
      };
    }
    return {
      ready: false,
      phase,
      errorCode: "asr_not_ready",
      detail: `DeepSeek ASR provider is unavailable${reason ? ` (${safeDetail(reason)})` : ""}`
    };
  }
  if (phase === "failed") {
    return {
      ready: false,
      phase,
      errorCode: "asr_config_error",
      detail: `DeepSeek ASR configuration failed: ${safeDetail(preparation.message)}`
    };
  }
  return {
    ready: false,
    phase,
    errorCode: "asr_not_ready",
    detail: `DeepSeek ASR provider preparation is ${safeDetail(phase)}`
  };
}
function assessTtsAvailability(availability) {
  if (availability === void 0 || availability === null) return { ready: true, phase: "ready" };
  const phase = optionalString(availability.phase) ?? "unknown";
  if (phase === "ready") return { ready: true, phase };
  if (phase === "unavailable") {
    const reason = optionalString(availability.reason);
    if (reason === "sign-in-required") {
      return {
        ready: false,
        phase,
        errorCode: "tts_sign_in_required",
        detail: "DeepSeek TTS requires a DeepSeek account sign-in or API key"
      };
    }
    return {
      ready: false,
      phase,
      errorCode: "tts_not_ready",
      detail: `DeepSeek TTS provider is unavailable${reason ? ` (${safeDetail(reason)})` : ""}`
    };
  }
  if (phase === "failed") {
    return {
      ready: false,
      phase,
      errorCode: "tts_config_error",
      detail: `DeepSeek TTS configuration failed: ${safeDetail(availability.message)}`
    };
  }
  return {
    ready: false,
    phase,
    errorCode: "tts_not_ready",
    detail: `DeepSeek TTS provider availability is ${safeDetail(phase)}`
  };
}
function inspectTtsProviderInfo(provider) {
  const audio = provider.audio;
  if (!isRecord(audio)) return { error: "DeepSeek TTS provider does not advertise its audio format" };
  if (audio.encoding !== void 0 && audio.encoding !== "pcm-s16le") {
    return { error: `unsupported DeepSeek TTS audio encoding: ${safeDetail(audio.encoding)}` };
  }
  const sampleRate = optionalPositiveInteger(audio.sampleRate);
  if (sampleRate === void 0) return { error: "DeepSeek TTS provider audio sampleRate is invalid" };
  const maxCharacters = optionalPositiveInteger(provider.maxCharacters);
  if (maxCharacters === void 0) return { error: "DeepSeek TTS provider maxCharacters is invalid" };
  return { sampleRate, maxCharacters };
}
function evaluateAsr(snapshot) {
  const providers = Array.isArray(snapshot?.providers) ? snapshot.providers : [];
  const provider = providers.find((item) => isRecord(item) && item.id === ASR_PROVIDER_ID);
  if (!provider) {
    return {
      ready: false,
      phase: "unregistered",
      errorCode: "asr_provider_missing",
      detail: `DeepSeek ASR provider "${ASR_PROVIDER_ID}" is not registered`
    };
  }
  const preparation = assessAsrPreparation(provider.preparation);
  if (!preparation.ready) return { ...preparation, provider };
  if (Array.isArray(provider.languages) && !provider.languages.includes(ASR_LANGUAGE)) {
    return {
      ready: false,
      phase: "invalid",
      errorCode: "asr_config_error",
      detail: `DeepSeek ASR provider does not accept language "${ASR_LANGUAGE}"`,
      provider
    };
  }
  return { ...preparation, provider };
}
function evaluateTts(snapshot) {
  const selected = optionalString(snapshot?.selected);
  const providers = Array.isArray(snapshot?.providers) ? snapshot.providers : [];
  const provider = providers.find((item) => isRecord(item) && item.id === TTS_PROVIDER_ID);
  const voice = provider ? optionalString(provider.voice) : void 0;
  if (selected !== TTS_PROVIDER_ID) {
    return {
      ready: false,
      phase: "mismatch",
      selected,
      provider,
      voice,
      errorCode: "tts_provider_mismatch",
      detail: `DSH selected TTS provider is "${safeDetail(selected ?? "none")}", expected "${TTS_PROVIDER_ID}"`
    };
  }
  if (!provider) {
    return {
      ready: false,
      phase: "unregistered",
      selected,
      errorCode: "tts_provider_missing",
      detail: `DeepSeek TTS provider "${TTS_PROVIDER_ID}" is not registered`
    };
  }
  const availability = assessTtsAvailability(provider.availability);
  if (!availability.ready) {
    return {
      ...availability,
      selected,
      provider,
      voice,
      sampleRate: optionalPositiveInteger(provider.audio?.sampleRate),
      maxCharacters: optionalPositiveInteger(provider.maxCharacters)
    };
  }
  const info = inspectTtsProviderInfo(provider);
  if (info.error !== void 0) {
    return {
      ready: false,
      phase: "invalid",
      selected,
      provider,
      voice,
      errorCode: "tts_config_error",
      detail: `DeepSeek TTS configuration is invalid: ${info.error}`
    };
  }
  return {
    ready: true,
    phase: availability.phase,
    selected,
    provider,
    voice,
    sampleRate: info.sampleRate,
    maxCharacters: info.maxCharacters
  };
}
function createSpeechAdapter(ctx) {
  const readService = (name2) => {
    try {
      return ctx?.get?.(name2);
    } catch {
      return void 0;
    }
  };
  const inspectAsr = () => {
    const candidate = readService("speechToText");
    if (!hasMethods(candidate, ["snapshot", "resolve", "transcribe"])) {
      return { error: new SpeechAdapterError("asr_service_missing", ASR_SERVICE_MISSING_MESSAGE, { operation: "asr" }) };
    }
    const service = candidate;
    try {
      return { service, snapshot: service.snapshot() };
    } catch (error) {
      return { service, error: toAsrError(error, void 0, "execute") };
    }
  };
  const inspectTts = () => {
    const candidate = readService("textToSpeech");
    if (!hasMethods(candidate, ["snapshot", "resolve", "synthesize"])) {
      return { error: new SpeechAdapterError("tts_service_missing", TTS_SERVICE_MISSING_MESSAGE, { operation: "tts" }) };
    }
    const service = candidate;
    try {
      return { service, snapshot: service.snapshot() };
    } catch (error) {
      return { service, error: toTtsError(error, void 0, "execute") };
    }
  };
  const asrStatus = () => {
    const inspected = inspectAsr();
    if (inspected.error !== void 0 || inspected.service === void 0) {
      return {
        providerId: ASR_PROVIDER_ID,
        service: inspected.service !== void 0,
        registered: false,
        ready: false,
        phase: inspected.service === void 0 ? "missing" : "error",
        errorCode: inspected.error?.code ?? "asr_service_missing",
        detail: inspected.error?.message ?? ASR_SERVICE_MISSING_MESSAGE
      };
    }
    const evaluation = evaluateAsr(inspected.snapshot ?? {});
    return {
      providerId: ASR_PROVIDER_ID,
      service: true,
      registered: evaluation.phase !== "unregistered",
      ready: evaluation.ready,
      phase: evaluation.phase,
      errorCode: evaluation.errorCode,
      detail: evaluation.detail
    };
  };
  const ttsStatus = () => {
    const inspected = inspectTts();
    if (inspected.error !== void 0 || inspected.service === void 0) {
      return {
        providerId: TTS_PROVIDER_ID,
        service: inspected.service !== void 0,
        registered: false,
        ready: false,
        phase: inspected.service === void 0 ? "missing" : "error",
        errorCode: inspected.error?.code ?? "tts_service_missing",
        detail: inspected.error?.message ?? TTS_SERVICE_MISSING_MESSAGE
      };
    }
    const evaluation = evaluateTts(inspected.snapshot ?? {});
    const snapshotProviders = Array.isArray(inspected.snapshot?.providers) ? inspected.snapshot.providers : [];
    const registered = snapshotProviders.some((item) => isRecord(item) && item.id === TTS_PROVIDER_ID);
    return {
      providerId: TTS_PROVIDER_ID,
      service: true,
      registered,
      ready: evaluation.ready,
      phase: evaluation.phase,
      selected: evaluation.selected,
      errorCode: evaluation.errorCode,
      detail: evaluation.detail,
      voice: evaluation.voice,
      sampleRate: evaluation.sampleRate,
      maxCharacters: evaluation.maxCharacters
    };
  };
  const status = () => ({ asr: asrStatus(), tts: ttsStatus() });
  async function transcribe(wav, signal) {
    throwIfAborted(signal, "asr");
    const inspected = inspectAsr();
    if (inspected.error !== void 0 || inspected.service === void 0) {
      throw inspected.error ?? new SpeechAdapterError("asr_service_missing", ASR_SERVICE_MISSING_MESSAGE, { operation: "asr" });
    }
    const evaluation = evaluateAsr(inspected.snapshot ?? {});
    if (!evaluation.ready) {
      throw new SpeechAdapterError(evaluation.errorCode ?? "asr_not_ready", evaluation.detail ?? "DeepSeek ASR provider is not ready", {
        operation: "asr"
      });
    }
    validateAsrWav(wav);
    throwIfAborted(signal, "asr");
    const service = inspected.service;
    const activeSignal = signal ?? new AbortController().signal;
    let spec;
    try {
      spec = service.resolve({ audio: wav, providerId: ASR_PROVIDER_ID, language: ASR_LANGUAGE });
    } catch (error) {
      throw toAsrError(error, signal, "resolve");
    }
    const resolvedId = spec?.provider?.info?.id;
    if (resolvedId !== ASR_PROVIDER_ID) {
      throw new SpeechAdapterError(
        "asr_config_error",
        `Resolved ASR provider is "${safeDetail(resolvedId ?? "none")}", expected "${ASR_PROVIDER_ID}"`,
        { operation: "asr" }
      );
    }
    if (spec.language !== void 0 && spec.language !== ASR_LANGUAGE) {
      throw new SpeechAdapterError(
        "asr_config_error",
        `Resolved ASR language is "${safeDetail(spec.language)}", expected "${ASR_LANGUAGE}"`,
        { operation: "asr" }
      );
    }
    throwIfAborted(signal, "asr");
    let transcript;
    try {
      transcript = await service.transcribe(spec, activeSignal);
    } catch (error) {
      throw toAsrError(error, signal, "execute");
    }
    throwIfAborted(signal, "asr");
    if (!isRecord(transcript) || typeof transcript.text !== "string") {
      throw new SpeechAdapterError("asr_internal", "DeepSeek ASR returned an invalid transcript", { operation: "asr" });
    }
    const result = { text: transcript.text };
    if (typeof transcript.audioSeconds === "number" && Number.isFinite(transcript.audioSeconds)) {
      result.audioSeconds = transcript.audioSeconds;
    }
    if (typeof transcript.inferenceSeconds === "number" && Number.isFinite(transcript.inferenceSeconds)) {
      result.inferenceSeconds = transcript.inferenceSeconds;
    }
    return result;
  }
  async function synthesize(text, signal) {
    throwIfAborted(signal, "tts");
    const inspected = inspectTts();
    if (inspected.error !== void 0 || inspected.service === void 0) {
      throw inspected.error ?? new SpeechAdapterError("tts_service_missing", TTS_SERVICE_MISSING_MESSAGE, { operation: "tts" });
    }
    const evaluation = evaluateTts(inspected.snapshot ?? {});
    if (!evaluation.ready || evaluation.maxCharacters === void 0 || evaluation.sampleRate === void 0) {
      throw new SpeechAdapterError(evaluation.errorCode ?? "tts_not_ready", evaluation.detail ?? "DeepSeek TTS provider is not ready", {
        operation: "tts"
      });
    }
    if (typeof text !== "string") {
      throw new SpeechAdapterError("tts_internal", "DeepSeek TTS text must be a string", { operation: "tts" });
    }
    if (text.trim().length === 0) return Buffer.alloc(0);
    const service = inspected.service;
    const activeSignal = signal ?? new AbortController().signal;
    const segments = splitTextByLimit(text, evaluation.maxCharacters);
    const chunks = [];
    let sampleRate;
    for (const segment of segments) {
      throwIfAborted(signal, "tts");
      let spec;
      try {
        spec = service.resolve({ text: segment });
      } catch (error) {
        throw toTtsError(error, signal, "resolve");
      }
      const specProvider = spec?.provider;
      const specInfo = specProvider?.info;
      const resolvedId = specInfo?.id;
      if (resolvedId !== TTS_PROVIDER_ID) {
        throw new SpeechAdapterError(
          "tts_provider_mismatch",
          `Resolved TTS provider is "${safeDetail(resolvedId ?? "none")}", expected "${TTS_PROVIDER_ID}"`,
          { operation: "tts" }
        );
      }
      const resolvedAudio = specInfo?.audio;
      if (isRecord(resolvedAudio) && resolvedAudio.encoding !== void 0 && resolvedAudio.encoding !== "pcm-s16le") {
        throw new SpeechAdapterError(
          "tts_config_error",
          `Unsupported DeepSeek TTS audio encoding: ${safeDetail(resolvedAudio.encoding)}`,
          { operation: "tts" }
        );
      }
      const resolvedRate = optionalPositiveInteger(resolvedAudio?.sampleRate);
      if (resolvedRate !== void 0 && sampleRate !== void 0 && resolvedRate !== sampleRate) {
        throw new SpeechAdapterError(
          "tts_config_error",
          `DeepSeek TTS sample rate changed mid-synthesis (${sampleRate} -> ${resolvedRate})`,
          { operation: "tts" }
        );
      }
      const resolvedMax = optionalPositiveInteger(specInfo?.maxCharacters);
      if (resolvedMax !== void 0 && segment.length > resolvedMax) {
        throw new SpeechAdapterError(
          "tts_text_rejected",
          `DeepSeek TTS accepts at most ${resolvedMax} characters per request, got ${segment.length}`,
          { operation: "tts" }
        );
      }
      throwIfAborted(signal, "tts");
      try {
        const stream = service.synthesize(spec, activeSignal);
        for await (const chunk of stream) {
          throwIfAborted(signal, "tts");
          if (chunk === void 0 || chunk === null) continue;
          if (!(chunk instanceof Uint8Array)) {
            throw new SpeechAdapterError("tts_internal", "DeepSeek TTS returned a non-binary audio chunk", {
              operation: "tts"
            });
          }
          if (chunk.byteLength === 0) continue;
          chunks.push(Buffer.from(chunk));
        }
      } catch (error) {
        throw toTtsError(error, signal, "execute");
      }
      throwIfAborted(signal, "tts");
      sampleRate ??= resolvedRate ?? evaluation.sampleRate;
    }
    if (sampleRate === void 0) sampleRate = evaluation.sampleRate;
    if (chunks.length === 0) {
      throw new SpeechAdapterError("tts_service_error", "DeepSeek TTS returned no audio", { operation: "tts" });
    }
    const pcm = Buffer.concat(chunks);
    if (pcm.length === 0) {
      throw new SpeechAdapterError("tts_service_error", "DeepSeek TTS returned no audio", { operation: "tts" });
    }
    if (pcm.length % 2 !== 0) {
      throw new SpeechAdapterError(
        "tts_service_error",
        "DeepSeek TTS returned an odd number of PCM16 bytes",
        { operation: "tts" }
      );
    }
    return encodePcm16Wav(pcm, sampleRate);
  }
  return { status, transcribe, synthesize };
}

// src/tts-deepseek.ts
var EngineErrorView = class {
  code;
  message;
  constructor(code, message) {
    this.code = code;
    this.message = message;
  }
};
var MAX_STATUS_MESSAGE_LENGTH = 300;
var STALE_WHEN_READY = /* @__PURE__ */ new Set([
  "tts_service_missing",
  "tts_provider_missing",
  "tts_provider_mismatch",
  "tts_sign_in_required",
  "tts_not_ready"
]);
var TRANSIENT_ERROR_CODES = /* @__PURE__ */ new Set([
  "tts_rate_limited",
  "tts_timeout",
  "tts_service_error",
  "tts_internal",
  "tts_text_rejected"
]);
function isRecord2(value) {
  return typeof value === "object" && value !== null;
}
function rawMessageOf(error, fallback) {
  if (typeof error === "string" && error.length > 0) return error;
  if (isRecord2(error) && typeof error.message === "string" && error.message.length > 0) return error.message;
  if (error instanceof Error && error.message.length > 0) return error.message;
  return fallback;
}
function safeStatusMessage(text, fallback = "DeepSeek TTS failed") {
  let out;
  try {
    out = String(redactSecrets(text));
  } catch {
    out = fallback;
  }
  out = out.replace(/\s+/g, " ").trim();
  if (out.length === 0) return fallback;
  if (out.length <= MAX_STATUS_MESSAGE_LENGTH) return out;
  return `${out.slice(0, MAX_STATUS_MESSAGE_LENGTH - 3)}...`;
}
function normalizeSpeechError(error) {
  if (isSpeechAdapterError(error)) {
    return new EngineErrorView(error.code, safeStatusMessage(rawMessageOf(error, "DeepSeek TTS failed")));
  }
  const code = isRecord2(error) && typeof error.code === "string" && error.code.length > 0 ? error.code : "tts_internal";
  return new EngineErrorView(code, safeStatusMessage(rawMessageOf(error, "DeepSeek TTS failed")));
}
var DeepSeekTtsEngine = class {
  /** 产出 24 kHz 单声道 PCM16 WAV（采样率按 Provider 声明的 `audio.sampleRate` 封装）。 */
  mime = "audio/wav";
  /**
   * 不自动重试已提交的付费请求。DSH DeepSeek TTS 按提交字符计费、没有幂等键，重复提交会重复计费；
   * `TtsQueue` 读到 `retryable === false` 时最多合成 1 次（失败即失败，不 sleep、不重发）。
   */
  retryable = false;
  /** 与 `retryable = false` 配套的显式上限；队列以 `retryable` 优先，此处保留作能力自描述。 */
  maxAttempts = 1;
  adapter;
  options;
  lastError;
  constructor(adapter, options = {}) {
    this.adapter = adapter;
    this.options = options;
  }
  /**
   * 忽略 Hotline 侧音色/语速：DeepSeek TTS 固定音色且不支持语速，音色跟随 DSH `textToSpeech` 设置。
   * 不缓存传入值，避免误以为设置生效。
   */
  updateVoice(_voice, _rate) {
  }
  async synthesize(text, _options) {
    return this.synthesizeText(text);
  }
  async synthesizeWithMime(text, _options) {
    const buf = await this.synthesizeText(text);
    return { buf, mime: this.mime };
  }
  /**
   * 不中止已提交的付费请求：用户打断/停止只应阻止尚未提交的句子；已提交句子按“完成但不播放”
   * 处理（TtsQueue 丢弃 cancelled 结果），避免对已计费请求做额外中止/重试语义。
   */
  interrupt() {
  }
  /** 无持久资源（无模型、无连接池）；不中止在途请求。 */
  async close() {
  }
  /**
   * 引擎现状：`ready` 以最新 Provider 状态为准；若最近一次运行期失败表明引擎不可用（如 key 被拒、
   * 额度耗尽、服务不可用），则 `ready = false` 并带 `errorCode`。成功合成后清除最近错误。
   */
  status() {
    const tts = this.readTtsStatus();
    if (!tts.ready) {
      return {
        engine: "deepseek",
        ready: false,
        loading: false,
        error: safeStatusMessage(tts.detail ?? "DeepSeek TTS is not ready", "DeepSeek TTS is not ready"),
        errorCode: tts.errorCode
      };
    }
    const recent = this.lastError;
    if (recent !== void 0 && !STALE_WHEN_READY.has(recent.code)) {
      return {
        engine: "deepseek",
        ready: TRANSIENT_ERROR_CODES.has(recent.code),
        loading: false,
        error: recent.message,
        errorCode: recent.code
      };
    }
    return { engine: "deepseek", ready: true, loading: false };
  }
  readTtsStatus() {
    const fallback = {
      providerId: TTS_PROVIDER_ID,
      service: false,
      registered: false,
      ready: false,
      phase: "error",
      errorCode: "tts_internal",
      detail: "DeepSeek TTS status is unavailable"
    };
    try {
      const override = this.options.status;
      if (override !== void 0) {
        try {
          const value = typeof override === "function" ? override() : override;
          if (isRecord2(value) && isRecord2(value.tts)) return value.tts;
        } catch {
        }
      }
      const fromAdapter = this.adapter.status();
      if (isRecord2(fromAdapter) && isRecord2(fromAdapter.tts)) return fromAdapter.tts;
      return fallback;
    } catch {
      return fallback;
    }
  }
  async synthesizeText(text) {
    const controller = new AbortController();
    try {
      const audio = await this.adapter.synthesize(text, controller.signal);
      this.lastError = void 0;
      return audio;
    } catch (error) {
      const view = normalizeSpeechError(error);
      if (view.code !== "tts_aborted" && view.code !== "aborted") this.lastError = view;
      throw error;
    }
  }
};

// src/kws-model.ts
import { statSync as statSync3 } from "node:fs";
import { readFile as readFile2 } from "node:fs/promises";
import { join as join6 } from "node:path";

// src/wake-words.ts
import { pinyin } from "pinyin-pro";
var WAKE_NAME_MAX_CHARS = 12;
var WAKE_NAME_CHAR_RE = /^[\u4e00-\u9fff]$/u;
var KWS_KEYWORD_SCORE = 1;
var KWS_KEYWORD_THRESHOLD = 0.25;
var FULL_OPTS = { toneType: "symbol", type: "array" };
var INITIAL_OPTS = { pattern: "initial", toneType: "symbol", type: "array" };
var FINAL_OPTS = { pattern: "final", toneType: "symbol", type: "array" };
var SPECIAL_CHAR_TOKENS = {
  "\u55EF": ["\u0144"]
};
var JQX_U_MAP = {
  \u00FC: "u",
  \u01D6: "\u016B",
  \u01D8: "\xFA",
  \u01DA: "\u01D4",
  \u01DC: "\xF9"
};
function reject(name2, code, message, extra = {}) {
  const out = { ok: false, name: name2, code, message };
  if (extra.token !== void 0) out.token = extra.token;
  if (extra.char !== void 0) out.char = extra.char;
  if (extra.index !== void 0) out.index = extra.index;
  return out;
}
function formatNumber(value) {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}
function toTokenSet(tokens) {
  if (tokens === void 0) return null;
  if (tokens instanceof Set) return tokens;
  return new Set(tokens);
}
function normalizeFinal(initial, final) {
  if ((initial === "j" || initial === "q" || initial === "x") && final.length > 0) {
    const mapped = JQX_U_MAP[final[0]];
    if (mapped) return mapped + final.slice(1);
  }
  return final;
}
function precheckWakeName(name2) {
  const text = typeof name2 === "string" ? name2 : "";
  if (text.length === 0 || text.trim().length === 0) {
    return reject(text, "empty", "wake name is empty");
  }
  const chars = [...text];
  if (chars.length > WAKE_NAME_MAX_CHARS) {
    return reject(text, "too_long", `wake name must be 1-${WAKE_NAME_MAX_CHARS} Chinese characters`);
  }
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (!WAKE_NAME_CHAR_RE.test(ch)) {
      return reject(text, "non_chinese", "wake name must contain Chinese characters only", { char: ch, index: i });
    }
  }
  return null;
}
function formatKeywordLine(tokens, name2, options = {}) {
  const score = typeof options.score === "number" && Number.isFinite(options.score) ? options.score : KWS_KEYWORD_SCORE;
  const threshold = typeof options.threshold === "number" && Number.isFinite(options.threshold) ? options.threshold : KWS_KEYWORD_THRESHOLD;
  return `${tokens.join(" ")} :${formatNumber(score)} #${formatNumber(threshold)} @${name2}`;
}
function generateWakeTokens(name2, tokens, options = {}) {
  const pre = precheckWakeName(name2);
  if (pre) return pre;
  const chars = [...name2];
  const fulls = pinyin(name2, FULL_OPTS);
  const initials = pinyin(name2, INITIAL_OPTS);
  const finals = pinyin(name2, FINAL_OPTS);
  if (!Array.isArray(fulls) || !Array.isArray(initials) || !Array.isArray(finals) || fulls.length !== chars.length || initials.length !== chars.length || finals.length !== chars.length) {
    return reject(name2, "unconvertible", "pinyin conversion failed");
  }
  const tokenSet = toTokenSet(tokens);
  const out = [];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    const special = SPECIAL_CHAR_TOKENS[char];
    let charTokens;
    if (special) {
      charTokens = [...special];
    } else {
      const initial = initials[i] ?? "";
      const final = normalizeFinal(initial, finals[i] ?? "");
      if (initial === "" && final === "") {
        return reject(name2, "unconvertible", `cannot convert ${JSON.stringify(char)} to pinyin`, { char, index: i });
      }
      charTokens = [];
      if (initial) charTokens.push(initial);
      if (final) charTokens.push(final);
    }
    if (charTokens.length === 0) {
      return reject(name2, "unconvertible", `cannot convert ${JSON.stringify(char)} to pinyin`, { char, index: i });
    }
    for (const token of charTokens) {
      if (tokenSet !== null && !tokenSet.has(token)) {
        return reject(name2, "oov_token", `token ${JSON.stringify(token)} for ${JSON.stringify(char)} is not in tokens.txt`, {
          token,
          char,
          index: i
        });
      }
      out.push(token);
    }
  }
  if (out.length === 0) return reject(name2, "unconvertible", "no tokens generated");
  return { ok: true, name: name2, tokens: out, keyword: formatKeywordLine(out, name2, options) };
}
function validateWakeName(name2, tokens, options = {}) {
  return generateWakeTokens(name2, tokens, options);
}
function buildKeywordsBuf(names, tokens, options = {}) {
  const entries = [];
  const rejected = [];
  const seen = /* @__PURE__ */ new Set();
  for (const name2 of names) {
    if (typeof name2 === "string") {
      if (seen.has(name2)) continue;
      seen.add(name2);
    }
    const res = validateWakeName(name2, tokens, options);
    if (res.ok) entries.push(res);
    else rejected.push(res);
  }
  const buf = entries.length > 0 ? entries.map((e) => e.keyword).join("\n") + "\n" : "";
  return {
    buf,
    size: Buffer.byteLength(buf, "utf8"),
    entries,
    keywords: entries.map((e) => e.name),
    rejected
  };
}
function parseTokensTxt(text) {
  const set = /* @__PURE__ */ new Set();
  const cleaned = text.replace(/^\uFEFF/, "");
  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const token = trimmed.split(/\s+/)[0];
    if (token) set.add(token);
  }
  return set;
}

// src/kws-model.ts
var KWS_MODEL_REPO = "pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20";
var KWS_MODEL_REVISION = "541d04e28be57efc6fdf46a341da09e043a37b52";
var KWS_MODEL_HOST = "https://www.modelscope.cn/models";
var KWS_MODEL_FALLBACK_HOST = "https://modelscope.cn/models";
var KWS_MODEL_HOSTS = [KWS_MODEL_HOST, KWS_MODEL_FALLBACK_HOST];
var KWS_MODEL_FILES = [
  {
    role: "encoder",
    revision: KWS_MODEL_REVISION,
    file: "onnx/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx",
    sha256: "2ca84d6bfe73e1ea3c9c49f600f7cad1c9ddd423c53c906b8bfe802444dd78d5",
    size: 4600657
  },
  {
    role: "decoder",
    revision: KWS_MODEL_REVISION,
    file: "onnx/decoder-epoch-13-avg-2-chunk-16-left-64.onnx",
    sha256: "63a22dd60f40fff082ac3e09afa507f6787da36df76ded2fbe145fa233e22c21",
    size: 759829
  },
  {
    role: "joiner",
    revision: KWS_MODEL_REVISION,
    file: "onnx/joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx",
    sha256: "190d4067b4cc20b72a42a1916e69d92052000fb7051a427ebb1bc72a69207dc1",
    size: 86629
  },
  {
    role: "tokens",
    revision: KWS_MODEL_REVISION,
    file: "data/lang_phone/tokens.txt",
    sha256: "2d3f32311f9b692b964da3c90e830258d3e78e013cb0c992dbfb15cd5a1a71b0",
    size: 1928
  }
];
function kwsOverallProgress(files, file, percent) {
  const p2 = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  const index = files.findIndex((f) => f.file === file);
  if (index < 0) return Math.round(p2);
  const total = files.reduce((sum, f) => sum + Math.max(0, f.size), 0);
  if (total <= 0) return Math.round(p2);
  let before = 0;
  for (let i = 0; i < index; i++) before += Math.max(0, files[i].size);
  const current = Math.max(0, files[index].size) * (p2 / 100);
  return Math.max(0, Math.min(100, Math.round((before + current) / total * 100)));
}
function kwsModelPaths(cacheDir, files = KWS_MODEL_FILES) {
  const repoDir = join6(cacheDir, KWS_MODEL_REPO);
  const byRole = (role) => {
    const spec = files.find((f) => f.role === role);
    if (!spec) throw new Error(`kws model manifest is missing role: ${role}`);
    return join6(repoDir, spec.file);
  };
  return {
    repo: KWS_MODEL_REPO,
    revision: KWS_MODEL_REVISION,
    repoDir,
    encoder: byRole("encoder"),
    decoder: byRole("decoder"),
    joiner: byRole("joiner"),
    tokens: byRole("tokens")
  };
}
async function loadKwsTokens(tokensPath) {
  const text = await readFile2(tokensPath, "utf8");
  return parseTokensTxt(text);
}
async function ensureFiles(opts, files, progressFiles) {
  const { cacheDir, broadcast, signal, idleTimeoutMs } = opts;
  const repoDir = join6(cacheDir, KWS_MODEL_REPO);
  const explicitHosts = (opts.hosts ?? []).filter(Boolean);
  const hosts = explicitHosts.length > 0 ? explicitHosts : KWS_MODEL_HOSTS;
  if (hosts.length === 0) return false;
  for (const spec of files) {
    const index = progressFiles.findIndex((f) => f.file === spec.file);
    const wrappedBroadcast = (event, payload) => {
      if (!broadcast) return;
      if (event === "asr-progress") {
        const p2 = payload ?? {};
        const file = typeof p2.file === "string" ? p2.file : spec.file;
        const percent = typeof p2.percent === "number" && Number.isFinite(p2.percent) ? Math.max(0, Math.min(100, p2.percent)) : 0;
        const evt = {
          file,
          percent,
          index: index >= 0 ? index : 0,
          count: progressFiles.length,
          overall: kwsOverallProgress(progressFiles, file, percent)
        };
        broadcast("kws-progress", evt);
      } else if (event === "asr-error") {
        const p2 = payload ?? {};
        const evt = {
          file: typeof p2.file === "string" ? p2.file : spec.file,
          reason: typeof p2.reason === "string" ? p2.reason : "download_failed"
        };
        broadcast("kws-error", evt);
      }
    };
    const ok = await ensureModelFile({
      repo: KWS_MODEL_REPO,
      repoDir,
      spec,
      primaryHost: hosts[0],
      hosts,
      allowCustomHost: false,
      broadcast: wrappedBroadcast,
      signal,
      idleTimeoutMs
    });
    if (!ok) return false;
  }
  return true;
}
async function ensureKwsModel(opts) {
  const files = opts.files ?? KWS_MODEL_FILES;
  const ok = await ensureFiles(opts, files, files);
  if (!ok) return null;
  return kwsModelPaths(opts.cacheDir, files);
}
async function ensureKwsTokens(opts) {
  const files = opts.files ?? KWS_MODEL_FILES;
  const tokenFile = files.find((f) => f.role === "tokens");
  if (!tokenFile) return null;
  const ok = await ensureFiles(opts, [tokenFile], [tokenFile]);
  if (!ok) return null;
  const paths = kwsModelPaths(opts.cacheDir, files);
  try {
    const tokens = await loadKwsTokens(paths.tokens);
    if (tokens.size === 0) return null;
    return { tokens, tokensPath: paths.tokens, paths };
  } catch {
    return null;
  }
}

// src/kws.ts
import { fileURLToPath as fileURLToPath3 } from "node:url";
import { Worker as Worker2 } from "node:worker_threads";
var DEFAULT_WORKER_START_TIMEOUT_MS = 3e4;
var DEFAULT_RESTART_DELAY_MS = 1e3;
var DEFAULT_MAX_RESTARTS = 2;
function toError2(e) {
  return e instanceof Error ? e : new Error(String(e));
}
function errorText(e) {
  return e instanceof Error ? e.message : String(e);
}
function toRejected(r) {
  const out = { name: r.name, code: r.code };
  if (r.token !== void 0) out.token = r.token;
  if (r.char !== void 0) out.char = r.char;
  if (r.index !== void 0) out.index = r.index;
  return out;
}
function cloneStatus(s) {
  return {
    state: s.state,
    errorCode: s.errorCode,
    error: s.error,
    keywords: [...s.keywords],
    rejected: s.rejected.map((r) => ({ ...r })),
    progress: s.progress,
    downloading: s.downloading,
    generation: s.generation
  };
}
function disposeSafely(b) {
  if (!b) return Promise.resolve();
  try {
    return b.dispose().catch(() => void 0);
  } catch {
    return Promise.resolve();
  }
}
function createWorkerKwsBackend(config, opts) {
  let worker = null;
  let ready = false;
  let disposed = false;
  let exited = false;
  let startTimer = null;
  let resolveStart = null;
  let rejectStart = null;
  let startSettled = false;
  const startPromise = new Promise((resolve, reject2) => {
    resolveStart = resolve;
    rejectStart = reject2;
  });
  const clearStartTimer = () => {
    if (startTimer !== null) {
      clearTimeout(startTimer);
      startTimer = null;
    }
  };
  const settleStart = (err) => {
    if (startSettled) return;
    startSettled = true;
    clearStartTimer();
    if (err) rejectStart?.(err);
    else resolveStart?.();
  };
  const terminate = async () => {
    const w = worker;
    worker = null;
    if (!w) return;
    try {
      await w.terminate();
    } catch {
    }
  };
  const notifyExit = (info) => {
    if (disposed || exited) return;
    exited = true;
    clearStartTimer();
    if (!ready) {
      settleStart(info.error ?? new Error(`kws worker exited before ready (code=${String(info.code)})`));
      return;
    }
    try {
      config.onExit(info);
    } catch {
    }
  };
  return {
    start() {
      try {
        const workerData2 = {
          encoder: config.model.encoder,
          decoder: config.model.decoder,
          joiner: config.model.joiner,
          tokens: config.model.tokens,
          keywordsBuf: config.keywordsBuf,
          keywordsBufSize: config.keywordsBufSize
        };
        const w = new Worker2(opts.workerPath, { workerData: workerData2 });
        worker = w;
        w.on("message", (raw) => {
          const msg = raw;
          if (!msg || typeof msg !== "object") return;
          if (msg.type === "ready") {
            if (ready || disposed) return;
            ready = true;
            settleStart();
            return;
          }
          if (msg.type === "hit") {
            if (!ready || disposed || exited) return;
            const keyword = typeof msg.keyword === "string" ? msg.keyword.trim() : "";
            if (!keyword) return;
            try {
              config.onHit(keyword);
            } catch {
            }
            return;
          }
          if (msg.type === "error") {
            const err = new Error(typeof msg.message === "string" && msg.message ? msg.message : "kws worker error");
            exited = true;
            clearStartTimer();
            if (!ready) {
              settleStart(err);
              void terminate();
            } else {
              try {
                config.onExit({ code: null, error: err });
              } catch {
              }
              void terminate();
            }
          }
        });
        w.on("error", (err) => {
          notifyExit({ code: null, error: toError2(err) });
          void terminate();
        });
        w.on("exit", (code) => {
          notifyExit({ code });
        });
        startTimer = setTimeout(() => {
          startTimer = null;
          if (ready || disposed) return;
          exited = true;
          settleStart(new Error("kws worker startup timeout"));
          void terminate();
        }, opts.startupTimeoutMs);
      } catch (e) {
        settleStart(toError2(e));
      }
      return startPromise;
    },
    feed(samples) {
      if (!worker || !ready || disposed || exited) return;
      try {
        worker.postMessage({ type: "feed", samples });
      } catch (e) {
        notifyExit({ code: null, error: toError2(e) });
        void terminate();
      }
    },
    reset() {
      if (!worker || !ready || disposed || exited) return;
      try {
        worker.postMessage({ type: "reset" });
      } catch {
      }
    },
    async dispose() {
      disposed = true;
      clearStartTimer();
      settleStart(new Error("kws worker disposed"));
      await terminate();
    }
  };
}
function createKwsRuntime(options) {
  const cacheDir = options.cacheDir;
  const restartDelayMs = Math.max(0, options.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS);
  const maxRestarts = Math.max(0, options.maxRestarts ?? DEFAULT_MAX_RESTARTS);
  const workerStartTimeoutMs = Math.max(1, options.workerStartTimeoutMs ?? DEFAULT_WORKER_START_TIMEOUT_MS);
  const keywordOptions = options.keywordOptions ?? {};
  const ensureModel = options.ensureModel ?? ((opts) => ensureKwsModel({ cacheDir: opts.cacheDir, broadcast: opts.broadcast, signal: opts.signal }));
  const loadTokens = options.loadTokens ?? ((model2) => loadKwsTokens(model2.tokens));
  const defaultWorkerPath = options.workerPath ?? fileURLToPath3(new URL("./kws-worker.mjs", import.meta.url));
  const backendFactory = options.backend ?? ((config) => createWorkerKwsBackend(config, { workerPath: defaultWorkerPath, startupTimeoutMs: workerStartTimeoutMs }));
  let disposed = false;
  let status = {
    state: "idle",
    errorCode: null,
    error: null,
    keywords: [],
    rejected: [],
    progress: null,
    downloading: null,
    generation: 0
  };
  let backend = null;
  let pendingBackend = null;
  let generation = 0;
  let model = null;
  let tokens = null;
  let currentNames = options.wakeNames ? [...options.wakeNames] : [];
  let activeSpec = null;
  let restartTimer = null;
  let restartCount = 0;
  let modelErrorDetail = null;
  let queue = Promise.resolve();
  let disposePromise = null;
  const abort = new AbortController();
  const snapshot = () => cloneStatus(status);
  const setStatus = (patch) => {
    const next = cloneStatus({
      ...status,
      ...patch,
      keywords: patch.keywords ?? status.keywords,
      rejected: patch.rejected ?? status.rejected
    });
    if (JSON.stringify(next) === JSON.stringify(status)) return snapshot();
    const prev = status;
    status = next;
    const snap = snapshot();
    try {
      options.onStatus?.(snap);
    } catch {
    }
    try {
      options.broadcast?.("kws-status", snap);
    } catch {
    }
    if (next.state === "error" && (prev.state !== "error" || prev.errorCode !== next.errorCode)) {
      try {
        options.broadcast?.("kws-error", { code: next.errorCode, message: next.error });
      } catch {
      }
    }
    if (next.state === "ready" && prev.state !== "ready") {
      try {
        options.broadcast?.("kws-ready", { keywords: [...next.keywords], generation: next.generation });
      } catch {
      }
    }
    return snap;
  };
  const handleModelEvent = (event, payload) => {
    if (event === "kws-progress") {
      if (disposed || status.state !== "loading") return;
      const p2 = payload ?? {};
      const overall = typeof p2.overall === "number" && Number.isFinite(p2.overall) ? Math.max(0, Math.min(100, Math.round(p2.overall))) : typeof p2.percent === "number" && Number.isFinite(p2.percent) ? Math.max(0, Math.min(100, Math.round(p2.percent))) : null;
      setStatus({ progress: overall, downloading: typeof p2.file === "string" && p2.file ? p2.file : null });
    } else if (event === "kws-error") {
      const p2 = payload ?? {};
      const file = typeof p2.file === "string" && p2.file ? p2.file : "model";
      const reason = typeof p2.reason === "string" && p2.reason ? p2.reason : "download_failed";
      modelErrorDetail = `${file}: ${reason}`;
    }
  };
  const enqueue = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => void 0,
      () => void 0
    );
    return run;
  };
  const stopActiveBackend = async () => {
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    const b = backend;
    backend = null;
    activeSpec = null;
    await disposeSafely(b);
  };
  const scheduleRecovery = () => {
    if (disposed || restartTimer !== null || activeSpec === null) return;
    if (restartCount >= maxRestarts) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      void enqueue(async () => {
        if (disposed || backend !== null || activeSpec === null) return;
        restartCount++;
        await startActiveBackend(activeSpec);
      });
    }, restartDelayMs);
  };
  const handleBackendExit = (instance, info) => {
    if (disposed || backend !== instance) return;
    backend = null;
    const codeText = info.code === null ? "unknown" : String(info.code);
    const detail = info.error ? errorText(info.error) : `worker exited (code=${codeText}${info.signal ? `, signal=${info.signal}` : ""})`;
    setStatus({ state: "error", errorCode: "worker_exited", error: detail, progress: null, downloading: null });
    scheduleRecovery();
  };
  const startActiveBackend = async (spec) => {
    if (disposed) return snapshot();
    const gen = ++generation;
    setStatus({
      state: "loading",
      errorCode: null,
      error: null,
      keywords: spec.keywords,
      rejected: spec.rejected,
      progress: null,
      downloading: null,
      generation: gen
    });
    let instance = null;
    let exitDuringStart = null;
    const created = backendFactory({
      model: spec.model,
      keywordsBuf: spec.keywordsBuf,
      keywordsBufSize: spec.keywordsBufSize,
      generation: gen,
      onHit: (keyword) => {
        if (disposed || instance === null || backend !== instance) return;
        const kw = typeof keyword === "string" ? keyword.trim() : "";
        if (!kw) return;
        try {
          options.onHit?.(kw);
        } catch {
        }
        try {
          options.broadcast?.("kws-hit", { keyword: kw });
        } catch {
        }
      },
      onExit: (info) => {
        if (instance === null) return;
        if (backend === instance) {
          handleBackendExit(instance, info);
        } else {
          exitDuringStart = info;
        }
      }
    });
    instance = created;
    pendingBackend = created;
    let startFailed = false;
    let startError = null;
    try {
      await created.start();
    } catch (e) {
      startFailed = true;
      startError = e;
    } finally {
      if (pendingBackend === created) pendingBackend = null;
    }
    if (disposed) {
      await disposeSafely(created);
      return snapshot();
    }
    if (startFailed) {
      await disposeSafely(created);
      activeSpec = null;
      setStatus({
        state: "error",
        errorCode: "worker_start_failed",
        error: errorText(startError),
        keywords: spec.keywords,
        rejected: spec.rejected,
        progress: null,
        downloading: null
      });
      return snapshot();
    }
    const pendingExit = exitDuringStart;
    if (pendingExit !== null) {
      await disposeSafely(created);
      activeSpec = spec;
      const info = pendingExit;
      const codeText = info.code === null ? "unknown" : String(info.code);
      const detail = info.error ? errorText(info.error) : `worker exited (code=${codeText}${info.signal ? `, signal=${info.signal}` : ""})`;
      setStatus({ state: "error", errorCode: "worker_exited", error: detail, progress: null, downloading: null });
      scheduleRecovery();
      return snapshot();
    }
    backend = created;
    activeSpec = spec;
    setStatus({
      state: "ready",
      errorCode: null,
      error: null,
      keywords: spec.keywords,
      rejected: spec.rejected,
      progress: null,
      downloading: null,
      generation: gen
    });
    return snapshot();
  };
  const reconcile = async (rawNames) => {
    if (disposed) return snapshot();
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    restartCount = 0;
    const names = [];
    for (const n of rawNames) {
      if (typeof n === "string" && !names.includes(n)) names.push(n);
    }
    currentNames = [...names];
    const candidates = [];
    const rejected = [];
    for (const name2 of names) {
      const pre = precheckWakeName(name2);
      if (pre) rejected.push(toRejected(pre));
      else candidates.push(name2);
    }
    if (names.length === 0) {
      await stopActiveBackend();
      if (disposed) return snapshot();
      setStatus({ state: "idle", errorCode: null, error: null, keywords: [], rejected: [], progress: null, downloading: null });
      return snapshot();
    }
    if (candidates.length === 0) {
      await stopActiveBackend();
      if (disposed) return snapshot();
      setStatus({ state: "error", errorCode: "no_valid_keywords", error: null, keywords: [], rejected, progress: null, downloading: null });
      return snapshot();
    }
    if (model === null) {
      modelErrorDetail = null;
      setStatus({ state: "loading", errorCode: null, error: null, keywords: [], rejected, progress: 0, downloading: null });
      let ensured = null;
      try {
        ensured = await ensureModel({ cacheDir, broadcast: handleModelEvent, signal: abort.signal });
      } catch (e) {
        modelErrorDetail = errorText(e);
        ensured = null;
      }
      if (disposed) return snapshot();
      if (ensured === null) {
        setStatus({
          state: "error",
          errorCode: "model_download_failed",
          error: modelErrorDetail,
          keywords: [],
          rejected,
          progress: null,
          downloading: null
        });
        return snapshot();
      }
      model = ensured;
      tokens = null;
    }
    if (tokens === null) {
      try {
        const loaded = await loadTokens(model);
        if (!loaded || loaded.size === 0) throw new Error("tokens.txt is empty");
        tokens = loaded;
      } catch (e) {
        if (disposed) return snapshot();
        setStatus({
          state: "error",
          errorCode: "tokens_unavailable",
          error: errorText(e),
          keywords: [],
          rejected,
          progress: null,
          downloading: null
        });
        return snapshot();
      }
      if (disposed) return snapshot();
    }
    const built = buildKeywordsBuf(candidates, tokens, keywordOptions);
    for (const r of built.rejected) rejected.push(toRejected(r));
    if (built.entries.length === 0) {
      await stopActiveBackend();
      if (disposed) return snapshot();
      setStatus({ state: "error", errorCode: "no_valid_keywords", error: null, keywords: [], rejected, progress: null, downloading: null });
      return snapshot();
    }
    const nextSpec = {
      model,
      keywordsBuf: built.buf,
      keywordsBufSize: built.size,
      keywords: built.keywords,
      rejected
    };
    if (backend !== null && activeSpec !== null && activeSpec.model === nextSpec.model && activeSpec.keywordsBuf === nextSpec.keywordsBuf) {
      activeSpec = nextSpec;
      setStatus({ state: "ready", errorCode: null, error: null, keywords: nextSpec.keywords, rejected, progress: null, downloading: null });
      return snapshot();
    }
    await stopActiveBackend();
    if (disposed) return snapshot();
    return await startActiveBackend(nextSpec);
  };
  const refresh = (nextWakeNames) => {
    return enqueue(async () => {
      if (disposed) return snapshot();
      let raw;
      if (nextWakeNames !== void 0) {
        raw = nextWakeNames;
      } else if (options.getWakeNames) {
        try {
          raw = await options.getWakeNames();
        } catch {
          raw = currentNames;
        }
      } else {
        raw = currentNames;
      }
      return await reconcile(raw);
    });
  };
  const feed = (samples) => {
    if (disposed || status.state !== "ready" || backend === null) return;
    if (!(samples instanceof Float32Array) || samples.length === 0) return;
    try {
      backend.feed(samples);
    } catch {
    }
  };
  const reset = () => {
    if (disposed || status.state !== "ready" || backend === null) return;
    try {
      backend.reset?.();
    } catch {
    }
  };
  const dispose = () => {
    if (disposePromise !== null) return disposePromise;
    disposed = true;
    abort.abort();
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    const b = backend;
    backend = null;
    const pending = pendingBackend;
    pendingBackend = null;
    activeSpec = null;
    const bDispose = disposeSafely(b);
    const pendingDispose = disposeSafely(pending);
    setStatus({ state: "idle", errorCode: null, error: null, keywords: [], rejected: [], progress: null, downloading: null });
    disposePromise = (async () => {
      await Promise.all([bDispose, pendingDispose]);
      await queue.catch(() => void 0);
    })();
    return disposePromise;
  };
  return {
    status: () => snapshot(),
    refresh,
    feed,
    reset,
    dispose
  };
}

// src/wake-registry.ts
var WAKE_ERROR_CODES = Object.freeze({
  nameInvalid: "wake_name_invalid",
  nameExists: "wake_name_exists",
  unknown: "wake_unknown",
  notBound: "wake_not_bound",
  typeInvalid: "wake_type_invalid",
  sessionsInvalid: "wake_sessions_invalid",
  sessionsConflict: "wake_sessions_conflict",
  sessionUnknown: "wake_session_unknown",
  limitReached: "wake_limit_reached",
  persistFailed: "persist_failed",
  targetInvalid: "target_invalid",
  noTarget: "no_target"
});
var WAKE_LIMITS = Object.freeze({
  maxNameLength: 24,
  maxEntries: 50,
  maxSessions: 32,
  maxSessionIdLength: 128
});
var cloneEntry = (entry) => ({
  name: entry.name,
  type: entry.type,
  sessions: [...entry.sessions],
  typeSource: entry.typeSource,
  bindingSource: entry.bindingSource
});
var cloneEntries = (entries) => entries.map(cloneEntry);
var sameEntry = (a, b) => a.name === b.name && a.type === b.type && a.typeSource === b.typeSource && a.bindingSource === b.bindingSource && a.sessions.length === b.sessions.length && a.sessions.every((s, i) => s === b.sessions[i]);
var errorMessage = (error) => error instanceof Error ? error.message : String(error);
var fail = (code, message, extra) => ({
  ok: false,
  code,
  message,
  ...extra
});
function normalizeName(raw) {
  if (typeof raw !== "string") {
    return fail(WAKE_ERROR_CODES.nameInvalid, "wake name must be a string", { reason: raw === void 0 ? "missing" : "not_string" });
  }
  const name2 = raw.trim();
  if (!name2) return fail(WAKE_ERROR_CODES.nameInvalid, "wake name must not be empty", { reason: "empty" });
  if (name2.length > WAKE_LIMITS.maxNameLength) {
    return fail(WAKE_ERROR_CODES.nameInvalid, `wake name must be at most ${WAKE_LIMITS.maxNameLength} characters`, {
      reason: "too_long"
    });
  }
  return { ok: true, name: name2 };
}
function normalizeType(raw) {
  if (raw === "exclusive" || raw === "group") return { ok: true, type: raw };
  return fail(WAKE_ERROR_CODES.typeInvalid, 'wake type must be "exclusive" or "group"');
}
function normalizeSessionList(raw, exclusive) {
  if (!Array.isArray(raw)) {
    return fail(WAKE_ERROR_CODES.sessionsInvalid, "sessions must be an array of session ids", { reason: "not_array" });
  }
  const sessions = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return fail(WAKE_ERROR_CODES.sessionsInvalid, "session id must be a string", { reason: "not_string" });
    }
    const id = item.trim();
    if (!id) continue;
    if (id.length > WAKE_LIMITS.maxSessionIdLength) {
      return fail(WAKE_ERROR_CODES.sessionsInvalid, `session id must be at most ${WAKE_LIMITS.maxSessionIdLength} characters`, {
        reason: "too_long"
      });
    }
    if (!sessions.includes(id)) sessions.push(id);
  }
  if (sessions.length > WAKE_LIMITS.maxSessions) {
    return fail(WAKE_ERROR_CODES.sessionsInvalid, `at most ${WAKE_LIMITS.maxSessions} sessions may be bound`, {
      reason: "too_many"
    });
  }
  if (exclusive && sessions.length > 1) {
    return fail(WAKE_ERROR_CODES.sessionsConflict, "an exclusive wake word may bind at most one session");
  }
  return { ok: true, sessions };
}
function normalizeSessionId(raw) {
  if (typeof raw !== "string") {
    return fail(WAKE_ERROR_CODES.sessionsInvalid, "sessionId must be a string", { reason: raw === void 0 ? "missing" : "not_string" });
  }
  const sessionId = raw.trim();
  if (!sessionId) return fail(WAKE_ERROR_CODES.sessionsInvalid, "sessionId must not be empty", { reason: "empty" });
  if (sessionId.length > WAKE_LIMITS.maxSessionIdLength) {
    return fail(WAKE_ERROR_CODES.sessionsInvalid, `sessionId must be at most ${WAKE_LIMITS.maxSessionIdLength} characters`, {
      reason: "too_long"
    });
  }
  return { ok: true, sessionId };
}
function sanitizeLoadedEntries(raw) {
  if (!Array.isArray(raw)) return [];
  const entries = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of raw) {
    if (entries.length >= WAKE_LIMITS.maxEntries) break;
    if (!item || typeof item !== "object") continue;
    const rec = item;
    const name2 = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!name2 || name2.length > WAKE_LIMITS.maxNameLength || seen.has(name2)) continue;
    const type = rec.type === "group" ? "group" : "exclusive";
    const sessions = [];
    if (Array.isArray(rec.sessions)) {
      for (const candidate of rec.sessions) {
        if (typeof candidate !== "string") continue;
        const id = candidate.trim();
        if (!id || id.length > WAKE_LIMITS.maxSessionIdLength || sessions.includes(id)) continue;
        sessions.push(id);
        if (sessions.length >= WAKE_LIMITS.maxSessions) break;
      }
    }
    const typeSource = rec.typeSource === "agent" ? "agent" : "user";
    const bindingSource = rec.bindingSource === "agent" ? "agent" : "user";
    seen.add(name2);
    entries.push({
      name: name2,
      type,
      sessions: type === "exclusive" ? sessions.slice(0, 1) : sessions,
      typeSource,
      bindingSource
    });
  }
  return entries;
}
function normalizeTargetList(raw) {
  if (!Array.isArray(raw)) return [];
  const targets = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || targets.includes(id)) continue;
    targets.push(id);
  }
  return targets;
}
var normalizeTarget = (raw) => typeof raw === "string" ? raw.trim() : "";
function createWakeRegistry(deps) {
  if (!deps || typeof deps !== "object") throw new TypeError("createWakeRegistry: deps object is required");
  if (typeof deps.validateName !== "function") throw new TypeError("createWakeRegistry: validateName must be a function");
  if (typeof deps.load !== "function") throw new TypeError("createWakeRegistry: load must be a function");
  if (typeof deps.save !== "function") throw new TypeError("createWakeRegistry: save must be a function");
  const loaded = deps.load();
  if (loaded && typeof loaded.then === "function") {
    throw new TypeError("createWakeRegistry: load() must be synchronous; read and await settings before creating the registry");
  }
  let entries = sanitizeLoadedEntries(loaded);
  let defaultTarget = normalizeTarget(deps.initialDefaultTarget);
  const listeners = /* @__PURE__ */ new Set();
  let chain = Promise.resolve();
  const enqueue = (task) => {
    const run = chain.then(task);
    chain = run.then(
      () => void 0,
      () => void 0
    );
    return run;
  };
  const findIndex = (name2) => entries.findIndex((entry) => entry.name === name2);
  const persistEntries = async (nextEntries) => {
    try {
      await deps.save(cloneEntries(nextEntries));
      return void 0;
    } catch (error) {
      return fail(WAKE_ERROR_CODES.persistFailed, `failed to persist wake words: ${errorMessage(error)}`);
    }
  };
  const emit = (change) => {
    for (const listener of [...listeners]) {
      try {
        listener(cloneEntries(entries), change);
      } catch {
      }
    }
  };
  const checkKeyword = (raw) => {
    const base = normalizeName(raw);
    if (!base.ok) return base;
    let validation;
    try {
      validation = deps.validateName(base.name);
    } catch {
      return fail(WAKE_ERROR_CODES.nameInvalid, "wake name validation failed", { reason: "validator_error" });
    }
    if (!validation || validation.ok !== true) {
      const code = validation && typeof validation === "object" && typeof validation.code === "string" && validation.code ? validation.code : WAKE_ERROR_CODES.nameInvalid;
      return fail(code, "wake name is not a valid keyword");
    }
    return base;
  };
  const missingSessions = async (sessions) => {
    const check = deps.sessionsExist;
    if (typeof check !== "function" || sessions.length === 0) return [];
    const missing = [];
    for (const id of sessions) {
      let exists = true;
      try {
        exists = Boolean(await check(id));
      } catch {
        exists = true;
      }
      if (!exists) missing.push(id);
    }
    return missing;
  };
  const sessionUnknown = (missing) => fail(WAKE_ERROR_CODES.sessionUnknown, "bound session does not exist", { sessions: [...missing] });
  const registerByAgent = async (nameRaw, typeRaw, sessionIdRaw) => {
    const nameRes = checkKeyword(nameRaw);
    if (!nameRes.ok) return nameRes;
    const name2 = nameRes.name;
    const typeRes = normalizeType(typeRaw);
    if (!typeRes.ok) return typeRes;
    const requestedType = typeRes.type;
    const sessionRes = normalizeSessionId(sessionIdRaw);
    if (!sessionRes.ok) return sessionRes;
    const sessionId = sessionRes.sessionId;
    return enqueue(async () => {
      const missing = await missingSessions([sessionId]);
      if (missing.length > 0) return sessionUnknown(missing);
      const index = findIndex(name2);
      if (index === -1) {
        if (entries.length >= WAKE_LIMITS.maxEntries) {
          return fail(WAKE_ERROR_CODES.limitReached, `at most ${WAKE_LIMITS.maxEntries} wake words may be registered`);
        }
        const next2 = {
          name: name2,
          type: requestedType,
          sessions: [sessionId],
          typeSource: "agent",
          bindingSource: "agent"
        };
        const nextEntries = [...entries, next2];
        const saveError = await persistEntries(nextEntries);
        if (saveError) return saveError;
        entries = nextEntries;
        emit({ action: "register", name: name2, created: true, kwsChanged: true });
        return {
          ok: true,
          name: name2,
          entry: cloneEntry(next2),
          type: next2.type,
          sessions: [...next2.sessions],
          created: true,
          changed: true,
          kwsChanged: true,
          typeOverridden: false,
          bindingOverridden: false,
          overridden: false
        };
      }
      const existing = entries[index];
      const typeOverridden = existing.typeSource === "user";
      const bindingOverridden = existing.bindingSource === "user";
      const effectiveType = typeOverridden ? existing.type : requestedType;
      let effectiveSessions;
      if (bindingOverridden) {
        effectiveSessions = [...existing.sessions];
      } else if (effectiveType === "exclusive") {
        effectiveSessions = [sessionId];
      } else {
        effectiveSessions = [...existing.sessions];
        if (!effectiveSessions.includes(sessionId)) {
          if (effectiveSessions.length >= WAKE_LIMITS.maxSessions) {
            return fail(WAKE_ERROR_CODES.sessionsInvalid, `at most ${WAKE_LIMITS.maxSessions} sessions may be bound`, {
              reason: "too_many"
            });
          }
          effectiveSessions.push(sessionId);
        }
      }
      if (effectiveType === "exclusive" && effectiveSessions.length > 1) {
        return fail(
          WAKE_ERROR_CODES.sessionsConflict,
          `cannot make wake word "${name2}" exclusive while user-bound sessions has ${effectiveSessions.length} sessions`,
          { name: name2 }
        );
      }
      const next = {
        name: name2,
        type: effectiveType,
        sessions: effectiveSessions,
        typeSource: existing.typeSource,
        bindingSource: existing.bindingSource
      };
      const changed = !sameEntry(existing, next);
      if (changed) {
        const nextEntries = entries.map((entry, i) => i === index ? next : entry);
        const saveError = await persistEntries(nextEntries);
        if (saveError) return saveError;
        entries = nextEntries;
        emit({ action: "register", name: name2, created: false, kwsChanged: false });
      }
      return {
        ok: true,
        name: name2,
        entry: cloneEntry(next),
        type: next.type,
        sessions: [...next.sessions],
        created: false,
        changed,
        kwsChanged: false,
        typeOverridden,
        bindingOverridden,
        overridden: typeOverridden || bindingOverridden
      };
    });
  };
  const addByUser = async (input) => {
    if (!input || typeof input !== "object") {
      return fail(WAKE_ERROR_CODES.nameInvalid, "addByUser requires an input object", { reason: "missing" });
    }
    const nameRes = checkKeyword(input.name);
    if (!nameRes.ok) return nameRes;
    const name2 = nameRes.name;
    const typeInput = input.type === void 0 ? "exclusive" : input.type;
    const typeRes = normalizeType(typeInput);
    if (!typeRes.ok) return typeRes;
    const type = typeRes.type;
    const sessionsRes = normalizeSessionList(input.sessions === void 0 ? [] : input.sessions, type === "exclusive");
    if (!sessionsRes.ok) return sessionsRes;
    const sessions = sessionsRes.sessions;
    return enqueue(async () => {
      if (findIndex(name2) !== -1) {
        return fail(WAKE_ERROR_CODES.nameExists, `wake word "${name2}" already exists`, { name: name2 });
      }
      if (entries.length >= WAKE_LIMITS.maxEntries) {
        return fail(WAKE_ERROR_CODES.limitReached, `at most ${WAKE_LIMITS.maxEntries} wake words may be registered`);
      }
      const missing = await missingSessions(sessions);
      if (missing.length > 0) return sessionUnknown(missing);
      const sessionsProvided = input.sessions !== void 0;
      const next = { name: name2, type, sessions, typeSource: "user", bindingSource: sessionsProvided ? "user" : "agent" };
      const nextEntries = [...entries, next];
      const saveError = await persistEntries(nextEntries);
      if (saveError) return saveError;
      entries = nextEntries;
      emit({ action: "add", name: name2, kwsChanged: true });
      return { ok: true, name: name2, entry: cloneEntry(next), changed: true, kwsChanged: true };
    });
  };
  const updateByUser = async (input) => {
    if (!input || typeof input !== "object") {
      return fail(WAKE_ERROR_CODES.nameInvalid, "updateByUser requires an input object", { reason: "missing" });
    }
    const hasOriginal = input.originalName !== void 0 && !(typeof input.originalName === "string" && input.originalName.trim() === "");
    const lookupRaw = hasOriginal ? input.originalName : input.name;
    if (lookupRaw === void 0) {
      return fail(WAKE_ERROR_CODES.nameInvalid, "updateByUser requires name or originalName", { reason: "missing" });
    }
    const lookupRes = normalizeName(lookupRaw);
    if (!lookupRes.ok) return lookupRes;
    const lookupName = lookupRes.name;
    const newNameRes = checkKeyword(input.name !== void 0 ? input.name : lookupName);
    if (!newNameRes.ok) return newNameRes;
    const newName = newNameRes.name;
    let requestedType;
    if (input.type !== void 0) {
      const typeRes = normalizeType(input.type);
      if (!typeRes.ok) return typeRes;
      requestedType = typeRes.type;
    }
    let requestedSessions;
    if (input.sessions !== void 0) {
      const sessionsRes = normalizeSessionList(input.sessions, requestedType === "exclusive");
      if (!sessionsRes.ok) return sessionsRes;
      requestedSessions = sessionsRes.sessions;
    }
    return enqueue(async () => {
      const index = findIndex(lookupName);
      if (index === -1) {
        return fail(WAKE_ERROR_CODES.unknown, `wake word "${lookupName}" does not exist`, { name: lookupName });
      }
      const existing = entries[index];
      const renamed = newName !== lookupName;
      if (renamed && findIndex(newName) !== -1) {
        return fail(WAKE_ERROR_CODES.nameExists, `wake word "${newName}" already exists`, { name: newName });
      }
      const nextType = requestedType === void 0 ? existing.type : requestedType;
      const nextTypeSource = requestedType === void 0 ? existing.typeSource : "user";
      const nextSessions = requestedSessions === void 0 ? [...existing.sessions] : [...requestedSessions];
      const nextBindingSource = requestedSessions === void 0 ? existing.bindingSource : "user";
      if (nextType === "exclusive" && nextSessions.length > 1) {
        return fail(
          WAKE_ERROR_CODES.sessionsConflict,
          `an exclusive wake word may bind at most one session (${nextSessions.length} given)`,
          { name: newName }
        );
      }
      if (requestedSessions !== void 0) {
        const missing = await missingSessions(nextSessions);
        if (missing.length > 0) return sessionUnknown(missing);
      }
      const next = {
        name: newName,
        type: nextType,
        sessions: nextSessions,
        typeSource: nextTypeSource,
        bindingSource: nextBindingSource
      };
      const changed = !sameEntry(existing, next);
      if (changed) {
        const nextEntries = entries.map((entry, i) => i === index ? next : entry);
        const saveError = await persistEntries(nextEntries);
        if (saveError) return saveError;
        entries = nextEntries;
        emit({
          action: "update",
          name: newName,
          ...renamed ? { previousName: lookupName } : {},
          renamed,
          kwsChanged: renamed
        });
      }
      return {
        ok: true,
        name: newName,
        previousName: lookupName,
        renamed,
        entry: cloneEntry(next),
        changed,
        kwsChanged: renamed
      };
    });
  };
  const deleteByUser = async (nameRaw) => {
    const nameRes = normalizeName(nameRaw);
    if (!nameRes.ok) return nameRes;
    const name2 = nameRes.name;
    return enqueue(async () => {
      const index = findIndex(name2);
      if (index === -1) {
        return fail(WAKE_ERROR_CODES.unknown, `wake word "${name2}" does not exist`, { name: name2 });
      }
      const removed = entries[index];
      const nextEntries = entries.filter((_, i) => i !== index);
      const saveError = await persistEntries(nextEntries);
      if (saveError) return saveError;
      entries = nextEntries;
      emit({ action: "delete", name: name2, kwsChanged: true });
      return { ok: true, name: name2, entry: cloneEntry(removed), changed: true, kwsChanged: true };
    });
  };
  const resolveWake = (nameRaw) => {
    const name2 = typeof nameRaw === "string" ? nameRaw.trim() : "";
    const entry = entries.find((candidate) => candidate.name === name2);
    if (!entry) {
      return fail(WAKE_ERROR_CODES.unknown, `wake word "${name2}" is not registered`, { name: name2 });
    }
    if (entry.sessions.length === 0) {
      return fail(WAKE_ERROR_CODES.notBound, `wake word "${entry.name}" is not bound to any session`, { name: entry.name });
    }
    return { ok: true, name: entry.name, type: entry.type, sessions: [...entry.sessions] };
  };
  const resolveDirect = (currentTargets, defaultTargetSession) => {
    const current = normalizeTargetList(currentTargets);
    if (current.length > 0) return { ok: true, targets: current, source: "current" };
    const fallback = defaultTargetSession === void 0 ? defaultTarget : normalizeTarget(defaultTargetSession);
    if (fallback) return { ok: true, targets: [fallback], source: "default" };
    return fail(WAKE_ERROR_CODES.noTarget, "no target session is available");
  };
  const setDefaultTarget = async (sessionIdRaw) => {
    if (typeof sessionIdRaw !== "string") {
      return fail(WAKE_ERROR_CODES.targetInvalid, "default target must be a session id string");
    }
    const next = sessionIdRaw.trim();
    return enqueue(async () => {
      if (next === defaultTarget) return { ok: true, sessionId: next, changed: false };
      if (typeof deps.saveDefaultTarget === "function") {
        try {
          await deps.saveDefaultTarget(next);
        } catch (error) {
          return fail(WAKE_ERROR_CODES.persistFailed, `failed to persist default target: ${errorMessage(error)}`);
        }
      }
      defaultTarget = next;
      return { ok: true, sessionId: next, changed: true };
    });
  };
  const getDefaultTarget = () => defaultTarget;
  const list = () => cloneEntries(entries);
  const onChange = (listener) => {
    if (typeof listener !== "function") throw new TypeError("onChange listener must be a function");
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    registerByAgent,
    addByUser,
    updateByUser,
    deleteByUser,
    resolveWake,
    resolveDirect,
    setDefaultTarget,
    getDefaultTarget,
    list,
    onChange
  };
}

// src/outbound.ts
import { randomUUID as cryptoRandomUUID } from "node:crypto";
var OUTBOUND_ERROR_CODES = Object.freeze({
  emptyText: "empty_text",
  noTargets: "no_targets",
  invalidMode: "invalid_mode",
  noTransport: "no_transport",
  aborted: "aborted",
  sessionNotFound: "session_not_found",
  agentBusy: "agent_busy",
  writerHeld: "writer_held",
  promptRejected: "prompt_rejected",
  deliveryFailed: "delivery_failed"
});
var abortedError2 = (message = "delivery aborted") => ({ code: "aborted", message });
var DSH_ERROR_CODE_MAP = {
  "session/not-found": "session_not_found",
  "session/agent-busy": "agent_busy",
  "session/writer-held": "writer_held",
  "prompt_rejected": "prompt_rejected"
};
function mapError(error, signal) {
  if (signal?.aborted) return abortedError2();
  if (error && typeof error === "object") {
    const rec = error;
    const name2 = typeof rec.name === "string" ? rec.name : "";
    const rawCode = typeof rec.code === "string" && rec.code ? rec.code : void 0;
    const message = typeof rec.message === "string" && rec.message ? rec.message : "delivery failed";
    if (name2 === "AbortError" || rawCode === "ABORT_ERR" || rawCode === "aborted") return abortedError2(message);
    const mapped = rawCode !== void 0 ? DSH_ERROR_CODE_MAP[rawCode] : void 0;
    return {
      code: mapped ?? "delivery_failed",
      message,
      ...rawCode !== void 0 ? { detail: rawCode } : {}
    };
  }
  if (typeof error === "string" && error) return { code: "delivery_failed", message: error };
  return { code: "delivery_failed", message: "delivery failed" };
}
var normalizeTargets = (raw) => {
  if (!Array.isArray(raw)) return [];
  const targets = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || targets.includes(id)) continue;
    targets.push(id);
  }
  return targets;
};
function rejectionOf(result) {
  if (!result || typeof result !== "object") return void 0;
  let rec = result;
  if (rec.ok === false) {
    return rec.error !== void 0 ? mapError(rec.error) : { code: "prompt_rejected", message: "prompt was rejected" };
  }
  if (rec.ok === true && rec.value !== void 0) {
    if (rec.value && typeof rec.value === "object") rec = rec.value;
  }
  if (rec.accepted === false) {
    return rec.error !== void 0 ? mapError(rec.error) : { code: "prompt_rejected", message: "prompt was not accepted" };
  }
  return void 0;
}
var isRunning = (agent) => agent?.status === "running";
async function probeAgent(sessionController, agents, sessionId) {
  if (typeof sessionController.resolveAgent === "function") {
    try {
      const resolved = await sessionController.resolveAgent(sessionId);
      if (resolved && typeof resolved === "object" && "agent" in resolved && resolved.agent) {
        const agent = resolved.agent;
        return { running: isRunning(agent), agent };
      }
      return { running: false };
    } catch {
      return { running: false };
    }
  }
  if (agents && typeof agents.get === "function") {
    try {
      const agent = agents.get(sessionId);
      return agent ? { running: isRunning(agent), agent } : { running: false };
    } catch {
      return { running: false };
    }
  }
  return { running: void 0 };
}
var isRawContext = (value) => Boolean(value) && typeof value === "object" && typeof value.get === "function";
function createOutbound(options) {
  const deps = isRawContext(options) ? { ctx: options } : options ?? {};
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const randomUUID2 = typeof deps.randomUUID === "function" ? deps.randomUUID : () => cryptoRandomUUID();
  const readService = (name2) => {
    const ctx = deps.ctx;
    if (!ctx || typeof ctx !== "object" || typeof ctx.get !== "function") return void 0;
    try {
      return ctx.get(name2);
    } catch {
      return void 0;
    }
  };
  const resolveTransport = () => {
    const rawSessionController = deps.sessionController !== void 0 ? deps.sessionController : readService("sessionController");
    const rawAgents = deps.agents !== void 0 ? deps.agents : readService("agents");
    const sessionController = rawSessionController && typeof rawSessionController === "object" && typeof rawSessionController.prompt === "function" ? rawSessionController : void 0;
    const agents = rawAgents && typeof rawAgents === "object" && typeof rawAgents.get === "function" ? rawAgents : void 0;
    return { sessionController, agents };
  };
  const deliverViaSessionController = async (args, sessionController, agents) => {
    const { sessionId, text, mode, signal } = args;
    if (signal?.aborted) return { sessionId, ok: false, via: "none", error: abortedError2() };
    let promptMode;
    let cancelAttempted;
    let cancelError;
    if (mode === "queue") {
      promptMode = "queue";
    } else if (mode === "steer") {
      const probe = await probeAgent(sessionController, agents, sessionId);
      promptMode = probe.running === true ? "steer" : probe.running === false ? "queue" : "steer";
    } else {
      promptMode = "queue";
      const probe = await probeAgent(sessionController, agents, sessionId);
      if (probe.running === true) {
        const agent = probe.agent;
        if (agent && typeof agent.cancel === "function") {
          cancelAttempted = true;
          try {
            await agent.cancel({ kind: "user" }, { keepInbox: true });
          } catch (error) {
            cancelError = mapError(error, signal);
          }
        } else if (typeof sessionController.cancel === "function") {
          cancelAttempted = true;
          try {
            await sessionController.cancel({ sessionId });
          } catch (error) {
            const mapped = mapError(error, signal);
            if (mapped.code !== "session_not_found") cancelError = mapped;
          }
        } else {
          cancelError = { code: "delivery_failed", message: "agent.cancel is unavailable" };
        }
      } else if (probe.running === void 0 && typeof sessionController.cancel === "function") {
        cancelAttempted = true;
        try {
          await sessionController.cancel({ sessionId });
        } catch (error) {
          const mapped = mapError(error, signal);
          if (mapped.code !== "session_not_found") cancelError = mapped;
        }
      }
    }
    const cancelFields = {
      ...cancelAttempted !== void 0 ? { cancelAttempted } : {},
      ...cancelError !== void 0 ? { cancelError } : {}
    };
    if (signal?.aborted) {
      return { sessionId, ok: false, via: "sessionController", promptMode, ...cancelFields, error: abortedError2() };
    }
    const requestId = randomUUID2();
    const promptSignal = signal ?? new AbortController().signal;
    try {
      const result = await sessionController.prompt(
        { requestId, sessionId, mode: promptMode, content: [{ type: "text", text }] },
        promptSignal
      );
      const rejection = rejectionOf(result);
      if (rejection) {
        return { sessionId, ok: false, via: "sessionController", promptMode, requestId, ...cancelFields, error: rejection };
      }
      return { sessionId, ok: true, via: "sessionController", promptMode, requestId, ...cancelFields };
    } catch (error) {
      return {
        sessionId,
        ok: false,
        via: "sessionController",
        promptMode,
        requestId,
        ...cancelFields,
        error: mapError(error, signal)
      };
    }
  };
  const deliverViaAgents = async (args, agents) => {
    const { sessionId, text, mode, signal } = args;
    if (signal?.aborted) return { sessionId, ok: false, via: "none", error: abortedError2() };
    let agent;
    try {
      agent = agents.get(sessionId);
    } catch (error) {
      return { sessionId, ok: false, via: "agents", error: mapError(error, signal) };
    }
    if (!agent) {
      return {
        sessionId,
        ok: false,
        via: "agents",
        error: { code: "session_not_found", message: `no live agent for session "${sessionId}"` }
      };
    }
    const running = isRunning(agent);
    let cancelAttempted;
    let cancelError;
    if (mode === "cancel" && running) {
      cancelAttempted = true;
      if (typeof agent.cancel === "function") {
        try {
          await agent.cancel({ kind: "user" }, { keepInbox: true });
        } catch (error) {
          cancelError = mapError(error, signal);
        }
      } else {
        cancelError = { code: "delivery_failed", message: "agent.cancel is unavailable" };
      }
    }
    const cancelFields = {
      ...cancelAttempted !== void 0 ? { cancelAttempted } : {},
      ...cancelError !== void 0 ? { cancelError } : {}
    };
    if (signal?.aborted) {
      return { sessionId, ok: false, via: "agents", ...cancelFields, error: abortedError2() };
    }
    const agentMethod = mode === "steer" && running ? "steer" : "followup";
    const messageId = randomUUID2();
    const message = {
      id: messageId,
      role: "user",
      content: [{ type: "text", text }],
      source: { kind: "user" }
    };
    try {
      if (agentMethod === "steer") {
        if (typeof agent.steer !== "function") {
          return {
            sessionId,
            ok: false,
            via: "agents",
            agentMethod,
            messageId,
            ...cancelFields,
            error: { code: "delivery_failed", message: "agent.steer is unavailable" }
          };
        }
        await agent.steer(message);
      } else {
        if (typeof agent.followup !== "function") {
          return {
            sessionId,
            ok: false,
            via: "agents",
            agentMethod,
            messageId,
            ...cancelFields,
            error: { code: "delivery_failed", message: "agent.followup is unavailable" }
          };
        }
        await agent.followup(message);
      }
      return { sessionId, ok: true, via: "agents", agentMethod, messageId, ...cancelFields };
    } catch (error) {
      return { sessionId, ok: false, via: "agents", agentMethod, messageId, ...cancelFields, error: mapError(error, signal) };
    }
  };
  const deliverOne = async (args, transport) => {
    const { sessionId, signal } = args;
    if (signal?.aborted) return { sessionId, ok: false, via: "none", error: abortedError2() };
    if (transport.sessionController) {
      return deliverViaSessionController(args, transport.sessionController, transport.agents);
    }
    if (transport.agents) {
      return deliverViaAgents(args, transport.agents);
    }
    return {
      sessionId,
      ok: false,
      via: "none",
      error: { code: "no_transport", message: "neither sessionController nor agents service is available" }
    };
  };
  const deliver = async (arg1, arg2, arg3, arg4) => {
    const at = now();
    const args = Array.isArray(arg1) ? { sessionIds: arg1, text: typeof arg2 === "string" ? arg2 : "", mode: arg3, signal: arg4 } : arg1 ?? {};
    const rawMode = args.mode === void 0 ? "steer" : args.mode;
    if (rawMode !== "steer" && rawMode !== "queue" && rawMode !== "cancel") {
      return { ok: false, code: "invalid_mode", at, results: [], delivered: 0, failed: 0 };
    }
    const mode = rawMode;
    const text = args.text;
    if (typeof text !== "string" || text.trim() === "") {
      return { ok: false, code: "empty_text", at, results: [], delivered: 0, failed: 0 };
    }
    const targets = normalizeTargets(args.sessionIds);
    if (targets.length === 0) {
      return { ok: false, code: "no_targets", at, results: [], delivered: 0, failed: 0 };
    }
    const signal = args.signal;
    const transport = resolveTransport();
    const results = [];
    for (const sessionId of targets) {
      if (signal?.aborted) {
        results.push({ sessionId, ok: false, via: "none", error: abortedError2() });
        continue;
      }
      try {
        results.push(await deliverOne({ sessionId, text, mode, signal }, transport));
      } catch (error) {
        results.push({
          sessionId,
          ok: false,
          via: transport.sessionController ? "sessionController" : transport.agents ? "agents" : "none",
          error: mapError(error, signal)
        });
      }
    }
    const delivered = results.filter((result) => result.ok).length;
    const failed = results.length - delivered;
    return { ok: failed === 0 && delivered > 0, at, results, delivered, failed };
  };
  return { deliver };
}

// src/speech-coordinator.ts
var SpeechCoordinatorError = class extends Error {
  code;
  playbackId;
  constructor(code, message, options = {}) {
    super(message, options.cause !== void 0 ? { cause: options.cause } : void 0);
    this.name = code === "aborted" ? "AbortError" : "SpeechCoordinatorError";
    this.code = code;
    if (options.playbackId !== void 0) this.playbackId = options.playbackId;
  }
};
var DEFAULT_SPLIT = (text) => {
  const segmenter = new SentenceSegmenter();
  const out = [...segmenter.feed(text), ...segmenter.flush()];
  return out.map((s) => s.trim()).filter((s) => s.length > 0);
};
function errorMessage2(error) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Unknown speech error";
}
function isSpeechInterruptReason(value) {
  return value === "interrupt" || value === "stop" || value === "cancelled";
}
function createSpeechCoordinator(options) {
  return new SpeechCoordinator(options);
}
var SpeechCoordinator = class {
  /** 全局串行队列（host 可直接用它做 setEngine/status/prepare/synthesizeWithMime 等）。 */
  queue;
  opts;
  utterances = /* @__PURE__ */ new Map();
  /** 已结算 playbackId 的短名单：丢弃迟到的旧帧（有界，防长期增长）。 */
  retiredPlaybackIds = /* @__PURE__ */ new Set();
  splitText;
  ackTimeoutMs;
  idSalt = Math.random().toString(36).slice(2, 8);
  playbackCounter = 0;
  disposed = false;
  unsubscribeQueue;
  constructor(options) {
    this.opts = options;
    this.splitText = options.splitText ?? DEFAULT_SPLIT;
    this.ackTimeoutMs = typeof options.ackTimeoutMs === "number" && Number.isFinite(options.ackTimeoutMs) && options.ackTimeoutMs >= 0 ? options.ackTimeoutMs : 3e5;
    this.queue = new TtsQueue({
      engine: options.engine,
      global: true,
      awaitTurnEnd: options.awaitTurnEnd,
      synthBudgetMs: options.synthBudgetMs,
      onError: options.onError,
      onSkip: options.onSkip,
      onRetry: options.onRetry,
      onIdle: options.onIdle
    });
    this.unsubscribeQueue = this.queue.subscribe((frame) => this.handleFrame(frame));
  }
  /** 当前是否已释放。 */
  get isDisposed() {
    return this.disposed;
  }
  /** 当前状态快照（与 onState 推送同口径）。 */
  getState() {
    const speakingSessions = [];
    let activePlaybackId = null;
    let firstPlaybackId = null;
    let pendingToolCalls = 0;
    let pendingAutoReads = 0;
    for (const utt of this.utterances.values()) {
      if (!speakingSessions.includes(utt.sessionId)) speakingSessions.push(utt.sessionId);
      if (firstPlaybackId === null) firstPlaybackId = utt.playbackId;
      if (activePlaybackId === null && utt.sawFrame) activePlaybackId = utt.playbackId;
      if (utt.kind === "tool") pendingToolCalls += 1;
      else pendingAutoReads += 1;
    }
    return {
      speakingSessions,
      activePlaybackId: activePlaybackId ?? firstPlaybackId,
      pendingToolCalls,
      pendingAutoReads
    };
  }
  /**
   * 自动朗读：切句后按入队顺序进全局队列，不阻塞调用方，不要求播放回执；
   * 可被 stop()/interrupt()/cancel() 清空。无文本/无页面/TTS 不可用时返回 null
   * 并按需发 onNotice（不抛错）。
   */
  enqueueAutoRead(sessionId, text, autoOptions = {}) {
    if (this.disposed) return null;
    const sentences = this.split(text);
    if (sentences.length === 0) return null;
    const availability = this.checkAvailability();
    if (!availability.available) {
      this.emitNotice({
        code: "tts_unavailable",
        level: "error",
        sessionId,
        kind: "auto",
        message: availability.message ?? "TTS service unavailable",
        errorCode: availability.code
      });
      return null;
    }
    const target = this.resolveTarget(sessionId, autoOptions.targetTabId);
    if (!target.ok) {
      this.emitNotice({
        code: "no_page",
        level: "warn",
        sessionId,
        kind: "auto",
        message: "No target page connected for playback"
      });
      return null;
    }
    const playbackId = this.nextPlaybackId();
    const utt = this.createUtterance({
      playbackId,
      sessionId,
      kind: "auto",
      targetTabId: target.tabId,
      sentenceCount: sentences.length
    });
    this.utterances.set(playbackId, utt);
    this.emitState();
    this.enqueueSentences(utt, sentences);
    const handle = { playbackId, sentenceCount: sentences.length };
    if (target.tabId !== void 0) handle.targetTabId = target.tabId;
    return handle;
  }
  /**
   * 工具朗读：全局排队并阻塞到全部句子的播放回执完成 → completed；被用户打断/停止/
   * 队列级取消 → interrupted（正常结果，不抛错）；合成失败/无页面/播放失败 → 抛
   * SpeechCoordinatorError（稳定 code）；signal 中止 → 抛 aborted（只中止本次调用）。
   */
  speakTool(params) {
    if (this.disposed) {
      return Promise.reject(new SpeechCoordinatorError("disposed", "Speech coordinator has been disposed"));
    }
    const { sessionId, text, signal } = params;
    if (signal?.aborted) return Promise.reject(this.abortError(signal));
    const sentences = this.split(text);
    if (sentences.length === 0) {
      const error = new SpeechCoordinatorError("empty_text", "Nothing to speak");
      this.emitNotice({ code: "empty_text", level: "warn", sessionId, kind: "tool", message: error.message });
      return Promise.reject(error);
    }
    const availability = this.checkAvailability();
    if (!availability.available) {
      const error = new SpeechCoordinatorError("tts_unavailable", availability.message ?? "TTS service unavailable");
      this.emitNotice({
        code: "tts_unavailable",
        level: "error",
        sessionId,
        kind: "tool",
        message: error.message,
        errorCode: availability.code
      });
      return Promise.reject(error);
    }
    const target = this.resolveTarget(sessionId, params.targetTabId);
    if (!target.ok) {
      const error = new SpeechCoordinatorError("no_page", "No target page connected for playback");
      this.emitNotice({ code: "no_page", level: "warn", sessionId, kind: "tool", message: error.message });
      return Promise.reject(error);
    }
    const playbackId = this.nextPlaybackId();
    return new Promise((resolve, reject2) => {
      const utt = this.createUtterance({
        playbackId,
        sessionId,
        kind: "tool",
        targetTabId: target.tabId,
        sentenceCount: sentences.length
      });
      utt.resolve = resolve;
      utt.reject = reject2;
      if (signal) {
        utt.signal = signal;
        const onAbort = () => this.handleAbort(utt, signal);
        utt.abortHandler = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.utterances.set(playbackId, utt);
      this.emitState();
      this.enqueueSentences(utt, sentences);
    });
  }
  /**
   * 播放回执入口：host 收到 POST /hotline/playback 后调用。
   * sentenceId 是 host 音频帧里的 TtsQueue 全局句号（frame.sentenceId），不是 sentenceIndex。
   * 返回是否被接受（未知 playbackId/错误 tab/未知句号/重复回执均返回 false 并忽略）。
   */
  ack(tabId, playbackId, sentenceId, event) {
    if (this.disposed) return false;
    const utt = this.utterances.get(playbackId);
    if (!utt || utt.settled) return false;
    if (utt.targetTabId !== void 0 && tabId !== utt.targetTabId) return false;
    if (event !== "done" && event !== "failed") return false;
    if (!utt.broadcastSeqs.has(sentenceId)) return false;
    if (event === "failed") {
      const error = new SpeechCoordinatorError("playback_failed", `Playback failed for sentence ${sentenceId}`, {
        playbackId
      });
      this.emitNotice({
        code: "playback_failed",
        level: "error",
        sessionId: utt.sessionId,
        playbackId,
        kind: utt.kind,
        message: error.message
      });
      if (utt.kind === "tool") {
        this.rejectUtterance(utt, error, { audioStop: true });
      } else {
        this.dropUtterance(utt, { audioStop: true });
      }
      return true;
    }
    if (utt.ackedSeqs.has(sentenceId)) return false;
    utt.ackedSeqs.add(sentenceId);
    if (utt.kind === "tool") this.maybeCompleteTool(utt);
    else this.maybeCompleteAuto(utt);
    return true;
  }
  /** 停止朗读并清空队列（不录音）：未完成工具调用返回 interrupted（reason='stop'）。 */
  stop() {
    this.cancelAll("stop");
  }
  /** 用户打断：停止当前朗读并清空队列；未完成工具调用返回 interrupted（reason='interrupt'）。 */
  interrupt() {
    this.cancelAll("interrupt");
  }
  /** 通用取消（reason 缺省 'cancelled'）：同 stop/interrupt，但可带自定义原因。 */
  cancel(reason = "cancelled") {
    this.cancelAll(reason);
  }
  /**
   * 目标标签页关闭：该页上的未完成工具调用以 no_page 结算，自动朗读清理。
   * 由 host 在 SSE 连接断开时调用（配合 onFrame 返回 false 的兜底）。
   */
  handleTabClosed(tabId) {
    if (this.disposed) return;
    const affected = [...this.utterances.values()].filter((utt) => utt.targetTabId === tabId);
    if (affected.length === 0) return;
    for (const utt of affected) {
      if (utt.kind === "tool") {
        const error = new SpeechCoordinatorError("no_page", "Target page closed during playback", {
          playbackId: utt.playbackId
        });
        this.emitNotice({
          code: "no_page",
          level: "warn",
          sessionId: utt.sessionId,
          playbackId: utt.playbackId,
          kind: "tool",
          message: error.message
        });
        this.rejectUtterance(utt, error, { audioStop: false });
      } else {
        this.dropUtterance(utt, { audioStop: false });
      }
    }
    this.emitState();
  }
  /** 释放：未完成工具调用以 interrupted（reason='cancelled'）收尾，关闭队列与引擎；之后新调用抛 disposed。 */
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.drainAll("cancelled");
    this.unsubscribeQueue();
    await this.queue.close();
  }
  // ---- TtsQueue 引擎/设置便捷委托（host 也可直接用 coordinator.queue） ----
  /** 当前引擎音频 MIME。 */
  get mime() {
    return this.queue.mime;
  }
  setEngine(engine) {
    this.queue.setEngine(engine);
  }
  updateVoice(voice, rate) {
    this.queue.updateVoice(voice, rate);
  }
  status() {
    return this.queue.status();
  }
  prepare() {
    return this.queue.prepare();
  }
  synthesizeWithMime(text, synthOptions = {}) {
    return this.queue.synthesizeWithMime(text, synthOptions);
  }
  noteTurnEnd(sessionId) {
    this.queue.noteTurnEnd(sessionId);
  }
  abandonTurn(sessionId) {
    this.queue.abandonTurn(sessionId);
  }
  isIdle(sessionId) {
    return this.queue.isIdle(sessionId);
  }
  // ---- 内部实现 ----
  nextPlaybackId() {
    this.playbackCounter += 1;
    return `pb_${this.idSalt}_${this.playbackCounter}`;
  }
  split(text) {
    try {
      return this.splitText(typeof text === "string" ? text : "");
    } catch {
      return [];
    }
  }
  checkAvailability() {
    if (!this.opts.checkAvailability) return { available: true };
    try {
      const result = this.opts.checkAvailability();
      if (typeof result === "boolean") return { available: result };
      if (result && typeof result === "object") {
        const out = { available: result.available !== false };
        if (result.code !== void 0) out.code = result.code;
        if (result.message !== void 0) out.message = result.message;
        return out;
      }
      return { available: true };
    } catch (error) {
      return { available: false, code: "availability_check_failed", message: errorMessage2(error) };
    }
  }
  resolveTarget(sessionId, explicit) {
    let tabId = typeof explicit === "string" && explicit.length > 0 ? explicit : void 0;
    if (tabId === void 0) {
      try {
        const resolved = this.opts.resolveTargetTabId?.(sessionId);
        if (typeof resolved === "string" && resolved.length > 0) tabId = resolved;
      } catch {
        tabId = void 0;
      }
    }
    if (tabId === void 0) return { ok: false };
    if (this.opts.hasTargetTab) {
      let alive = false;
      try {
        alive = this.opts.hasTargetTab(tabId) === true;
      } catch {
        alive = false;
      }
      if (!alive) return { ok: false };
    }
    return { ok: true, tabId };
  }
  createUtterance(input) {
    const utt = {
      playbackId: input.playbackId,
      sessionId: input.sessionId,
      kind: input.kind,
      targetTabId: input.targetTabId,
      sentenceCount: input.sentenceCount,
      broadcastSeqs: /* @__PURE__ */ new Map(),
      ackedSeqs: /* @__PURE__ */ new Set(),
      synthesisComplete: false,
      settled: false,
      sawFrame: false,
      unregisterQueue: () => {
      }
    };
    utt.unregisterQueue = this.queue.registerUtterance({
      playbackId: input.playbackId,
      sessionId: input.sessionId,
      sentenceCount: input.sentenceCount,
      kind: input.kind,
      targetTabId: input.targetTabId,
      onComplete: (result) => this.handleQueueComplete(utt, result),
      onFailed: (failure) => this.handleQueueFailed(utt, failure),
      onCancelled: (info) => this.handleQueueCancelled(utt, info)
    });
    return utt;
  }
  enqueueSentences(utt, sentences) {
    for (let index = 0; index < sentences.length; index++) {
      if (utt.settled || this.utterances.get(utt.playbackId) !== utt) break;
      const meta = {
        playbackId: utt.playbackId,
        sentenceIndex: index,
        sentenceCount: utt.sentenceCount,
        kind: utt.kind
      };
      if (utt.targetTabId !== void 0) meta.targetTabId = utt.targetTabId;
      this.queue.enqueue(utt.sessionId, sentences[index], meta);
    }
  }
  handleFrame(frame) {
    const playbackId = frame.playbackId;
    if (playbackId !== void 0) {
      const utt = this.utterances.get(playbackId);
      if (!utt) {
        if (this.retiredPlaybackIds.has(playbackId)) return;
      } else {
        utt.sawFrame = true;
        if (frame.final) {
          const index = frame.sentenceIndex ?? utt.broadcastSeqs.size;
          utt.broadcastSeqs.set(frame.sentenceId, index);
        }
      }
    }
    let delivered = true;
    if (this.opts.onFrame) {
      try {
        delivered = this.opts.onFrame(frame);
      } catch {
        delivered = false;
      }
    } else {
      delivered = false;
    }
    if (delivered === false && playbackId !== void 0) {
      const utt = this.utterances.get(playbackId);
      if (utt && !utt.settled) this.failDelivery(utt);
    }
  }
  failDelivery(utt) {
    const error = new SpeechCoordinatorError("no_page", "Audio frame could not be delivered to a page", {
      playbackId: utt.playbackId
    });
    this.emitNotice({
      code: "no_page",
      level: "warn",
      sessionId: utt.sessionId,
      playbackId: utt.playbackId,
      kind: utt.kind,
      message: error.message
    });
    if (utt.kind === "tool") {
      this.rejectUtterance(utt, error, { audioStop: true });
    } else {
      this.dropUtterance(utt, { audioStop: false });
    }
  }
  handleQueueComplete(utt, result) {
    if (utt.settled || this.utterances.get(utt.playbackId) !== utt) return;
    utt.synthesisComplete = true;
    utt.sentenceCount = result.sentenceCount;
    this.armAckTimeout(utt);
    if (utt.kind === "tool") this.maybeCompleteTool(utt);
    else this.maybeCompleteAuto(utt);
  }
  /** 全部句已下发后启动回执兜底：目标页仍在线但不回执时，避免 hotline_speak 永久挂起。 */
  armAckTimeout(utt) {
    if (utt.settled || utt.ackTimer !== void 0 || this.ackTimeoutMs <= 0) return;
    utt.ackTimer = setTimeout(() => {
      utt.ackTimer = void 0;
      if (utt.settled || this.utterances.get(utt.playbackId) !== utt) return;
      if (utt.kind === "tool") {
        const error = new SpeechCoordinatorError("playback_failed", "Playback acknowledgement timed out", {
          playbackId: utt.playbackId
        });
        this.emitNotice({
          code: "playback_failed",
          level: "error",
          sessionId: utt.sessionId,
          playbackId: utt.playbackId,
          kind: "tool",
          message: error.message
        });
        this.rejectUtterance(utt, error, { audioStop: true });
      } else {
        this.dropUtterance(utt, { audioStop: utt.sawFrame });
      }
    }, this.ackTimeoutMs);
    utt.ackTimer.unref?.();
  }
  handleQueueFailed(utt, failure) {
    if (utt.settled || this.utterances.get(utt.playbackId) !== utt) return;
    const error = new SpeechCoordinatorError("tts_synthesis_failed", failure.message || "TTS synthesis failed", {
      cause: failure.error,
      playbackId: utt.playbackId
    });
    this.emitNotice({
      code: "tts_synthesis_failed",
      level: "error",
      sessionId: utt.sessionId,
      playbackId: utt.playbackId,
      kind: utt.kind,
      message: failure.message,
      errorCode: failure.code
    });
    if (utt.kind === "tool") {
      this.rejectUtterance(utt, error, { audioStop: true });
    } else {
      this.dropUtterance(utt, { audioStop: true });
    }
  }
  handleQueueCancelled(utt, info) {
    if (utt.settled || this.utterances.get(utt.playbackId) !== utt) return;
    if (utt.kind === "tool") {
      const reason = isSpeechInterruptReason(info.reason) ? info.reason : "cancelled";
      utt.settled = true;
      this.retireUtterance(utt);
      utt.resolve?.({
        status: "interrupted",
        playbackId: utt.playbackId,
        sentenceCount: utt.sentenceCount,
        reason
      });
      if (utt.sawFrame) this.emitAudioStop({ reason: "cancelled", playbackId: utt.playbackId, ...utt.targetTabId !== void 0 ? { targetTabId: utt.targetTabId } : {} });
      this.emitState();
    } else {
      this.dropUtterance(utt, { audioStop: utt.sawFrame });
    }
  }
  maybeCompleteTool(utt) {
    if (utt.settled || utt.kind !== "tool" || !utt.synthesisComplete) return;
    for (const seq of utt.broadcastSeqs.keys()) {
      if (!utt.ackedSeqs.has(seq)) return;
    }
    utt.settled = true;
    this.retireUtterance(utt);
    utt.resolve?.({
      status: "completed",
      playbackId: utt.playbackId,
      sentenceCount: utt.sentenceCount
    });
    this.emitState();
  }
  maybeCompleteAuto(utt) {
    if (utt.settled || utt.kind !== "auto" || !utt.synthesisComplete) return;
    for (const seq of utt.broadcastSeqs.keys()) {
      if (!utt.ackedSeqs.has(seq)) return;
    }
    utt.settled = true;
    this.retireUtterance(utt);
    this.emitState();
  }
  rejectUtterance(utt, error, options) {
    if (utt.settled) return;
    utt.settled = true;
    this.queue.cancelPlayback(utt.playbackId, "failed");
    this.retireUtterance(utt);
    if (options.audioStop && utt.sawFrame) this.emitAudioStop({ reason: "cancelled", playbackId: utt.playbackId, ...utt.targetTabId !== void 0 ? { targetTabId: utt.targetTabId } : {} });
    utt.reject?.(error);
    this.emitState();
  }
  dropUtterance(utt, options) {
    if (utt.settled) return;
    utt.settled = true;
    this.queue.cancelPlayback(utt.playbackId, "dismissed");
    this.retireUtterance(utt);
    if (options.audioStop && utt.sawFrame) this.emitAudioStop({ reason: "cancelled", playbackId: utt.playbackId, ...utt.targetTabId !== void 0 ? { targetTabId: utt.targetTabId } : {} });
    this.emitState();
  }
  handleAbort(utt, signal) {
    if (utt.settled) return;
    const error = this.abortError(signal);
    const sawFrame = utt.sawFrame;
    utt.settled = true;
    this.queue.cancelPlayback(utt.playbackId, "aborted");
    this.retireUtterance(utt);
    if (sawFrame) this.emitAudioStop({ reason: "cancelled", playbackId: utt.playbackId, ...utt.targetTabId !== void 0 ? { targetTabId: utt.targetTabId } : {} });
    utt.reject?.(error);
    this.emitState();
  }
  cancelAll(reason) {
    if (this.disposed) return;
    this.drainAll(reason);
  }
  /**
   * 清空全部并结算未完成调用。先移除/清理登记再 queue.cancelAll（避免 TtsQueue 取消回调
   * 二次结算），并在 resolve interrupted 之前完成取消（resolve 回调里可以安全发起新调用）。
   */
  drainAll(reason) {
    const active = [...this.utterances.values()];
    for (const utt of active) {
      utt.settled = true;
      this.retireUtterance(utt);
    }
    this.queue.cancelAll(reason);
    this.emitAudioStop({ reason });
    for (const utt of active) {
      if (utt.kind === "tool") {
        utt.resolve?.({
          status: "interrupted",
          playbackId: utt.playbackId,
          sentenceCount: utt.sentenceCount,
          reason
        });
      }
    }
    this.emitState();
  }
  retireUtterance(utt) {
    if (utt.ackTimer !== void 0) {
      clearTimeout(utt.ackTimer);
      utt.ackTimer = void 0;
    }
    if (this.utterances.get(utt.playbackId) === utt) this.utterances.delete(utt.playbackId);
    try {
      utt.unregisterQueue();
    } catch {
    }
    if (utt.signal && utt.abortHandler) {
      try {
        utt.signal.removeEventListener("abort", utt.abortHandler);
      } catch {
      }
    }
    utt.abortHandler = void 0;
    this.retiredPlaybackIds.add(utt.playbackId);
    if (this.retiredPlaybackIds.size > 500) {
      const oldest = this.retiredPlaybackIds.values().next().value;
      if (typeof oldest === "string") this.retiredPlaybackIds.delete(oldest);
    }
  }
  abortError(signal) {
    const reason = signal?.reason;
    const message = reason instanceof Error && reason.message ? reason.message : "Speech tool call aborted";
    return new SpeechCoordinatorError("aborted", message, reason !== void 0 ? { cause: reason } : {});
  }
  emitNotice(notice) {
    try {
      this.opts.onNotice?.(notice);
    } catch {
    }
  }
  emitAudioStop(payload) {
    try {
      this.opts.onAudioStop?.(payload);
    } catch {
    }
  }
  emitState() {
    let state;
    try {
      state = this.getState();
    } catch {
      return;
    }
    try {
      this.opts.onState?.(state);
    } catch {
    }
  }
};

// src/vad.ts
import sherpa_onnx2 from "sherpa-onnx";
import { join as join7 } from "node:path";
var VAD_REPO2 = "csukuangfj/vad";
var VAD_FILE_SPEC = {
  file: "silero_vad.onnx",
  sha256: "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28"
};
var { createVad: createVad2 } = sherpa_onnx2;
function newVad(path, threshold, minSilenceDuration) {
  return createVad2({
    sileroVad: {
      model: path,
      threshold,
      minSilenceDuration,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 30,
      windowSize: 512
    },
    sampleRate: 16e3,
    numThreads: 1,
    provider: "cpu",
    debug: 0,
    bufferSizeInSeconds: 30
  });
}
function createListenerVad(options) {
  let loading = null;
  let modelPath = null;
  let failAt = 0;
  let lastError = null;
  let disposed = false;
  let downloadAbort = null;
  let endpointVad = null;
  let detectVad = null;
  let endpointThreshold = 0.5;
  let endpointSilence = 1.5;
  let endpointKey = "";
  const ensure = async () => {
    if (disposed) return false;
    if (modelPath !== null) return true;
    if (Date.now() < failAt) return false;
    if (loading !== null) return loading;
    const controller = new AbortController();
    downloadAbort = controller;
    loading = (async () => {
      try {
        const path = options.ensureModel !== void 0 ? await options.ensureModel({
          cacheDir: options.cacheDir,
          modelHost: options.modelHost,
          allowCustomHost: options.allowCustomHost,
          broadcast: options.broadcast,
          signal: controller.signal
        }) : await (async () => {
          const dir = join7(options.cacheDir, VAD_REPO2);
          const ok = await ensureModelFile({
            repo: VAD_REPO2,
            repoDir: dir,
            spec: VAD_FILE_SPEC,
            primaryHost: options.modelHost(),
            allowCustomHost: options.allowCustomHost,
            broadcast: options.broadcast
          });
          return ok ? join7(dir, VAD_FILE_SPEC.file) : null;
        })();
        if (disposed || controller.signal.aborted) return false;
        if (path === null) {
          failAt = Date.now() + 6e4;
          lastError = "vad model unavailable";
          return false;
        }
        modelPath = path;
        lastError = null;
        return true;
      } catch (e) {
        if (disposed || controller.signal.aborted) return false;
        failAt = Date.now() + 6e4;
        lastError = e instanceof Error ? e.message : String(e);
        return false;
      } finally {
        loading = null;
        if (downloadAbort === controller) downloadAbort = null;
      }
    })();
    return loading;
  };
  const getVads = () => {
    if (!modelPath || disposed) return null;
    if (detectVad === null) detectVad = newVad(modelPath, 0.35, 0.5);
    const key = `${endpointThreshold}:${endpointSilence}`;
    if (endpointVad === null || endpointKey !== key) {
      try {
        endpointVad?.free?.();
      } catch {
      }
      endpointKey = key;
      endpointVad = newVad(modelPath, endpointThreshold, endpointSilence);
    }
    return { endpoint: endpointVad, detect: detectVad };
  };
  return {
    ensure,
    ready: () => modelPath !== null && !disposed,
    error: () => lastError,
    feed(samples) {
      const vads = getVads();
      if (vads === null) return { endpointSpeech: false, detectSpeech: false };
      try {
        vads.endpoint.acceptWaveform(samples);
        vads.detect.acceptWaveform(samples);
        while (!vads.endpoint.isEmpty()) vads.endpoint.pop();
        while (!vads.detect.isEmpty()) vads.detect.pop();
        return {
          endpointSpeech: vads.endpoint.isDetected(),
          detectSpeech: vads.detect.isDetected()
        };
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        return { endpointSpeech: false, detectSpeech: false };
      }
    },
    reset() {
      try {
        endpointVad?.clear?.();
        detectVad?.clear?.();
      } catch {
      }
    },
    /** 端点 VAD 的静音阈值随设置调整；变化时重建实例（旧实现同款）。 */
    setEndpointParams(threshold, silenceSeconds) {
      if (threshold === endpointThreshold && silenceSeconds === endpointSilence) return;
      endpointThreshold = threshold;
      endpointSilence = silenceSeconds;
      endpointKey = "";
    },
    retry() {
      if (disposed) return Promise.resolve(false);
      failAt = 0;
      lastError = null;
      return ensure();
    },
    dispose() {
      disposed = true;
      try {
        downloadAbort?.abort();
      } catch {
      }
      downloadAbort = null;
      try {
        endpointVad?.free?.();
        detectVad?.free?.();
      } catch {
      }
      endpointVad = null;
      detectVad = null;
      endpointKey = "";
    }
  };
}

// src/listener.ts
import { randomUUID } from "node:crypto";
var SAMPLE_RATE = 16e3;
var MAX_SECONDS = 120;
var MAX_SAMPLES = SAMPLE_RATE * MAX_SECONDS;
var MIN_SAMPLES = Math.floor(SAMPLE_RATE * 0.2);
var PRE_ROLL_FRAMES = 32;
var WAKE_ONLY_TEMPLATE = (name2) => `\uFF08\u7528\u6237\u53EA\u8BF4\u4E86\u5524\u9192\u8BCD\u201C${name2}\u201D\uFF0C\u6CA1\u6709\u8BF4\u5177\u4F53\u5185\u5BB9\uFF0C\u53EF\u80FD\u5E0C\u671B\u4F60\u7EE7\u7EED\uFF09`;
var PUNCT = /[\s\u3000，。！？!?；;、,.\-—…"'“”‘’（）()【】\[\]《》<>:：]/g;
function normalizeWakeOnlyText(text) {
  return String(text ?? "").replace(PUNCT, "");
}
function rmsOf2(samples) {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}
function errorText2(error) {
  return error instanceof Error ? error.message : String(error);
}
function createListener(deps) {
  const now = deps.now ?? (() => Date.now());
  const attached = /* @__PURE__ */ new Set();
  const presence = /* @__PURE__ */ new Map();
  const failedTabs = /* @__PURE__ */ new Set();
  let focusedTabId = null;
  let collectorTabId = null;
  let captureId = null;
  let voiceMode = false;
  let activeSessionId = null;
  let voiceTabId = null;
  let currentTargetList = [];
  let targetSource = "none";
  let wakeName = null;
  let awakeUntil = null;
  let preview = null;
  let recording = null;
  let activeTranscribeEpoch = null;
  let preRoll = [];
  let disposed = false;
  let awakeTimer = null;
  let lastTtsActive = false;
  let sessionEpoch = 0;
  const voiceSessionIds = /* @__PURE__ */ new Set();
  const log = (line) => {
    deps.log?.(line);
  };
  const wakeNames = () => deps.registry.list().map((entry) => entry.name);
  const hasWakeNames = () => wakeNames().length > 0;
  const captureNeeded = () => voiceMode || deps.settings().backgroundListening && hasWakeNames();
  const ttsBusy = () => {
    const st = deps.tts.getState();
    return st.pendingAutoReads > 0 || st.pendingToolCalls > 0 || st.activePlaybackId !== null || st.speakingSessions.length > 0;
  };
  const emitNotice = (code, scope, level = "warn") => {
    deps.broadcast("notice", { code, scope, level });
  };
  const isAwake = () => {
    if (!collectorTabId) return false;
    if (now() < (awakeUntil ?? 0)) return true;
    if (!hasWakeNames()) return true;
    return false;
  };
  const phaseOf = () => {
    if (preview !== null) return "preview";
    if (activeTranscribeEpoch !== null) return "transcribing";
    if (recording !== null) return "recording";
    if (ttsBusy()) return "speaking";
    if (!collectorTabId) return "off";
    return isAwake() ? "awake" : "standby";
  };
  const kwsState = () => {
    try {
      const st = deps.kws.status();
      return { state: st.state, errorCode: st.errorCode, keywords: [...st.keywords], progress: st.progress, downloading: st.downloading };
    } catch {
      return { state: "error", errorCode: "worker_exited", keywords: [], progress: null, downloading: null };
    }
  };
  const state = () => ({
    voiceMode,
    activeSessionId,
    collectorTabId,
    captureId,
    phase: phaseOf(),
    awake: isAwake(),
    awakeUntil: collectorTabId && awakeUntil !== null && now() < awakeUntil && hasWakeNames() ? awakeUntil : null,
    currentTargets: [...currentTargetList],
    targetSource,
    wakeName,
    previewId: preview?.id ?? null,
    speakingSessions: deps.tts.getState().speakingSessions,
    kws: kwsState()
  });
  const emitState = () => {
    if (!disposed) deps.broadcast("state", state());
  };
  const clearAwakeTimer = () => {
    if (awakeTimer !== null) {
      clearTimeout(awakeTimer);
      awakeTimer = null;
    }
  };
  const scheduleAwakeExpiry = () => {
    clearAwakeTimer();
    if (awakeUntil === null || !collectorTabId) return;
    if (!hasWakeNames()) return;
    const delay = Math.max(0, awakeUntil - now()) + 10;
    awakeTimer = setTimeout(() => {
      awakeTimer = null;
      if (disposed) return;
      if (now() >= (awakeUntil ?? 0) && recording === null && preview === null && activeTranscribeEpoch === null) {
        currentTargetList = [];
        targetSource = "none";
        wakeName = null;
        emitState();
      } else {
        scheduleAwakeExpiry();
      }
    }, delay);
    awakeTimer.unref?.();
  };
  const extendAwake = () => {
    const windowMs = Math.max(0, deps.settings().followUpWindowMs);
    if (windowMs === 0) {
      awakeUntil = null;
    } else {
      awakeUntil = now() + windowMs;
    }
    scheduleAwakeExpiry();
  };
  const clearAwake = () => {
    awakeUntil = null;
    clearAwakeTimer();
  };
  const collectorPayload = () => ({
    tabId: collectorTabId,
    active: collectorTabId !== null,
    captureId
  });
  const pickCollector = () => {
    const eligible = [...attached].filter((id) => !failedTabs.has(id));
    if (eligible.length === 0) return null;
    if (voiceMode && voiceTabId !== null && eligible.includes(voiceTabId)) return voiceTabId;
    if (focusedTabId !== null && eligible.includes(focusedTabId)) return focusedTabId;
    if (collectorTabId !== null && eligible.includes(collectorTabId)) return collectorTabId;
    return eligible[0] ?? null;
  };
  const resetCaptureBuffers = () => {
    preRoll = [];
    recording = null;
    try {
      deps.kws.reset?.();
    } catch {
    }
    deps.vad.reset();
  };
  const syncCollector = () => {
    const desired = captureNeeded() ? pickCollector() : null;
    if (desired === collectorTabId) {
      emitState();
      return;
    }
    const previous = collectorTabId;
    collectorTabId = desired;
    captureId = desired !== null ? randomUUID() : null;
    resetCaptureBuffers();
    if (desired === null) failedTabs.clear();
    if (desired !== null) {
      deps.vad.setEndpointParams(0.5, Math.max(0.5, deps.settings().silenceMs / 1e3));
      void deps.vad.ensure().catch(() => void 0);
    }
    deps.broadcast("collector", { tabId: collectorTabId, active: collectorTabId !== null, captureId });
    log(`collector ${previous ?? "-"} -> ${collectorTabId ?? "-"}`);
    emitState();
  };
  const cancelPreview = (status) => {
    const p2 = preview;
    if (p2 === null) return;
    preview = null;
    if (p2.timer !== null) clearTimeout(p2.timer);
    deps.broadcast("preview-end", { id: p2.id, status });
    emitState();
  };
  const deliver = async (targets, text, mode) => {
    try {
      const result = await deps.outbound.deliver({ sessionIds: targets, text, mode });
      if (!result.ok || result.failed > 0) {
        log(`deliver failed: delivered=${result.delivered} failed=${result.failed}`);
        emitNotice("send_failed", "send", "error");
        return result.delivered > 0;
      }
      for (const sid of targets) voiceSessionIds.add(sid);
      deps.onMessageSent?.(targets);
      return true;
    } catch (error) {
      log(`deliver threw: ${errorText2(error)}`);
      emitNotice("send_failed", "send", "error");
      return false;
    }
  };
  const sendPreview = (p2, statusOnFail) => {
    if (preview !== p2) return;
    preview = null;
    if (p2.timer !== null) clearTimeout(p2.timer);
    void (async () => {
      const ok = await deliver(p2.targets, p2.text, deps.settings().runningMessageMode);
      if (!ok) {
        deps.broadcast("preview-end", { id: p2.id, status: "error" });
        emitNotice("send_failed", "send", "error");
      } else {
        deps.broadcast("preview-end", { id: p2.id, status: "sent" });
      }
      extendAwake();
      emitState();
      void statusOnFail;
    })();
  };
  const flushPreviewSend = () => {
    if (preview !== null) sendPreview(preview, "sent");
  };
  const maybePreviewOrSend = (text, targets, kind, wname, src) => {
    const settings = deps.settings();
    const previewMs = Math.max(0, Math.floor(settings.previewMs));
    const focused = focusedTabId !== null && attached.has(focusedTabId);
    if (previewMs > 0 && focused) {
      if (preview !== null) sendPreview(preview, "sent");
      const id = randomUUID();
      const expiresAt = now() + previewMs;
      const p2 = {
        id,
        text,
        targets: [...targets],
        kind,
        wakeName: wname,
        previewMs,
        expiresAt,
        focusedTabId,
        timer: null,
        targetSource: src
      };
      p2.timer = setTimeout(() => {
        if (preview === p2 && !disposed) sendPreview(p2, "sent");
      }, previewMs);
      p2.timer.unref?.();
      preview = p2;
      deps.broadcast("preview", { id, text, targetSessions: [...targets], previewMs, expiresAt, kind });
      emitState();
      return;
    }
    void (async () => {
      const ok = await deliver(targets, text, settings.runningMessageMode);
      if (!ok) emitNotice("send_failed", "send", "error");
      extendAwake();
      emitState();
    })();
  };
  const startRecording = (kind, targets, src, wname, opts) => {
    if (recording !== null) return;
    let seed = [];
    if (opts.preRollFrames > 0 && preRoll.length > 0) {
      seed = preRoll.slice(-opts.preRollFrames).map((c) => c.slice());
    }
    let total = 0;
    for (const c of seed) total += c.length;
    recording = {
      kind,
      targets: [...targets],
      targetSource: src,
      wakeName: wname,
      ptt: opts.ptt,
      speechSeen: opts.speechSeen,
      lastSpeechAt: now(),
      startedAt: now(),
      chunks: seed,
      totalSamples: total
    };
    extendAwake();
    emitState();
  };
  const abortRecording = (code, scope = "asr") => {
    recording = null;
    emitNotice(code, scope, "error");
    emitState();
  };
  const appendToRecording = (samples) => {
    const rec = recording;
    if (rec === null) return;
    if (rec.totalSamples + samples.length > MAX_SAMPLES) {
      abortRecording("audio_too_long", "asr");
      return;
    }
    rec.chunks.push(samples.slice());
    rec.totalSamples += samples.length;
  };
  const transcribeRecording = async (rec) => {
    const settings = deps.settings();
    if (rec.totalSamples < MIN_SAMPLES) return "";
    const samples = new Float32Array(rec.totalSamples);
    let off = 0;
    for (const c of rec.chunks) {
      samples.set(c, off);
      off += c.length;
    }
    const wav = encodeFloat32Wav(samples, SAMPLE_RATE);
    if (settings.asrBackend === "local") {
      return await deps.localAsr(samples);
    }
    try {
      if (wav.length > 8 * 1024 * 1024 || samples.length > MAX_SAMPLES) {
        throw Object.assign(new Error("audio too long"), { name: "SpeechAdapterError", code: "audio_too_long" });
      }
      const result = await deps.speech.transcribe(wav);
      return result.text;
    } catch (error) {
      if (settings.allowLocalFallback) {
        log(`deepseek asr failed (${errorText2(error)}); trying local fallback`);
        try {
          return await deps.localAsr(samples);
        } catch (fallbackError) {
          log(`local asr fallback failed: ${errorText2(fallbackError)}`);
          emitNotice("asr_local_fallback_failed", "asr", "error");
          throw error;
        }
      }
      throw error;
    }
  };
  const asrErrorCode = (error) => {
    if (isSpeechAdapterError(error)) return error.code;
    if (error && typeof error === "object" && typeof error.code === "string") {
      return error.code;
    }
    return "asr_service_error";
  };
  const finalizeRecording = async () => {
    const rec = recording;
    if (rec === null) return;
    recording = null;
    if (rec.totalSamples < MIN_SAMPLES) {
      emitState();
      return;
    }
    const epoch = sessionEpoch;
    activeTranscribeEpoch = epoch;
    emitState();
    try {
      let text;
      try {
        text = await transcribeRecording(rec);
      } catch (error) {
        const code = asrErrorCode(error);
        log(`asr failed: ${code}: ${errorText2(error)}`);
        emitNotice(code === "audio_too_long" ? "audio_too_long" : code, "asr", "error");
        return;
      }
      if (epoch !== sessionEpoch || disposed) return;
      try {
        text = deps.replaceText(text);
      } catch {
      }
      try {
        text = await deps.correctText(text);
      } catch {
      }
      if (epoch !== sessionEpoch || disposed) return;
      const wname = rec.kind === "wake" ? rec.wakeName : null;
      const normalized = normalizeWakeOnlyText(text);
      let message;
      let kind = "command";
      if (rec.kind === "wake" && wname !== null && (normalized === "" || normalized === normalizeWakeOnlyText(wname))) {
        message = WAKE_ONLY_TEMPLATE(wname);
        kind = "wake-only";
      } else {
        message = text.trim();
        if (message === "") {
          emitState();
          return;
        }
      }
      let targets = [...rec.targets];
      let src = rec.targetSource;
      if (targets.length === 0) {
        const resolved = deps.registry.resolveDirect(currentTargetList, deps.registry.getDefaultTarget());
        if (!resolved.ok) {
          emitNotice("no_target", "route", "error");
          return;
        }
        targets = resolved.targets;
        src = resolved.source === "current" ? "followup" : "default";
      }
      currentTargetList = [...targets];
      targetSource = src;
      wakeName = wname;
      void kind;
      maybePreviewOrSend(message, targets, kind, wname, src);
    } finally {
      if (activeTranscribeEpoch === epoch) {
        activeTranscribeEpoch = null;
        emitState();
      }
    }
  };
  const preemptTranscribing = () => {
    if (activeTranscribeEpoch === null) return;
    sessionEpoch++;
    activeTranscribeEpoch = null;
    emitState();
  };
  const cancelPreviewForSpeech = () => {
    if (preview !== null) cancelPreview("cancelled");
  };
  const handleWakeHit = (name2) => {
    if (disposed || !collectorTabId) return;
    if (recording?.ptt) return;
    const resolved = deps.registry.resolveWake(name2);
    if (!resolved.ok) {
      emitNotice(resolved.code === "wake_not_bound" ? "wake_not_bound" : "wake_unknown", "wake", "warn");
      return;
    }
    const targets = resolved.sessions.filter((id) => typeof id === "string" && id.length > 0);
    if (targets.length === 0) {
      emitNotice("wake_not_bound", "wake", "warn");
      return;
    }
    preemptTranscribing();
    cancelPreviewForSpeech();
    if (recording !== null) {
      recording.kind = "wake";
      recording.wakeName = resolved.name;
      recording.targets = [...targets];
      recording.targetSource = "wake";
      currentTargetList = [...targets];
      targetSource = "wake";
      wakeName = resolved.name;
      extendAwake();
      emitState();
      deps.broadcast("wake", { name: resolved.name, targetSessions: [...targets] });
      return;
    }
    const speaking = deps.tts.getState().speakingSessions;
    const wasPlaying = ttsBusy();
    if (wasPlaying) {
      deps.onMuteAutoRead?.(speaking);
      deps.tts.interrupt();
    }
    currentTargetList = [...targets];
    targetSource = "wake";
    wakeName = resolved.name;
    startRecording("wake", targets, "wake", resolved.name, {
      speechSeen: true,
      ptt: false,
      salvage: true,
      preRollFrames: PRE_ROLL_FRAMES
    });
    deps.broadcast("wake", { name: resolved.name, targetSessions: [...targets] });
    emitState();
  };
  const doStop = (tabId) => {
    if (focusedTabId !== tabId) return { ok: false, code: "not_focused" };
    cancelPreviewForSpeech();
    const speaking = deps.tts.getState().speakingSessions;
    if (speaking.length > 0) deps.onMuteAutoRead?.(speaking);
    deps.tts.stop();
    emitState();
    return { ok: true };
  };
  const doInterrupt = () => {
    preemptTranscribing();
    cancelPreviewForSpeech();
    const speaking = deps.tts.getState().speakingSessions;
    if (speaking.length > 0) deps.onMuteAutoRead?.(speaking);
    deps.tts.interrupt();
    let targets = speaking.length > 0 ? [...speaking] : currentTargetList;
    let src = speaking.length > 0 ? "speaking" : targetSource;
    if (targets.length === 0) {
      const resolved = deps.registry.resolveDirect([], deps.registry.getDefaultTarget());
      if (!resolved.ok) {
        emitNotice("no_target", "route", "error");
        return { ok: false, code: "no_target" };
      }
      targets = resolved.targets;
      src = "default";
    }
    currentTargetList = [...targets];
    targetSource = src;
    wakeName = null;
    startRecording("interrupt", targets, src, null, {
      speechSeen: true,
      ptt: false,
      salvage: deps.settings().bargeInSalvage,
      preRollFrames: deps.settings().bargeInSalvage ? PRE_ROLL_FRAMES : 0
    });
    return { ok: true };
  };
  const doPttStart = (tabId) => {
    if (focusedTabId !== tabId) return { ok: false, code: "not_focused" };
    if (collectorTabId === null) return { ok: false, code: "not_listening" };
    preemptTranscribing();
    cancelPreviewForSpeech();
    if (recording !== null && !recording.ptt) {
      recording = null;
    }
    if (recording?.ptt) return { ok: true };
    const speaking = deps.tts.getState().speakingSessions;
    const wasPlaying = ttsBusy();
    if (wasPlaying) {
      deps.onMuteAutoRead?.(speaking);
      deps.tts.interrupt();
    }
    let targets = speaking.length > 0 ? [...speaking] : currentTargetList;
    let src = speaking.length > 0 ? "speaking" : targetSource;
    if (targets.length === 0) {
      const resolved = deps.registry.resolveDirect([], deps.registry.getDefaultTarget());
      if (!resolved.ok) {
        emitNotice("no_target", "route", "error");
        return { ok: false, code: "no_target" };
      }
      targets = resolved.targets;
      src = "default";
    }
    currentTargetList = [...targets];
    targetSource = src;
    wakeName = null;
    startRecording("ptt", targets, src, null, {
      speechSeen: true,
      ptt: true,
      salvage: false,
      preRollFrames: 2
    });
    return { ok: true };
  };
  const doPttEnd = () => {
    if (recording?.kind === "ptt") {
      void finalizeRecording();
    }
    return { ok: true };
  };
  const audio = async (tabId, capId, samples) => {
    if (disposed || collectorTabId === null || tabId !== collectorTabId || capId !== captureId) {
      return { ok: false, isSpeech: false, code: "stale_capture" };
    }
    if (samples.length === 0) return { ok: true, isSpeech: false };
    const settings = deps.settings();
    deps.vad.setEndpointParams(0.5, Math.max(0.5, settings.silenceMs / 1e3));
    let endpointSpeech = false;
    let detectSpeech = false;
    const vadReady = deps.vad.ready();
    if (vadReady) {
      const out = deps.vad.feed(samples);
      endpointSpeech = out.endpointSpeech;
      detectSpeech = out.detectSpeech;
    } else {
      const rms = rmsOf2(samples);
      endpointSpeech = rms > 0.02;
      detectSpeech = rms > 0.015;
    }
    const isSpeech = endpointSpeech || detectSpeech;
    const t = now();
    preRoll.push(samples.slice());
    while (preRoll.length > PRE_ROLL_FRAMES) preRoll.shift();
    try {
      deps.kws.feed(samples);
    } catch {
    }
    if (recording !== null) {
      appendToRecording(samples);
      const rec = recording;
      if (rec !== null) {
        if (endpointSpeech) {
          rec.speechSeen = true;
          rec.lastSpeechAt = t;
        }
        if (!rec.ptt && rec.speechSeen && t - rec.lastSpeechAt >= settings.silenceMs) {
          void finalizeRecording();
        }
      }
    } else if (activeTranscribeEpoch === null && preview === null && isAwake() && endpointSpeech && !ttsBusy()) {
      const targets = currentTargetList.length > 0 ? [...currentTargetList] : [];
      let src = targetSource;
      if (targets.length === 0) {
        const resolved = deps.registry.resolveDirect([], deps.registry.getDefaultTarget());
        if (resolved.ok) {
          currentTargetList = [...resolved.targets];
          targets.push(...resolved.targets);
          src = resolved.source === "current" ? "followup" : "default";
          targetSource = src;
        }
      }
      if (targets.length > 0) {
        startRecording("direct", targets, src, null, {
          speechSeen: true,
          ptt: false,
          salvage: true,
          preRollFrames: 4
        });
      }
    }
    return { ok: true, isSpeech };
  };
  const control = async (tabId, payload) => {
    switch (payload.action) {
      case "ptt-start":
        return doPttStart(tabId);
      case "ptt-end":
        return doPttEnd();
      case "ptt-cancel":
        if (recording?.kind === "ptt") {
          recording = null;
          emitState();
        }
        return { ok: true };
      case "stop":
        return doStop(tabId);
      case "interrupt":
        return doInterrupt();
      case "preview-cancel": {
        if (preview !== null && (payload.id === void 0 || payload.id === preview.id)) {
          if (focusedTabId !== null && focusedTabId !== tabId) return { ok: false, code: "not_focused" };
          cancelPreview("cancelled");
        }
        return { ok: true };
      }
      case "capture-error": {
        if (tabId === collectorTabId) {
          failedTabs.add(tabId);
          emitNotice("mic_unavailable", "capture", "error");
          const previous = collectorTabId;
          collectorTabId = null;
          captureId = null;
          resetCaptureBuffers();
          deps.broadcast("collector", { tabId: null, active: false, captureId: null });
          log(`collector ${previous} failed capture; reselecting`);
          syncCollector();
        }
        return { ok: true };
      }
      default:
        return { ok: false, code: "bad_action" };
    }
  };
  const attachTab = (tabId) => {
    attached.add(tabId);
    if (captureNeeded() && collectorTabId === null) syncCollector();
    else emitState();
  };
  const detachTab = (tabId) => {
    attached.delete(tabId);
    presence.delete(tabId);
    failedTabs.delete(tabId);
    if (focusedTabId === tabId) {
      focusedTabId = null;
    }
    if (preview !== null && preview.focusedTabId === tabId) flushPreviewSend();
    try {
      deps.tts.handleTabClosed(tabId);
    } catch {
    }
    if (collectorTabId === tabId) {
      collectorTabId = null;
      captureId = null;
      resetCaptureBuffers();
    }
    if (attached.size === 0) {
      sessionEpoch++;
      activeTranscribeEpoch = null;
      voiceSessionIds.clear();
      if (voiceMode) {
        voiceMode = false;
        activeSessionId = null;
        voiceTabId = null;
        deps.tts.stop();
      }
      currentTargetList = [];
      targetSource = "none";
      wakeName = null;
      clearAwake();
      failedTabs.clear();
      deps.broadcast("collector", { tabId: null, active: false, captureId: null });
      emitState();
      return;
    }
    syncCollector();
  };
  const presenceUpdate = (tabId, info) => {
    if (!attached.has(tabId)) return;
    const wasFocused = focusedTabId;
    const entry = {
      focused: info.focused === true,
      visible: info.visible === true,
      sessionId: typeof info.sessionId === "string" && info.sessionId.length > 0 ? info.sessionId : null
    };
    presence.set(tabId, entry);
    if (entry.focused && entry.visible) {
      focusedTabId = tabId;
    } else if (focusedTabId === tabId) {
      focusedTabId = null;
    }
    if (focusedTabId === null) {
      for (const id of attached) {
        const p2 = presence.get(id);
        if (p2?.focused && p2.visible) {
          focusedTabId = id;
          break;
        }
      }
    }
    if (preview !== null && focusedTabId !== preview.focusedTabId) {
      flushPreviewSend();
    }
    if (focusedTabId !== wasFocused) emitState();
  };
  const toggle = async (on, sessionId, tabId) => {
    if (on) {
      if (sessionId === null || sessionId === "") return { ok: false, code: "bad_request" };
      sessionEpoch++;
      activeTranscribeEpoch = null;
      voiceSessionIds.clear();
      if (!attached.has(tabId)) {
        if (attached.size > 0) return { ok: false, code: "unknown_tab" };
        attached.add(tabId);
      }
      voiceMode = true;
      activeSessionId = sessionId;
      voiceTabId = tabId;
      failedTabs.clear();
      currentTargetList = [sessionId];
      targetSource = "default";
      wakeName = null;
      extendAwake();
      try {
        await deps.registry.setDefaultTarget(sessionId);
      } catch {
      }
      syncCollector();
      emitState();
      return { ok: true, state: state() };
    }
    sessionEpoch++;
    activeTranscribeEpoch = null;
    voiceSessionIds.clear();
    voiceMode = false;
    activeSessionId = null;
    voiceTabId = null;
    cancelPreviewForSpeech();
    deps.tts.stop();
    currentTargetList = [];
    targetSource = "none";
    wakeName = null;
    clearAwake();
    if (recording !== null) recording = null;
    failedTabs.clear();
    syncCollector();
    emitState();
    return { ok: true, state: state() };
  };
  const notifySpeechState = () => {
    const st = deps.tts.getState();
    const active = st.pendingAutoReads > 0 || st.pendingToolCalls > 0 || st.activePlaybackId !== null || st.speakingSessions.length > 0;
    if (active) {
      extendAwake();
    } else if (lastTtsActive) {
      extendAwake();
    }
    lastTtsActive = active;
    emitState();
  };
  const playback = (tabId, playbackId, sentenceId, event) => {
    try {
      return deps.tts.ack(tabId, playbackId, sentenceId, event);
    } catch {
      return false;
    }
  };
  const shouldAutoRead = (sessionId) => {
    const ra = deps.settings().readAloud;
    if (ra === "off") return false;
    if (ra === "always") return true;
    return voiceSessionIds.has(sessionId) || currentTargetList.includes(sessionId);
  };
  const setDefaultTarget = (sessionId) => {
    currentTargetList = sessionId ? [sessionId] : [];
    targetSource = sessionId ? "default" : "none";
    wakeName = null;
    emitState();
  };
  const refreshCapture = () => {
    syncCollector();
  };
  const playbackTarget = () => {
    if (collectorTabId !== null && attached.has(collectorTabId)) return collectorTabId;
    if (focusedTabId !== null && attached.has(focusedTabId)) return focusedTabId;
    return attached.values().next().value ?? null;
  };
  const dispose = () => {
    disposed = true;
    sessionEpoch++;
    activeTranscribeEpoch = null;
    clearAwakeTimer();
    if (preview?.timer !== null && preview?.timer !== void 0) clearTimeout(preview.timer);
    preview = null;
    recording = null;
    preRoll = [];
  };
  return {
    state,
    collector: collectorPayload,
    attachTab,
    detachTab,
    presence: presenceUpdate,
    toggle,
    audio,
    control,
    playback,
    handleWake: handleWakeHit,
    notifySpeechState,
    shouldAutoRead,
    playbackTarget,
    currentTargets: () => [...currentTargetList],
    setDefaultTarget,
    refreshCapture,
    dispose
  };
}

// src/tools.ts
var TEXT_OUTPUT = {
  schema: {
    type: "object",
    additionalProperties: false,
    properties: { text: { type: "string" } },
    required: ["text"]
  },
  render: (_args, value) => [
    { type: "text", text: typeof value?.text === "string" ? value.text : "" }
  ]
};
function agentSession(exec) {
  const id = exec?.agent?.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("This tool must be called by an agent session.");
  }
  return id;
}
function parseRegisterArgs(args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("hotline_register expects an object with name and type.");
  }
  const rec = args;
  if (typeof rec.name !== "string" || rec.name.trim() === "") {
    throw new Error("hotline_register requires a non-empty Chinese wake word in name.");
  }
  if (rec.type !== "exclusive" && rec.type !== "group") {
    throw new Error('hotline_register requires type to be "exclusive" or "group".');
  }
  return { name: rec.name.trim(), type: rec.type };
}
function parseSpeakArgs(args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("hotline_speak expects an object with text.");
  }
  const text = args.text;
  if (typeof text !== "string") throw new Error("hotline_speak requires a text string.");
  const trimmed = text.trim();
  if (trimmed === "") throw new Error("hotline_speak requires non-empty text.");
  return trimmed;
}
function createHotlineToolDefinitions(deps) {
  const registerTool = {
    name: "hotline_register",
    description: 'Register a Chinese wake word for the Hotline browser voice listener and bind it to the calling session. The wake word is the name itself (for example "xiao ai tong xue"); English names and non-Chinese characters are rejected. type "exclusive" binds only this session (registering the same name from another session replaces the old binding); type "group" adds this session and delivers one spoken message to every bound session. The user can change the type or bindings in Hotline settings; user settings take precedence over this call. Registering a name may download the small local KWS model; the wake word becomes active when the model is ready.',
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string", description: "Chinese wake word, 1-12 Han characters; the name is the wake word." },
        type: { type: "string", enum: ["exclusive", "group"], description: "exclusive = one session; group = broadcast to all bound sessions." }
      },
      required: ["name", "type"]
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const sessionId = agentSession(exec);
      const { name: name2, type } = parseRegisterArgs(args);
      const result = await deps.registerWake(name2, type, sessionId);
      if (!result.ok) {
        throw new Error(`hotline_register failed (${result.code ?? "wake_register_failed"}): ${result.message ?? "could not register wake word"}`);
      }
      const effectiveType = result.type ?? type;
      const sessions = result.sessions ?? [];
      let text = `Wake word "${result.name ?? name2}" is registered as ${effectiveType}` + (sessions.length > 0 ? ` for sessions: ${sessions.join(", ")}.` : " with no bound sessions.");
      if (result.overridden === true) {
        text += " User-configured type or bindings were kept and not overridden by this registration.";
      }
      if (result.kwsReady === false) {
        text += " The wake-word model is still preparing; the wake word becomes active when it is ready.";
      }
      const hint = deps.wakeRuntimeHint?.();
      if (hint) text += ` ${hint}`;
      return { text };
    }
  };
  const speakTool = {
    name: "hotline_speak",
    description: "Speak text aloud through the Hotline browser voice queue. Audio plays on the open DSH page and follows the configured Hotline TTS engine, captions, and interruption rules. Multiple calls queue and play one at a time. The call blocks until playback finishes or the user interrupts or stops it. An interruption is a normal result: do not repeat the spoken text unless the user asks. DeepSeek TTS is billed per character and is not retried after submission; other selected engines follow their own limits. Text is read as written; keep it to natural spoken language.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        text: { type: "string", description: "Text to speak aloud; natural language, no Markdown required." }
      },
      required: ["text"]
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const sessionId = agentSession(exec);
      const text = parseSpeakArgs(args);
      try {
        const result = await deps.speak(sessionId, text, exec.signal);
        if (result.status === "interrupted") {
          return { text: "Playback was interrupted by the user. Do not repeat the spoken text unless asked." };
        }
        return { text: `Finished speaking ${text.length} characters.` };
      } catch (error) {
        if (exec.signal?.aborted) throw error;
        const rec = error;
        const code = typeof rec?.code === "string" ? rec.code : "tts_error";
        const message = typeof rec?.message === "string" ? rec.message : String(error);
        throw new Error(`hotline_speak failed (${code}): ${message}`);
      }
    }
  };
  return [registerTool, speakTool];
}

// src/index.ts
var BUILD_TAG = (() => {
  const v = globalThis.__HOTLINE_BUILD_TAG__;
  return typeof v === "string" && v ? v : "unknown";
})();
var name = "hotline";
var BASE_PATH = "/hotline";
var respondJson = (res, status, payload) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
};
var inject = ["webServer", "settings", "sessions"];
var MUTED_STREAMS_WITHOUT_TURN = 4;
var VOICE_SPOKEN_SECTION = "hotline:spoken-format";
var VOICE_SPOKEN_SECTION_ORDER = 10300;
var VOICE_WAKE_SECTION = "hotline:voice-wake";
var VOICE_WAKE_SECTION_ORDER = 10301;
var MAX_JSON_BODY = 16 * 1024;
var MAX_AUDIO_BODY = 512 * 1024;
function parsePcmF32(raw) {
  if (raw.length === 0) return new Float32Array(0);
  if (raw.length % 4 !== 0) return null;
  const out = new Float32Array(raw.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = raw.readFloatLE(i * 4);
  if (out.some((v) => !Number.isFinite(v))) return null;
  return out;
}
function displayOf(v) {
  return {
    readAloud: v.readAloud,
    showCaptions: v.showCaptions,
    showStatusBar: v.showStatusBar,
    captionFontSize: v.captionFontSize,
    captionMaxWidth: v.captionMaxWidth
  };
}
function voiceSettingsFromConfig(config) {
  const {
    ttsEngine,
    kokoroModel,
    voice,
    rate,
    silenceMs,
    modelHost,
    readAloud,
    showCaptions,
    showStatusBar,
    echoGateDb,
    shortcut,
    composerShortcut,
    spokenFormat,
    senseVoice,
    toolBeep,
    senseITN,
    captionFontSize,
    captionMaxWidth,
    backchannelYield,
    yieldMs,
    bargeInSalvage,
    llmCorrect,
    asrReplacements,
    asrBackend,
    allowLocalFallback,
    backgroundListening,
    followUpWindowMs,
    previewMs,
    interruptMode,
    runningMessageMode,
    wakeNames,
    defaultTargetSession
  } = config;
  return {
    ttsEngine,
    kokoroModel,
    voice,
    rate,
    silenceMs,
    modelHost,
    readAloud,
    showCaptions,
    showStatusBar,
    echoGateDb,
    shortcut,
    composerShortcut,
    spokenFormat,
    senseVoice,
    toolBeep,
    senseITN,
    captionFontSize,
    captionMaxWidth,
    backchannelYield,
    yieldMs,
    bargeInSalvage,
    llmCorrect,
    asrReplacements,
    asrBackend,
    allowLocalFallback,
    backgroundListening,
    followUpWindowMs,
    previewMs,
    interruptMode,
    runningMessageMode,
    wakeNames: wakeNames ?? [],
    defaultTargetSession: defaultTargetSession ?? "",
    openaiPreset: "",
    openaiBaseUrl: "",
    openaiModel: "",
    openaiApiKey: "",
    openaiApiKeys: {},
    mimoApiKey: ""
  };
}
function collectBody(req, res, maxBytes, onBody) {
  const chunks = [];
  let received = 0;
  let tooLarge = false;
  req.on("data", (c) => {
    if (tooLarge) return;
    received += c.length;
    if (received > maxBytes) {
      tooLarge = true;
      respondJson(res, 413, { code: "payload_too_large", error: "request body too large" });
      req.pause();
      res.once("finish", () => req.destroy());
      return;
    }
    chunks.push(c);
  });
  req.on("end", () => {
    if (tooLarge) return;
    const body = Buffer.concat(chunks).toString("utf8");
    const fail2 = (error) => {
      console.warn(`[dsh-hotline] request handler failed: ${redactSecrets(error)}`);
      if (!res.writableEnded && !res.destroyed) respondJson(res, 500, { code: "internal", error: "internal error" });
    };
    try {
      const r = onBody(body);
      if (r && typeof r.then === "function") r.then(void 0, fail2);
    } catch (error) {
      fail2(error);
    }
  });
  req.on("error", () => {
  });
}
function apply(ctx, config) {
  const vsetDefaults = createVoiceSettingsSchema(voiceSettingsFromConfig(config));
  const SETTING_KEYS = Object.keys(VOICE_SETTINGS_DEFAULTS);
  const profileHome = (() => {
    try {
      return ctx.get?.("profileContext")?.home;
    } catch {
      return void 0;
    }
  })();
  const settingsFile = settingsFilePath(profileHome);
  const resolveSettings = (o) => vsetDefaults(o);
  const loaded = readOverrides(settingsFile, SETTING_KEYS);
  if (loaded.warn) console.warn(`[dsh-hotline] ignoring settings overlay ${settingsFile}: ${redactSecrets(loaded.warn)}`);
  let overrides = {};
  const validOverrides = {};
  for (const [k, v] of Object.entries(loaded.values)) {
    try {
      resolveSettings({ [k]: v });
      validOverrides[k] = v;
    } catch (e) {
      console.warn(`[dsh-hotline] ignoring invalid settings override "${k}": ${redactSecrets(e).slice(0, 160)}`);
    }
  }
  overrides = validOverrides;
  let vset;
  try {
    vset = resolveSettings(validOverrides);
  } catch (e) {
    console.warn(`[dsh-hotline] settings overlay failed validation as a whole; using defaults: ${redactSecrets(e)}`);
    vset = voiceSettingsFromConfig(config);
  }
  const limiter = new RateLimiter();
  const limiterPrune = setInterval(() => limiter.prune(Date.now(), 6e4), 6e4);
  ctx.effect(() => () => clearInterval(limiterPrune));
  const normalizedModelHost = () => validateModelHost(vset.modelHost, config.allowCustomModelHost) ?? HOST_PRIMARY;
  const denyNonLoopback = (req, res) => {
    if (!config.allowLan && !isLoopbackRequest(req)) {
      respondJson(res, 403, { code: "forbidden", error: "loopback only (allowLan=false)" });
      return true;
    }
    return false;
  };
  const denyCrossOrigin = (req, res) => {
    if (!sameOriginRequest(req)) {
      respondJson(res, 403, { code: "forbidden", error: "cross-origin request denied" });
      return true;
    }
    return false;
  };
  const clientKey = (req) => {
    if (isLoopbackRequest(req)) {
      const xff = req.headers["x-forwarded-for"];
      const first = (typeof xff === "string" ? xff : Array.isArray(xff) ? xff[0] : "").split(",")[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress ?? "unknown";
  };
  const sseClients = /* @__PURE__ */ new Set();
  const latestConnByTab = /* @__PURE__ */ new Map();
  const SSE_MAX_BUFFERED = 4 * 1024 * 1024;
  const broadcast = (event, payload) => {
    for (const c of sseClients) {
      try {
        c.send(event, payload);
      } catch {
      }
    }
  };
  const sendToTab = (tabId, event, payload) => {
    let delivered = false;
    for (const c of sseClients) {
      if (c.tabId !== tabId) continue;
      try {
        c.send(event, payload);
        delivered = true;
      } catch {
      }
    }
    return delivered;
  };
  const hasTab = (tabId) => {
    for (const c of sseClients) if (c.tabId === tabId) return true;
    return false;
  };
  const speech = createSpeechAdapter(ctx);
  let engineKind = asTtsEngineKind2(vset.ttsEngine ?? config.ttsEngine);
  const currentEngine = () => engineKind;
  let activeKokoroModel = vset.kokoroModel;
  const makeEngine = (kind) => {
    if (kind === "deepseek") return new DeepSeekTtsEngine(speech);
    if (kind === "edge") return new EdgeTtsEngine(vset.voice, vset.rate);
    if (kind === "mimo") {
      const m = config.mimoTts;
      const fb = m.fallback;
      return new MimoTtsEngine2({
        apiKey: (vset.mimoApiKey ?? "").trim() || m.apiKey,
        baseUrl: m.baseUrl,
        model: m.model,
        voice: m.voice,
        instructions: m.instructions,
        responseFormat: m.responseFormat,
        timeoutMs: m.timeoutMs,
        fallback: fb === "none" ? void 0 : () => {
          const engine = makeEngine(fb === "vits" ? "vits" : "kokoro");
          if (m.fallbackVoice) engine.updateVoice(m.fallbackVoice, vset.rate);
          return engine;
        }
      });
    }
    if (kind === "openai") {
      const o = config.openaiTts;
      const fallbackKind = o.fallback;
      const resolved = resolveOnlineTts(
        {
          presetId: vset.openaiPreset ?? "",
          baseUrl: vset.openaiBaseUrl ?? "",
          model: vset.openaiModel ?? "",
          apiKey: vset.openaiApiKey ?? "",
          apiKeys: vset.openaiApiKeys ?? {},
          voice: ""
        },
        { baseUrl: o.baseUrl, model: o.model, voice: o.voice, apiKey: o.apiKey, apiKeys: o.apiKeys }
      );
      return new OpenAiTtsEngine({
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey || void 0,
        model: resolved.model,
        voice: resolved.voice,
        instructions: o.instructions || void 0,
        responseFormat: o.responseFormat,
        timeoutMs: o.timeoutMs,
        fallback: fallbackKind === "none" ? void 0 : () => {
          const local = makeEngine(fallbackKind);
          if (o.fallbackVoice) local.updateVoice(o.fallbackVoice, vset.rate);
          return local;
        }
      });
    }
    if (kind === "kokoro") {
      return createSherpaKokoroEngine({
        cacheDir: config.cacheDir,
        modelHost: normalizedModelHost,
        allowCustomHost: config.allowCustomModelHost,
        model: vset.kokoroModel,
        broadcast
      });
    }
    return createSherpaVitsEngine({
      cacheDir: config.cacheDir,
      modelHost: normalizedModelHost,
      allowCustomHost: config.allowCustomModelHost,
      broadcast
    });
  };
  const asr = createAsrRuntime({
    cacheDir: config.cacheDir,
    modelHost: () => vset.modelHost,
    senseVoice: () => vset.senseVoice,
    silenceMs: () => vset.silenceMs,
    senseITN: () => vset.senseITN,
    allowCustomHost: config.allowCustomModelHost,
    broadcast,
    bargeInMode: () => "auto",
    replaceText: (text, isFinal) => replacerBox.fn(text, isFinal !== false)
  });
  let localEpoch = 0;
  const localAsr = async (samples) => {
    const epoch = ++localEpoch;
    try {
      const out = await asr.feed("__hotline_local__", samples, true, 0, epoch, true);
      return out.text ?? "";
    } finally {
      asr.reset("__hotline_local__");
    }
  };
  const warmupAsrIfCached = () => {
    if (!config.enabled) return;
    if (vset.asrBackend !== "local" && !vset.allowLocalFallback) return;
    const st = asr.modelStatus();
    if (!st.asr.ready || !st.vad.ready) return;
    if (st.sense.enabled && !st.sense.ready) return;
    asr.warmup();
  };
  let replacementHits = [];
  let replacementRuleCount = 0;
  const replacerBox = { fn: (text) => text };
  const rebuildReplacer = (rules) => {
    replacementRuleCount = rules.length;
    replacementHits = new Array(rules.length).fill(0);
    replacerBox.fn = createAsrReplacer2(rules, (i) => {
      replacementHits[i] = (replacementHits[i] ?? 0) + 1;
    });
  };
  rebuildReplacer(vset.asrReplacements ?? []);
  let listener = null;
  let activeVoiceLang = "zh";
  const speechNotice = (notice) => {
    broadcast("notice", {
      code: notice.code,
      scope: "tts",
      level: notice.level,
      ...notice.errorCode !== void 0 ? { errorCode: notice.errorCode } : {},
      ...notice.sessionId !== void 0 ? { sessionId: notice.sessionId } : {},
      ...notice.playbackId !== void 0 ? { playbackId: notice.playbackId } : {}
    });
  };
  const coordinator = createSpeechCoordinator({
    engine: makeEngine(engineKind),
    resolveTargetTabId: () => listener?.playbackTarget() ?? null,
    hasTargetTab: (tabId) => hasTab(tabId),
    checkAvailability: () => {
      if (engineKind !== "deepseek") return { available: true };
      const tts = speech.status().tts;
      if (!tts.ready) return { available: false, code: tts.errorCode ?? "tts_not_ready", message: tts.detail };
      return { available: true };
    },
    onFrame: (frame) => {
      const target = frame.targetTabId;
      if (typeof target !== "string" || target.length === 0) return false;
      return sendToTab(target, "audio", frame);
    },
    onAudioStop: (payload) => {
      if (payload.playbackId !== void 0 && payload.targetTabId !== void 0 && hasTab(payload.targetTabId)) {
        sendToTab(payload.targetTabId, "audio-stop", payload);
      } else {
        broadcast("audio-stop", payload);
      }
    },
    onNotice: speechNotice,
    onState: () => {
      listener?.notifySpeechState();
    },
    onError: (sessionId) => broadcast("tts-error", { sessionId }),
    onSkip: (sessionId, text, streak) => broadcast("tts-skip", { sessionId, text: text.slice(0, 80), streak }),
    onRetry: (sessionId, attempt, maxAttempts) => broadcast("tts-retry", { sessionId, attempt, maxAttempts }),
    onIdle: (sessionId) => broadcast("tts-idle", { sessionId })
  });
  coordinator.updateVoice(vset.voice, vset.rate);
  ctx.effect(() => () => void coordinator.dispose());
  let wakeTokens = null;
  const ensureWakeTokens = async () => {
    if (wakeTokens !== null) return wakeTokens;
    const r = await ensureKwsTokens({ cacheDir: config.cacheDir, broadcast });
    if (r === null) return null;
    wakeTokens = r.tokens;
    return wakeTokens;
  };
  const readMuted = /* @__PURE__ */ new Map();
  const turnOfSession = /* @__PURE__ */ new Map();
  let listenerRef = null;
  const registry = createWakeRegistry({
    validateName: (name2) => {
      if (wakeTokens === null) return { ok: false, code: "tokens_unavailable" };
      const r = validateWakeName(name2, wakeTokens);
      return r.ok ? { ok: true } : { ok: false, code: r.code };
    },
    load: () => vset.wakeNames ?? [],
    save: async (entries) => {
      await persistSettings({ wakeNames: entries });
    },
    initialDefaultTarget: vset.defaultTargetSession ?? "",
    saveDefaultTarget: async (sessionId) => {
      await persistSettings({ defaultTargetSession: sessionId });
    }
  });
  const kws = createKwsRuntime({
    cacheDir: config.cacheDir,
    getWakeNames: () => registry.list().map((e) => e.name),
    broadcast,
    onHit: (keyword) => listenerRef?.handleWake(keyword),
    onStatus: (status) => {
      broadcast("kws-status", status);
      if (listenerRef) broadcast("state", listenerRef.state());
    }
  });
  const vad = createListenerVad({
    cacheDir: config.cacheDir,
    modelHost: normalizedModelHost,
    allowCustomHost: config.allowCustomModelHost,
    broadcast
  });
  const outbound = createOutbound(ctx);
  const listenerSettings = () => ({
    silenceMs: vset.silenceMs,
    followUpWindowMs: vset.followUpWindowMs,
    previewMs: vset.previewMs,
    interruptMode: vset.interruptMode,
    runningMessageMode: vset.runningMessageMode,
    backgroundListening: vset.backgroundListening,
    asrBackend: vset.asrBackend,
    allowLocalFallback: vset.allowLocalFallback,
    bargeInSalvage: vset.bargeInSalvage,
    readAloud: vset.readAloud
  });
  const listenerImpl = createListener({
    settings: listenerSettings,
    speech,
    kws,
    vad,
    registry,
    outbound,
    tts: coordinator,
    localAsr,
    replaceText: (text) => replacerBox.fn(text, true),
    correctText: async (text) => vset.llmCorrect ? await correctText(ctx, text, activeVoiceLang) : text,
    broadcast,
    sendToTab,
    hasTab,
    log: (line) => {
      if (process.env.HOTLINE_LISTEN_DEBUG === "1") console.error(`[dsh-hotline] listener: ${line}`);
    },
    onMuteAutoRead: (sessions) => {
      for (const sid of sessions) readMuted.set(sid, { turn: turnOfSession.get(sid)?.turn ?? null, streams: 0 });
    },
    onMessageSent: (targets) => {
      for (const sid of targets) readMuted.delete(sid);
    }
  });
  listener = listenerImpl;
  listenerRef = listenerImpl;
  const refreshKws = async () => {
    try {
      await kws.refresh(registry.list().map((e) => e.name));
    } catch (e) {
      console.warn(`[dsh-hotline] kws refresh failed: ${redactSecrets(e)}`);
    }
    if (listenerRef) broadcast("state", listenerRef.state());
  };
  registry.onChange(() => {
    listenerRef?.refreshCapture();
    void refreshKws();
  });
  ctx.effect(() => () => {
    listenerRef?.dispose();
    listenerRef = null;
    void kws.dispose();
    vad.dispose();
    asr.dispose();
  });
  void refreshKws();
  warmupAsrIfCached();
  let settingsWriteChain = Promise.resolve();
  const persistSettings = (patch, clearAllPresetKeys = false) => {
    const run = async () => {
      const candidate = { ...overrides, ...patch };
      if ("openaiApiKeys" in patch || clearAllPresetKeys) {
        candidate.openaiApiKeys = mergePresetApiKeys(overrides.openaiApiKeys, patch.openaiApiKeys, clearAllPresetKeys);
      }
      const next = resolveSettings(candidate);
      writeOverrides(settingsFile, candidate);
      overrides = candidate;
      applyVset(next);
      return next;
    };
    const result = settingsWriteChain.then(run, run);
    settingsWriteChain = result.catch(() => void 0);
    return result;
  };
  const applyVset = (incoming) => {
    const prev = vset;
    let next;
    try {
      next = resolveSettings(incoming);
    } catch (e) {
      console.warn(`[dsh-hotline] settings update rejected by schema; keeping previous values: ${redactSecrets(e)}`);
      return;
    }
    vset = next;
    broadcast("display", displayOf(next));
    broadcast("settings-changed", {});
    const reason = engineRebuildReason(prev, next, engineKind, activeKokoroModel);
    if (reason === "engine-switch") {
      engineKind = next.ttsEngine;
      if (engineKind === "kokoro") activeKokoroModel = next.kokoroModel;
      coordinator.setEngine(makeEngine(engineKind));
    } else if (reason === "mimo-key") {
      coordinator.setEngine(makeEngine("mimo"));
    } else if (reason === "kokoro-model") {
      activeKokoroModel = next.kokoroModel;
      coordinator.setEngine(makeEngine("kokoro"));
    } else if (reason === "openai-config") {
      coordinator.setEngine(makeEngine("openai"));
    }
    coordinator.updateVoice(next.voice, next.rate);
    if (next.senseITN !== prev.senseITN || next.senseVoice !== prev.senseVoice) asr.markStale();
    if (JSON.stringify(next.asrReplacements ?? []) !== JSON.stringify(prev.asrReplacements ?? [])) {
      rebuildReplacer(next.asrReplacements ?? []);
    }
    if (listenerRef) {
      broadcast("state", listenerRef.state());
      if (next.backgroundListening !== prev.backgroundListening) {
        listenerRef.refreshCapture();
      }
    }
    if (next.defaultTargetSession !== prev.defaultTargetSession) {
      listenerRef?.setDefaultTarget(next.defaultTargetSession ?? "");
    }
  };
  const sessionExists = (sessionId) => {
    const sessions = ctx.get("sessions");
    return sessions ? Boolean(sessions.get(sessionId)) : true;
  };
  const tools = ctx.get("tools");
  const registerWakeForTool = async (name2, type, sessionId) => {
    try {
      const tokens = await ensureWakeTokens();
      if (tokens === null) {
        return { ok: false, code: "kws_tokens_unavailable", message: "Wake-word model tokens are unavailable" };
      }
      const result = await registry.registerByAgent(name2, type, sessionId);
      if (!result.ok) return { ok: false, code: result.code, message: result.message };
      void refreshKws();
      const readyNow = kws.status().state === "ready" && !result.kwsChanged;
      return {
        ok: true,
        name: result.entry.name,
        type: result.entry.type,
        sessions: result.entry.sessions,
        created: result.created,
        overridden: result.overridden,
        kwsReady: readyNow
      };
    } catch (e) {
      return { ok: false, code: "wake_register_failed", message: redactSecrets(e) };
    }
  };
  if (tools?.register) {
    ctx.effect(() => {
      const defs = createHotlineToolDefinitions({
        registerWake: registerWakeForTool,
        speak: async (sessionId, text, signal) => {
          return await coordinator.speakTool({ sessionId, text, signal });
        },
        wakeRuntimeHint: () => {
          const st = kws.status();
          if (st.state === "ready") return void 0;
          if (st.state === "loading") return "The wake-word model is downloading; KWS will start when ready.";
          if (st.state === "error") return "The wake-word model is unavailable; check Hotline settings.";
          return void 0;
        }
      });
      const disposers = defs.map((def) => tools.register(def));
      return () => {
        for (const d of disposers) {
          try {
            d();
          } catch {
          }
        }
      };
    }, "hotline: tools");
  }
  const base = BASE_PATH;
  ctx.effect(() => ctx.webServer.register({
    kind: "prefix",
    path: base,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      respondJson(res, 200, { ok: true, name: "dsh-hotline", enabled: config.enabled, state: listenerRef?.state() });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/presets`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      respondJson(res, 200, { presets: OPENAI_PRESETS });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/config`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      const speechStatus = speech.status();
      respondJson(res, 200, {
        basePath: base,
        rate: vset.rate,
        voice: vset.voice,
        silenceMs: vset.silenceMs,
        modelHost: vset.modelHost,
        readAloud: vset.readAloud,
        showCaptions: vset.showCaptions,
        showStatusBar: vset.showStatusBar,
        captionFontSize: vset.captionFontSize,
        captionMaxWidth: vset.captionMaxWidth,
        shortcut: vset.shortcut,
        composerShortcut: vset.composerShortcut,
        toolBeep: vset.toolBeep,
        wakeNames: vset.wakeNames,
        defaultTargetSession: vset.defaultTargetSession,
        asrBackend: vset.asrBackend,
        allowLocalFallback: vset.allowLocalFallback,
        backgroundListening: vset.backgroundListening,
        followUpWindowMs: vset.followUpWindowMs,
        previewMs: vset.previewMs,
        interruptMode: vset.interruptMode,
        runningMessageMode: vset.runningMessageMode,
        echoGateDb: vset.echoGateDb,
        yieldMs: vset.yieldMs,
        bargeInSalvage: vset.bargeInSalvage,
        backchannelYield: vset.backchannelYield,
        cacheDir: config.cacheDir,
        ttsEngine: engineKind,
        ttsStatus: speechStatus.tts,
        asrStatus: speechStatus.asr,
        kwsStatus: kws.status(),
        audioMime: coordinator.mime,
        allowLan: config.allowLan,
        buildTag: BUILD_TAG
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/preview`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyCrossOrigin(req, res)) return;
      if (!config.enabled) {
        respondJson(res, 403, { code: "voice_disabled", error: "voice mode disabled" });
        return;
      }
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let voice = "";
        let rate;
        try {
          const parsed = JSON.parse(body || "{}");
          voice = String(parsed.voice ?? "").trim();
          if (typeof parsed.rate === "number" && Number.isFinite(parsed.rate)) rate = Math.min(2, Math.max(0.5, parsed.rate));
        } catch {
        }
        if (voice.length > 128) {
          respondJson(res, 400, { code: "bad_request", error: "voice too long" });
          return;
        }
        if (!voice && currentEngine() !== "openai" && currentEngine() !== "deepseek") {
          respondJson(res, 400, { code: "bad_request", error: "voice required" });
          return;
        }
        if (!limiter.hit(`preview:${clientKey(req)}`, 20, 6e4)) {
          respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
          return;
        }
        const sample = previewSample(currentEngine(), voice);
        let buf;
        let mime = coordinator.mime;
        try {
          const r = await coordinator.synthesizeWithMime(sample, { voice, rate });
          buf = r.buf;
          mime = r.mime;
        } catch (e) {
          const errMsg = e instanceof Error ? e.message : String(e);
          const category = classifyPreviewError(errMsg);
          console.warn(`[dsh-hotline] preview synthesis failed: category=${category} engine=${currentEngine()} err=${redactSecrets(errMsg)}`);
          respondJson(res, 502, { code: PREVIEW_ERROR_CODES[category], error: `preview failed (${category})` });
          return;
        }
        res.writeHead(200, { "content-type": mime, "cache-control": "no-store" });
        res.end(buf);
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/correct`,
    handler: (req, res) => {
      if (req.method !== "POST" && req.method !== "GET") {
        respondJson(res, 405, { code: "method_not_allowed", error: "method not allowed" });
        return;
      }
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let text = "";
        let lang = "zh";
        try {
          const parsed = JSON.parse(body || "{}");
          text = typeof parsed.text === "string" ? parsed.text : "";
          lang = normalizePromptLang(parsed.lang);
        } catch {
        }
        const trimmed = text.trim();
        if (!trimmed) {
          respondJson(res, 200, { text });
          return;
        }
        if (!config.enabled) {
          respondJson(res, 403, { code: "voice_disabled", error: "voice mode disabled", text: trimmed });
          return;
        }
        if (!limiter.hit(`correct:${clientKey(req)}`, 10, 6e4)) {
          respondJson(res, 429, { code: "rate_limited", error: "rate limited", text: trimmed });
          return;
        }
        void correctText(ctx, trimmed, lang).then((corrected) => respondJson(res, 200, { text: corrected })).catch(() => respondJson(res, 200, { text: trimmed }));
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/toggle`,
    handler: (req, res) => {
      if (req.method !== "POST" && req.method !== "GET") {
        respondJson(res, 405, { code: "method_not_allowed", error: "method not allowed" });
        return;
      }
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let sessionId;
        let on;
        let tabId;
        let langRaw;
        try {
          const parsed = JSON.parse(body || "{}");
          langRaw = parsed.lang;
          sessionId = parsed.sessionId;
          on = parsed.on;
          tabId = typeof parsed.tabId === "string" && parsed.tabId.length <= 64 ? parsed.tabId : void 0;
        } catch {
        }
        if (typeof sessionId !== "string" || !sessionId || sessionId.length > 128) {
          respondJson(res, 400, { code: "bad_request", error: "sessionId required" });
          return;
        }
        if (on === void 0) {
          respondJson(res, 400, { code: "bad_request", error: "on required" });
          return;
        }
        if (typeof on !== "boolean") {
          respondJson(res, 400, { code: "bad_request", error: "invalid on" });
          return;
        }
        if (tabId === void 0) {
          respondJson(res, 400, { code: "bad_request", error: "tabId required" });
          return;
        }
        if (on === true) {
          if (!hasTab(tabId)) {
            respondJson(res, 400, { code: "unknown_tab", error: "tab is not connected" });
            return;
          }
          if (!limiter.hit(`toggle:${sessionId}`, 2, 2e3)) {
            respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
            return;
          }
          if (!config.enabled) {
            respondJson(res, 403, { code: "voice_disabled", error: "voice mode disabled" });
            return;
          }
          if (!sessionExists(sessionId)) {
            respondJson(res, 403, { code: "unknown_session", error: "unknown session" });
            return;
          }
          activeVoiceLang = normalizePromptLang(langRaw);
          const result = await listenerRef.toggle(true, sessionId, tabId);
          if (!result.ok) {
            respondJson(res, 400, { code: result.code, error: result.code });
            return;
          }
          respondJson(res, 200, { ok: true, active: sessionId, state: result.state });
        } else {
          const result = await listenerRef.toggle(false, null, tabId);
          respondJson(res, 200, { ok: true, active: null, ...result.ok ? { state: result.state } : {} });
        }
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/presence`,
    handler: (req, res) => {
      if (req.method !== "POST") {
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let tabId = "";
        let focused = false;
        let visible = false;
        let sessionId;
        try {
          const p2 = JSON.parse(body || "{}");
          tabId = typeof p2.tabId === "string" ? p2.tabId : "";
          focused = p2.focused === true;
          visible = p2.visible === true;
          sessionId = typeof p2.sessionId === "string" ? p2.sessionId : void 0;
        } catch {
        }
        if (!tabId) {
          respondJson(res, 400, { code: "bad_request", error: "tabId required" });
          return;
        }
        listenerRef?.presence(tabId, { focused, visible, sessionId });
        respondJson(res, 200, { ok: true });
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/audio`,
    handler: (req, res) => {
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      const url = (() => {
        try {
          return new URL(req.url ?? "/", "http://localhost");
        } catch {
          return null;
        }
      })();
      const tabId = url?.searchParams.get("tabId") ?? "";
      const captureId = url?.searchParams.get("captureId") ?? "";
      if (!tabId || !captureId) {
        respondJson(res, 400, { code: "bad_request", error: "tabId and captureId required" });
        return;
      }
      const chunks = [];
      let received = 0;
      let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        received += c.length;
        if (received > MAX_AUDIO_BODY) {
          tooLarge = true;
          respondJson(res, 413, { code: "payload_too_large", error: "audio chunk too large" });
          req.pause();
          res.once("finish", () => req.destroy());
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        if (tooLarge) return;
        const raw = Buffer.concat(chunks);
        const samples = parsePcmF32(raw);
        if (samples === null) {
          respondJson(res, 400, { code: "bad_request", error: "invalid pcm payload" });
          return;
        }
        void listenerRef.audio(tabId, captureId, samples).then((out) => {
          respondJson(res, out.ok ? 200 : 409, { ok: out.ok, isSpeech: out.isSpeech, ...out.code ? { code: out.code } : {} });
        }).catch((e) => {
          console.warn(`[dsh-hotline] audio handler failed: ${redactSecrets(e)}`);
          respondJson(res, 500, { code: "internal", error: "internal error" });
        });
      });
      req.on("error", () => {
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/control`,
    handler: (req, res) => {
      if (req.method !== "POST") {
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let tabId = "";
        let action = "";
        let id;
        let code;
        try {
          const p2 = JSON.parse(body || "{}");
          tabId = typeof p2.tabId === "string" ? p2.tabId : "";
          action = typeof p2.action === "string" ? p2.action : "";
          id = typeof p2.id === "string" ? p2.id : void 0;
          code = typeof p2.code === "string" ? p2.code : void 0;
        } catch {
        }
        if (!tabId || !action) {
          respondJson(res, 400, { code: "bad_request", error: "tabId and action required" });
          return;
        }
        if (!limiter.hit(`control:${clientKey(req)}`, 60, 1e3)) {
          respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
          return;
        }
        void listenerRef.control(tabId, { action, ...id !== void 0 ? { id } : {}, ...code !== void 0 ? { code } : {} }).then((out) => respondJson(res, out.ok ? 200 : 403, { ok: out.ok, ...out.code ? { code: out.code } : {} })).catch((e) => {
          console.warn(`[dsh-hotline] control failed: ${redactSecrets(e)}`);
          respondJson(res, 500, { code: "internal", error: "internal error" });
        });
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/playback`,
    handler: (req, res) => {
      if (req.method !== "POST") {
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let tabId = "";
        let playbackId = "";
        let sentenceId = NaN;
        let event = "";
        try {
          const p2 = JSON.parse(body || "{}");
          tabId = typeof p2.tabId === "string" ? p2.tabId : "";
          playbackId = typeof p2.playbackId === "string" ? p2.playbackId : "";
          sentenceId = typeof p2.sentenceId === "number" ? p2.sentenceId : NaN;
          event = typeof p2.event === "string" ? p2.event : "";
        } catch {
        }
        if (!tabId || !playbackId || !Number.isFinite(sentenceId) || event !== "done" && event !== "failed") {
          respondJson(res, 400, { code: "bad_request", error: "invalid playback ack" });
          return;
        }
        const accepted = listenerRef.playback(tabId, playbackId, Math.floor(sentenceId), event);
        respondJson(res, 200, { ok: true, accepted });
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/wake-words`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      if (req.method === "GET") {
        respondJson(res, 200, {
          names: registry.list(),
          defaultTargetSession: registry.getDefaultTarget(),
          kws: kws.status(),
          ready: kws.status().state === "ready"
        });
        return;
      }
      if (req.method !== "POST") {
        res.setHeader("allow", "GET, POST");
        respondJson(res, 405, { code: "method_not_allowed", error: "GET or POST required" });
        return;
      }
      if (denyCrossOrigin(req, res)) return;
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: "forbidden", error: "wake word writes are loopback-only" });
        return;
      }
      if (!limiter.hit(`wake-words:${clientKey(req)}`, 30, 6e4)) {
        respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
        return;
      }
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let action = "";
        let name2 = "";
        let originalName;
        let type;
        let sessions;
        try {
          const p2 = JSON.parse(body || "{}");
          action = typeof p2.action === "string" ? p2.action : "";
          name2 = typeof p2.name === "string" ? p2.name : "";
          originalName = typeof p2.originalName === "string" ? p2.originalName : void 0;
          type = p2.type === "exclusive" || p2.type === "group" ? p2.type : void 0;
          sessions = Array.isArray(p2.sessions) ? p2.sessions.filter((s) => typeof s === "string") : void 0;
        } catch {
          respondJson(res, 400, { code: "bad_request", error: "invalid JSON" });
          return;
        }
        if (action !== "delete") {
          const tokens = await ensureWakeTokens();
          if (tokens === null) {
            respondJson(res, 502, { code: "kws_tokens_unavailable", error: "wake word model tokens unavailable" });
            return;
          }
        }
        let result;
        try {
          if (action === "add") {
            if (type === void 0) {
              respondJson(res, 400, { code: "wake_type_invalid", error: "type required" });
              return;
            }
            result = await registry.addByUser({ name: name2, type, ...sessions !== void 0 ? { sessions } : {} });
          } else if (action === "update") {
            result = await registry.updateByUser({
              name: name2,
              ...originalName !== void 0 ? { originalName } : {},
              ...type !== void 0 ? { type } : {},
              ...sessions !== void 0 ? { sessions } : {}
            });
          } else if (action === "delete") {
            result = await registry.deleteByUser(name2);
          } else {
            respondJson(res, 400, { code: "bad_request", error: "action must be add, update or delete" });
            return;
          }
        } catch (e) {
          console.warn(`[dsh-hotline] wake-words failed: ${redactSecrets(e)}`);
          respondJson(res, 500, { code: "internal", error: "internal error" });
          return;
        }
        if (!result.ok) {
          respondJson(res, 400, { ok: false, code: result.code ?? "wake_error", error: result.message ?? "wake word operation failed" });
          return;
        }
        void refreshKws();
        respondJson(res, 200, { ok: true, names: registry.list(), defaultTargetSession: registry.getDefaultTarget(), kws: kws.status() });
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/target`,
    handler: (req, res) => {
      if (req.method !== "POST") {
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: "forbidden", error: "target writes are loopback-only" });
        return;
      }
      if (!limiter.hit(`target:${clientKey(req)}`, 30, 6e4)) {
        respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
        return;
      }
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let sessionId = "";
        try {
          const p2 = JSON.parse(body || "{}");
          sessionId = typeof p2.sessionId === "string" ? p2.sessionId.trim() : "";
        } catch {
          respondJson(res, 400, { code: "bad_request", error: "invalid JSON" });
          return;
        }
        if (sessionId !== "" && !sessionExists(sessionId)) {
          respondJson(res, 400, { code: "unknown_session", error: "unknown session" });
          return;
        }
        const r = await registry.setDefaultTarget(sessionId);
        if (!r.ok) {
          respondJson(res, 400, { code: r.code, error: r.message });
          return;
        }
        listenerRef?.setDefaultTarget(sessionId);
        respondJson(res, 200, { ok: true, defaultTargetSession: registry.getDefaultTarget() });
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/models/status`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      respondJson(res, 200, {
        ...asr.modelStatus(),
        tts: { ...coordinator.status() },
        speech: speech.status(),
        kws: { ...kws.status(), model: kwsStatusModel() },
        vad: { ready: vad.ready(), error: vad.error() },
        replacements: { rules: replacementRuleCount, hits: [...replacementHits] }
      });
    }
  }));
  const kwsStatusModel = () => {
    try {
      const st = kws.status();
      return { repo: "pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20", ready: st.state === "ready" };
    } catch {
      return { repo: "pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20", ready: false };
    }
  };
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/models/retry`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyCrossOrigin(req, res)) return;
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: "forbidden", error: "model cache writes are loopback-only" });
        return;
      }
      if (!limiter.hit(`models-retry:${clientKey(req)}`, 6, 6e4)) {
        respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
        return;
      }
      if (!config.enabled) {
        respondJson(res, 403, { code: "voice_disabled", error: "voice mode disabled" });
        return;
      }
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let kind = "asr";
        try {
          const p2 = JSON.parse(body || "{}");
          if (p2.kind === void 0) {
          } else if (p2.kind === "vad" || p2.kind === "sense" || p2.kind === "asr" || p2.kind === "kws") kind = p2.kind;
          else {
            respondJson(res, 400, { code: "bad_request", error: "invalid kind" });
            return;
          }
        } catch {
          respondJson(res, 400, { code: "bad_request", error: "invalid json" });
          return;
        }
        if (kind === "kws") {
          void refreshKws().then(() => respondJson(res, 200, { ok: true, kind }));
          return;
        }
        if (kind === "vad") {
          void vad.retry().then((done) => respondJson(res, 200, { ok: done, kind })).catch((e) => {
            console.warn(`[dsh-hotline] vad retry failed: ${redactSecrets(e)}`);
            respondJson(res, 500, { code: "internal", error: "model retry failed" });
          });
          return;
        }
        void asr.retryModel(kind).then((done) => respondJson(res, 200, { ok: done, kind })).catch((e) => {
          console.warn(`[dsh-hotline] model retry failed: ${redactSecrets(e)}`);
          respondJson(res, 500, { code: "internal", error: "model retry failed" });
        });
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/models/clean`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyCrossOrigin(req, res)) return;
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: "forbidden", error: "model cache writes are loopback-only" });
        return;
      }
      if (!limiter.hit(`models-clean:${clientKey(req)}`, 6, 6e4)) {
        respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
        return;
      }
      if (!config.enabled) {
        respondJson(res, 403, { code: "voice_disabled", error: "voice mode disabled" });
        return;
      }
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let engine = "vits";
        try {
          const p2 = JSON.parse(body || "{}");
          if (isLocalEngine(p2.engine)) engine = p2.engine;
          else {
            respondJson(res, 400, { code: "bad_request", error: "invalid engine" });
            return;
          }
        } catch {
          respondJson(res, 400, { code: "bad_request", error: "invalid json" });
          return;
        }
        const dirs = engine === "kokoro" ? [kokoroModelDir("int8"), kokoroModelDir("fp32")].map((d) => join8(config.cacheDir, d)) : [join8(config.cacheDir, TTS_MODEL_REPO)];
        void Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))).then(() => {
          if (engineKind === engine) {
            coordinator.setEngine(makeEngine(engine));
            coordinator.updateVoice(vset.voice, vset.rate);
          }
          respondJson(res, 200, { ok: true, engine });
        }).catch((e) => {
          console.warn(`[dsh-hotline] models/clean failed: ${redactSecrets(e)}`);
          respondJson(res, 500, { code: "internal", error: "internal error" });
        });
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/models/download`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        respondJson(res, 405, { code: "method_not_allowed", error: "POST required" });
        return;
      }
      if (denyCrossOrigin(req, res)) return;
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: "forbidden", error: "model cache writes are loopback-only" });
        return;
      }
      if (!limiter.hit(`models-download:${clientKey(req)}`, 6, 6e4)) {
        respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
        return;
      }
      if (!config.enabled) {
        respondJson(res, 403, { code: "voice_disabled", error: "voice mode disabled" });
        return;
      }
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let engine = "vits";
        try {
          const p2 = JSON.parse(body || "{}");
          if (isLocalEngine(p2.engine)) engine = p2.engine;
          else {
            respondJson(res, 400, { code: "bad_request", error: "invalid engine" });
            return;
          }
        } catch {
          respondJson(res, 400, { code: "bad_request", error: "invalid json" });
          return;
        }
        if (engineKind !== engine) {
          respondJson(res, 400, { code: "engine_not_active", error: "engine not active" });
          return;
        }
        void coordinator.prepare().then(() => respondJson(res, 200, { ok: true, engine })).catch((e) => {
          console.warn(`[dsh-hotline] model download failed: ${redactSecrets(e)}`);
          respondJson(res, 502, { code: "model_download_failed", error: "model download failed" });
        });
      });
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/voices`,
    handler: async (req, res) => {
      if (req.method !== "POST" && req.method !== "GET") {
        respondJson(res, 405, { code: "method_not_allowed", error: "method not allowed" });
        return;
      }
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      if (!limiter.hit(`voices:${clientKey(req)}`, 10, 6e4)) {
        respondJson(res, 429, { code: "rate_limited", error: "rate limited" });
        return;
      }
      try {
        const voices = await listEdgeVoices();
        respondJson(res, 200, { voices });
      } catch (e) {
        console.warn(`[dsh-hotline] listing Edge voices failed: ${redactSecrets(e)}`);
        respondJson(res, 502, { code: "internal", error: "voice list unavailable" });
      }
    }
  }));
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/settings`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      if (req.method === "GET") {
        const view = buildSettingsGetView(vset, config);
        respondJson(res, 200, { managedBy: "plugin", ...view });
        return;
      }
      if (req.method !== "POST") {
        res.setHeader("allow", "GET, POST");
        respondJson(res, 405, { code: "method_not_allowed", error: "GET or POST required" });
        return;
      }
      if (denyCrossOrigin(req, res)) return;
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: "forbidden", error: "settings writes are loopback-only" });
        return;
      }
      if (!limiter.hit(`settings:${clientKey(req)}`, 30, 6e4)) {
        respondJson(res, 429, { code: "rate_limited", error: "too many settings updates, retry in a minute" });
        return;
      }
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let patch;
        try {
          patch = JSON.parse(body || "{}");
        } catch {
          respondJson(res, 400, { code: "bad_request", error: "invalid JSON" });
          return;
        }
        if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
          respondJson(res, 400, { code: "bad_request", error: "body must be a JSON object" });
          return;
        }
        const rawClear = patch.clearSecrets;
        let cleared;
        try {
          cleared = applyClearSecrets(patch, rawClear);
        } catch (e) {
          respondJson(res, 400, { code: "bad_request", error: String(e.message).slice(0, 120) });
          return;
        }
        const unknown = unknownKeys(cleared, SETTING_KEYS);
        if (unknown.length > 0) {
          respondJson(res, 400, { code: "bad_request", error: `unknown settings: ${unknown.slice(0, 5).join(", ")}` });
          return;
        }
        const rest = { ...pickKnownKeys(cleared, SETTING_KEYS) };
        if ("wakeNames" in rest) {
          respondJson(res, 400, { code: "bad_request", error: "wakeNames must be managed through /hotline/wake-words" });
          return;
        }
        if (typeof rest.defaultTargetSession === "string" && rest.defaultTargetSession !== "" && !sessionExists(rest.defaultTargetSession)) {
          respondJson(res, 400, { code: "unknown_session", error: "unknown default target session" });
          return;
        }
        const clearAllMap = Array.isArray(rawClear) && rawClear.includes("openaiApiKeys");
        try {
          const next = await persistSettings(rest, clearAllMap);
          if ("defaultTargetSession" in rest) {
            const target = next.defaultTargetSession ?? "";
            if (registry.getDefaultTarget() !== target) await registry.setDefaultTarget(target);
          }
          const out = { ...next, openaiApiKey: "", mimoApiKey: "", openaiApiKeys: {} };
          respondJson(res, 200, { ok: true, managedBy: "plugin", value: out });
        } catch (e) {
          const isValidation = e instanceof Error && e.name === "ValidationError";
          console.warn(`[dsh-hotline] settings update failed: ${redactSecrets(e)}`);
          respondJson(res, isValidation ? 400 : 500, {
            code: isValidation ? "bad_request" : "internal",
            error: isValidation ? `invalid value: ${e.message.slice(0, 200)}` : "settings update failed"
          });
        }
      });
    }
  }));
  const tapInFlight = /* @__PURE__ */ new Set();
  ctx.on("agent/pre-step", ({ agent, turn, step }, next) => {
    const sid = agent.id;
    if (readMuted.has(sid) || listenerRef?.shouldAutoRead(sid) || sid === listenerRef?.state().activeSessionId) {
      turnOfSession.set(sid, { turn, step });
    }
    return next();
  });
  const wakeNamesForSession = (agentId) => {
    const names = registry.list().filter((entry) => entry.sessions.includes(agentId)).map((entry) => entry.name);
    const current = listenerRef?.state().wakeName;
    if (current && listenerRef?.currentTargets().includes(agentId) && !names.includes(current)) names.push(current);
    return [...new Set(names)];
  };
  ctx.on("system-prompt/assemble", (assembly, context, next) => {
    if (!config.enabled) return next();
    const agentId = context.agent?.id;
    if (agentId === void 0) return next();
    if (listenerRef?.currentTargets().includes(agentId) || agentId === listenerRef?.state().activeSessionId) {
      if (vset.spokenFormat) {
        const spokenSection = {
          name: VOICE_SPOKEN_SECTION,
          text: spokenPrompt(activeVoiceLang),
          order: VOICE_SPOKEN_SECTION_ORDER
        };
        assembly.sections.push(spokenSection);
      }
    }
    const wakeNames = wakeNamesForSession(agentId);
    if (wakeNames.length > 0) {
      const wakeSection = {
        name: VOICE_WAKE_SECTION,
        text: wakePrompt(activeVoiceLang, wakeNames),
        order: VOICE_WAKE_SECTION_ORDER
      };
      assembly.sections.push(wakeSection);
    }
    return next();
  });
  ctx.on("llm/stream", (options, next) => {
    const rawSessionId = options.sessionId;
    if (!config.enabled || rawSessionId === void 0 || options.purpose !== void 0) return next();
    const sessionId = rawSessionId;
    if (!listenerRef?.shouldAutoRead(sessionId)) return next();
    const mute = readMuted.get(sessionId);
    const pos = turnOfSession.get(sessionId);
    if (mute !== void 0) {
      const atTurnBoundary = pos !== void 0 && (mute.turn === null ? pos.step === 1 : pos.turn !== mute.turn);
      if (atTurnBoundary) readMuted.delete(sessionId);
      else if (pos === void 0 || mute.turn === null) {
        mute.streams += 1;
        if (mute.streams > MUTED_STREAMS_WITHOUT_TURN) readMuted.delete(sessionId);
      }
    }
    tapInFlight.add(sessionId);
    return tapActiveStream(
      sessionId,
      next(),
      (sid, sentence) => {
        if (readMuted.has(sid) || tapInFlight.has(sid) === false) return;
        coordinator.enqueueAutoRead(sid, sentence);
      },
      (state) => {
        if (state === "listening") tapInFlight.delete(sessionId);
      },
      vset.readAloud !== "off",
      () => readMuted.has(sessionId)
    );
  });
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: `${base}/stream`,
    handler: (req, res) => {
      if (denyNonLoopback(req, res)) return;
      if (denyCrossOrigin(req, res)) return;
      if (req.method && req.method !== "GET") {
        res.setHeader("allow", "GET");
        respondJson(res, 405, { code: "method_not_allowed", error: "GET required" });
        return;
      }
      let tabId = null;
      try {
        const u = new URL(req.url ?? "/", "http://localhost");
        tabId = u.searchParams.get("tabId");
      } catch {
      }
      if (tabId !== null && (tabId.length === 0 || tabId.length > 64)) tabId = null;
      if (tabId !== null) {
        for (const old of sseClients) {
          if (old.tabId !== tabId) continue;
          sseClients.delete(old);
          try {
            old.send("replaced", {});
          } catch {
          }
          old.end();
        }
      }
      if (sseClients.size >= 8) {
        respondJson(res, 429, { code: "too_many_streams", error: "too many streams" });
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive"
      });
      res.write("retry: 3000\n\n");
      const send = (event, payload) => {
        res.write(`event: ${event}
data: ${JSON.stringify(payload)}

`);
        if (res.writableLength > SSE_MAX_BUFFERED) {
          console.warn(`[dsh-hotline] SSE client too slow (buffered ${res.writableLength}B); dropping connection`);
          res.destroy();
        }
      };
      let heartbeat = null;
      const client = { tabId, send, end: () => {
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        sseClients.delete(client);
        try {
          res.end();
        } catch {
        }
      } };
      sseClients.add(client);
      if (tabId !== null) {
        latestConnByTab.set(tabId, client);
        listenerRef?.attachTab(tabId);
      }
      send("state", listenerRef?.state());
      send("collector", listenerRef?.collector());
      send("display", displayOf(vset));
      send("kws-status", kws.status());
      heartbeat = setInterval(() => {
        try {
          res.write(": hb\n");
        } catch {
          cleanup();
        }
      }, 25e3);
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        sseClients.delete(client);
        if (tabId !== null && latestConnByTab.get(tabId) === client) {
          latestConnByTab.delete(tabId);
          listenerRef?.detachTab(tabId);
        }
      };
      req.on("close", cleanup);
      res.on("close", cleanup);
    }
  }));
  ctx.effect(() => () => {
    const live = [...sseClients];
    sseClients.clear();
    latestConnByTab.clear();
    for (const c of live) c.end();
  });
}
async function* tapActiveStream(sessionId, inner, enqueue, onTurn, speak = true, muted = () => false) {
  const segmenter = new SentenceSegmenter();
  let flushed = false;
  let finishReason = null;
  const flushOnce = () => {
    if (flushed) return;
    flushed = true;
    for (const s of segmenter.flush()) {
      if (speak && !muted()) enqueue(sessionId, s);
    }
  };
  try {
    for await (const chunk of inner) {
      if (chunk.type === "text-delta" && chunk.text) {
        onTurn("agent-speaking");
        for (const s of segmenter.feed(chunk.text)) {
          if (speak && !muted()) enqueue(sessionId, s);
        }
      }
      if (chunk.type === "tool-call-delta" && chunk.name) {
      }
      if (chunk.type === "finish") finishReason = chunk.reason;
      yield chunk;
    }
  } finally {
    const aborted = finishReason !== null && typeof finishReason === "object" && finishReason.kind === "aborted";
    if (!aborted) flushOnce();
    onTurn("listening");
  }
}
export {
  Config,
  MimoTtsConfig,
  OpenAiTtsConfig,
  VoiceSettingsSchema,
  apply,
  collectBody,
  createVoiceSettingsSchema,
  inject,
  name
};
