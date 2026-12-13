import type { ApiKeyScope } from './api-key-domain.js';
import type { AuthContext } from './services.js';
import { ServiceError } from './services.js';

export type RouteAuthPolicy =
  | { mode: 'session_only' }
  | { mode: 'scope'; scope: ApiKeyScope };

/**
 * Central fail-closed authorization policy for Bearer API Key requests.
 * Any route not explicitly mapped to an ApiKeyScope defaults to session_only.
 */
export function resolveRouteAuthPolicy(method: string, path: string): RouteAuthPolicy {
  const upperMethod = method.toUpperCase();

  // Non-secret per-account auto-reply agent configuration is accessible with messages scopes.
  if (path === '/api/v1/settings/agent' && upperMethod === 'GET') return { mode: 'scope', scope: 'messages:read' };
  if (path === '/api/v1/settings/agent' && upperMethod === 'PATCH') return { mode: 'scope', scope: 'messages:write' };

  // Security-sensitive admin/auth/login/credential/model-provider management endpoints are strictly session-only.
  if (
    path.startsWith('/api/v1/auth/')
    || path.startsWith('/api/v1/verification-')
    || path.startsWith('/api/v1/settings/')
    || path.startsWith('/api/v1/credentials')
    || path === '/api/v1/accounts/password-login'
    || path.startsWith('/api/v1/accounts/password-login/')
    || /^\/api\/v1\/accounts\/[^/]+\/(?:credential|login-sessions|scopes|password-login)(?:\/|$)/.test(path)
    || /^\/api\/v1\/accounts\/password-login-sessions\//.test(path)
  ) {
    return { mode: 'session_only' };
  }

  // Notifications
  if (path === '/api/v1/notifications/channels' && upperMethod === 'GET') return { mode: 'scope', scope: 'notifications:read' };
  if (path === '/api/v1/notifications/channels' && upperMethod === 'POST') return { mode: 'scope', scope: 'notifications:write' };
  if (/^\/api\/v1\/notifications\/channels\/[^/]+$/.test(path) && (upperMethod === 'PATCH' || upperMethod === 'DELETE')) return { mode: 'scope', scope: 'notifications:write' };
  if (/^\/api\/v1\/notifications\/channels\/[^/]+\/test$/.test(path) && upperMethod === 'POST') return { mode: 'scope', scope: 'notifications:write' };
  if (path === '/api/v1/notifications/deliveries' && upperMethod === 'GET') return { mode: 'scope', scope: 'notifications:read' };
  if (path === '/api/v1/notifications/inbox/poll' && upperMethod === 'POST') return { mode: 'scope', scope: 'notifications:read' };
  if (path === '/api/v1/notifications/inbox/ack' && upperMethod === 'POST') return { mode: 'scope', scope: 'notifications:write' };

  // Accounts (read + non-secret policy/connection verification/risk ack via API key)
  if (path === '/api/v1/accounts' && upperMethod === 'GET') return { mode: 'scope', scope: 'accounts:read' };
  if (path === '/api/v1/accounts/risk-notifications' && upperMethod === 'GET') return { mode: 'scope', scope: 'accounts:read' };
  if (/^\/api\/v1\/accounts\/risk-notifications\/[^/]+\/read$/.test(path) && upperMethod === 'POST') return { mode: 'scope', scope: 'notifications:write' };
  if (/^\/api\/v1\/accounts\/[^/]+\/market-policy$/.test(path) && upperMethod === 'GET') return { mode: 'scope', scope: 'market:read' };
  if (/^\/api\/v1\/accounts\/[^/]+\/market-policy$/.test(path) && upperMethod === 'PATCH') return { mode: 'scope', scope: 'market:write' };
  if (/^\/api\/v1\/accounts\/[^/]+\/connection\/verify$/.test(path) && upperMethod === 'POST') return { mode: 'scope', scope: 'ops:write' };
  if (/^\/api\/v1\/accounts\/[^/]+(?:\/connection)?$/.test(path) && upperMethod === 'GET') return { mode: 'scope', scope: 'accounts:read' };

  // Analytics & observability
  if (path === '/api/v1/dashboard/snapshot' && upperMethod === 'GET') return { mode: 'scope', scope: 'analytics:read' };
  if (path === '/api/v1/auto-reply/activity/summary' && upperMethod === 'GET') return { mode: 'scope', scope: 'analytics:read' };
  if (path === '/api/v1/auto-reply/runs' && upperMethod === 'GET') return { mode: 'scope', scope: 'analytics:read' };
  if (/^\/api\/v1\/auto-reply\/runs\/[^/]+$/.test(path) && upperMethod === 'GET') return { mode: 'scope', scope: 'analytics:read' };

  // Products
  if (path === '/api/v1/products' && upperMethod === 'GET') return { mode: 'scope', scope: 'products:read' };
  if (path === '/api/v1/products' && upperMethod === 'POST') return { mode: 'scope', scope: 'products:write' };
  if (path === '/api/v1/products/sync' && upperMethod === 'POST') return { mode: 'scope', scope: 'products:write' };
  if ((path === '/api/v1/products/publish' || path === '/api/v1/products/publish/preview' || path === '/api/v1/products/publish/optimize-description') && upperMethod === 'POST') return { mode: 'scope', scope: 'products:write' };
  if (path === '/api/v1/products/automation/batch' && upperMethod === 'POST') return { mode: 'scope', scope: 'products:write' };
  if (/^\/api\/v1\/products\/[^/]+\/(?:detail|xianyu-detail)\/refresh$/.test(path) && (upperMethod === 'GET' || upperMethod === 'POST')) return { mode: 'scope', scope: 'products:write' };
  if (/^\/api\/v1\/products\/[^/]+\/detail\/assets\/[^/]+$/.test(path) && (upperMethod === 'GET' || upperMethod === 'HEAD')) return { mode: 'scope', scope: 'products:read' };
  if (/^\/api\/v1\/products\/[^/]+(?:\/(?:detail|xianyu-detail|remote-edit-detail|automation|pricing-policy|cost-profile))?$/.test(path) && (upperMethod === 'GET' || upperMethod === 'HEAD')) return { mode: 'scope', scope: 'products:read' };
  if (/^\/api\/v1\/products\/[^/]+$/.test(path) && upperMethod === 'DELETE') return { mode: 'scope', scope: 'products:write' };
  if (/^\/api\/v1\/products\/[^/]+(?:\/(?:detail|detail\/refresh|xianyu-detail|xianyu-detail\/refresh|downshelf|remote-edit|reshelf|remote-delete|automation|pricing-policy|cost-profile|knowledge-base\/(?:generate-from-conversations|optimize)))?$/.test(path) && (upperMethod === 'POST' || upperMethod === 'PATCH' || upperMethod === 'PUT')) return { mode: 'scope', scope: 'products:write' };

  // Orders
  if (path === '/api/v1/orders' && upperMethod === 'GET') return { mode: 'scope', scope: 'orders:read' };
  if (path === '/api/v1/orders/refresh' && upperMethod === 'POST') return { mode: 'scope', scope: 'orders:write' };
  if (/^\/api\/v1\/orders\/[^/]+$/.test(path) && upperMethod === 'GET') return { mode: 'scope', scope: 'orders:read' };
  if (/^\/api\/v1\/orders\/[^/]+\/(?:delivery-preview|deliver|retry|cancel)$/.test(path) && upperMethod === 'POST') return { mode: 'scope', scope: 'orders:write' };

  // Coupons
  if (path === '/api/v1/coupons/batches' && upperMethod === 'GET') return { mode: 'scope', scope: 'coupons:read' };
  if (path === '/api/v1/coupons/batches' && upperMethod === 'POST') return { mode: 'scope', scope: 'coupons:write' };
  if (/^\/api\/v1\/coupons\/batches\/[^/]+\/assets\/[^/]+$/.test(path) && (upperMethod === 'GET' || upperMethod === 'HEAD')) return { mode: 'scope', scope: 'coupons:read' };
  if (/^\/api\/v1\/coupons\/batches\/[^/]+(?:\/(?:stock-alert|cost))?$/.test(path) && (upperMethod === 'GET' || upperMethod === 'HEAD')) return { mode: 'scope', scope: 'coupons:read' };
  if (/^\/api\/v1\/coupons\/batches\/[^/]+(?:\/(?:items\/import|bind|unbind|void|stock-alert|cost))?$/.test(path) && (upperMethod === 'POST' || upperMethod === 'PATCH' || upperMethod === 'PUT' || upperMethod === 'DELETE')) return { mode: 'scope', scope: 'coupons:write' };

  // Conversations & Messages
  if (path === '/api/v1/conversations' && upperMethod === 'GET') return { mode: 'scope', scope: 'messages:read' };
  if (/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(path) && upperMethod === 'GET') return { mode: 'scope', scope: 'messages:read' };
  if (/^\/api\/v1\/conversations\/[^/]+\/(?:messages|images|read)$/.test(path) && upperMethod === 'POST') return { mode: 'scope', scope: 'messages:write' };

  // Workspace
  if (path.startsWith('/api/v1/workspace/')) return { mode: 'scope', scope: 'workspace:run' };

  // Market (VS-3 & VS-4)
  if (path.startsWith('/api/v1/market/')) {
    if (
      upperMethod === 'GET'
      || path === '/api/v1/market/search'
      || (upperMethod === 'POST' && /^\/api\/v1\/market\/items\/[^/]+\/evaluate$/.test(path))
    ) {
      return { mode: 'scope', scope: 'market:read' };
    }
    if (/\/inquire$/.test(path)) return { mode: 'scope', scope: 'market:engage' };
    return { mode: 'scope', scope: 'market:write' };
  }

  // Operations center (VS-5 ~ VS-8)
  if (path.startsWith('/api/v1/ops/')) {
    if (upperMethod === 'GET' || path === '/api/v1/ops/digests/preview') return { mode: 'scope', scope: 'ops:read' };
    return { mode: 'scope', scope: 'ops:write' };
  }

  return { mode: 'session_only' };
}

