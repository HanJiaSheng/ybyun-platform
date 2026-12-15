import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [indexSource, appSource, themeSource] = await Promise.all([
  readFile(new URL("../public/index.html", import.meta.url), "utf8"),
  readFile(new URL("../public/app.js", import.meta.url), "utf8"),
  readFile(new URL("../public/siliconflow-inspired.css", import.meta.url), "utf8"),
]);

test("customer sidebar exposes a workbench entry backed by the home view", () => {
  assert.match(
    indexSource,
    /class="customer-nav active" data-cview="home">工作台<\/button>[\s\S]*?data-cview="square"/,
  );
  assert.match(appSource, /home:\s*\["工作台"/);
  assert.match(appSource, /node\.dataset\.cview === view/);
  assert.match(indexSource, /id="c-home" class="customer-view"/);
});

test("recharge navigation uses the same hover surface as sibling entries", () => {
  assert.match(
    themeSource,
    /\.customer-nav\.recharge-nav:hover:not\(\.active\)\s*\{[\s\S]*?color:\s*var\(--yb-ink\);[\s\S]*?background:\s*rgba\(255,255,255,.8\);[\s\S]*?border-color:\s*#e0e5ef;[\s\S]*?transform:\s*translateX\(2px\);/,
  );
  assert.doesNotMatch(
    themeSource,
    /#customerApp[^{}]*\.customer-nav\.recharge-nav:hover\s*\{/,
  );
});

test("all seven customer navigation accents use distinct semantic colors", () => {
  const accents = [...themeSource.matchAll(
    /\.customer-nav\[data-cview="([^"]+)"\]\s*\{\s*--nav-accent:\s*(#[0-9a-f]{6});\s*\}/gi,
  )].map((match) => ({ view: match[1], color: match[2].toLowerCase() }));

  assert.deepEqual(
    accents.map(({ view }) => view),
    ["home", "square", "agents", "chat", "usage", "account", "recharge"],
  );
  assert.equal(new Set(accents.map(({ color }) => color)).size, 7);
});
