import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  normalizeSupportFeedbackInput,
  normalizeSupportTicketInput,
  normalizeSupportTranscript,
} from "../lib/support.mjs";

const [indexSource, appSource, supportSource, themeSource, serverSource] = await Promise.all([
  readFile(new URL("../public/index.html", import.meta.url), "utf8"),
  readFile(new URL("../public/app.js", import.meta.url), "utf8"),
  readFile(new URL("../public/support.js", import.meta.url), "utf8"),
  readFile(new URL("../public/siliconflow-inspired.css", import.meta.url), "utf8"),
  readFile(new URL("../server.js", import.meta.url), "utf8"),
]);

test("support MVP exposes launcher, dialog, FAQ and ticket surfaces", () => {
  for (const id of [
    "supportLauncher",
    "supportPanel",
    "supportMessages",
    "supportQuickQuestions",
    "supportChatForm",
    "supportTicketForm",
  ]) {
    assert.match(indexSource, new RegExp(`id=["']${id}["']`));
  }
  assert.match(indexSource, /support\.js\?v=integrated8470c44/);
  assert.ok(indexSource.indexOf("support.js?v=integrated8470c44") < indexSource.indexOf("app.js?v=integrated0820"));
  assert.match(supportSource, /name:\s*"盈倍云智能客服"/);
  assert.match(supportSource, /mode:\s*"faq"/);
  assert.match(supportSource, /quickQuestions/);
  assert.match(supportSource, /function resolve\(query,\s*knowledgeEntries = faqs\)/);
});

test("support conversation persists locally and submits feedback and tickets", () => {
  assert.match(appSource, /ybyun_support_conversation_v1_/);
  assert.match(appSource, /localStorage\.setItem\(supportStorageKey\(\)/);
  assert.match(appSource, /\/api\/customer\/support\/feedback/);
  assert.match(appSource, /\/api\/customer\/support\/tickets/);
  assert.match(serverSource, /store\.supportTickets \|\|= \[\]/);
  assert.match(serverSource, /store\.supportFeedback \|\|= \[\]/);
  assert.match(serverSource, /supportTicketRateLimiter/);
});

test("support ticket and feedback inputs are bounded and normalized", () => {
  assert.throws(() => normalizeSupportTicketInput({ message: "短" }), /至少填写 5 个字/);
  const transcript = normalizeSupportTranscript(
    Array.from({ length: 20 }, (_, index) => ({ role: index % 2 ? "user" : "assistant", text: `消息${index}` })),
  );
  assert.equal(transcript.length, 12);
  const ticket = normalizeSupportTicketInput({
    category: "billing",
    message: "充值后余额没有到账",
    transcript,
  });
  assert.equal(ticket.category, "billing");
  assert.equal(ticket.transcript.length, 12);
  assert.deepEqual(normalizeSupportFeedbackInput({ rating: "up", faqId: "recharge" }).rating, "up");
  assert.throws(() => normalizeSupportFeedbackInput({ rating: "maybe" }), /无效的评价/);
});

test("support widget has desktop and mobile-safe positioning", () => {
  assert.match(themeSource, /#customerApp \.support-widget\s*\{[\s\S]*?position:\s*fixed/);
  assert.match(themeSource, /#customerApp \.support-panel\s*\{[\s\S]*?width:\s*min\(390px/);
  assert.match(
    themeSource,
    /@media\s*\(max-width:\s*768px\)[\s\S]*?#customerApp \.support-panel\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?inset:/,
  );
  assert.match(themeSource, /var\(--mobile-bottom-nav-h\)/);
});

test("support launcher is draggable, edge-snapped and remembers its position", () => {
  assert.match(indexSource, /可拖动调整位置/);
  assert.match(appSource, /ybyun_support_launcher_position_v1_/);
  assert.match(appSource, /addEventListener\("pointermove"/);
  assert.match(appSource, /setPointerCapture/);
  assert.match(appSource, /side = rect\.left \+ \(rect\.width \/ 2\)/);
  assert.match(appSource, /positionSupportPanel/);
  assert.match(themeSource, /touch-action:\s*none/);
  assert.match(themeSource, /\.support-widget\.dragging/);
});

test("support launcher and human-support wording stay visually concise", () => {
  assert.doesNotMatch(indexSource, /title="拖动调整位置/);
  assert.doesNotMatch(indexSource, /在线解答/);
  assert.doesNotMatch(indexSource, /在线服务/);
  assert.match(indexSource, /仍未解决？联系人工客服/);
  assert.match(indexSource, /发送给人工客服/);
  assert.doesNotMatch(themeSource, /\.support-launcher::after\s*\{/);
  assert.match(themeSource, /#customerApp \.support-launcher\s*\{[\s\S]*?min-height:\s*54px/);
  assert.match(themeSource, /#customerApp \.support-launcher-mark\s*\{[\s\S]*?flex:\s*0 0 40px/);
  assert.match(themeSource, /@media \(max-width: 768px\)[\s\S]*?#customerApp \.support-launcher\s*\{[\s\S]*?min-height:\s*50px/);
  assert.match(themeSource, /#customerApp \.support-panel\s*\{[\s\S]*?border:\s*0;/);
});
