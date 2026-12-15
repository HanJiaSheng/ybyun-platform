import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const source = await readFile(new URL("server.js", root), "utf8");
const app = await readFile(new URL("public/app.js", root), "utf8");
const html = await readFile(new URL("public/index.html", root), "utf8");
const compose = await readFile(new URL("../docker-compose.yml", root), "utf8");

test("server exposes authenticated Kling media config and task routes", () => {
  assert.match(source, /QNAIGC_MEDIA_API_KEY/);
  assert.match(source, /kling-v2-1/);
  assert.match(source, /kling-video-o1/);
  assert.match(source, /\/api\/customer\/media\/config/);
  assert.match(source, /\/api\/customer\/media\/images/);
  assert.match(source, /\/api\/customer\/media\/videos/);
  assert.match(source, /mediaRateLimiter/);
  assert.match(source, /normalizeMediaBilling/);
  assert.match(source, /reserveMediaCharge/);
  assert.match(source, /settleMediaBilling/);
  assert.match(source, /markMediaBillingReview/);
  assert.match(source, /QINIU_EXPLICIT_REJECTION_HTTP_STATUSES/);
  assert.match(source, /400,\s*401,\s*402,\s*403/);
  assert.match(source, /qiniuHttpFailureOutcome\(response\.status\)/);
  assert.doesNotMatch(source, /response\.status >= 400 && response\.status < 500 \? "rejected"/);
  assert.match(source, /source: "qiniu-media"/);
  assert.match(source, /billingReady/);
  assert.match(source, /QINIU_KLING_IMAGE_PRICE_CNY = 0\.1/);
  assert.match(source, /QINIU_KLING_O1_STANDARD_PRICE_CNY = 0\.6/);
  assert.match(source, /QINIU_KLING_O1_PRO_PRICE_CNY = 0\.8/);
  assert.match(source, /QINIU_MEDIA_QUOTA_PER_USD = 500000/);
  assert.match(source, /QNAIGC_MEDIA_USD_CNY_RATE/);
  assert.match(source, /mediaBillingSource/);
  assert.match(source, /item\.userId === user\.id/);
  assert.match(source, /allowBase64: false/);
  assert.match(source, /image_list: \[\{ image: reference \}\]/);
  assert.match(source, /1080x1080/);
  assert.match(source, /1024x1792/);
});

test("customer media workspace provides image/video forms and result surfaces", () => {
  assert.match(html, /id="c-media"/);
  assert.match(html, /id="mediaImageForm"/);
  assert.match(html, /id="mediaVideoForm"/);
  assert.match(html, /data-media-tab="image"/);
  assert.match(html, /data-media-tab="video"/);
  assert.match(html, /id="mediaVideoResult"/);
  assert.match(html, /必须填写可公开访问的图片 URL/);
});

test("frontend loads media config, polls async tasks and renders media", () => {
  assert.match(app, /\/api\/customer\/media\/config/);
  assert.match(app, /pollMedia\(kind, result\.taskId, ui\)/);
  assert.match(app, /<video src=/);
  assert.match(app, /FileReader/);
  assert.match(app, /媒体价格尚未配置/);
  assert.match(app, /makeClientRequestId\(`media-\$\{kind\}`\)/);
  assert.match(app, /dataset\.mediaRequestId/);
});

test("media submissions use a durable request id and reject id reuse with changed inputs", async () => {
  const {
    buildMediaRequestFingerprint,
    findMediaRequest,
    normalizeMediaRequestId,
    tryClaimMediaTask,
    releaseMediaTask,
  } = await import("../lib/media-idempotency.mjs");

  const requestId = normalizeMediaRequestId("media-image_12345678");
  const payload = {
    kind: "image",
    model: "qiniu/kling-v2-1-image",
    prompt: "a lighthouse",
    size: "1024x1024",
    reference: null,
  };
  const fingerprint = buildMediaRequestFingerprint(payload);
  const task = {
    id: "media_1",
    userId: "user_1",
    kind: "image",
    clientRequestId: requestId,
    requestFingerprint: fingerprint,
  };

  assert.equal(
    findMediaRequest([task], {
      userId: "user_1",
      kind: "image",
      clientRequestId: requestId,
      requestFingerprint: fingerprint,
    }).task,
    task,
  );
  assert.equal(
    findMediaRequest([task], {
      userId: "user_1",
      kind: "image",
      clientRequestId: requestId,
      requestFingerprint: buildMediaRequestFingerprint({ ...payload, prompt: "different" }),
    }).conflict,
    true,
  );
  assert.throws(() => normalizeMediaRequestId("short"), /request id/i);

  const active = new Set();
  assert.equal(tryClaimMediaTask(active, task.id), true);
  assert.equal(tryClaimMediaTask(active, task.id), false);
  releaseMediaTask(active, task.id);
  assert.equal(tryClaimMediaTask(active, task.id), true);
});

