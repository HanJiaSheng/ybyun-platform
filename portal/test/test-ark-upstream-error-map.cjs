// Offline regression for arkFriendlyUpstreamMessage / TOTAS_CREATE_CLIENT_ERROR_RE
// and Fast/Mini temporary hide. Does not call production, and does not spend credits.
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const serverPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, "..", "server.js");
const src = fs.readFileSync(serverPath, "utf8");

function extract(markerStart, markerEnd) {
  const i = src.indexOf(markerStart);
  if (i < 0) throw new Error("missing start: " + markerStart);
  const j = src.indexOf(markerEnd, i);
  if (j < 0) throw new Error("missing end: " + markerEnd);
  return src.slice(i, j);
}

const mapBlock = extract("const ARK_UPSTREAM_ERROR_MAP = [", "function arkFriendlyUpstreamMessage");
const fnBlock = extract("function arkFriendlyUpstreamMessage(raw, status) {", "\nconst TOTAS_CREATE_CLIENT_ERROR_RE");
const reLineMatch = src.match(/const TOTAS_CREATE_CLIENT_ERROR_RE = \/[^;]+;/);
if (!reLineMatch) throw new Error("missing TOTAS_CREATE_CLIENT_ERROR_RE");
const disabledBlock = extract("const TEMP_DISABLED_SEEDANCE_MODELS = new Set([", "const SEEDANCE_TEMP_UNAVAILABLE_MESSAGE");
const messageLineMatch = src.match(/const SEEDANCE_TEMP_UNAVAILABLE_MESSAGE = "[^"]+";/);
if (!messageLineMatch) throw new Error("missing SEEDANCE_TEMP_UNAVAILABLE_MESSAGE");

const context = {
  console: { warn() {}, log() {}, error() {} },
};
vm.runInNewContext(
  `${mapBlock}\n${fnBlock}\n${reLineMatch[0]}\n${disabledBlock}\n${messageLineMatch[0]}\n` +
  "this.ARK_UPSTREAM_ERROR_MAP = ARK_UPSTREAM_ERROR_MAP;" +
  "this.TOTAS_CREATE_CLIENT_ERROR_RE = TOTAS_CREATE_CLIENT_ERROR_RE;" +
  "this.TEMP_DISABLED_SEEDANCE_MODELS = TEMP_DISABLED_SEEDANCE_MODELS;" +
  "this.SEEDANCE_TEMP_UNAVAILABLE_MESSAGE = SEEDANCE_TEMP_UNAVAILABLE_MESSAGE;",
  context
);

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const leakRe = /modelland|totas|bytedance|volcengine|request id|requestid|ark\]|upstream error|the operation was aborted/i;
function expectFriendly(raw, status, expected) {
  const got = context.arkFriendlyUpstreamMessage(raw, status);
  assert(got === expected, `friendly mismatch for ${JSON.stringify(raw)}: got ${JSON.stringify(got)} expected ${JSON.stringify(expected)}`);
  assert(!leakRe.test(got), `customer message leaked internal text: ${got}`);
}

const TIMEOUT_MSG = "视频生成请求超时，请稍后重试";
const RATIO_MSG = "ratio 不被当前模型或任务类型支持，请更换画面比例或不传 ratio";
const RESOLUTION_MSG = "resolution 不被当前模型或任务类型支持，请更换分辨率";
const DURATION_MSG_PREFIX = "duration 不被当前模型或任务类型支持";
const URL_MSG = "素材 URL 无法访问，请确认是公网可直接下载的 https 地址";

// The 2026-11-20 13:21 official 2.5 case: "operation" must not map as ratio.
expectFriendly("The operation was aborted due to timeout", 500, TIMEOUT_MSG);
expectFriendly("the operation was aborted due to timeout", 504, TIMEOUT_MSG);
assert(!context.TOTAS_CREATE_CLIENT_ERROR_RE.test("The operation was aborted due to timeout"), "timeout must not be classified as a client parameter error");

expectFriendly("ratio is not supported for this task", 400, RATIO_MSG);
assert(context.TOTAS_CREATE_CLIENT_ERROR_RE.test("ratio is not supported for this task"));

expectFriendly("resolution 1080p is not supported", 400, RESOLUTION_MSG);
assert(context.TOTAS_CREATE_CLIENT_ERROR_RE.test("resolution 1080p is not supported"));

const durationMsg = context.arkFriendlyUpstreamMessage("duration is invalid", 400);
assert(durationMsg.startsWith(DURATION_MSG_PREFIX), "duration map missing: " + durationMsg);
assert(!/Fast \/ Mini/.test(durationMsg), "duration message still advertises Fast/Mini");
assert(context.TOTAS_CREATE_CLIENT_ERROR_RE.test("duration is invalid"));

// URL timeout still maps to the URL helper, not the generic retry message.
expectFriendly("timeout downloading image url", 400, URL_MSG);

// Privacy still wins, and must not leak vendor names.
const privacy = context.arkFriendlyUpstreamMessage("The request failed because the input image 'content[1]' may contain real person.", 400);
assert(/真人/.test(privacy), "privacy message missing: " + privacy);
assert(!leakRe.test(privacy), "privacy message leaked internals");
assert(context.TOTAS_CREATE_CLIENT_ERROR_RE.test("may contain real person"));

// Disabled set: Fast/Mini + undated 2.0 hidden; dated 2.0/2.5 and adv remain available.
assert(context.TEMP_DISABLED_SEEDANCE_MODELS.has("doubao-seedance-2.0"));
assert(context.TEMP_DISABLED_SEEDANCE_MODELS.has("doubao-seedance-2-0-fast-260128"));
assert(context.TEMP_DISABLED_SEEDANCE_MODELS.has("doubao-seedance-2-0-mini-260615"));
assert(!context.TEMP_DISABLED_SEEDANCE_MODELS.has("doubao-seedance-2-0-260128"));
assert(!context.TEMP_DISABLED_SEEDANCE_MODELS.has("doubao-seedance-2-5-260628"));
assert(!context.TEMP_DISABLED_SEEDANCE_MODELS.has("doubao-seedance-2.0-adv"));
assert(!context.TEMP_DISABLED_SEEDANCE_MODELS.has("doubao-seedance-2.5-adv"));
assert(context.SEEDANCE_TEMP_UNAVAILABLE_MESSAGE === "该模型暂时不可用，请选择其他可用的 Seedance 模型");
assert(!/原厂|画质增强版或带日期/.test(context.SEEDANCE_TEMP_UNAVAILABLE_MESSAGE));

// Source-level guards against the old unanchored regex regressing.
assert(src.includes("/\\bratio\\b/i") || src.includes("/\\bratio\\b/"), "server.js lost word-bounded ratio map");
assert(src.includes("/\\bratio\\b|\\bresolution\\b|\\bduration\\b"), "server.js lost word-bounded TOTAS_CREATE_CLIENT_ERROR_RE");
assert(!src.includes("[/ratio/i,"), "unanchored /ratio/i map returned");
assert(src.includes("operation was aborted due to timeout"), "timeout phrase mapping missing");

console.log("ok", path.basename(serverPath));
