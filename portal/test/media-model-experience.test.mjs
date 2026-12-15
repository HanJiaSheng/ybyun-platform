import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");

test("Seedance exposes Ark-specific capabilities without Kling quality tiers", () => {
  assert.match(server, /const SEEDANCE_VIDEO_SECONDS = Object\.freeze\(\["5", "10", "15", "20", "30"\]\)/);
  assert.match(server, /"ark\/seedance-2-5-video"[\s\S]+?providerLabel: "Ark · Seedance"[\s\S]+?capabilities: \["文生视频", "图生视频", "音画同生", "最长 30 秒"\][\s\S]+?seconds: SEEDANCE_VIDEO_SECONDS[\s\S]+?qualityModes: \[\]/);
  assert.match(server, /isArk \? "Ark 独立按秒结算（无质量档）"/);
  assert.match(server, /火山方舟 Ark 参考价 720P 约/);
  assert.match(server, /pricingProLabel: item\.kind === "video" && !isArk && quote\.configured/);
});

test("Kling O1 retains its original sizes, durations and standard/Pro behavior", () => {
  assert.match(server, /const MEDIA_VIDEO_SECONDS = Object\.freeze\(\["5", "10"\]\)/);
  assert.match(server, /"qiniu\/kling-video-o1"[\s\S]+?sizes: MEDIA_VIDEO_SIZES[\s\S]+?seconds: MEDIA_VIDEO_SECONDS[\s\S]+?value: "std", label: "标准"[\s\S]+?value: "pro", label: "高清 Pro"/);
  assert.match(server, /mode === "pro" \? billing\.videoProMultiplier : 1/);
  assert.match(server, /七牛官方参考价[^\n]+Pro/);
});

test("media availability and validation are resolved per selected provider/model", () => {
  assert.match(server, /channelEnabled = isArk \? Boolean\(getArkMediaUpstream\(\)\) : Boolean\(getQiniuMediaUpstream\(\)\)/);
  assert.match(server, /unavailableMessage: `\$\{item\.channelLabel[^\n]+通道暂未配置/);
  assert.match(server, /media_enabled: item\.channelEnabled && item\.enabled !== false/);
  assert.match(server, /const modelSizes = \(model\.sizes \|\| MEDIA_VIDEO_SIZES\)/);
  assert.match(server, /const modelSeconds = \(model\.seconds \|\| MEDIA_VIDEO_SECONDS\)/);
  assert.match(server, /const modelQualityModes = \(model\.qualityModes \|\| \[\]\)/);
});

test("both video UIs render selected-model metadata and hide empty quality tiers", () => {
  for (const id of [
    "mediaVideoDescription", "mediaVideoCapabilities", "mediaVideoQualityField",
    "chatVideoDescription", "chatVideoCapabilities", "chatVideoQualityField",
  ]) assert.match(html, new RegExp(`id="${id}"`));

  assert.doesNotMatch(html, /id="(?:mediaVideoPrice|chatVideoPrice)"/);

  assert.match(app, /replaceMediaSelectOptions\(\$\(ui\.size\), model\.sizes \|\| \[\]\)/);
  assert.match(app, /replaceMediaSelectOptions\(\$\(ui\.seconds\), model\.seconds \|\| \[\]\)/);
  assert.match(app, /qualityField\.hidden = !hasQualityModes/);
  assert.doesNotMatch(app, /price:\s*"#(?:mediaVideoPrice|chatVideoPrice)"/);
  assert.doesNotMatch(app, /setText\(ui\.price,/);
  assert.match(app, /model\.channelEnabled === false[\s\S]+model\.unavailableMessage/);
  assert.doesNotMatch(app, /if \(!state\.mediaEnabled\)[^\n]+可灵通道暂未配置/);
  assert.match(app, /mode: selectedModel\?\.qualityModes\?\.length \? \$\("#mediaVideoMode"\)\.value : undefined/);
  assert.match(app, /mode: selectedModel\?\.qualityModes\?\.length \? \$\("#chatVideoMode"\)\.value : undefined/);
});
