import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  DEFAULT_SUPPORT_KNOWLEDGE,
  SUPPORT_KNOWLEDGE_CATEGORY_LABELS,
  SUPPORT_KNOWLEDGE_SEED_VERSION,
  SUPPORT_KNOWLEDGE_STATUS_LABELS,
  SUPPORT_KNOWLEDGE_VISIBILITY_LABELS,
  answerSupportAccountQuestion,
  buildSupportAccountSnapshot,
  migrateSupportKnowledgeBase,
  normalizeSupportFeedbackInput,
  normalizeSupportKnowledgeBase,
  normalizeSupportKnowledgeEntry,
  normalizeSupportTicketAdminInput,
  normalizeSupportUnmatchedQuestion,
  publicSupportKnowledgeEntry,
  seedSupportKnowledgeBase,
} from "../lib/support.mjs";

const [adminSource, indexSource, appSource, supportSource, themeSource, serverSource] = await Promise.all([
  readFile(new URL("../public/admin.html", import.meta.url), "utf8"),
  readFile(new URL("../public/index.html", import.meta.url), "utf8"),
  readFile(new URL("../public/app.js", import.meta.url), "utf8"),
  readFile(new URL("../public/support.js", import.meta.url), "utf8"),
  readFile(new URL("../public/siliconflow-inspired.css", import.meta.url), "utf8"),
  readFile(new URL("../server.js", import.meta.url), "utf8"),
]);

test("platform support knowledge ships with broad, structured initial coverage", () => {
  assert.ok(DEFAULT_SUPPORT_KNOWLEDGE.length >= 30);
  const seeded = seedSupportKnowledgeBase("2026-07-24T00:00:00.000Z");
  assert.equal(seeded.length, DEFAULT_SUPPORT_KNOWLEDGE.length);
  assert.ok(seeded.every((entry) => entry.status === "active" && entry.question && entry.answer));
  assert.ok(seeded.every((entry) => entry.visibility === "customer"));
  assert.ok(seeded.some((entry) => entry.quick));
  assert.ok(seeded.some((entry) => entry.handoff));
  for (const category of ["models", "files", "billing", "api", "troubleshooting", "human"]) {
    assert.ok(seeded.some((entry) => entry.category === category), `missing ${category}`);
    assert.ok(SUPPORT_KNOWLEDGE_CATEGORY_LABELS[category]);
  }
});

test("documentation knowledge migrates once without overwriting managed entries", () => {
  const existing = normalizeSupportKnowledgeBase(DEFAULT_SUPPORT_KNOWLEDGE.slice(0, 16));
  existing[0].answer = "管理员已经修改的介绍";
  const migrated = migrateSupportKnowledgeBase(existing, 1, "2026-07-27T00:00:00.000Z");
  assert.equal(migrated.length, DEFAULT_SUPPORT_KNOWLEDGE.length);
  assert.equal(migrated.find((entry) => entry.id === "support_kb_platform_intro")?.answer, "管理员已经修改的介绍");
  assert.ok(migrated.some((entry) => entry.id === "support_kb_api_base_urls"));
  assert.ok(migrated.some((entry) => entry.id === "support_kb_anthropic_protocol"));
  assert.ok(migrated.some((entry) => entry.id === "support_kb_api_errors"));
  assert.equal(migrateSupportKnowledgeBase(migrated, SUPPORT_KNOWLEDGE_SEED_VERSION).length, migrated.length);
  assert.match(serverSource, /supportKnowledgeSeedVersion/);
  assert.match(serverSource, /migrateSupportKnowledgeBase/);
});

test("account support queries are scoped, masked and never expose secrets", () => {
  const snapshot = buildSupportAccountSnapshot({
    id: "user_1",
    name: "测试用户",
    email: "tester@example.com",
    status: "active",
    walletBalance: 12.5,
    packageCredits: 1000,
    usedCredits: 240,
    balance: 760,
    passwordHash: "must-not-appear",
    apiKeys: [
      { id: "key_1", status: "active", keyHash: "secret-hash" },
      { id: "key_2", status: "revoked", keyHash: "secret-hash-2" },
    ],
  }, {
    usage: [
      { userId: "user_1", cost: 120, model: "GLM-5.2", createdAt: "2026-07-27T08:00:00.000Z" },
    ],
    orders: [{ userId: "user_1", status: "paid", planName: "Pro", amount: 199, createdAt: "2026-07-26T08:00:00.000Z" }],
    invoices: [{ userId: "user_1", status: "pending" }],
  });
  assert.equal(snapshot.profile.email, "te***@example.com");
  assert.equal(snapshot.balance.remainingTokens, 760);
  assert.equal(snapshot.apiKeys.active, 1);
  assert.equal(snapshot.orders.paid, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /passwordHash|secret-hash/);
  const balance = answerSupportAccountQuestion("查询我的余额和剩余 Token", snapshot);
  assert.match(balance.answer, /¥12\.5/);
  assert.match(balance.answer, /760 Token/);
  const keys = answerSupportAccountQuestion("我的 API Key 有几个？", snapshot);
  assert.match(keys.answer, /1 个处于启用状态/);
  assert.doesNotMatch(keys.answer, /secret-hash|key_1/);
  const privateFeedback = normalizeSupportFeedbackInput({
    rating: "up",
    faqId: "account_balance",
    question: "我的余额",
    answer: "余额为 ¥12.5",
  });
  assert.equal(privateFeedback.sensitive, true);
  assert.equal(privateFeedback.question, "");
  assert.equal(privateFeedback.answer, "");
  assert.equal(answerSupportAccountQuestion("如何选择模型？", snapshot), null);
  assert.match(serverSource, /\/api\/customer\/support\/account-query/);
  assert.match(serverSource, /supportAccountRateLimiter/);
  assert.match(appSource, /isAccountQuery/);
  assert.match(appSource, /account-query/);
  assert.match(appSource, /!item\.sensitive/);
  assert.match(supportSource, /function isAccountQuery/);
});

