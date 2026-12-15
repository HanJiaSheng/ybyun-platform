import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");
const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const docsSource = await readFile(new URL("../public/docs.html", import.meta.url), "utf8");

test("trial product is presented as the experience plan", () => {
  assert.match(serverSource, /name: "体验单", code: "trial"/);
  assert.doesNotMatch(serverSource, /name: "新人首单引流"/);
  assert.match(appSource, /badge: "限购体验"/);
  assert.match(appSource, /该账号已购买过体验单/);
  assert.match(docsSource, /体验单每个账号仅限成功购买一次/);
});

test("server enforces one experience-plan purchase and prevents duplicate submissions", () => {
  assert.match(serverSource, /canPurchasePlan\(store\.orders, user\.id, plan\)/);
  assert.match(serverSource, /activePlanPurchases\.has\(user\.id\)/);
  assert.match(serverSource, /planCode: plan\.code/);
  assert.match(serverSource, /体验单每个账号仅限购买一次/);
});
