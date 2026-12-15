import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const indexSource = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

test("pure text reading view exposes a Word download", () => {
  assert.match(appSource, /state\.previewDownloadType = "docx";/);
  assert.match(appSource, /downloadBtn\.classList\.remove\("hidden"\);/);
  assert.match(appSource, /downloadBtn\.title = "下载 Word 文档";/);
});

test("reading view download delegates docx creation to the artifact endpoint", () => {
  assert.match(
    appSource,
    /downloadChatArtifact\("docx", state\.previewMessageIdx, downloadBtn\)/,
  );
  assert.match(
    appSource,
    /#agentPreviewDownload"\)\?\.addEventListener\("click", downloadAgentPreview\)/,
  );
});

test("customer page contains the reading-view download control", () => {
  assert.match(indexSource, /id="agentPreviewDownload"/);
  assert.match(indexSource, /app\.js\?v=integrated0820/);
});
