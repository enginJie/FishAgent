import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ApiKeyScope } from './api-key-domain.js';
import { assertApiKeyAccountAllowed, filterByApiKeyAccounts } from './api-key-route-policy.js';
import type { AppRuntime } from './app.js';
import { accountOverviews } from './account-overview.js';
import type { DashboardRange } from './dashboard.js';
import type { NotificationDeliveryStatus, NotificationEventType } from './notification-domain.js';
import { createId, digestJson } from './security.js';
import { ServiceError, type AuthContext } from './services.js';

export interface McpToolCallMeta {
  toolName: string;
  requiredScope: ApiKeyScope;
}

export interface FishAgentMcpBackend {
  listNotificationChannels(): Promise<unknown>;
  pollNotificationInbox(input: { channelId?: string; limit?: number }): Promise<unknown>;
  ackNotificationInbox(input: { deliveryIds: string[] }): Promise<unknown>;
  listNotificationDeliveries(input: { channelId?: string; eventType?: string; status?: string; limit?: number }): Promise<unknown>;
  testNotificationChannel(input: { channelId: string }): Promise<unknown>;
  listAccounts(input: { search?: string; status?: string; page?: number; pageSize?: number }): Promise<unknown>;
  listRiskNotifications(): Promise<unknown>;
  getDashboard(input: { accountId: string; range?: DashboardRange; from?: string; to?: string }): Promise<unknown>;
  getAgentDynamics(input: { accountId?: string; from?: string; to?: string }): Promise<unknown>;
  listProducts(input: { accountId?: string; keyword?: string; status?: string; page?: number; pageSize?: number }): Promise<unknown>;
  listOrders(input: { accountId?: string; keyword?: string; paymentStatus?: string; deliveryStatus?: string; page?: number; pageSize?: number }): Promise<unknown>;
  listCoupons(input: { accountId?: string; keyword?: string; status?: string; page?: number; pageSize?: number }): Promise<unknown>;
  listConversations(input: { accountId?: string; limit?: number }): Promise<unknown>;
  listConversationMessages(input: { conversationId: string; limit?: number }): Promise<unknown>;
  sendConversationMessage(input: { conversationId: string; text: string; idempotencyKey?: string }): Promise<unknown>;
  startWorkspaceRun(input: { accountId: string; sessionId?: string; instruction: string; title?: string }): Promise<unknown>;
  resolveWorkspaceConfirmation(input: { runId: string; decision: 'confirm' | 'cancel'; expectedVersion: number }): Promise<unknown>;
  authorize(meta: McpToolCallMeta): Promise<void>;
  audit?(meta: McpToolCallMeta, args: Record<string, unknown>, ok: boolean, errorCode?: string): Promise<void>;
}

function formatToolSuccess(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function formatToolError(code: string, message: string, details?: unknown) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: { code, message, ...(details !== undefined ? { details } : {}) } }, null, 2),
      },
    ],
  };
}

async function runTool(
  backend: FishAgentMcpBackend,
  meta: McpToolCallMeta,
  args: Record<string, unknown>,
  execute: () => Promise<unknown>,
) {
  try {
    await backend.authorize(meta);
    const data = await execute();
    await backend.audit?.(meta, args, true);
    return formatToolSuccess(data);
  } catch (error) {
    const code = error instanceof ServiceError ? error.code : 'MCP_TOOL_ERROR';
    const message = error instanceof Error ? error.message : 'tool execution failed';
    const details = error instanceof ServiceError ? error.details : undefined;
    await backend.audit?.(meta, args, false, code).catch(() => undefined);
    return formatToolError(code, message, details);
  }
}

