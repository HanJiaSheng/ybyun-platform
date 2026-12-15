import { readFileSync } from "node:fs";
import { join } from "node:path";

const server = readFileSync(join(process.cwd(), "portal", "server.js"), "utf8");

for (const token of [
  "QINIU_CHAT_DEFAULT_PARAMS",
  "QINIU_CHAT_PARAM_KEYS",
  "normalizeQiniuChatDefaults",
  "buildQiniuChatPayload",
]) {
  if (!server.includes(token)) {
    throw new Error(`missing Qiniu chat parameter support: ${token}`);
  }
}

for (const param of [
  "stream",
  "max_tokens",
  "temperature",
  "top_p",
  "top_k",
  "presence_penalty",
  "frequency_penalty",
  "repetition_penalty",
  "thinking",
  "reasoning_effort",
  "response_format",
  "image_config",
  "tools",
  "tool_choice",
]) {
  if (!server.includes(`"${param}"`)) {
    throw new Error(`Qiniu chat parameter ${param} should be supported`);
  }
}

if (!server.includes("qiniuChatDefaults") || !server.includes("chatDefaultsJson")) {
  throw new Error("admin settings should expose editable Qiniu chat default parameters");
}

if (!server.includes("buildQiniuChatPayload(store.meta.qiniuChatDefaults")) {
  throw new Error("customer chat should merge channel/user defaults before calling Qiniu");
}

console.log("Qiniu chat parameter regression checks passed");
