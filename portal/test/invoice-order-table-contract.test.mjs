import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const stylesSource = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");

test("invoice order selector renders order numbers in a dedicated column", () => {
  assert.match(
    appSource,
    /<th>订单 \/ 套餐<\/th><th class="inv-order-number-head">订单号<\/th><th>金额<\/th>/,
  );
  assert.match(appSource, /<td>\$\{escapeHtml\(label\)\}<\/td>/);
  assert.match(
    appSource,
    /<td class="inv-order-id">\$\{escapeHtml\(order\.id\)\}<\/td>/,
  );
  assert.doesNotMatch(
    appSource,
    /<td>\$\{escapeHtml\(label\)\}<div class="muted">\$\{escapeHtml\(order\.id\)\}<\/div><\/td>/,
  );
});

test("invoice order number column stays readable without wrapping", () => {
  assert.match(stylesSource, /\.inv-order-table \.inv-order-number-head\s*\{[^}]*min-width:\s*\d+px;/s);
  assert.match(stylesSource, /\.inv-order-table \.inv-order-id\s*\{[^}]*white-space:\s*nowrap;/s);
  assert.match(stylesSource, /\.inv-order-table \.inv-order-id\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/s);
});
