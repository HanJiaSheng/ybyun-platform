import express from 'express';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { runChatCompletion } from './agent.js';
import { estimateAnthropicTokens, runAnthropicMessages, writeAnthropicStream } from './anthropic.js';
import { requireApiKey } from './auth.js';
import { createPortalToolBillingClient } from './billing.js';
import { createToolBillingOutbox } from './billing-outbox.js';
import { assertBillingGatewayConfig, loadConfig } from './config.js';
import { executeToolCall, ToolPolicyError } from './policy.js';
import { getToolRegistry, listToolDefinitions } from './registry.js';

const JSON_BODY_TYPES = ['application/json', 'application/*+json'];
const XSSI_PREFIX = ")]}'";

function stripJsonProtectionPrefix(text) {
  if (!text.startsWith(XSSI_PREFIX)) {
    return text;
  }
  const newline = text.indexOf('\n');
  return newline >= 0 ? text.slice(newline + 1) : text.slice(XSSI_PREFIX.length);
}

function parseJsonBodies(req, res, next) {
  if (typeof req.body !== 'string') {
    next();
    return;
  }
  const raw = stripJsonProtectionPrefix(req.body.trimStart());
  if (!raw) {
    req.body = {};
    next();
    return;
  }
  try {
    req.body = JSON.parse(raw);
    next();
  } catch {
    console.warn(`${new Date().toISOString()} malformed JSON ${req.method} ${req.originalUrl}`);
    res.status(400).json({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'Malformed JSON request body.',
      },
    });
  }
}

function billingRequestId() {
  // This service does not cache whole API responses. A retried client request
  // therefore causes a new provider call and must receive a new charge id.
  // The id stays stable only across reserve/settle/refund for this execution.
  return randomUUID();
}

export function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  const callModel = overrides.callModel;
  const portalBillingClient = Object.hasOwn(overrides, 'billingClient')
    ? overrides.billingClient
    : createPortalToolBillingClient(config);
  const billingOutbox = Object.hasOwn(overrides, 'billingOutbox')
    ? overrides.billingOutbox
    : createToolBillingOutbox(config, { billingClient: portalBillingClient });
  const billingClient = portalBillingClient && billingOutbox
    ? { ...portalBillingClient, outbox: billingOutbox }
    : portalBillingClient;
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    next();
  });
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      console.log(`${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - started}ms`);
    });
    next();
  });
  app.use(express.text({ type: JSON_BODY_TYPES, limit: config.bodySizeLimit || '25mb' }));
  app.use(parseJsonBodies);
  app.use(requireApiKey(config));
  app.locals.config = config;
  app.locals.registry = getToolRegistry();
  app.locals.callModel = callModel;
  app.locals.billingClient = billingClient;
  app.locals.billingOutbox = billingOutbox;

  app.get('/', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/v1/models', (_req, res) => {
    // GLM-5.2 已下线：不再对外暴露 tool-gateway 模型目录。
    res.json({ object: 'list', data: [] });
  });

  app.get('/tools/list', (req, res) => {
    res.json({ tools: listToolDefinitions(req.app.locals.registry) });
  });

  app.post('/tools/call', async (req, res) => {
    const { tool, arguments: args = {} } = req.body || {};
    try {
      const result = await executeToolCall(req.app.locals.registry, tool, args, {
        config,
        request: req,
        apiKey: req.upstreamApiKey,
        billingClient: req.app.locals.billingClient,
        billingOutbox: req.app.locals.billingOutbox,
        billingRequestId: billingRequestId(),
      });
      res.json(result);
    } catch (error) {
      const status = error instanceof ToolPolicyError ? error.status : 500;
      res.status(status).json({
        error: {
          message: error.message || 'tool call failed',
          type: error instanceof ToolPolicyError ? 'tool_policy_error' : 'tool_gateway_error',
        },
      });
    }
  });

  function isRetiredGlmModel(model) {
    const name = String(model || '').trim().toLowerCase();
    if (!name) return false;
    if (name === 'glm-5.2' || name === 'glm-5.1' || name === 'glm-5') return true;
    if (name.startsWith('z-ai/glm-5') || name.startsWith('qiniu/glm-5')) return true;
    if (name.includes('glm-5.2') || name.includes('glm-5.1')) return true;
    return false;
  }

  app.post('/v1/chat/completions', async (req, res) => {
    if (isRetiredGlmModel(req.body?.model)) {
      return res.status(410).json({ error: { message: '该对话模型已下线', type: 'model_retired' } });
    }
    try {
      const body = await runChatCompletion(config, req.body || {}, {
        registry: req.app.locals.registry,
        callModel,
        apiKey: req.upstreamApiKey,
        billingClient: req.app.locals.billingClient,
        billingRequestId: billingRequestId(),
      });
      res.json(body);
    } catch (error) {
      res.status(error.status || 500).json({
        error: {
          message: error.message || 'chat completion failed',
          type: 'tool_gateway_error',
        },
      });
    }
  });

  app.post('/v1/messages', async (req, res) => {
    if (isRetiredGlmModel(req.body?.model)) {
      return res.status(410).json({ error: { message: '该对话模型已下线', type: 'model_retired' } });
    }
    try {
      const body = await runAnthropicMessages(config, req.body || {}, {
        registry: req.app.locals.registry,
        callModel,
        apiKey: req.upstreamApiKey,
      });
      if (req.body?.stream) {
        writeAnthropicStream(res, body);
      } else {
        res.json(body);
      }
    } catch (error) {
      res.status(error.status || 500).json({
        type: 'error',
        error: {
          type: 'api_error',
          message: error.message || 'messages request failed',
        },
      });
    }
  });

  app.post('/v1/messages/count_tokens', (req, res) => {
    res.json({
      type: 'count_tokens',
      input_tokens: estimateAnthropicTokens(req.body || {}),
    });
  });

  return app;
}

function closeHttpServer(server) {
  return new Promise((resolve, reject) => {
    try {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

function bounded(operation, timeoutMs) {
  const delay = Number(timeoutMs);
  if (!Number.isFinite(delay) || delay <= 0) {
    return operation;
  }
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('tool-gateway shutdown timed out')), delay);
    timer.unref?.();
  });
  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}

export async function shutdownToolGateway({
  server,
  billingOutbox,
  timeoutMs = 10000,
} = {}) {
  if (!server || typeof server.close !== 'function') {
    throw new Error('HTTP server is required for shutdown');
  }
  const operation = (async () => {
    // Refuse new work first, then make one last durable billing attempt.
    await closeHttpServer(server);
    await billingOutbox?.flush?.();
    await billingOutbox?.stop?.();
  })();
  await bounded(operation, timeoutMs);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  async function startServer() {
    const app = createApp();
    const { port } = app.locals.config;
    assertBillingGatewayConfig(app.locals.config);
    await app.locals.billingOutbox?.start?.();
    const server = app.listen(port, () => {
      console.log(`tool-gateway listening on ${port}`);
    });
    let shutdownPromise = null;
    const handleShutdown = (signal) => {
      if (shutdownPromise) {
        return;
      }
      shutdownPromise = shutdownToolGateway({
        server,
        billingOutbox: app.locals.billingOutbox,
      }).catch(() => {
        console.error(`tool-gateway failed to shut down after ${signal}`);
        process.exitCode = 1;
      });
    };
    process.once('SIGTERM', () => handleShutdown('SIGTERM'));
    process.once('SIGINT', () => handleShutdown('SIGINT'));
  }

  void startServer().catch(() => {
    console.error('tool-gateway failed to start');
    process.exitCode = 1;
  });
}