export function enforceApiKeyRouteAccess(authContext: AuthContext, method: string, path: string): void {
  if (authContext.authMethod !== 'api_key') return;
  const policy = resolveRouteAuthPolicy(method, path);
  if (policy.mode === 'session_only') {
    throw new ServiceError(403, 'SESSION_AUTH_REQUIRED', 'this endpoint requires browser session authentication');
  }
  if (!authContext.apiKeyScopes?.has(policy.scope)) {
    throw new ServiceError(403, 'API_KEY_SCOPE_FORBIDDEN', `missing required api key scope: ${policy.scope}`, { requiredScope: policy.scope });
  }
}

export function assertApiKeyAccountAllowed(authContext: AuthContext, accountId: string | undefined): void {
  if (authContext.authMethod !== 'api_key' || !authContext.restrictedAccountIds || !accountId) return;
  if (!authContext.restrictedAccountIds.has(accountId)) {
    throw new ServiceError(403, 'FORBIDDEN', 'account is outside this api key scope');
  }
}

export function filterByApiKeyAccounts<T extends { accountId?: string; id?: string }>(
  authContext: AuthContext,
  items: T[],
  key: 'accountId' | 'id' = 'accountId',
): T[] {
  if (authContext.authMethod !== 'api_key' || !authContext.restrictedAccountIds) return items;
  return items.filter((item) => {
    const target = item[key];
    return typeof target === 'string' && authContext.restrictedAccountIds!.has(target);
  });
}

