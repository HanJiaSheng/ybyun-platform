import test from 'node:test';
import assert from 'node:assert/strict';

import { planToolCalls } from '../src/planner.js';
import { extractFirstJsonObject } from '../src/utils/json.js';

test('extractFirstJsonObject extracts embedded JSON', () => {
  assert.deepEqual(
    extractFirstJsonObject('before {"action":"tool_call","tool":"time_now","arguments":{}} after'),
    { action: 'tool_call', tool: 'time_now', arguments: {} },
  );
});

test('planner parses native tool calls', () => {
  const plan = planToolCalls({
    modelMessage: {
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'time_now', arguments: '{"timezone":"Asia/Shanghai"}' },
        },
      ],
    },
    userText: '现在几点',
  });
  assert.equal(plan.needsTools, true);
  assert.equal(plan.source, 'native');
  assert.equal(plan.calls[0].name, 'time_now');
  assert.deepEqual(plan.calls[0].arguments, { timezone: 'Asia/Shanghai' });
});

test('planner parses JSON fallback tool intent', () => {
  const plan = planToolCalls({
    modelMessage: {
      content: '```json\n{"action":"tool_call","tool":"calculator","arguments":{"expression":"2+2"}}\n```',
    },
    userText: '算一下 2+2',
  });
  assert.equal(plan.needsTools, true);
  assert.equal(plan.source, 'json');
  assert.equal(plan.calls[0].name, 'calculator');
});

test('planner uses rule fallback for time and arithmetic questions', () => {
  const timePlan = planToolCalls({ modelMessage: { content: '我需要查时间' }, userText: '今天几号' });
  assert.equal(timePlan.source, 'rule');
  assert.equal(timePlan.calls[0].name, 'time_now');

  const calcPlan = planToolCalls({ modelMessage: { content: '需要计算' }, userText: '帮我算 (18 + 6) / 3' });
  assert.equal(calcPlan.source, 'rule');
  assert.equal(calcPlan.calls[0].name, 'calculator');
  assert.equal(calcPlan.calls[0].arguments.expression, '(18 + 6) / 3');
});

test('planner does not call tools for ordinary chat', () => {
  const plan = planToolCalls({ modelMessage: { content: '你好' }, userText: '讲个笑话' });
  assert.equal(plan.needsTools, false);
  assert.deepEqual(plan.calls, []);
});
