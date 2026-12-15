import assert from "node:assert/strict";
import test from "node:test";

import { aggregateModelUsage } from "../lib/agent-tools.mjs";

test("agent usage includes every tool round while reasoning remains a completion breakdown", () => {
  const result = aggregateModelUsage([
    {
      prompt_tokens: 100,
      completion_tokens: 40,
      total_tokens: 140,
      prompt_tokens_details: { cached_tokens: 20 },
      completion_tokens_details: { reasoning_tokens: 25 },
    },
    {
      prompt_tokens: 180,
      completion_tokens: 30,
      prompt_tokens_details: { cached_tokens: 50 },
      completion_tokens_details: { reasoning_tokens: 10 },
    },
  ]);

  assert.deepEqual(result, {
    prompt_tokens: 280,
    completion_tokens: 70,
    total_tokens: 350,
    prompt_tokens_details: { cached_tokens: 70 },
    completion_tokens_details: { reasoning_tokens: 35 },
  });
  assert.equal(
    result.total_tokens,
    result.prompt_tokens + result.completion_tokens,
    "reasoning tokens are already part of completion_tokens and must not be billed twice",
  );
});