/**
 * Enforces that Bearer API Key requests cannot create/modify notification secrets,
 * redirect WeCom corpSecret via `apiBaseUrl`, enable `allowPrivateNetwork` SSRF,
 * or retarget an existing private-network/secret-bearing webhook URL.
 */
export function assertApiKeyNotificationChannelConfigSafe(
  authContext: AuthContext,
  input: {
    secret?: unknown;
    config?: Record<string, unknown>;
    existingChannel?: { kind: string; hasSecret: boolean; config: Record<string, unknown> };
  },
): void {
  if (authContext.authMethod !== 'api_key') return;
  if (input.secret !== undefined) {
    throw new ServiceError(403, 'SESSION_AUTH_REQUIRED', '配置、修改或清空通知渠道密钥需要浏览器会话认证');
  }
  const config = input.config;
  if (!config || typeof config !== 'object' || Array.isArray(config)) return;
  for (const key of Object.keys(config)) {
    if (/secret|password|token/i.test(key)) {
      throw new ServiceError(403, 'SESSION_AUTH_REQUIRED', '通知渠道配置中的密钥字段需要浏览器会话认证');
    }
  }
  if (config.apiBaseUrl !== undefined) {
    throw new ServiceError(403, 'SESSION_AUTH_REQUIRED', '修改微工作台 API 地址可能转发渠道密钥，需要浏览器会话认证');
  }
  if (config.allowPrivateNetwork !== undefined) {
    throw new ServiceError(403, 'SESSION_AUTH_REQUIRED', '配置内网 Webhook 访问策略需要浏览器会话认证');
  }
  if (config.url !== undefined && input.existingChannel?.kind === 'webhook') {
    const existingPrivate = input.existingChannel.config.allowPrivateNetwork === true;
    const urlChanged = String(config.url).trim() !== String(input.existingChannel.config.url ?? '').trim();
    if (urlChanged && (existingPrivate || input.existingChannel.hasSecret)) {
      throw new ServiceError(403, 'SESSION_AUTH_REQUIRED', '修改已配置密钥或允许内网访问的 Webhook 地址需要浏览器会话认证');
    }
  }
}
