import { readFileSync } from "node:fs";
import { join } from "node:path";

const server = readFileSync(join(process.cwd(), "portal", "server.js"), "utf8");

if (!server.includes("const SEARCH_RESULT_LIMIT = 3")) {
  throw new Error("web search should fetch at most 3 results for faster responses");
}

if (!server.includes("const SEARCH_CONTENT_LIMIT = 240")) {
  throw new Error("web search snippets should be truncated before model calls");
}

if (!server.includes("const CHAT_HISTORY_LIMIT = 8")) {
  throw new Error("chat requests should send only recent history to reduce latency");
}

if (!server.includes("trimChatMessages(messages)")) {
  throw new Error("customer chat route must trim conversation history before upstream calls");
}

if (!server.includes("max_tokens")) {
  throw new Error("chat completions should cap max_tokens to avoid slow over-generation");
}

console.log("chat speed guard checks passed");
