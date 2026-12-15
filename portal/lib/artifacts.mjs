import pptxgen from "pptxgenjs";
import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from "docx";
import ExcelJS from "exceljs";

const MAX_ARTIFACT_CONTENT = 120_000;

function stripMarkdown(value) {
  return String(value || "")
    .replace(/```[a-z0-9_-]*\n?/gi, "")
    .replace(/```/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeArtifactInput({ title, content } = {}) {
  const cleanContent = String(content || "").trim();
  if (!cleanContent) throw new Error("生成内容不能为空");
  if (cleanContent.length > MAX_ARTIFACT_CONTENT) throw new Error("生成内容过长，请控制在 12 万字符以内");
  const heading = cleanContent.match(/^#\s+(.+)$/m)?.[1];
  const cleanTitle = stripMarkdown(title || heading || "AI 生成内容").slice(0, 80) || "AI 生成内容";
  return { title: cleanTitle, content: cleanContent };
}

function collectPresentationSlides(content) {
  const lines = content.split(/\r?\n/);
  const deckTitle = stripMarkdown(lines.find((line) => /^#\s+/.test(line))?.replace(/^#\s+/, "") || "");
  const slides = [];
  let current = null;
  const fallbackItems = [];

  const pushCurrent = () => {
    if (!current) return;
    current.items = current.items.filter(Boolean).slice(0, 6);
    if (!/^(封面|cover)$/i.test(current.title) && (current.title || current.items.length)) slides.push(current);
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^#\s+/.test(line) || /^```/.test(line)) continue;
    if (/^##\s+/.test(line)) {
      pushCurrent();
      current = { title: stripMarkdown(line.replace(/^##\s+/, "")), items: [] };
      continue;
    }
    const text = stripMarkdown(line.replace(/^[-*+]\s+/, "").replace(/^\d+[.)]\s+/, ""));
    if (!text) continue;
    if (current) current.items.push(text);
    else fallbackItems.push(text);
  }
  pushCurrent();

  if (!slides.length && fallbackItems.length) {
    for (let index = 0; index < fallbackItems.length; index += 4) {
      slides.push({ title: `核心内容 ${Math.floor(index / 4) + 1}`, items: fallbackItems.slice(index, index + 4) });
    }
  }
  return { deckTitle, slides: slides.slice(0, 11) };
}

export function parsePresentationContent(input = {}) {
  const { title, content } = normalizeArtifactInput(input);
  const parsed = collectPresentationSlides(content);
  return {
    title: parsed.deckTitle || title,
    slides: parsed.slides.length ? parsed.slides : [{ title: "核心内容", items: [stripMarkdown(content).slice(0, 300)] }],
  };
}

export async function generatePresentationBuffer(input = {}, { appName = "盈倍云" } = {}) {
  const deck = parsePresentationContent(input);
  const pptx = new pptxgen();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = appName;
  pptx.company = appName;
  pptx.subject = deck.title;
  pptx.title = deck.title;
  pptx.lang = "zh-CN";
  pptx.theme = {
    headFontFace: "Microsoft YaHei",
    bodyFontFace: "Microsoft YaHei",
    lang: "zh-CN",
  };

  const cover = pptx.addSlide();
  cover.background = { color: "F7F5FF" };
  cover.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.28, h: 7.5, fill: { color: "6546E8" }, line: { color: "6546E8" } });
  cover.addShape(pptx.ShapeType.rect, { x: 0.28, y: 0, w: 13.05, h: 0.12, fill: { color: "31B5C7" }, line: { color: "31B5C7" } });
  cover.addText(deck.title, { x: 1.05, y: 2.15, w: 10.9, h: 1.45, fontFace: "Microsoft YaHei", fontSize: 30, bold: true, color: "202638", margin: 0, breakLine: false, fit: "shrink" });
  cover.addText(`${appName} · AI 智能生成`, { x: 1.08, y: 3.78, w: 6, h: 0.4, fontFace: "Microsoft YaHei", fontSize: 12, color: "686E82", margin: 0 });
  cover.addText(new Date().toLocaleDateString("zh-CN"), { x: 1.08, y: 4.28, w: 3, h: 0.3, fontFace: "Microsoft YaHei", fontSize: 10, color: "8A8FA3", margin: 0 });
  cover.addShape(pptx.ShapeType.arc, { x: 10.7, y: 4.7, w: 1.6, h: 1.6, rotate: 18, adjustPoint: 0.3, line: { color: "8B75EE", transparency: 22, width: 3 }, fill: { color: "F7F5FF", transparency: 100 } });

  deck.slides.forEach((item, index) => {
    const slide = pptx.addSlide();
    slide.background = { color: index % 2 ? "FBFCFF" : "FFFFFF" };
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.1, fill: { color: index % 2 ? "31B5C7" : "6546E8" }, line: { transparency: 100 } });
    slide.addText(String(index + 1).padStart(2, "0"), { x: 0.72, y: 0.62, w: 0.55, h: 0.35, fontFace: "Aptos Display", fontSize: 12, bold: true, color: "7157E5", margin: 0 });
    slide.addText(item.title || `内容 ${index + 1}`, { x: 1.35, y: 0.55, w: 10.6, h: 0.62, fontFace: "Microsoft YaHei", fontSize: 23, bold: true, color: "202638", margin: 0, fit: "shrink" });
    slide.addShape(pptx.ShapeType.line, { x: 1.35, y: 1.35, w: 10.9, h: 0, line: { color: "E5E7EF", width: 1 } });
    const items = item.items.length ? item.items : ["请根据实际需求补充本页内容。"];
    const itemHeight = Math.min(0.88, 4.75 / Math.max(items.length, 1));
    items.slice(0, 6).forEach((text, itemIndex) => {
      const y = 1.72 + itemIndex * itemHeight;
      slide.addShape(pptx.ShapeType.ellipse, { x: 1.43, y: y + 0.12, w: 0.12, h: 0.12, fill: { color: itemIndex % 2 ? "31B5C7" : "7157E5" }, line: { transparency: 100 } });
      slide.addText(stripMarkdown(text).slice(0, 180), { x: 1.75, y, w: 9.95, h: itemHeight - 0.04, fontFace: "Microsoft YaHei", fontSize: 16, color: "384056", margin: 0, valign: "mid", breakLine: false, fit: "shrink" });
    });
    slide.addText(appName, { x: 0.72, y: 7.05, w: 2.5, h: 0.2, fontFace: "Microsoft YaHei", fontSize: 8, color: "9A9EAD", margin: 0 });
    slide.addText(`${index + 2} / ${deck.slides.length + 1}`, { x: 11.55, y: 7.05, w: 1, h: 0.2, align: "right", fontFace: "Aptos", fontSize: 8, color: "9A9EAD", margin: 0 });
  });

  return Buffer.from(await pptx.write({ outputType: "nodebuffer" }));
}

function markdownParagraphs(content, fallbackTitle) {
  const children = [];
  let hasTitle = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^```/.test(line)) continue;
    if (/^#\s+/.test(line)) {
      hasTitle = true;
      children.push(new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, spacing: { after: 360 }, children: [new TextRun({ text: stripMarkdown(line.replace(/^#\s+/, "")), bold: true, font: "Microsoft YaHei" })] }));
    } else if (/^##\s+/.test(line)) {
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, spacing: { before: 280, after: 160 }, children: [new TextRun({ text: stripMarkdown(line.replace(/^##\s+/, "")), bold: true, font: "Microsoft YaHei" })] }));
    } else if (/^###\s+/.test(line)) {
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, spacing: { before: 220, after: 120 }, children: [new TextRun({ text: stripMarkdown(line.replace(/^###\s+/, "")), bold: true, font: "Microsoft YaHei" })] }));
    } else if (/^[-*+]\s+/.test(line)) {
      children.push(new Paragraph({ bullet: { level: 0 }, spacing: { after: 90 }, children: [new TextRun({ text: stripMarkdown(line.replace(/^[-*+]\s+/, "")), font: "Microsoft YaHei", size: 22 })] }));
    } else {
      children.push(new Paragraph({ spacing: { after: 150, line: 360 }, children: [new TextRun({ text: stripMarkdown(line), font: "Microsoft YaHei", size: 22 })] }));
    }
  }
  if (!hasTitle) {
    children.unshift(new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, spacing: { after: 360 }, children: [new TextRun({ text: fallbackTitle, bold: true, font: "Microsoft YaHei" })] }));
  }
  return children;
}

export async function generateDocumentBuffer(input = {}, { appName = "盈倍云" } = {}) {
  const normalized = normalizeArtifactInput(input);
  const doc = new Document({
    creator: appName,
    title: normalized.title,
    description: `${appName} AI 生成文档`,
    sections: [{
      properties: { page: { margin: { top: 1080, right: 1080, bottom: 1080, left: 1080 } } },
      children: markdownParagraphs(normalized.content, normalized.title),
    }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

export function parseMarkdownTables(content) {
  const lines = String(content || "").split(/\r?\n/);
  const tables = [];
  let heading = "数据表";
  for (let i = 0; i < lines.length - 1; i += 1) {
    const line = lines[i].trim();
    if (/^#{1,3}\s+/.test(line)) {
      heading = stripMarkdown(line.replace(/^#{1,3}\s+/, "")) || heading;
      continue;
    }
    if (!line.includes("|") || !/^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) continue;
    const splitRow = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => stripMarkdown(cell));
    const headers = splitRow(line);
    const rows = [];
    i += 2;
    while (i < lines.length && lines[i].includes("|")) {
      const row = splitRow(lines[i]);
      if (row.some(Boolean)) rows.push(row);
      i += 1;
    }
    i -= 1;
    tables.push({ name: heading, headers, rows });
  }
  return tables;
}

function worksheetName(value, index) {
  const clean = stripMarkdown(value).replace(/[\\/*?:\[\]]/g, "").slice(0, 25);
  return `${clean || "数据表"}${index ? index + 1 : ""}`.slice(0, 31);
}

function spreadsheetCellValue(value) {
  const text = String(value ?? "").trim();
  if (/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) {
    const number = Number(text.replaceAll(",", ""));
    if (Number.isFinite(number)) return number;
  }
  return text;
}

export async function generateSpreadsheetBuffer(input = {}, { appName = "盈倍云" } = {}) {
  const normalized = normalizeArtifactInput(input);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = appName;
  workbook.company = appName;
  workbook.title = normalized.title;
  workbook.created = new Date();
  const tables = parseMarkdownTables(normalized.content);

  if (!tables.length) {
    const sheet = workbook.addWorksheet("分析结果", { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.addRow([normalized.title]);
    normalized.content.split(/\r?\n/).map(stripMarkdown).filter(Boolean).forEach((line) => sheet.addRow([line]));
    sheet.getColumn(1).width = 80;
  } else {
    tables.forEach((table, index) => {
      const sheet = workbook.addWorksheet(worksheetName(table.name, index), { views: [{ state: "frozen", ySplit: 1 }] });
      sheet.addRow(table.headers);
      table.rows.forEach((row) => sheet.addRow(row.map(spreadsheetCellValue)));
      const header = sheet.getRow(1);
      header.height = 24;
      header.font = { bold: true, color: { argb: "FFFFFFFF" }, name: "Microsoft YaHei" };
      header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF6546E8" } };
      header.alignment = { vertical: "middle", horizontal: "center" };
      sheet.eachRow((row, rowNumber) => {
        row.eachCell((cell) => {
          cell.font = { ...cell.font, name: "Microsoft YaHei" };
          cell.alignment = { vertical: "middle", wrapText: true };
          if (rowNumber > 1 && rowNumber % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF7F5FF" } };
          cell.border = { bottom: { style: "thin", color: { argb: "FFE4E7EF" } } };
        });
      });
      sheet.columns.forEach((column) => {
        let max = 10;
        column.eachCell({ includeEmpty: true }, (cell) => { max = Math.max(max, String(cell.value ?? "").length + 2); });
        column.width = Math.min(max, 42);
      });
    });
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function generateArtifact(type, input, options = {}) {
  if (type === "pptx") return { buffer: await generatePresentationBuffer(input, options), mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", extension: "pptx" };
  if (type === "docx") return { buffer: await generateDocumentBuffer(input, options), mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: "docx" };
  if (type === "xlsx") return { buffer: await generateSpreadsheetBuffer(input, options), mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extension: "xlsx" };
  throw new Error("不支持的文件类型");
}
