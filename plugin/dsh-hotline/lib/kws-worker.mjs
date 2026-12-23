// src/kws-worker.ts
import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
var KWS_FEATURE_CONFIG = { sampleRate: 16e3, featureDim: 80 };
var KWS_NUM_THREADS = 1;
var KWS_MAX_ACTIVE_PATHS = 4;
var KWS_NUM_TRAILING_BLANKS = 1;
var KWS_KEYWORDS_SCORE = 1;
var KWS_KEYWORDS_THRESHOLD = 0.25;
function auditKeywordTokens(tokensText, keywordsBuf) {
  const known = /* @__PURE__ */ new Set();
  for (const line of tokensText.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const token = trimmed.split(/\s+/)[0];
    if (token) known.add(token);
  }
  const unknown = /* @__PURE__ */ new Set();
  let keywordCount = 0;
  for (const raw of keywordsBuf.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    keywordCount++;
    const tokens = line.split(/\s+/).filter((part) => !part.startsWith(":") && !part.startsWith("#") && !part.startsWith("@"));
    if (tokens.length === 0) {
      unknown.add("<no-tokens>");
      continue;
    }
    for (const token of tokens) {
      if (!known.has(token)) unknown.add(token);
    }
  }
  return { keywordCount, unknown: [...unknown] };
}
function resolveKeywordsBufSize(data) {
  const expected = Buffer.byteLength(data.keywordsBuf, "utf8");
  return typeof data.keywordsBufSize === "number" && Number.isFinite(data.keywordsBufSize) && data.keywordsBufSize === expected ? data.keywordsBufSize : expected;
}
function buildKeywordSpotterConfig(data) {
  return {
    featConfig: { sampleRate: KWS_FEATURE_CONFIG.sampleRate, featureDim: KWS_FEATURE_CONFIG.featureDim },
    modelConfig: {
      transducer: { encoder: data.encoder, decoder: data.decoder, joiner: data.joiner },
      tokens: data.tokens,
      numThreads: KWS_NUM_THREADS,
      provider: "cpu",
      debug: 0
    },
    keywordsBuf: data.keywordsBuf,
    keywordsBufSize: resolveKeywordsBufSize(data),
    maxActivePaths: KWS_MAX_ACTIVE_PATHS,
    numTrailingBlanks: KWS_NUM_TRAILING_BLANKS,
    keywordsScore: KWS_KEYWORDS_SCORE,
    keywordsThreshold: KWS_KEYWORDS_THRESHOLD
  };
}
async function loadNativeSherpa() {
  const mod = await import("sherpa-onnx-node");
  const resolved = mod.default ?? mod;
  if (!resolved || typeof resolved.KeywordSpotter !== "function") {
    throw new Error("sherpa-onnx-node KeywordSpotter is unavailable");
  }
  return resolved;
}
function errorText(e) {
  return e instanceof Error ? e.message : String(e);
}
async function runKwsWorker(port, data) {
  try {
    if (!data || typeof data.keywordsBuf !== "string" || data.keywordsBuf.trim() === "") {
      throw new Error("empty keywordsBuf");
    }
    const tokensText = await readFile(data.tokens, "utf8");
    const audit = auditKeywordTokens(tokensText, data.keywordsBuf);
    if (audit.keywordCount === 0) throw new Error("no keywords in keywordsBuf");
    if (audit.unknown.length > 0) {
      throw new Error("unknown keyword tokens: " + audit.unknown.slice(0, 8).join(", "));
    }
    const native = await loadNativeSherpa();
    const startedAt = performance.now();
    const spotter = new native.KeywordSpotter(buildKeywordSpotterConfig(data));
    const stream = spotter.createStream();
    let failed = false;
    port.on("message", (raw) => {
      if (failed) return;
      try {
        if (!raw || typeof raw !== "object") return;
        if (raw.type === "feed") {
          const samples = raw.samples;
          if (!(samples instanceof Float32Array) || samples.length === 0) return;
          stream.acceptWaveform({ sampleRate: KWS_FEATURE_CONFIG.sampleRate, samples });
          while (spotter.isReady(stream)) {
            spotter.decode(stream);
            const result = spotter.getResult(stream);
            const keyword = typeof result?.keyword === "string" ? result.keyword.trim() : "";
            if (keyword) port.postMessage({ type: "hit", keyword });
          }
        } else if (raw.type === "reset") {
          spotter.reset(stream);
        }
      } catch (e) {
        failed = true;
        port.postMessage({ type: "error", message: errorText(e) });
      }
    });
    port.postMessage({ type: "ready", loadMs: Math.round(performance.now() - startedAt) });
  } catch (e) {
    port.postMessage({ type: "error", message: errorText(e) });
  }
}
if (parentPort) {
  void runKwsWorker(parentPort, workerData);
}
export {
  KWS_FEATURE_CONFIG,
  KWS_KEYWORDS_SCORE,
  KWS_KEYWORDS_THRESHOLD,
  KWS_MAX_ACTIVE_PATHS,
  KWS_NUM_THREADS,
  KWS_NUM_TRAILING_BLANKS,
  auditKeywordTokens,
  buildKeywordSpotterConfig
};
