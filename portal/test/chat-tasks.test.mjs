import assert from "node:assert/strict";
import test from "node:test";

import {
  CHAT_TASKS,
  chatTaskSystemPrompt,
  normalizeChatTaskMode,
} from "../lib/chat-tasks.mjs";

test("task mode normalization only accepts supported modes", () => {
  assert.equal(normalizeChatTaskMode("presentation"), "presentation");
  assert.equal(normalizeChatTaskMode("spreadsheet"), "spreadsheet");
  assert.equal(normalizeChatTaskMode("unknown"), "general");
  assert.equal(normalizeChatTaskMode(null), "general");
});

test("specialized task modes include structured output instructions", () => {
  for (const mode of ["presentation", "document", "spreadsheet", "webpage", "translation"]) {
    assert.ok(CHAT_TASKS[mode]);
    assert.ok(chatTaskSystemPrompt(mode).length > 40, `${mode} should have a useful prompt`);
  }
  assert.equal(chatTaskSystemPrompt("general"), "");
});

test("presentation and spreadsheet prompts request machine-convertible structures", () => {
  assert.match(chatTaskSystemPrompt("presentation"), /Markdown|##/i);
  assert.match(chatTaskSystemPrompt("spreadsheet"), /Markdown|表格/i);
});
