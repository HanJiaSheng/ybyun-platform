export const CHAT_TASKS = Object.freeze({
  general: {
    label: "自由对话",
    prompt: "",
  },
  presentation: {
    label: "PPT 制作",
    prompt: `你正在执行“PPT 制作”任务。请先完成内容策划，再严格使用以下 Markdown 结构输出：
# 演示文稿标题
一句话副标题
## 第1页标题
- 要点1
- 要点2
- 要点3
## 第2页标题
- 要点1
- 要点2

要求：用户指定页数时优先遵从，否则总页数控制在 6 到 12 页；一级标题就是封面标题，不要再创建“封面”二级标题；每页 3 到 5 个简洁要点；必须包含核心内容和总结页；不要输出参考来源、链接、免责声明或结构说明；不要使用表格。平台会把结果自动转换成可下载的 PowerPoint 文件。`,
  },
  document: {
    label: "文档写作",
    prompt: `你正在执行“文档写作”任务。请直接输出可交付的正式文档正文，使用清晰的 Markdown 标题层级、短段落和必要的项目符号。内容应完整、专业、可直接下载为 Word，不要输出参考来源、链接、写作过程或额外说明。`,
  },
  spreadsheet: {
    label: "数据分析",
    prompt: `你正在执行“数据分析”任务。先给出简洁结论，再使用标准 Markdown 表格呈现关键数据。表格必须包含明确列名，数值不要写进代码块；如原始数据不足，应明确列出假设。不要输出参考来源或链接。平台会把 Markdown 表格自动转换成可下载的 Excel 文件。`,
  },
  webpage: {
    label: "网页制作",
    prompt: `你正在执行“网页制作”任务。请根据需求生成一个完整、可直接运行的响应式网页，并把全部 HTML、CSS 和 JavaScript 放在同一个 \`\`\`html 代码块中。禁止依赖构建工具；尽量不使用外部资源；页面需要有完整内容、交互状态、移动端适配和专业视觉。代码块之外只保留一句简短说明。平台会在右侧安全沙箱中提供实时预览。`,
  },
  translation: {
    label: "翻译专家",
    prompt: `你正在执行“翻译专家”任务。准确识别源语言并翻译为用户指定的目标语言，保持原有段落和格式，专业术语前后一致。除非用户要求讲解，否则只输出最终译文，不列参考来源或翻译过程。`,
  },
});

export function normalizeChatTaskMode(value) {
  const mode = String(value || "general").trim().toLowerCase();
  return Object.hasOwn(CHAT_TASKS, mode) ? mode : "general";
}

export function chatTaskSystemPrompt(value) {
  return CHAT_TASKS[normalizeChatTaskMode(value)].prompt;
}

