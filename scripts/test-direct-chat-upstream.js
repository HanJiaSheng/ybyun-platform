import { readFileSync } from "node:fs";
import { join } from "node:path";

const serverPath = join(process.cwd(), "portal", "server.js");
const server = readFileSync(serverPath, "utf8");
const chatStart = server.indexOf('if (pathname === "/api/customer/chat"');
const chatEnd = server.indexOf('return ok(res, data);', chatStart);
const chatRoute = chatStart >= 0 && chatEnd > chatStart ? server.slice(chatStart, chatEnd) : "";

if (!server.includes("QNAIGC_CHAT_BASE_URL") || !server.includes("QNAIGC_CHAT_API_KEY")) {
  throw new Error("chat route must read the direct Qiniu/QNAIGC upstream environment variables");
}

if (!server.includes("getDirectChatUpstream")) {
  throw new Error("chat route must use a direct upstream helper instead of New API token recovery");
}

if (!chatRoute.length) {
  throw new Error("customer chat route was not found");
}

if (chatRoute.includes("new-api:3000/v1/chat/completions") || chatRoute.includes("getSharedChatGatewayKey")) {
  throw new Error("customer chat route must not proxy model calls through New API");
}

console.log("direct chat upstream regression checks passed");
