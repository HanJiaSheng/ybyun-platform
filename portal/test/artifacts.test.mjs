import assert from "node:assert/strict";
import test from "node:test";

import ExcelJS from "exceljs";
import JSZip from "jszip";

import {
  generateArtifact,
  normalizeArtifactInput,
  parseMarkdownTables,
  parsePresentationContent,
} from "../lib/artifacts.mjs";

const presentationContent = `# AI 项目汇报

## 项目背景
- 提升服务效率
- 降低接入成本

## 实施计划
1. 完成需求调研
2. 开始开发验证
3. 分阶段上线`;

test("artifact input rejects empty and excessive content", () => {
  assert.throws(() => normalizeArtifactInput({ content: "" }), /不能为空/);
  assert.throws(() => normalizeArtifactInput({ content: "x".repeat(120_001) }), /过长/);
});

test("presentation markdown becomes a title and ordered slides", () => {
  const parsed = parsePresentationContent({
    title: "备用标题",
    content: `${presentationContent}\n\n## 封面\n- 不应重复生成`,
  });
  assert.equal(parsed.title, "AI 项目汇报");
  assert.deepEqual(parsed.slides.map((slide) => slide.title), ["项目背景", "实施计划"]);
  assert.equal(parsed.slides[0].items.length, 2);
});

test("PPT generator creates a valid editable deck", async () => {
  const artifact = await generateArtifact("pptx", { title: "AI 项目汇报", content: presentationContent });
  const zip = await JSZip.loadAsync(artifact.buffer);
  const slides = Object.keys(zip.files).filter((name) => name.startsWith("ppt/slides/slide") && name.endsWith(".xml"));

  assert.equal(artifact.extension, "pptx");
  assert.ok(zip.files["ppt/presentation.xml"]);
  assert.equal(slides.length, 3);
});

test("Word generator creates an editable document", async () => {
  const artifact = await generateArtifact("docx", {
    title: "项目方案",
    content: "# 项目方案\n\n## 背景\n这是正文。\n\n- 第一项\n- 第二项",
  });
  const zip = await JSZip.loadAsync(artifact.buffer);
  const documentXml = await zip.files["word/document.xml"].async("string");

  assert.equal(artifact.extension, "docx");
  assert.match(documentXml, /项目方案/);
  assert.match(documentXml, /这是正文/);
});

test("spreadsheet parser and generator preserve table data", async () => {
  const content = "## 月度销售\n\n| 月份 | 销售额 |\n| --- | ---: |\n| 1月 | 120 |\n| 2月 | 180 |";
  const tables = parseMarkdownTables(content);
  assert.deepEqual(tables[0], {
    name: "月度销售",
    headers: ["月份", "销售额"],
    rows: [["1月", "120"], ["2月", "180"]],
  });

  const artifact = await generateArtifact("xlsx", { title: "销售数据", content });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(artifact.buffer);
  const worksheet = workbook.worksheets[0];

  assert.equal(artifact.extension, "xlsx");
  assert.equal(worksheet.name, "月度销售");
  assert.equal(worksheet.rowCount, 3);
  assert.equal(worksheet.getCell("B3").value, 180);
});

test("unsupported artifact types are rejected", async () => {
  await assert.rejects(
    generateArtifact("pdf", { title: "无效", content: "测试" }),
    /不支持/,
  );
});
