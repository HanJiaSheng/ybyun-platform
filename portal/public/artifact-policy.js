(function exposeArtifactPolicy(root) {
  const PRESENTATION_RE = /(?:pptx?|powerpoint|演示文稿|幻灯片)/i;
  const WEBPAGE_RE = /(?:html|网页|网站|落地页|前端页面)/i;
  const SPREADSHEET_RE = /(?:xlsx?|excel|电子表格|数据表|表格文件)/i;
  const TRANSLATION_RE = /(?:翻译|译成|翻成|中译|英译|translate)/i;
  const DOCUMENT_RE = /(?:docx?|word|文档|报告|方案|合同|文章|公文)/i;
  const OUTPUT_ACTION_RE = /(?:制作|生成|整理|转换|转成|做成|输出|导出|下载)/i;
  const SPREADSHEET_EXTS = new Set(["xlsx", "xls", "xlsm", "csv"]);
  const DOCUMENT_EXTS = new Set(["pdf", "docx", "txt", "md", "markdown"]);

  function extension(name) {
    const match = String(name || "").toLowerCase().match(/\.([^.]+)$/);
    return match ? match[1] : "";
  }

  function attachmentExtensions(attachments) {
    return (Array.isArray(attachments) ? attachments : []).map((item) => extension(item?.name)).filter(Boolean);
  }

  function inferTaskMode({ selectedMode = "general", attachments = [], prompt = "", agentName = "" } = {}) {
    if (selectedMode && selectedMode !== "general") return selectedMode;

    const text = String(prompt || "");
    const exts = attachmentExtensions(attachments);
    const hasFiles = exts.length > 0;
    const explicitOutput = hasFiles || OUTPUT_ACTION_RE.test(text);

    // 用户明确指定的交付格式优先于上传文件本身的格式。
    if (explicitOutput && PRESENTATION_RE.test(text)) return "presentation";
    if (explicitOutput && WEBPAGE_RE.test(text)) return "webpage";
    if (explicitOutput && SPREADSHEET_RE.test(text)) return "spreadsheet";
    if (TRANSLATION_RE.test(text)) return "translation";
    if (explicitOutput && DOCUMENT_RE.test(text)) return "document";

    if (/翻译专家/.test(agentName)) return "translation";
    if (/文案写手/.test(agentName)) return "document";
    if (exts.some((ext) => SPREADSHEET_EXTS.has(ext))) return "spreadsheet";
    if (exts.some((ext) => DOCUMENT_EXTS.has(ext))) return "document";
    return "general";
  }

  function artifactTypeForTask(mode) {
    return {
      presentation: "pptx",
      document: "docx",
      spreadsheet: "xlsx",
      translation: "docx",
    }[mode] || "";
  }

  root.YbyArtifactPolicy = Object.freeze({ inferTaskMode, artifactTypeForTask });
  if (root.document?.documentElement) root.document.documentElement.dataset.artifactPolicy = "ready";
})(typeof window !== "undefined" ? window : globalThis);
