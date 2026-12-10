import { createHmac } from 'node:crypto';
import type {
  NotificationChannelRecord,
  NotificationDeliveryRecord,
  WebhookChannelConfig,
  WecomAppChannelConfig,
} from './notification-domain.js';

export interface NotificationSendResult {
  ok: boolean;
  retryable: boolean;
  providerMessageId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface NotificationAdapterContext {
  channel: NotificationChannelRecord;
  delivery: NotificationDeliveryRecord;
  secret?: string;
}

export interface TokenCache {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

export class MemoryTokenCache implements TokenCache {
  private readonly entries = new Map<string, { value: string; expiresAtMs: number }>();

  async get(key: string): Promise<string | undefined> {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAtMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.entries.set(key, { value, expiresAtMs: Date.now() + Math.max(30, ttlSeconds) * 1000 });
  }

  async del(key: string): Promise<void> {
    this.entries.delete(key);
  }
}

export interface NotificationAdaptersOptions {
  fetchImpl?: typeof fetch;
  tokenCache?: TokenCache;
  allowPrivateWebhookByDefault?: boolean;
  publicWebUrl?: string;
}

const WECOM_TOKEN_EXPIRED_CODES = new Set([40014, 42001, 42007, 42009]);
const WECOM_PERMANENT_ERROR_CODES = new Set([40001, 40013, 40056, 48002, 60020, 81013]);

export class NotificationAdapters {
  private readonly fetchImpl: typeof fetch;
  private readonly tokenCache: TokenCache;
  private readonly allowPrivateWebhookByDefault: boolean;
  private readonly publicWebUrl?: string;

  constructor(options: NotificationAdaptersOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.tokenCache = options.tokenCache ?? new MemoryTokenCache();
    this.allowPrivateWebhookByDefault = options.allowPrivateWebhookByDefault ?? false;
    this.publicWebUrl = options.publicWebUrl?.replace(/\/$/, '');
  }

  async send(ctx: NotificationAdapterContext): Promise<NotificationSendResult> {
    if (ctx.channel.kind === 'hermes_inbox') {
      return { ok: true, retryable: false, providerMessageId: `inbox:${ctx.delivery.id}` };
    }
    if (ctx.channel.kind === 'wecom_app') {
      return this.sendWecomApp(ctx);
    }
    if (ctx.channel.kind === 'webhook') {
      return this.sendWebhook(ctx);
    }
    return { ok: false, retryable: false, errorCode: 'UNSUPPORTED_CHANNEL_KIND', errorMessage: `unsupported channel kind` };
  }

