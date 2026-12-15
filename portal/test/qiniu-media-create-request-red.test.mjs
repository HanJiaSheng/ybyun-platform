import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const serverSource = await readFile(new URL("server.js", root), "utf8");

function extractMediaRequestFunction() {
  const match = serverSource.match(
    /async function qiniuMediaRequest[\s\S]*?\r?\n}(?=\r?\n\r?\nfunction mediaTaskPublic)/,
  );
  assert.ok(match, "qiniuMediaRequest must remain available for media provider calls");
  return match[0];
}

function extractCreateCallOptions(pathname) {
  const escapedPathname = pathname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = serverSource.match(
    new RegExp(
      `await qiniuMediaRequest\\(upstream,\\s*"${escapedPathname}",\\s*([\\s\\S]*?\\})\\s*\\);`,
    ),
  );
  assert.ok(match, `media create route must call ${pathname}`);
  return match[1].trim();
}

function evaluateCreateCallOptions(expression, bindings) {
  const names = Object.keys(bindings);
  const values = Object.values(bindings);
  return Function(...names, `"use strict"; return (${expression});`)(...values);
}

async function captureProviderRequest(requestOptions) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "provider-task-1" }),
    };
  };
  const AbortSignal = { timeout: () => undefined };
  const qiniuMediaRequest = Function(
    "fetch",
    "AbortSignal",
    "QNAIGC_TIMEOUT_MS",
    "qiniuHttpFailureOutcome",
    "qiniuApplicationError",
    `${extractMediaRequestFunction()}; return qiniuMediaRequest;`,
  )(
    fetch,
    AbortSignal,
    30_000,
    () => "unknown",
    () => new Error("unexpected application error"),
  );

  await qiniuMediaRequest(
    { baseUrl: "https://api.qnaigc.com/v1", apiKey: "test-key" },
    "/create",
    requestOptions,
  );

  assert.equal(calls.length, 1, "one provider request should be issued");
  return calls[0].options;
}

test("Kling image creation sends a JSON POST body with the upstream model parameters", async () => {
  const reference = "https://cdn.example.com/reference.png";
  const requestOptions = evaluateCreateCallOptions(
    extractCreateCallOptions("/images/generations"),
    {
      model: { upstreamModel: "kling-v2-1" },
      prompt: "a lighthouse at sunset",
      size: "1024x1024",
      reference,
    },
  );
  const options = await captureProviderRequest(requestOptions);

  assert.deepEqual(
    {
      method: options.method,
      contentType: options.headers?.["content-type"],
      body: options.body ? JSON.parse(options.body) : null,
    },
    {
      method: "POST",
      contentType: "application/json",
      body: {
        model: "kling-v2-1",
        prompt: "a lighthouse at sunset",
        n: 1,
        size: "1024x1024",
        image: reference,
      },
    },
  );
});

test("Kling video creation sends a JSON POST body with the upstream model parameters", async () => {
  const reference = "https://cdn.example.com/first-frame.png";
  const requestOptions = evaluateCreateCallOptions(
    extractCreateCallOptions("/videos"),
    {
      model: { upstreamModel: "kling-video-o1" },
      prompt: "a paper plane flying through clouds",
      seconds: "10",
      size: "1920x1080",
      mode: "pro",
      reference,
    },
  );
  const options = await captureProviderRequest(requestOptions);

  assert.deepEqual(
    {
      method: options.method,
      contentType: options.headers?.["content-type"],
      body: options.body ? JSON.parse(options.body) : null,
    },
    {
      method: "POST",
      contentType: "application/json",
      body: {
        model: "kling-video-o1",
        prompt: "a paper plane flying through clouds",
        seconds: "10",
        size: "1920x1080",
        mode: "pro",
        image_list: [{ image: reference }],
      },
    },
  );
});