test("model square exposes media routes without embedded creation actions", () => {
  assert.match(source, /function appendPublicMediaPricing/);
  assert.match(source, /qiniu\/kling-v2-1-image/);
  assert.match(source, /qiniu\/kling-video-o1/);
  assert.match(app, /MODEL_SQUARE_PUBLISHED_MODELS/);
  assert.doesNotMatch(app, /data-model-media-open/);
  assert.doesNotMatch(app, /class="ms-media-action"/);
  assert.match(app, /Kling V2\.1 图片/);
  assert.doesNotMatch(source, /if \(!getQiniuMediaUpstream\(\)\) return rows/);
  assert.match(source, /media_enabled: mediaEnabled/);
  assert.match(source, /function withPublicMediaPricing/);
  assert.match(source, /mediaById\.set\(source\.upstreamModel, publicItem\)/);
  assert.match(source, /models: appendPublicMediaPricing\(\[\], store\)/);
});

test("chat page has separate image and video creation dialogs", () => {
  assert.match(html, /id="openChatImageDialog"/);
  assert.match(html, /id="openChatVideoDialog"/);
  assert.match(html, /id="chatImageDialog"/);
  assert.match(html, /id="chatVideoDialog"/);
  assert.match(html, /id="chatImageForm"/);
  assert.match(html, /id="chatVideoForm"/);
  assert.match(app, /function wireChatMediaUi/);
  assert.match(app, /function submitMediaJob/);
});

test("built-in media catalog is migrated into the persistent store and cannot be dropped by model sync", () => {
  assert.match(source, /const MEDIA_CATALOG_VERSION = 1/);
  assert.match(source, /function normalizeMediaCatalog/);
  assert.match(source, /function mediaCatalogModels/);
  assert.match(source, /store\.meta\.mediaCatalog = normalizeMediaCatalog\(store\.meta\.mediaCatalog\)/);
  assert.match(source, /store\.meta\.mediaCatalogVersion = MEDIA_CATALOG_VERSION/);
  assert.match(source, /mediaCatalogModels\(store\)\.find/);
  assert.match(source, /media_enabled: mediaEnabled && item\.enabled !== false/);
});

test("portal container and admin static site share the same mounted release files", () => {
  assert.match(compose, /\.\/portal\/server\.js:\/app\/server\.js:ro/);
  assert.match(compose, /\.\/portal\/lib:\/app\/lib:ro/);
  assert.match(compose, /\.\/portal\/public:\/app\/public:ro/);
  assert.match(compose, /\.\/portal\/public:\/usr\/share\/nginx\/html:ro/);
  assert.match(compose, /\.\/tool-gateway\/src:\/app\/src:ro/);
});

test("model square exposes converted media price metadata with compact card sizing", async () => {
  assert.match(source, /pricingReferenceLabel/);
  assert.match(source, /pricingProLabel/);
  assert.match(app, /ms-media-hover-reference/);
  assert.match(app, /ms-media-pro/);
  assert.match(app, /pricing_reference_label/);
  assert.match(app, /pricing_pro_label/);
  assert.match(app, /ms-media-price[\s\S]*pricing_reference_label/);
  assert.match(app, /ms-media-price-stack/);
  assert.match(app, /ms-media-desc-full-media/);
  assert.match(app, /ms-media-date/);
  assert.match(app, /ms-media-hover-date/);
  assert.match(app, /tabindex="0" aria-label=/);
  const styles = await readFile(new URL("public/styles.css", root), "utf8");
  assert.match(styles, /\.ms-vendor-grid[\s\S]*grid-auto-rows: auto[\s\S]*align-items: stretch/);
  assert.match(styles, /\.ms-card[\s\S]*height: 100%[\s\S]*min-height: 0/);
  assert.match(styles, /\.ms-price[\s\S]*margin-top: 8px/);
  const theme = await readFile(new URL("public/siliconflow-inspired.css", root), "utf8");
  assert.match(theme, /\.ms-card-media[\s\S]*height: auto[\s\S]*min-height: 190px[\s\S]*align-self: stretch/);
  assert.match(theme, /\.ms-card-media \.ms-media-date[\s\S]*margin-top:\s*0/);
  assert.doesNotMatch(theme, /\.ms-media-action/);
  assert.match(theme, /\.ms-card-media \.ms-media-meta[\s\S]*border-top: 1px dashed/);
  assert.match(theme, /\.ms-card-media:hover \.ms-media-desc-full-media/);
  assert.match(theme, /\.ms-card-media:focus \.ms-media-desc-full-media/);
  assert.match(theme, /\.ms-media-desc-full-media \.ms-media-features \{ display: flex/);
});
