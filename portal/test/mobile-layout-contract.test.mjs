import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [indexSource, appSource, styleSource, themeSource, serverSource] = await Promise.all([
  readFile(new URL("../public/index.html", import.meta.url), "utf8"),
  readFile(new URL("../public/app.js", import.meta.url), "utf8"),
  readFile(new URL("../public/styles.css", import.meta.url), "utf8"),
  readFile(new URL("../public/siliconflow-inspired.css", import.meta.url), "utf8"),
  readFile(new URL("../server.js", import.meta.url), "utf8"),
]);

test("mobile chat controls are present without a button before the brand", () => {
  for (const id of [
    "mobileNavDrawer",
    "mobileNavBackdrop",
    "mobileConversationBtn",
    "mobileChatBackdrop",
  ]) {
    assert.match(indexSource, new RegExp(`id=["']${id}["']`));
  }
  assert.doesNotMatch(indexSource, /id=["']mobileMenuBtn["']/);
  assert.match(indexSource, /<div class="topnav-brand">\s*<img src="\/assets\/favicon\.svg"/);
  assert.match(indexSource, /class="mobile-bottom-nav"/);
  assert.match(indexSource, /class="customer-nav mobile-bottom-nav-btn[^"']*" data-cview="chat"/);
});

test("Qiniu Kimi K3 uses official metadata and output pricing", () => {
  assert.match(serverSource, /moonshotai\/kimi-k3/);
  assert.match(serverSource, /ratio\[model\] = 1\.4285714286/);
  assert.match(serverSource, /defaultCompletionRatio/);
  assert.match(serverSource, /ratio\[model\] = 5/);
  assert.match(serverSource, /1024K/);
  assert.match(serverSource, /MODEL_DATE[\s\S]*kimi-k3/);
});

test("mobile overlays are interactive and keep aria state in sync", () => {
  assert.doesNotMatch(appSource, /function toggleMobileNavigation\(\)/);
  assert.match(appSource, /function toggleMobileChatHistory\(\)/);
  assert.match(appSource, /mobileConversationBtn["']\)\?\.addEventListener\(["']click["'], toggleMobileChatHistory\)/);
  assert.match(appSource, /mobile-overlay-open/);
  assert.match(appSource, /mobile-preview-open/);
});

test("mobile chat hides reading and Word actions while keeping desktop markup", () => {
  assert.match(appSource, /class="msg-preview-btn msg-reading-btn"/);
  assert.match(
    styleSource + themeSource,
    /\.msg-reading-btn,[\s\S]*?data-artifact-type="docx"[\s\S]*?\.chat-task-result-badge[\s\S]*?display:\s*none\s*!important/,
  );
});

test("mobile assistant replies use a compact white conversation bubble", () => {
  assert.match(
    themeSource,
    /@media\s*\(max-width:\s*768px\)[\s\S]*?#customerApp #c-chat \.msg\.assistant \.bubble\s*\{[\s\S]*?background:\s*#fff;[\s\S]*?border:\s*1px solid #e5e9f1;[\s\S]*?border-radius:\s*12px;/,
  );
});

test("responsive rules preserve desktop defaults and adapt the phone workspace", () => {
  assert.match(styleSource, /\.topnav-drawer\s*\{\s*display:\s*contents;/);
  assert.match(styleSource, /\.mobile-view-label,[\s\S]*?\.mobile-chat-backdrop\s*\{\s*display:\s*none;/);
  assert.match(styleSource, /@media\s*\(max-width:\s*768px\)/);
  assert.match(styleSource, /--mobile-bottom-nav-h:\s*64px/);
  assert.match(styleSource, /min-height:\s*100dvh/);
  assert.match(styleSource, /env\(safe-area-inset-bottom\)/);
  assert.match(styleSource, /#customerApp\.mobile-nav-open \.topnav-drawer\s*\{\s*transform:\s*translateX\(0\)/);
  assert.match(styleSource, /#customerApp\.mobile-chat-history-open #c-chat \.chat-sidebar\s*\{\s*transform:\s*translateX\(0\)/);
  assert.match(styleSource, /#c-chat \.agent-preview-panel\s*\{[\s\S]*?position:\s*fixed/);
  assert.match(themeSource, /height:\s*calc\(100dvh - var\(--mobile-topbar-h\)\)/);
  assert.match(themeSource, /#customerApp\.customer-chat-active #c-chat \.chat-box\s*\{[\s\S]*?flex:\s*1 1 0/);
  assert.ok(
    themeSource.lastIndexOf("Mobile chat viewport correction")
      > themeSource.lastIndexOf("min-height: calc(100vh - 150px)"),
    "mobile height correction must remain after the theme's legacy phone rule",
  );
});

test("desktop collapsed navigation hides the displaced page heading", () => {
  assert.match(
    themeSource,
    /@media\s*\(min-width:\s*769px\)\s*\{[\s\S]*?#customerApp\.nav-collapsed \.portal-topbar > div\s*\{[\s\S]*?display:\s*none;/,
  );
});

test("mobile asset versions prevent stale desktop cache reuse", () => {
  assert.match(indexSource, /styles\.css\?v=usagemerged0730/);
  assert.match(indexSource, /siliconflow-inspired\.css\?v=integrated0820/);
  assert.match(indexSource, /app\.js\?v=integrated0820/);
});

test("capability cards use centered alternating geometric surfaces", () => {
  assert.match(
    themeSource,
    /\.login \.landing-card-grid\s*\{[\s\S]*?max-width:\s*1200px;[\s\S]*?margin-right:\s*auto;[\s\S]*?margin-left:\s*auto;/,
  );
  assert.match(themeSource, /border-radius:\s*24px/);
  assert.match(
    themeSource,
    /\.landing-card-grid \.landing-card:nth-child\(1\),[\s\S]*?\.landing-card-grid \.landing-card:nth-child\(4\)\s*\{[\s\S]*?linear-gradient\(145deg,\s*#3b3c4e[\s\S]*?--cap-pattern:\s*url\("data:image\/svg\+xml/,
  );
  assert.match(
    themeSource,
    /\.landing-card-grid \.landing-card:nth-child\(2\),[\s\S]*?\.landing-card-grid \.landing-card:nth-child\(3\)\s*\{[\s\S]*?linear-gradient\(145deg,\s*#f7f6ff[\s\S]*?--cap-pattern:\s*url\("data:image\/svg\+xml/,
  );
  assert.match(
    themeSource,
    /\.landing-card-grid \.landing-card::after\s*\{[\s\S]*?background-image:\s*var\(--cap-pattern\);[\s\S]*?background-size:\s*contain;[\s\S]*?mask-image:\s*none;[\s\S]*?mix-blend-mode:\s*normal;/,
  );
});

test("model vendor shelf exposes counts, capability tags and an accessible model entry", () => {
  assert.match(indexSource, /landing-model-heading/);
  assert.match(indexSource, /已接入 6 家模型厂商、16\+ 款主流模型/);
  assert.equal((indexSource.match(/class="landing-vendor-card"/g) || []).length, 6);
  assert.match(indexSource, /landing-vendor-count/);
  assert.match(indexSource, /Kimi<span class="landing-vendor-count">4 个模型<\/span><\/div><p>Kimi-K3 \/ Kimi-K2\.7-Code \/ K2\.6 \/ K2\.5/);
  assert.match(indexSource, /landing-vendor-tags/);
  assert.match(indexSource, /查看模型与价格/);
  assert.match(indexSource, /tabindex="0" role="button"/);
  assert.match(appSource, /\.landing-vendor-card\[data-target-view\]/);
  assert.match(appSource, /event\.key === "Enter" \|\| event\.key === " "/);
  assert.match(themeSource, /\.login #adv \.landing-vendor-card\s*\{[\s\S]*?min-height:\s*184px[\s\S]*?padding:\s*22px 88px 20px 24px/);
  assert.match(themeSource, /\.login #adv \.landing-vendor-tags\s*\{/);
});

test("why Yingbei showcase carries expanded value copy and responsive sizing", () => {
  assert.match(indexSource, /landing-why-heading/);
  assert.match(indexSource, /通过多渠道智能路由和健康检查/);
  assert.match(indexSource, /按模型分别统计输入、输出与缓存 Token/);
  assert.match(indexSource, /持续监控渠道延迟、成功率和错误率/);
  assert.match(indexSource, /API Key 独立隔离并支持模型白名单/);
  assert.match(themeSource, /\.login #adv2 \.landing-why-heading\s*\{/);
  assert.match(themeSource, /\.login #adv2 \.landing-adv-grid\s*\{[\s\S]*?height:\s*520px/);
  assert.match(themeSource, /article:nth-child\(1\) p,[\s\S]*?article:hover p\s*\{[\s\S]*?max-height:\s*150px/);
});

test("GLM-5.2 chat routes stay distinct in the model picker", () => {
  assert.match(appSource, /"z-ai\/glm-5\.2"[\s\S]*?label:\s*"glm-5\.2"/);
  assert.match(appSource, /"qiniu\/glm-5\.2-202607"[\s\S]*?label:\s*"glm-5\.2-202607"/);
  assert.match(appSource, /function chatModelDisplayName\(model\)/);
  assert.match(appSource, /function modelSquareKey\(model\)/);
  assert.match(appSource, /MODEL_SQUARE_PUBLISHED_MODELS/);
  assert.match(appSource, /okSet\.has\(m\.model_name\) \|\| MODEL_SQUARE_PUBLISHED_MODELS\.has\(m\.model_name\)/);
  assert.match(appSource, /"qiniu\/glm-5\.2":\s*"qiniu\/glm-5\.2-202607"/);
  assert.match(appSource, /chatModelDisplayName\(model\)/);
  assert.match(appSource, /chat-model-vendor/);
  assert.match(serverSource, /MODEL_META\["qiniu\/glm-5\.2-202607"\]/);
  assert.match(serverSource, /\[原厂版\]GLM-5\.2 是面向长任务时代的旗舰模型/);
  assert.match(serverSource, /SELECT models FROM channels WHERE status = 1/);
  assert.match(serverSource, /Object\.prototype\.hasOwnProperty\.call\(modelRatio, model\)/);
  assert.match(serverSource, /"qiniu\/glm-5\.2":\s*"qiniu\/glm-5\.2-202607"/);
});
