import { readFileSync } from "node:fs";
import { join } from "node:path";

const server = readFileSync(join(process.cwd(), "portal", "server.js"), "utf8");

if (!server.includes("stripAssistantMarkdown")) {
  throw new Error("chat answers should pass through a markdown-stripping helper");
}

if (!server.includes(".replace(/\\*\\*([^*]+)\\*\\*/g")) {
  throw new Error("chat answer cleanup should remove markdown bold markers like **时政要闻**");
}

if (!server.includes(".replace(/\\*{2,}/g")) {
  throw new Error("chat answer cleanup should remove stray repeated star markers like 会员****");
}

console.log("chat answer formatting cleanup checks passed");
