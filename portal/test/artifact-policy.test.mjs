import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../public/artifact-policy.js", import.meta.url), "utf8");
const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const indexSource = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const context = vm.createContext({});
vm.runInContext(source, context);
const policy = context.YbyArtifactPolicy;

test("keeps an explicitly selected task mode", () => {
  assert.equal(policy.inferTaskMode({ selectedMode: "presentation", attachments: [{ name: "data.xlsx" }] }), "presentation");
});

test("infers spreadsheet and document deliverables from uploaded files", () => {
  assert.equal(policy.inferTaskMode({ attachments: [{ name: "sales.xlsx" }], prompt: "请分析数据" }), "spreadsheet");
  assert.equal(policy.inferTaskMode({ attachments: [{ name: "contract.pdf" }], prompt: "请总结" }), "document");
  assert.equal(policy.inferTaskMode({ attachments: [{ name: "notes.txt" }], prompt: "请整理" }), "document");
});

test("explicit requested output wins over source file format", () => {
  assert.equal(policy.inferTaskMode({ attachments: [{ name: "sales.xlsx" }], prompt: "请制作一份汇报 PPT" }), "presentation");
  assert.equal(policy.inferTaskMode({ attachments: [{ name: "contract.docx" }], prompt: "翻译成英文" }), "translation");
  assert.equal(policy.inferTaskMode({ attachments: [{ name: "report.pdf" }], prompt: "整理成 Excel 表格" }), "spreadsheet");
});

test("copywriter and translator agents get document deliverables", () => {
  assert.equal(policy.inferTaskMode({ agentName: "文案写手" }), "document");
  assert.equal(policy.inferTaskMode({ agentName: "翻译专家" }), "translation");
  assert.equal(policy.artifactTypeForTask("translation"), "docx");
});

test("code and image uploads stay in general chat without an output request", () => {
  assert.equal(policy.inferTaskMode({ attachments: [{ name: "main.py" }], prompt: "解释一下" }), "general");
  assert.equal(policy.inferTaskMode({ attachments: [{ name: "photo.png" }], prompt: "看看图片" }), "general");
});

test("browser policy exposes a deterministic ready marker", () => {
  assert.match(source, /dataset\.artifactPolicy = "ready"/);
});

test("customer page loads the policy before the chat application uses it", () => {
  assert.ok(indexSource.indexOf("/artifact-policy.js") < indexSource.indexOf("/app.js"));
  assert.match(appSource, /YbyArtifactPolicy\?\.inferTaskMode/);
});
