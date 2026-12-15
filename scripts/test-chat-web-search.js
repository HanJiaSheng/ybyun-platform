import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const server = readFileSync(join(root, "portal", "server.js"), "utf8");
const app = readFileSync(join(root, "portal", "public", "app.js"), "utf8");
const html = readFileSync(join(root, "portal", "public", "index.html"), "utf8");

const chatStart = server.indexOf('if (pathname === "/api/customer/chat"');
const chatEnd = server.indexOf("const response = await fetch", chatStart);
const chatPrep = chatStart >= 0 && chatEnd > chatStart ? server.slice(chatStart, chatEnd) : "";

if (!server.includes("/v1/search/web")) {
  throw new Error("server must call Qiniu /v1/search/web when web search is enabled");
}

if (!server.includes("buildWebSearchContext")) {
  throw new Error("server must format web search results before sending them to the model");
}

if (!server.includes("cleanAssistantAnswer") || server.includes("appendWebSearchSources")) {
  throw new Error("server must clean model reasoning output without appending source lists");
}

if (!chatPrep.includes("body.webSearch")) {
  throw new Error("customer chat route must read the webSearch request flag");
}

if (html.includes('id="chatWebSearch"') || html.includes("联网搜索")) {
  throw new Error("chat UI should hide the web search toggle because search is enabled by default");
}

if (!app.includes("webSearch: true")) {
  throw new Error("chat frontend must submit webSearch: true by default");
}

if (app.includes("chatWebSearch")) {
  throw new Error("chat frontend should not depend on a visible web search toggle");
}

console.log("chat web search regression checks passed");
