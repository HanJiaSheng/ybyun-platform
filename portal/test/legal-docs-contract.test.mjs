import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const purchaseGuide = await readFile(new URL("../public/package-purchase-guide.html", import.meta.url), "utf8");
const balanceRules = await readFile(new URL("../public/balance-payment-rules.html", import.meta.url), "utf8");
const legalCss = await readFile(new URL("../public/legal.css", import.meta.url), "utf8");

test("plan agreement links to both legal documents without leaving the purchase view", () => {
  assert.match(appSource, /href="\/package-purchase-guide\.html" target="_blank" rel="noopener noreferrer"/);
  assert.match(appSource, /href="\/balance-payment-rules\.html" target="_blank" rel="noopener noreferrer"/);
  assert.match(appSource, /《套餐购买说明》/);
  assert.match(appSource, /《余额支付规则》/);
});

test("package purchase guide covers transaction, accounting and after-sales rules", () => {
  for (const heading of ["套餐信息与成交依据", "购买流程与到账", "Token 额度与计费", "订单、取消与售后", "发票与交易凭证"]) {
    assert.match(purchaseGuide, new RegExp(heading));
  }
  assert.match(purchaseGuide, /href="\/balance-payment-rules\.html"/);
  assert.match(purchaseGuide, /输出 Token 已包含隐藏思考/);
  assert.match(purchaseGuide, /每一轮模型请求分别计费/);
});

test("balance payment rules distinguish wallet balance from token quota", () => {
  for (const heading of ["账户余额的定义", "充值、支付渠道与入账", "套餐支付与扣款顺序", "账户余额与 Token 额度的区别", "退款、提现与转让"]) {
    assert.match(balanceRules, new RegExp(heading));
  }
  assert.match(balanceRules, /href="\/package-purchase-guide\.html"/);
});

test("legal documents provide responsive and reduced-motion styles", () => {
  assert.match(legalCss, /@media \(max-width: 820px\)/);
  assert.match(legalCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(legalCss, /\.legal-toc/);
});
