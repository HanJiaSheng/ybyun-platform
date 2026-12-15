import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const index = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const server = await readFile(new URL("../server.js", import.meta.url), "utf8");

test("chat workspace exposes search, files and artifacts", () => {
  assert.match(index, /id="chatWorkspaceTabs"/);
  assert.match(index, /id="conversationSearch"/);
  assert.match(index, /id="chatFileCenter"/);
  assert.match(index, /id="chatArtifactCenter"/);
  assert.match(index, /aria-controls="chatFileWorkspace"/);
});

test("chat workspace switching is controlled and exposes useful empty states", () => {
  assert.match(app, /function switchChatWorkspace/);
  assert.match(app, /workspaceFiles\(\)/);
  assert.match(app, /#chatWorkspaceTabs/);
  assert.match(app, /panel\.hidden = !active/);
});

test("file and artifact actions are wired", () => {
  assert.match(app, /data-reuse-file/);
  assert.match(app, /data-download-artifact/);
  assert.match(app, /已将「\$\{file\.name\}」加入当前对话/);
  assert.match(app, /\/api\/customer\/artifacts\/\$\{encodeURIComponent\(button\.dataset\.downloadArtifact\)\}\/download/);
});

test("chat responses expose route and usage metadata", () => {
  assert.match(server, /x-yby-request-id/);
  assert.match(server, /x-yby-route/);
  assert.match(server, /stream_options/);
  assert.match(server, /include_usage: true/);
  assert.match(app, /messageMetricsHtml/);
  assert.match(app, /completedMessageMetrics/);
  assert.match(app, /estimatedChatUsage/);
  assert.match(app, /usageCostEstimate/);
});

test("export and cumulative conversation usage are wired", () => {
  assert.match(index, /id="chatSessionTokens"/);
  assert.match(app, /function conversationUsageSummary/);
  assert.match(app, /function chatConversationUsageHtml/);
  assert.match(app, /chat-conversation-total/);
  assert.match(app, /function exportConversation/);
  assert.match(app, /data-act="export"/);
});

test("server persists generated artifacts per user", () => {
  assert.match(server, /store\.userArtifacts/);
  assert.match(server, /api\/customer\/artifacts\/.*download/);
});

test("Seedance uses its own vendor avatar instead of the Doubao avatar", () => {
  assert.match(app, /Source: https:\/\/cdn\.link-ai\.tech\/logo\/doubaoLogo\.png/);
  assert.match(app, /Seedance:\s*"\/assets\/vendor-seedance\.png\?v=online0817c/);
  assert.match(app, /if \(name\.includes\("seedance"\)\) return "Seedance";/);
  assert.doesNotMatch(app, /name\.includes\("doubao"\)[^\n]+name\.includes\("seedance"\)/);
  assert.match(app, /MODEL_SQUARE_PREFERRED[^;]+"Seedance"/s);
});
