import test from 'node:test';
import assert from 'node:assert/strict';

import { assertBillingGatewayConfig, loadConfig } from '../src/config.js';

test('loadConfig applies defaults', () => {
  const config = loadConfig();
  assert.equal(config.modelBaseUrl, 'http://new-api:3000/v1');
  assert.equal(config.modelName, 'z-ai/glm-5.2');
  assert.equal(config.publicModelName, 'GLM-5.2');
  assert.equal(config.upstreamAuthMode, 'new-api-passthrough');
  assert.equal(config.maxToolRounds, 4);
  assert.equal(config.toolBillingUrl, 'http://portal:3002/api/internal/tool-billing');
  assert.equal(config.toolBillingInternalSecret, '');
  assert.equal(config.toolBillingTimeoutMs, 5000);
  assert.equal(config.toolBillingOutboxPath, '/app/data/tool-billing-outbox.json');
  assert.equal(config.toolBillingOutboxRetryMs, 5000);
});

test('billing guard rejects an accidental direct-model upstream', () => {
  assert.throws(
    () => assertBillingGatewayConfig(loadConfig({ modelBaseUrl: 'https://api.qnaigc.com/v1' })),
    /must point to New API/,
  );
  assert.doesNotThrow(() => assertBillingGatewayConfig(loadConfig()));
});

test('direct-model mode requires an explicit emergency override', () => {
  assert.doesNotThrow(() => assertBillingGatewayConfig(loadConfig({
    modelBaseUrl: 'https://api.qnaigc.com/v1',
    upstreamAuthMode: 'static',
    allowDirectModel: true,
  })));
});

test('configured Qiniu search requires internal Portal billing credentials', () => {
  assert.throws(
    () => assertBillingGatewayConfig(loadConfig({
      qnaigcKey: 'qiniu-key',
      toolBillingInternalSecret: '',
    })),
    /TOOL_BILLING_INTERNAL_SECRET/,
  );
  assert.doesNotThrow(() => assertBillingGatewayConfig(loadConfig({
    qnaigcKey: 'qiniu-key',
    toolBillingInternalSecret: 'internal-secret',
  })));
});

test('loadConfig allows explicit overrides', () => {
  const config = loadConfig({
    modelBaseUrl: 'http://model.local/v1',
    publicModelName: 'custom-tool-model',
    maxToolRounds: 2,
    auditLogPath: '/tmp/audit.jsonl',
  });
  assert.equal(config.modelBaseUrl, 'http://model.local/v1');
  assert.equal(config.publicModelName, 'custom-tool-model');
  assert.equal(config.maxToolRounds, 2);
  assert.equal(config.auditLogPath, '/tmp/audit.jsonl');
});
