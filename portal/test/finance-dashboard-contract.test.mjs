import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");
const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const htmlSource = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const adminHtmlSource = await readFile(new URL("../public/admin.html", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");

test("admin API exposes live finance monitoring backed by gateway logs", () => {
  assert.match(serverSource, /\/api\/admin\/finance-monitor/);
  assert.match(serverSource, /JSON_EXTRACT\(other, '\$\.cache_tokens'\)/);
  assert.match(serverSource, /buildFinanceMonitor/);
});

test("admin shell includes a first-class finance monitoring view", () => {
  assert.match(htmlSource, /data-view="finance-monitor"/);
  assert.match(htmlSource, /id="finance-monitor"/);
  assert.match(htmlSource, /id="financeTrendChart"/);
  assert.match(adminHtmlSource, /data-view="finance-monitor"/);
  assert.match(adminHtmlSource, /id="finance-monitor"/);
  assert.match(cssSource, /\.finance-monitor/);
});

test("finance view loads on navigation and refreshes every thirty seconds", () => {
  assert.match(appSource, /async function loadFinanceMonitor/);
  assert.match(appSource, /function renderFinanceMonitor/);
  assert.match(appSource, /setInterval\([^;]*30_000/s);
  assert.match(appSource, /view === "finance-monitor"/);
});

test("client and admin billing surfaces state that completion includes reasoning", () => {
  assert.match(appSource, /输出 Token（含思考）/);
  assert.match(appSource, /输出（含思考）/);
  assert.match(htmlSource, /输出（含思考）与缓存复用/);
  assert.match(adminHtmlSource, /输出（含思考）与缓存复用/);
  assert.match(serverSource, /输出 Token（含思考）/);
  assert.match(serverSource, /总 Token（含思考）/);
});