test("knowledge entries are validated, bounded and safe for customer delivery", () => {
  const entry = normalizeSupportKnowledgeEntry({
    id: "kb_test",
    category: "api",
    question: " 如何创建 API Key？ ",
    answer: "进入账户中心创建。",
    keywords: "API Key，密钥，密钥",
    priority: 1200,
    quick: true,
    status: "active",
  }, { requireContent: true });
  assert.equal(entry.question, "如何创建 API Key？");
  assert.deepEqual(entry.keywords, ["API Key", "密钥"]);
  assert.equal(entry.priority, 999);
  assert.equal(publicSupportKnowledgeEntry(entry).status, undefined);
  const internal = normalizeSupportKnowledgeEntry({
    id: "internal-test",
    category: "troubleshooting",
    visibility: "internal",
    question: "内部排障信息",
    answer: "仅后台查看",
    quick: true,
  }, { requireContent: true });
  assert.equal(internal.visibility, "internal");
  assert.equal(internal.quick, false);
  assert.equal(SUPPORT_KNOWLEDGE_VISIBILITY_LABELS.internal, "仅后台内部");
  assert.deepEqual(normalizeSupportKnowledgeBase([]), []);
  assert.throws(() => normalizeSupportKnowledgeEntry({ answer: "答案" }, { requireContent: true }), /标准问题/);
});

test("admin portal exposes a styled intelligent-support management workspace", () => {
  for (const source of [adminSource, indexSource]) {
    assert.match(source, /data-view="support-mgr"/);
    assert.match(source, /id="support-mgr"/);
    assert.match(source, /id="supportKbRows"/);
    assert.match(source, /id="supportKbForm"/);
    assert.match(source, /id="supportKbVisibilityFilter"/);
    assert.match(source, /name="visibility"/);
    assert.match(source, /id="supportFeedbackRows"/);
    assert.match(source, /id="supportRequestRows"/);
  }
  assert.match(appSource, /async function loadAdminSupport/);
  assert.match(appSource, /function renderAdminSupport/);
  assert.match(appSource, /\/api\/admin\/support\/knowledge/);
  assert.match(appSource, /support-visibility-pill/);
  assert.match(themeSource, /#adminApp \.support-admin-metrics/);
  assert.match(themeSource, /#adminApp \.support-visibility-pill/);
  assert.match(themeSource, /#adminApp \.support-kb-modal/);
});

test("customer knowledge automatically syncs and future replies use server entries", () => {
  assert.match(serverSource, /\/api\/customer\/support\/knowledge/);
  assert.match(serverSource, /entry\.visibility === "customer"/);
  assert.match(serverSource, /supportKnowledgeVersion/);
  assert.match(appSource, /async function refreshSupportKnowledge/);
  assert.match(appSource, /setInterval\(\(\) => refreshSupportKnowledge\(\), 60_000\)/);
  assert.match(appSource, /YbySupport\?\.resolve\(question, supportKnowledgeEntries\)/);
  assert.match(supportSource, /function resolve\(query, knowledgeEntries = faqs\)/);
});

test("feedback endpoint has compatibility fallback and pale-blue SVG controls", () => {
  assert.match(serverSource, /\/api\/customer\/support-feedback/);
  assert.match(appSource, /error\.status !== 404/);
  assert.match(appSource, /supportRatingIcon/);
  assert.doesNotMatch(appSource, />👍<|>👎</);
  assert.match(themeSource, /background:\s*rgba\(222,\s*239,\s*255,\s*\.58\)/);
  assert.match(themeSource, /\.support-message-actions button svg/);
});

test("support management includes publishing, rollback, unmatched analytics and ticket workflow", () => {
  assert.equal(normalizeSupportKnowledgeEntry({ question: "问题", answer: "答案", status: "active" }).status, "published");
  assert.equal(normalizeSupportKnowledgeEntry({ question: "问题", answer: "答案", status: "review" }).status, "review");
  assert.equal(SUPPORT_KNOWLEDGE_STATUS_LABELS.published, "已发布");
  assert.equal(normalizeSupportUnmatchedQuestion({ id: "u1", question: "未知问题", count: 3 }).count, 3);
  assert.deepEqual(normalizeSupportTicketAdminInput({ status: "waiting_user", priority: "urgent", assignee: "客服 A" }).status, "waiting_user");
  for (const source of [adminSource, indexSource]) {
    assert.match(source, /id="supportKbStatusFilter"/);
    assert.match(source, /id="supportUnmatchedRows"/);
    assert.match(source, /id="supportVersionOverlay"/);
    assert.match(source, /id="supportTicketAdminForm"/);
  }
  assert.match(serverSource, /supportKnowledgeHistory/);
  assert.match(serverSource, /\/workflow/);
  assert.match(serverSource, /\/rollback/);
  assert.match(serverSource, /\/api\/customer\/support\/unmatched/);
  assert.match(serverSource, /\/api\/customer\/support\/tickets/);
  assert.match(appSource, /data-support-convert/);
  assert.match(appSource, /loadCustomerSupportTickets/);
});
