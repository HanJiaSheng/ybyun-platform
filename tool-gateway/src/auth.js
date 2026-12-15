import { timingSafeEqual } from 'node:crypto';

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

export function requestKey(req) {
  const headerKey = req.get('x-api-key') || req.get('anthropic-api-key');
  if (headerKey) {
    return headerKey;
  }
  const auth = req.get('authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : '';
}

function directToolCustomerKey(req) {
  return String(req.get('x-customer-api-key') || '').trim();
}

export function requireApiKey(config) {
  return (req, res, next) => {
    if (req.path === '/' || req.path === '/health' || (req.method === 'GET' && req.path === '/v1/models') || req.method === 'OPTIONS') {
      next();
      return;
    }

    const key = requestKey(req);
    if (req.path === '/tools/call') {
      if (config.allowAnonymous) {
        req.upstreamApiKey = directToolCustomerKey(req);
        next();
        return;
      }
      if (config.adminApiKey && safeEqual(key, config.adminApiKey)) {
        // The admin credential authorizes direct execution, while the
        // customer's New API key identifies the quota account to charge.
        // Keeping them in separate headers prevents charging the admin key.
        req.upstreamApiKey = directToolCustomerKey(req);
        next();
        return;
      }
      res.status(403).json({
        type: 'error',
        error: {
          type: 'permission_error',
          message: 'Direct tool execution is disabled.',
        },
      });
      return;
    }

    if (config.allowAnonymous) {
      req.upstreamApiKey = config.upstreamAuthMode === 'new-api-passthrough'
        ? key
        : config.modelApiKey;
      next();
      return;
    }

    if (config.upstreamAuthMode === 'new-api-passthrough' && key) {
      // The user's own New API key is validated and charged by the upstream
      // gateway. Never replace it with a shared tool-gateway credential.
      req.upstreamApiKey = key;
      next();
      return;
    }

    if (config.upstreamAuthMode === 'static' && config.apiKey && safeEqual(key, config.apiKey)) {
      // Legacy/private mode: authenticate with the edge key, but use only the
      // configured upstream credential. This avoids leaking or confusing keys.
      req.upstreamApiKey = config.modelApiKey;
      next();
      return;
    }

    res.status(401).json({
      type: 'error',
      error: {
        type: 'authentication_error',
        message: 'Missing or invalid API key.',
      },
    });
  };
}