export function registerFishAgentMcpTools(server: McpServer, backend: FishAgentMcpBackend): void {
  // ---- Notifications & Hermes Inbox ----
  server.registerTool(
    'notifications_list_channels',
    {
      title: '列出通知渠道',
      description: '查看已配置的微信微工作台（企业微信插件）、Hermes 收件箱与签名 Webhook 渠道（已脱敏，不含密钥）。',
      inputSchema: {},
    },
    async () => runTool(backend, { toolName: 'notifications_list_channels', requiredScope: 'notifications:read' }, {}, () => backend.listNotificationChannels()),
  );

  server.registerTool(
    'notifications_poll_inbox',
    {
      title: '拉取 Hermes 通知收件箱',
      description: '拉取尚未消费的 Hermes 收件箱事件（低价捡漏、降价提醒、账号风控、AI 客服转人工、发货异常）。推送给微信用户后请调用 notifications_ack 确认。',
      inputSchema: {
        channelId: z.string().uuid().optional().describe('可选：指定某个 hermes_inbox 渠道 ID'),
        limit: z.number().int().min(1).max(100).optional().describe('单次拉取上限，默认 20'),
      },
    },
    async (args) => runTool(backend, { toolName: 'notifications_poll_inbox', requiredScope: 'notifications:read' }, args, () => backend.pollNotificationInbox(args)),
  );

  server.registerTool(
    'notifications_ack',
    {
      title: '确认 Hermes 通知已消费',
      description: '将已成功推送到个人微信的事件 ID 标记为 consumed，防止下次轮询重复发送。',
      inputSchema: {
        deliveryIds: z.array(z.string().uuid()).min(1).max(100).describe('已推送成功的投递 ID 列表'),
      },
    },
    async (args) => runTool(backend, { toolName: 'notifications_ack', requiredScope: 'notifications:write' }, args, () => backend.ackNotificationInbox(args)),
  );

  server.registerTool(
    'notifications_list_deliveries',
    {
      title: '查询通知投递记录',
      description: '查看微工作台、Hermes 收件箱与 Webhook 的近期投递状态和失败原因。',
      inputSchema: {
        channelId: z.string().uuid().optional(),
        eventType: z.enum(['market.deal_found', 'market.price_drop', 'account.risk', 'auto_reply.handoff', 'delivery.failed', 'system.test']).optional(),
        status: z.enum(['pending', 'processing', 'sent', 'consumed', 'failed', 'suppressed']).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'notifications_list_deliveries', requiredScope: 'notifications:read' }, args, () => backend.listNotificationDeliveries(args)),
  );

  server.registerTool(
    'notifications_test_channel',
    {
      title: '发送测试通知',
      description: '向指定通知渠道（如微工作台或 Webhook）发送一条真实测试消息，验证微信通知链路是否连通。',
      inputSchema: {
        channelId: z.string().uuid().describe('目标通知渠道 ID'),
      },
    },
    async (args) => runTool(backend, { toolName: 'notifications_test_channel', requiredScope: 'notifications:write' }, args, () => backend.testNotificationChannel(args)),
  );

  // ---- Shop Accounts & Health ----
  server.registerTool(
    'shop_list_accounts',
    {
      title: '列出闲鱼账号与健康状态',
      description: '查询当前 API Key 授权范围内的闲鱼账号列表、连接状态、自动回复开关和风控状态。',
      inputSchema: {
        search: z.string().max(100).optional(),
        status: z.enum(['pending', 'connected', 'degraded', 'disconnected', 'expired', 'disabled']).optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_list_accounts', requiredScope: 'accounts:read' }, args, () => backend.listAccounts(args)),
  );

  server.registerTool(
    'shop_list_risk_notifications',
    {
      title: '查看账号风控告警',
      description: '读取当前未读的闲鱼账号安全验证/风控状态通知。',
      inputSchema: {},
    },
    async () => runTool(backend, { toolName: 'shop_list_risk_notifications', requiredScope: 'accounts:read' }, {}, () => backend.listRiskNotifications()),
  );

  // ---- Analytics & Agent Observability ----
  server.registerTool(
    'shop_get_dashboard',
    {
      title: '读取店铺经营仪表盘',
      description: '查询指定闲鱼账号的销售额、今日订单额、AI 自动处理率、待人工数、销售趋势、商品排行与风险待办。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        range: z.enum(['today', '3d', '7d', '1m', 'custom']).optional().describe('统计区间，默认 7d'),
        from: z.string().optional().describe('custom 模式起始 ISO 时间'),
        to: z.string().optional().describe('custom 模式结束 ISO 时间'),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_get_dashboard', requiredScope: 'analytics:read' }, args, () => backend.getDashboard(args)),
  );

  server.registerTool(
    'shop_get_agent_dynamics',
    {
      title: '读取自动回复 Agent 运行动态',
      description: '查看指定时间窗内自动回复客服 Agent 的入站消息量、完成率、转人工数、失败数、P95 耗时和异常分布。',
      inputSchema: {
        accountId: z.string().uuid().optional().describe('可选：按账号过滤'),
        from: z.string().optional().describe('起始 ISO 时间，默认过去 24 小时'),
        to: z.string().optional().describe('结束 ISO 时间，默认当前时间'),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_get_agent_dynamics', requiredScope: 'analytics:read' }, args, () => backend.getAgentDynamics(args)),
  );

  // ---- Products, Orders, Coupons ----
  server.registerTool(
    'shop_list_products',
    {
      title: '查询店铺商品列表',
      description: '检索闲鱼账号下的商品标题、价格（单位分）、状态、卡券绑定与商品知识库概况。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        keyword: z.string().max(100).optional(),
        status: z.enum(['draft', 'ready', 'publishing', 'published', 'failed', 'archived']).optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_list_products', requiredScope: 'products:read' }, args, () => backend.listProducts(args)),
  );

  server.registerTool(
    'shop_list_orders',
    {
      title: '查询订单与履约状态',
      description: '按账号、关键词、支付或交付状态查询闲鱼订单记录。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        keyword: z.string().max(100).optional(),
        paymentStatus: z.string().max(40).optional(),
        deliveryStatus: z.string().max(40).optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_list_orders', requiredScope: 'orders:read' }, args, () => backend.listOrders(args)),
  );

  server.registerTool(
    'shop_list_coupons',
    {
      title: '查询卡券/卡密批次',
      description: '查看卡券批次类型（文本/批量卡密/图片/API）、可用库存与状态。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        keyword: z.string().max(100).optional(),
        status: z.string().max(40).optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_list_coupons', requiredScope: 'coupons:read' }, args, () => backend.listCoupons(args)),
  );

  // ---- Conversations & Controlled Messaging ----
  server.registerTool(
    'shop_list_conversations',
    {
      title: '查询闲鱼聊天会话',
      description: '查看最近会话列表，包括未读数、买卖角色（seller/buyer/unknown）、托管模式与最后消息摘要。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_list_conversations', requiredScope: 'messages:read' }, args, () => backend.listConversations(args)),
  );

  server.registerTool(
    'shop_get_conversation_messages',
    {
      title: '读取会话消息历史',
      description: '读取指定闲鱼会话的近期聊天消息正文与发送方向。',
      inputSchema: {
        conversationId: z.string().uuid().describe('会话 ID'),
        limit: z.number().int().min(1).max(100).optional().describe('返回消息条数，默认 30'),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_get_conversation_messages', requiredScope: 'messages:read' }, args, () => backend.listConversationMessages(args)),
  );

  server.registerTool(
    'shop_send_message',
    {
      title: '发送人工聊天消息（需显式确认）',
      description: '向指定闲鱼会话发送一条人工文本消息。高风险外部发送动作：必须由用户在微信或对话中明确确认后传入 confirmed=true 才会执行。',
      inputSchema: {
        conversationId: z.string().uuid().describe('目标会话 ID'),
        text: z.string().min(1).max(1000).describe('要发送的文本内容'),
        confirmed: z.boolean().describe('必须为 true 才执行外发；若用户尚未确认请先向用户复述发送内容并征求确认'),
        idempotencyKey: z.string().max(120).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'shop_send_message', requiredScope: 'messages:write' }, { conversationId: args.conversationId, confirmed: args.confirmed, textLength: args.text.length }, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '发送外部聊天消息属于高风险操作，请先向用户复述目标会话与消息内容，获得明确确认后再传 confirmed=true 调用。');
      }
      return backend.sendConversationMessage(args);
    }),
  );

  // ---- Workspace Agent Orchestration ----
  server.registerTool(
    'workspace_start_run',
    {
      title: '发起 Workspace 运营任务',
      description: '在指定账号下向 FishAgent Workspace 运营副驾下发自然语言任务（查询直接返回结果；写操作会自动生成待确认预览单）。',
      inputSchema: {
        accountId: z.string().uuid().describe('目标闲鱼账号 ID'),
        instruction: z.string().min(1).max(2000).describe('自然语言运营指令'),
        sessionId: z.string().uuid().optional().describe('可选：复用已有 Workspace 会话 ID，不传则自动新建'),
        title: z.string().max(100).optional().describe('新建会话时的标题'),
      },
    },
    async (args) => runTool(backend, { toolName: 'workspace_start_run', requiredScope: 'workspace:run' }, { accountId: args.accountId, sessionId: args.sessionId }, () => backend.startWorkspaceRun(args)),
  );

  server.registerTool(
    'workspace_resolve_confirmation',
    {
      title: '确认或取消 Workspace 待确认计划',
      description: '对 Workspace 生成的写操作二次确认单执行 confirm（必须 confirmed=true）或 cancel。',
      inputSchema: {
        runId: z.string().uuid().describe('Workspace Run ID'),
        decision: z.enum(['confirm', 'cancel']).describe('confirm 确认执行，cancel 取消计划'),
        expectedVersion: z.number().int().min(1).describe('待确认计划的乐观锁版本号（来自 workspace_start_run 返回的 confirmation.version）'),
        confirmed: z.boolean().describe('执行 confirm 时必须为 true'),
      },
    },
    async (args) => runTool(backend, { toolName: 'workspace_resolve_confirmation', requiredScope: 'workspace:run' }, args, async () => {
      if (args.decision === 'confirm' && args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '确认执行 Workspace 写操作前，必须向用户核对预览清单并传入 confirmed=true。');
      }
      return backend.resolveWorkspaceConfirmation({ runId: args.runId, decision: args.decision, expectedVersion: args.expectedVersion });
    }),
  );
}

/**
 * Direct in-process backend used by `/mcp` Streamable HTTP endpoint.
 * Strictly enforces API key scopes, restricted account intersection, and audit logging.
 */
export function createDirectMcpBackend(runtime: AppRuntime, authContext: AuthContext, traceId: string): FishAgentMcpBackend {
  const adminId = authContext.admin.id;
  const requestId = `mcp_${createId()}`;

  return {
    async authorize(meta) {
      if (authContext.authMethod === 'api_key' && !authContext.apiKeyScopes?.has(meta.requiredScope)) {
        throw new ServiceError(403, 'API_KEY_SCOPE_FORBIDDEN', `missing required api key scope: ${meta.requiredScope}`, { requiredScope: meta.requiredScope });
      }
    },

    async audit(meta, args, ok, errorCode) {
      await runtime.store.recordAudit({
        id: createId(),
        actorType: authContext.authMethod === 'api_key' ? 'api_key' : 'admin',
        actorId: adminId,
        action: `mcp.tool.${meta.toolName}`,
        targetRef: authContext.apiKeyId ?? authContext.session.id,
        requestId,
        traceId,
        payloadDigest: digestJson({ tool: meta.toolName, ok, errorCode: errorCode ?? null, argsKeys: Object.keys(args) }),
        reason: errorCode,
        createdAt: new Date().toISOString(),
      });
    },

    async listNotificationChannels() {
      return { items: await runtime.notifications.listChannels(adminId) };
    },

    async pollNotificationInbox(input) {
      return { items: await runtime.notifications.pollInbox(adminId, input) };
    },

    async ackNotificationInbox(input) {
      return { acknowledged: await runtime.notifications.ackInbox(adminId, input.deliveryIds) };
    },

    async listNotificationDeliveries(input) {
      return {
        items: await runtime.notifications.listDeliveries(adminId, {
          channelId: input.channelId,
          eventType: input.eventType as NotificationEventType | undefined,
          status: input.status as NotificationDeliveryStatus | undefined,
          limit: input.limit,
        }),
      };
    },

    async testNotificationChannel(input) {
      return runtime.notifications.testChannel({ adminId, channelId: input.channelId, requestId, traceId });
    },

    async listAccounts(input) {
      const page = await runtime.accounts.list(adminId, {
        search: input.search,
        status: input.status as import('./domain.js').AccountStatus | undefined,
        page: input.page,
        pageSize: input.pageSize,
      });
      const scoped = filterByApiKeyAccounts(authContext, page.items, 'id');
      const items = await accountOverviews(scoped, adminId, runtime.autoReplyAgentSettings);
      return { ...page, items, total: authContext.restrictedAccountIds ? items.length : page.total };
    },

    async listRiskNotifications() {
      const items = filterByApiKeyAccounts(authContext, await runtime.store.listRiskNotifications(adminId));
      return { items };
    },

    async getDashboard(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.dashboard.getSnapshot(adminId, {
        accountId: input.accountId,
        range: input.range ?? '7d',
        from: input.from,
        to: input.to,
      });
    },

    async getAgentDynamics(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const now = new Date();
      const to = input.to ?? now.toISOString();
      const from = input.from ?? new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
      return runtime.autoReplyActivity.summary({ adminId, accountId: input.accountId, from, to });
    },

    async listProducts(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const page = await runtime.products.list(adminId, {
        accountId: input.accountId,
        keyword: input.keyword,
        status: input.status as import('./domain.js').ProductStatus | undefined,
        page: input.page,
        pageSize: input.pageSize,
      });
      const items = filterByApiKeyAccounts(authContext, page.items);
      return {
        total: authContext.restrictedAccountIds ? items.length : page.total,
        page: page.page,
        pageSize: page.pageSize,
        items: items.map((item) => ({
          id: item.id,
          accountId: item.accountId,
          externalProductRef: item.externalProductRef,
          title: item.title,
          status: item.status,
          priceMinor: item.priceMinor,
          hasKnowledgeBase: Boolean(item.knowledgeBase?.trim()),
          updatedAt: item.updatedAt,
        })),
      };
    },

    async listOrders(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const page = await runtime.orders.list(adminId, {
        accountId: input.accountId,
        keyword: input.keyword,
        paymentStatus: input.paymentStatus as import('./domain.js').OrderListQuery['paymentStatus'],
        deliveryStatus: input.deliveryStatus as import('./domain.js').OrderListQuery['deliveryStatus'],
        page: input.page,
        pageSize: input.pageSize,
      });
      const items = filterByApiKeyAccounts(authContext, page.items);
      return {
        total: authContext.restrictedAccountIds ? items.length : page.total,
        page: page.page,
        pageSize: page.pageSize,
        items,
      };
    },

    async listCoupons(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const page = await runtime.coupons.list(adminId, {
        accountId: input.accountId,
        keyword: input.keyword,
        status: input.status as import('./domain.js').CouponBatchStatus | undefined,
        page: input.page,
        pageSize: input.pageSize,
      });
      const items = filterByApiKeyAccounts(authContext, page.items);
      return {
        total: authContext.restrictedAccountIds ? items.length : page.total,
        page: page.page,
        pageSize: page.pageSize,
        items,
      };
    },

    async listConversations(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const result = await runtime.messages.listConversations(adminId, {
        accountId: input.accountId,
        limit: input.limit ?? 30,
        refreshExternal: false,
      });
      return { ...result, items: filterByApiKeyAccounts(authContext, result.items) };
    },

    async listConversationMessages(input) {
      const conversation = await runtime.messages.getConversation(adminId, input.conversationId);
      assertApiKeyAccountAllowed(authContext, conversation.accountId);
      const result = await runtime.messages.listMessages(adminId, input.conversationId, {
        limit: input.limit ?? 30,
        refreshExternal: false,
      });
      return { conversation: { id: conversation.conversationId, accountId: conversation.accountId, buyerDisplayName: conversation.buyerDisplayName, tradeRole: conversation.tradeRole, handlingMode: conversation.handlingMode }, ...result };
    },

    async sendConversationMessage(input) {
      const conversation = await runtime.messages.getConversation(adminId, input.conversationId);
      assertApiKeyAccountAllowed(authContext, conversation.accountId);
      const result = await runtime.xianyuIm.sendText(adminId, conversation.accountId, conversation.conversationId, input.text, input.idempotencyKey ?? requestId, traceId);
      return result;
    },

    async startWorkspaceRun(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      let sessionId = input.sessionId;
      if (!sessionId) {
        const session = await runtime.workspace.createSession({
          adminId,
          accountId: input.accountId,
          title: input.title ?? `MCP · ${input.instruction.slice(0, 24)}`,
          instruction: input.instruction,
          requestId,
          traceId,
        });
        sessionId = session.id;
      }
      return runtime.workspace.startRun({
        adminId,
        accountId: input.accountId,
        sessionId,
        instruction: input.instruction,
        requestId,
        traceId,
      });
    },

    async resolveWorkspaceConfirmation(input) {
      const run = await runtime.workspace.getRun({ adminId, runId: input.runId });
      assertApiKeyAccountAllowed(authContext, run.accountId);
      if (input.decision === 'cancel') {
        return runtime.workspace.cancelRun({ adminId, runId: input.runId, expectedVersion: input.expectedVersion, requestId, traceId });
      }
      return runtime.workspace.confirmRun({ adminId, runId: input.runId, expectedVersion: input.expectedVersion, requestId, traceId });
    },
  };
}

/**
 * HTTP proxy backend used by `mcp-stdio.ts` so stdio MCP clients go through
 * the exact same Bearer API Key authentication, rate limiting, and audit path.
 */
export function createHttpProxyMcpBackend(options: {
  apiBaseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}): FishAgentMcpBackend {
  const baseUrl = options.apiBaseUrl.replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  async function apiCall(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<unknown> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${options.apiKey}`,
      accept: 'application/json',
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const parsed = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      data?: unknown;
      message?: string;
      error?: { code?: string; details?: unknown };
    };
    if (!response.ok || parsed.success === false) {
      throw new ServiceError(
        response.status || 502,
        parsed.error?.code ?? `HTTP_${response.status}`,
        parsed.message ?? `API request failed (${response.status})`,
        parsed.error?.details,
      );
    }
    return parsed.data ?? parsed;
  }

  function qs(entries: Record<string, string | number | undefined>): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(entries)) {
      if (value !== undefined && value !== '') params.set(key, String(value));
    }
    const text = params.toString();
    return text ? `?${text}` : '';
  }

  return {
    async authorize() {
      // Enforced remotely by the FishAgent HTTP API using the Bearer API Key.
    },
    listNotificationChannels: () => apiCall('GET', '/api/v1/notifications/channels'),
    pollNotificationInbox: (input) => apiCall('POST', '/api/v1/notifications/inbox/poll', input),
    ackNotificationInbox: (input) => apiCall('POST', '/api/v1/notifications/inbox/ack', input),
    listNotificationDeliveries: (input) => apiCall('GET', `/api/v1/notifications/deliveries${qs(input)}`),
    testNotificationChannel: (input) => apiCall('POST', `/api/v1/notifications/channels/${encodeURIComponent(input.channelId)}/test`, {}),
    listAccounts: (input) => apiCall('GET', `/api/v1/accounts${qs(input)}`),
    listRiskNotifications: () => apiCall('GET', '/api/v1/accounts/risk-notifications'),
    getDashboard: (input) => apiCall('GET', `/api/v1/dashboard/snapshot${qs(input)}`),
    getAgentDynamics: (input) => apiCall('GET', `/api/v1/auto-reply/activity/summary${qs(input)}`),
    listProducts: (input) => apiCall('GET', `/api/v1/products${qs(input)}`),
    listOrders: (input) => apiCall('GET', `/api/v1/orders${qs(input)}`),
    listCoupons: (input) => apiCall('GET', `/api/v1/coupons/batches${qs(input)}`),
    listConversations: (input) => apiCall('GET', `/api/v1/conversations${qs({ ...input, refreshExternal: 'false' })}`),
    listConversationMessages: (input) => apiCall('GET', `/api/v1/conversations/${encodeURIComponent(input.conversationId)}/messages${qs({ limit: input.limit, refreshExternal: 'false' })}`),
    sendConversationMessage: (input) => apiCall('POST', `/api/v1/conversations/${encodeURIComponent(input.conversationId)}/messages`, { text: input.text }, input.idempotencyKey ?? `mcp-${createId()}`),
    async startWorkspaceRun(input) {
      let sessionId = input.sessionId;
      if (!sessionId) {
        const created = (await apiCall('POST', '/api/v1/workspace/agent-sessions', {
          accountId: input.accountId,
          title: input.title ?? `MCP · ${input.instruction.slice(0, 24)}`,
          instruction: input.instruction,
        }, `mcp-sess-${createId()}`)) as { id: string };
        sessionId = created.id;
      }
      return apiCall('POST', '/api/v1/workspace/runs', {
        accountId: input.accountId,
        sessionId,
        instruction: input.instruction,
      }, `mcp-run-${createId()}`);
    },
    resolveWorkspaceConfirmation: (input) => apiCall(
      'POST',
      `/api/v1/workspace/runs/${encodeURIComponent(input.runId)}/${input.decision}`,
      { expectedVersion: input.expectedVersion },
      `mcp-${input.decision}-${createId()}`,
    ),
  };
}