  private async sendWecomApp(ctx: NotificationAdapterContext): Promise<NotificationSendResult> {
    const config = ctx.channel.config as Partial<WecomAppChannelConfig>;
    const corpId = String(config.corpId ?? '').trim();
    const agentId = Number(config.agentId);
    const toUser = String(config.toUser ?? '@all').trim() || '@all';
    const msgType = (config.msgType ?? 'news') as WecomAppChannelConfig['msgType'];
    const apiBaseUrl = String(config.apiBaseUrl ?? 'https://qyapi.weixin.qq.com').replace(/\/$/, '');
    const secret = ctx.secret?.trim();

    if (!corpId || !Number.isInteger(agentId) || agentId <= 0 || !secret) {
      return { ok: false, retryable: false, errorCode: 'WECOM_CONFIG_INCOMPLETE', errorMessage: '微工作台配置不完整（需要 corpId、agentId 与 corpSecret）' };
    }

    const tokenKey = `wecom:token:${ctx.channel.id}`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const tokenResult = await this.resolveWecomToken(apiBaseUrl, corpId, secret, tokenKey, attempt > 0);
      if (!tokenResult.ok || !tokenResult.token) {
        return {
          ok: false,
          retryable: tokenResult.retryable,
          errorCode: tokenResult.errorCode,
          errorMessage: tokenResult.errorMessage,
        };
      }

      const body = this.buildWecomMessageBody({ agentId, toUser, msgType, delivery: ctx.delivery });
      try {
        const response = await this.fetchImpl(
          `${apiBaseUrl}/cgi-bin/message/send?access_token=${encodeURIComponent(tokenResult.token)}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000),
          },
        );
        const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const errcode = typeof parsed.errcode === 'number' ? parsed.errcode : response.ok ? 0 : response.status;
        if (response.ok && errcode === 0) {
          return {
            ok: true,
            retryable: false,
            providerMessageId: typeof parsed.msgid === 'string' ? parsed.msgid : undefined,
          };
        }
        if (WECOM_TOKEN_EXPIRED_CODES.has(errcode) && attempt === 0) {
          await this.tokenCache.del(tokenKey);
          continue;
        }
        const retryable = response.status >= 500 || response.status === 429 || errcode === -1 || errcode === 45009;
        const safeErrMsg = sanitizeProviderError(typeof parsed.errmsg === 'string' ? parsed.errmsg : `HTTP ${response.status}`, secret);
        return {
          ok: false,
          retryable: !WECOM_PERMANENT_ERROR_CODES.has(errcode) && retryable,
          errorCode: `WECOM_${errcode}`,
          errorMessage: `微工作台发送失败 (${errcode}): ${safeErrMsg}`,
        };
      } catch (error) {
        return {
          ok: false,
          retryable: true,
          errorCode: 'WECOM_NETWORK_ERROR',
          errorMessage: sanitizeProviderError(error instanceof Error ? error.message : 'network error', secret),
        };
      }
    }

    return { ok: false, retryable: true, errorCode: 'WECOM_TOKEN_RETRY_EXHAUSTED', errorMessage: '微工作台 access_token 刷新后仍发送失败' };
  }

  private async resolveWecomToken(
    apiBaseUrl: string,
    corpId: string,
    secret: string,
    cacheKey: string,
    forceRefresh: boolean,
  ): Promise<{ ok: boolean; token?: string; retryable: boolean; errorCode?: string; errorMessage?: string }> {
    if (!forceRefresh) {
      const cached = await this.tokenCache.get(cacheKey);
      if (cached) return { ok: true, token: cached, retryable: false };
    }
    try {
      const response = await this.fetchImpl(
        `${apiBaseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(secret)}`,
        { method: 'GET', signal: AbortSignal.timeout(10_000) },
      );
      const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const errcode = typeof parsed.errcode === 'number' ? parsed.errcode : response.ok ? 0 : response.status;
      if (response.ok && errcode === 0 && typeof parsed.access_token === 'string' && parsed.access_token) {
        const expiresIn = typeof parsed.expires_in === 'number' && parsed.expires_in > 600 ? parsed.expires_in - 300 : 3600;
        await this.tokenCache.set(cacheKey, parsed.access_token, expiresIn);
        return { ok: true, token: parsed.access_token, retryable: false };
      }
      const safeErrMsg = sanitizeProviderError(typeof parsed.errmsg === 'string' ? parsed.errmsg : `HTTP ${response.status}`, secret);
      return {
        ok: false,
        retryable: !WECOM_PERMANENT_ERROR_CODES.has(errcode) && (response.status >= 500 || errcode === -1),
        errorCode: `WECOM_TOKEN_${errcode}`,
        errorMessage: `获取微工作台 access_token 失败 (${errcode}): ${safeErrMsg}`,
      };
    } catch (error) {
      return {
        ok: false,
        retryable: true,
        errorCode: 'WECOM_TOKEN_NETWORK_ERROR',
        errorMessage: sanitizeProviderError(error instanceof Error ? error.message : 'network error', secret),
      };
    }
  }

  private buildWecomMessageBody(input: {
    agentId: number;
    toUser: string;
    msgType: WecomAppChannelConfig['msgType'];
    delivery: NotificationDeliveryRecord;
  }): Record<string, unknown> {
    const { agentId, toUser, msgType, delivery } = input;
    const payload = delivery.payload;
    const jumpUrl = typeof payload.url === 'string' && payload.url.trim()
      ? payload.url.trim()
      : this.publicWebUrl
        ? `${this.publicWebUrl}/settings`
        : 'https://www.goofish.com';
    const picUrl = typeof payload.imageUrl === 'string' && /^https?:\/\//i.test(payload.imageUrl) ? payload.imageUrl : undefined;
    const plainDescription = stripMarkdown(delivery.bodyMarkdown).slice(0, 500);

    if (msgType === 'news') {
      return {
        touser: toUser,
        msgtype: 'news',
        agentid: agentId,
        news: {
          articles: [
            {
              title: delivery.title.slice(0, 128),
              description: plainDescription,
              url: jumpUrl,
              ...(picUrl ? { picurl: picUrl } : {}),
            },
          ],
        },
      };
    }
    if (msgType === 'textcard') {
      return {
        touser: toUser,
        msgtype: 'textcard',
        agentid: agentId,
        textcard: {
          title: delivery.title.slice(0, 128),
          description: plainDescription,
          url: jumpUrl,
          btntxt: '查看详情',
        },
      };
    }
    if (msgType === 'markdown') {
      return {
        touser: toUser,
        msgtype: 'markdown',
        agentid: agentId,
        markdown: {
          content: `**${delivery.title}**\n${delivery.bodyMarkdown}`.slice(0, 2000),
        },
      };
    }
    return {
      touser: toUser,
      msgtype: 'text',
      agentid: agentId,
      text: {
        content: `${delivery.title}\n${plainDescription}\n${jumpUrl}`.slice(0, 2000),
      },
    };
  }

  private async sendWebhook(ctx: NotificationAdapterContext): Promise<NotificationSendResult> {
    const config = ctx.channel.config as Partial<WebhookChannelConfig>;
    const rawUrl = String(config.url ?? '').trim();
    const allowPrivate = config.allowPrivateNetwork === true || this.allowPrivateWebhookByDefault;
    const timeoutMs = typeof config.timeoutMs === 'number' && config.timeoutMs >= 1000 && config.timeoutMs <= 30_000
      ? Math.trunc(config.timeoutMs)
      : 10_000;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return { ok: false, retryable: false, errorCode: 'WEBHOOK_URL_INVALID', errorMessage: 'Webhook URL 格式无效' };
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return { ok: false, retryable: false, errorCode: 'WEBHOOK_PROTOCOL_FORBIDDEN', errorMessage: 'Webhook 仅支持 http/https 协议' };
    }
    if (!allowPrivate && isPrivateHost(parsedUrl.hostname)) {
      return { ok: false, retryable: false, errorCode: 'WEBHOOK_PRIVATE_HOST_BLOCKED', errorMessage: '默认禁止访问内网/回环 Webhook 地址，如需对接本机 Hermes 请显式开启允许内网访问' };
    }

    const timestamp = String(Math.floor(Date.now() / 1000));
    const envelope = {
      deliveryId: ctx.delivery.id,
      eventType: ctx.delivery.eventType,
      severity: ctx.delivery.severity,
      title: ctx.delivery.title,
      bodyMarkdown: ctx.delivery.bodyMarkdown,
      payload: ctx.delivery.payload,
      createdAt: ctx.delivery.createdAt,
    };
    const serialized = JSON.stringify(envelope);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': 'FishAgent-Notification/1.0',
      'x-fishagent-event': ctx.delivery.eventType,
      'x-fishagent-delivery-id': ctx.delivery.id,
      'x-fishagent-timestamp': timestamp,
    };
    if (ctx.secret) {
      const signature = createHmac('sha256', ctx.secret).update(`${timestamp}.${serialized}`).digest('hex');
      headers['x-fishagent-signature'] = `sha256=${signature}`;
    }

    try {
      const response = await this.fetchImpl(parsedUrl.toString(), {
        method: 'POST',
        headers,
        body: serialized,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) {
        const messageId = response.headers.get('x-request-id') ?? response.headers.get('x-message-id') ?? `http:${response.status}`;
        return { ok: true, retryable: false, providerMessageId: messageId };
      }
      const text = sanitizeProviderError((await response.text().catch(() => '')).slice(0, 200), ctx.secret);
      const retryable = response.status >= 500 || response.status === 429 || response.status === 408;
      return {
        ok: false,
        retryable,
        errorCode: `WEBHOOK_HTTP_${response.status}`,
        errorMessage: `Webhook 返回 HTTP ${response.status}${text ? `: ${text}` : ''}`,
      };
    } catch (error) {
      return {
        ok: false,
        retryable: true,
        errorCode: 'WEBHOOK_NETWORK_ERROR',
        errorMessage: sanitizeProviderError(error instanceof Error ? error.message : 'network error', ctx.secret),
      };
    }
  }
}

export function isPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === 'localhost' || lower === '::1' || lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  if (/^127\./.test(lower) || /^10\./.test(lower) || /^0\./.test(lower) || /^169\.254\./.test(lower)) return true;
  if (/^192\.168\./.test(lower)) return true;
  const match172 = /^172\.(\d+)\./.exec(lower);
  if (match172) {
    const octet = Number(match172[1]);
    if (octet >= 16 && octet <= 31) return true;
  }
  return false;
}

function stripMarkdown(value: string): string {
  return value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#~]+/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function sanitizeProviderError(message: string, secret?: string): string {
  let clean = message
    .replace(/(corpsecret|access_token|secret|token|authorization|signature)(=|:|\s+)([^\s&"']+)/gi, '$1$2[REDACTED]');
  if (secret && secret.length >= 4) {
    clean = clean.split(secret).join('[REDACTED]');
  }
  return clean.slice(0, 400);
}
