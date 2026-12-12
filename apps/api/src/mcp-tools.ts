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
  marketSearchItems(input: { accountId: string; keyword: string; minPriceYuan?: number; maxPriceYuan?: number; excludeKeywords?: string[]; limit?: number }): Promise<unknown>;
  marketListRules(input: { enabled?: boolean }): Promise<unknown>;
  marketUpsertRule(input: { ruleId?: string; monitorAccountId?: string; name?: string; ruleType?: 'keyword_search' | 'item_watch'; queryKeyword?: string; targetItemId?: string; excludeKeywords?: string[]; minPriceYuan?: number; maxPriceYuan?: number; discountThresholdPct?: number; cityFilter?: string; freeShippingOnly?: boolean; personalSellerOnly?: boolean; pollIntervalSeconds?: number; aiFilterEnabled?: boolean; aiMinScore?: number; aiCustomCriteria?: string; actionMode?: 'notify_only' | 'notify_and_inquire'; inquireTemplate?: string; inquireMaxPerDay?: number; enabled?: boolean }): Promise<unknown>;
  marketDeleteRule(input: { ruleId: string }): Promise<unknown>;
  marketRunRuleNow(input: { ruleId: string }): Promise<unknown>;
  marketGetItemHistory(input: { itemIdOrExternalId: string; limit?: number }): Promise<unknown>;
  marketGetBenchmark(input: { ruleId: string }): Promise<unknown>;
  marketListDeals(input: { ruleId?: string; aiStatus?: string; limit?: number; since?: string }): Promise<unknown>;
  marketEvaluateItem(input: { externalItemId: string; accountId: string; customCriteria?: string }): Promise<unknown>;
  marketInquireDeal(input: { dealId: string; accountId?: string; message?: string }): Promise<unknown>;
  opsListBuyerRisk(input: { accountId?: string; riskLevel?: string; q?: string; limit?: number }): Promise<unknown>;
  opsUpsertBuyerRisk(input: { accountId?: string; buyerRef: string; buyerNickname?: string; riskLevel: 'blacklist' | 'greylist' | 'vip'; blockAutoDelivery?: boolean; forceHandoff?: boolean; reason: string; tags?: string[] }): Promise<unknown>;
  opsDeleteBuyerRisk(input: { entryId: string }): Promise<unknown>;
  opsGetProductPricing(input: { productId: string }): Promise<unknown>;
  opsSetProductPricing(input: { productId: string; goodsKind?: 'physical' | 'virtual'; firstOfferFloorYuan?: number | null; hardFloorYuan?: number | null; freeShippingFloorYuan?: number | null; agingRelaxEnabled?: boolean; agingDaysThreshold?: number; agingExtraDiscountYuan?: number; linkedMarketRuleId?: string | null; negotiationNotes?: string | null }): Promise<unknown>;
  opsGetBusinessSummary(input: { accountIds?: string[]; windowHours?: number; staleDaysThreshold?: number; lowStockThreshold?: number }): Promise<unknown>;
  opsSendDigestNow(input: { scheduleId?: string; windowHours?: number }): Promise<unknown>;
  opsCheckCouponStock(input: { accountId?: string }): Promise<unknown>;
  opsGetProfitSummary(input: { accountId?: string; goodsKind?: 'physical' | 'virtual'; from?: string; to?: string }): Promise<unknown>;
  opsGetInventoryAging(input: { accountId?: string }): Promise<unknown>;
  opsUpdateOrderCost(input: { orderId: string; goodsKind?: 'physical' | 'virtual'; refundYuan?: number; itemCostYuan?: number; shippingCostYuan?: number; extraCostYuan?: number; platformFeeYuan?: number; note?: string | null }): Promise<unknown>;
  opsListStaleListings(input: { accountId?: string; enqueueSuggestions?: boolean }): Promise<unknown>;
  opsApproveListingAction(input: { jobId: string }): Promise<unknown>;
  opsPolishListing(input: { productId: string; dryRun?: boolean }): Promise<unknown>;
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

  // ---- Market Search, Price History & Deal Radar ----
  server.registerTool(
    'market_search_items',
    {
      title: '低频搜索闲鱼在售商品',
      description: '使用已授权巡检的账号按关键词和价格区间实时搜索闲鱼在售商品（单页低频安全模式）。',
      inputSchema: {
        accountId: z.string().uuid().describe('已开启低频选品巡检权限的账号 ID'),
        keyword: z.string().min(1).max(120).describe('搜索关键词，如 Mac mini M4'),
        minPriceYuan: z.number().min(0).optional().describe('最低价（元，用于过滤 ¥1 引流占位）'),
        maxPriceYuan: z.number().min(0).optional().describe('最高价（元）'),
        excludeKeywords: z.array(z.string()).max(30).optional().describe('排除词列表，如 ["定金","配件","坏"]'),
        limit: z.number().int().min(1).max(30).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_search_items', requiredScope: 'market:read' }, args, () => backend.marketSearchItems(args)),
  );

  server.registerTool(
    'market_list_rules',
    {
      title: '列出选品与单品盯盘规则',
      description: '查看当前配置的闲鱼关键词监控与单品降价盯盘规则、巡检间隔、下次运行时间及健康状态。',
      inputSchema: {
        enabled: z.boolean().optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_list_rules', requiredScope: 'market:read' }, args, () => backend.marketListRules(args)),
  );

  server.registerTool(
    'market_upsert_rule',
    {
      title: '创建或修改低价监控 / 盯盘规则',
      description: '新建（不传 ruleId）或修改（传入 ruleId）关键词低价搜品或单品降价盯盘规则。默认 420 秒低频巡检并启用夜间自动降频。',
      inputSchema: {
        ruleId: z.string().uuid().optional().describe('传入则更新已有规则，不传则新建'),
        monitorAccountId: z.string().uuid().optional().describe('新建时必填：已开启巡检许可的闲鱼账号 ID'),
        name: z.string().min(1).max(100).optional().describe('规则名称'),
        ruleType: z.enum(['keyword_search', 'item_watch']).optional().describe('keyword_search 关键词搜品 / item_watch 单品盯盘'),
        queryKeyword: z.string().max(120).optional().describe('关键词搜索词'),
        targetItemId: z.string().max(200).optional().describe('单品盯盘目标闲鱼商品 ID 或完整链接'),
        excludeKeywords: z.array(z.string()).max(30).optional(),
        minPriceYuan: z.number().min(0).optional().describe('最低价（元）'),
        maxPriceYuan: z.number().min(0).optional().describe('目标最高价（元）'),
        discountThresholdPct: z.number().gt(0).lt(95).optional().describe('低于近7天中位价百分比阈值，如 20 表示 8 折以下'),
        cityFilter: z.string().max(40).optional(),
        freeShippingOnly: z.boolean().optional(),
        personalSellerOnly: z.boolean().optional(),
        pollIntervalSeconds: z.number().int().min(180).max(86400).optional().describe('巡检间隔（秒，硬下限 180 秒，推荐 420 秒）'),
        aiFilterEnabled: z.boolean().optional(),
        aiMinScore: z.number().int().min(0).max(100).optional(),
        aiCustomCriteria: z.string().max(500).optional().describe('自定义 AI 验货偏好，如“必须国行无拆修带原盒”'),
        actionMode: z.enum(['notify_only', 'notify_and_inquire']).optional().describe('notify_only 仅推送，notify_and_inquire 命中后自动买方首句问询'),
        inquireTemplate: z.string().max(300).optional().describe('L2 自动问询话术模板，支持 {{title}} 和 {{price}}'),
        inquireMaxPerDay: z.number().int().min(0).max(20).optional().describe('单规则 24 小时自动询盘上限（0-20）'),
        enabled: z.boolean().optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_upsert_rule', requiredScope: 'market:write' }, args, () => backend.marketUpsertRule(args)),
  );

  server.registerTool(
    'market_delete_rule',
    {
      title: '删除监控规则（保留已沉淀历史价）',
      description: '删除监控规则但完整保留已记录的商品历史价格快照；需显式 confirmed=true。',
      inputSchema: {
        ruleId: z.string().uuid(),
        confirmed: z.boolean(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_delete_rule', requiredScope: 'market:write' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '删除监控规则前请向用户确认并传入 confirmed=true。');
      }
      return backend.marketDeleteRule({ ruleId: args.ruleId });
    }),
  );

  server.registerTool(
    'market_run_rule_now',
    {
      title: '立即触发一次低频规则巡检',
      description: '手动立即运行一次指定监控规则（仍受单账号串行与风控冷却保护）。',
      inputSchema: {
        ruleId: z.string().uuid(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_run_rule_now', requiredScope: 'market:write' }, args, () => backend.marketRunRuleNow(args)),
  );

  server.registerTool(
    'market_get_item_history',
    {
      title: '查询商品历史价格轨迹',
      description: '按闲鱼商品 ID、链接或内部 UUID 查询该商品的历次价格变动快照、历史最低/最高价与卖家画像。',
      inputSchema: {
        itemIdOrExternalId: z.string().min(4).max(200).describe('闲鱼商品 ID、完整商品 URL 或 marketItemId'),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_get_item_history', requiredScope: 'market:read' }, args, () => backend.marketGetItemHistory(args)),
  );

  server.registerTool(
    'market_get_benchmark',
    {
      title: '查询品类 7d/30d 市场行情中位价',
      description: '返回指定监控规则近 7 天与 30 天的在售中位价、P25、P10 低价分位线以及近似成交中位价。',
      inputSchema: {
        ruleId: z.string().uuid(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_get_benchmark', requiredScope: 'market:read' }, args, () => backend.marketGetBenchmark(args)),
  );

  server.registerTool(
    'market_list_deals',
    {
      title: '查看最新低价捡漏与降价事件',
      description: '查询最新命中的高性价比商品、折价率、AI 验货评分、风险标记与闲鱼直达链接。',
      inputSchema: {
        ruleId: z.string().uuid().optional(),
        aiStatus: z.enum(['skipped', 'passed', 'rejected', 'error']).optional(),
        since: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_list_deals', requiredScope: 'market:read' }, args, () => backend.marketListDeals(args)),
  );

  server.registerTool(
    'market_evaluate_item',
    {
      title: '调用 AI 实时验货评估指定闲鱼链接',
      description: '抓取指定闲鱼商品 ID/链接的完整图文详情并调用多模态 AI 判断是否为真低价、有无拆修/定金/空盒陷阱。',
      inputSchema: {
        externalItemId: z.string().min(4).max(200).describe('闲鱼商品 ID 或完整链接'),
        accountId: z.string().uuid().describe('已开启巡检许可的闲鱼账号 ID'),
        customCriteria: z.string().max(500).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_evaluate_item', requiredScope: 'market:read' }, args, () => backend.marketEvaluateItem(args)),
  );

  server.registerTool(
    'market_inquire_deal',
    {
      title: '向低价卖家发起高意向买方首条咨询（需人工确认）',
      description: '对命中的捡漏/降价事件向卖家发送首条买方咨询。强制在发消息前将本地会话锁定为 trade_role=buyer（避免误触发卖家 AI 自动回复），并校验 24 小时同卖家冷却与每日安全限额。必须先向用户确认并传 confirmed=true。',
      inputSchema: {
        dealId: z.string().uuid().describe('捡漏事件 dealId'),
        accountId: z.string().uuid().optional().describe('可选：覆盖发送咨询使用的闲鱼账号 ID'),
        message: z.string().min(2).max(300).optional().describe('可选：发送给卖家的买方首句，留空则使用规则模板或默认问询话术'),
        confirmed: z.boolean().describe('必须显式为 true，表示用户已确认向卖家发送买方消息'),
      },
    },
    async (args) => runTool(backend, { toolName: 'market_inquire_deal', requiredScope: 'market:engage' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '向外部卖家发送买方问询属于对外发送操作，必须先向用户确认并传入 confirmed=true');
      }
      return backend.marketInquireDeal({ dealId: args.dealId, accountId: args.accountId, message: args.message });
    }),
  );

  // ---- Operations Center: Buyer Risk & Product Pricing Policies (VS-5) ----
  server.registerTool(
    'ops_list_buyer_risk',
    {
      title: '查询买家风控灰黑名单',
      description: '查看已登记的买家黑名单、灰名单与 VIP 白名单，含拦截命中次数与风控原因。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        riskLevel: z.enum(['blacklist', 'greylist', 'vip']).optional(),
        q: z.string().max(100).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_list_buyer_risk', requiredScope: 'ops:read' }, args, () => backend.opsListBuyerRisk(args)),
  );

  server.registerTool(
    'ops_upsert_buyer_risk',
    {
      title: '新增或更新买家风控名单（需确认）',
      description: '将指定闲鱼买家 ID 加入黑名单/灰名单/VIP。黑名单将硬阻断虚拟卡密自动发货并强制 AI 客服转人工。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().optional().describe('可选：仅对单个账号生效，留空表示全局生效'),
        buyerRef: z.string().min(1).max(120).describe('闲鱼买家精确 ID（可自动剥离 @goofish）'),
        buyerNickname: z.string().max(120).optional(),
        riskLevel: z.enum(['blacklist', 'greylist', 'vip']),
        blockAutoDelivery: z.boolean().optional(),
        forceHandoff: z.boolean().optional(),
        reason: z.string().min(1).max(500),
        tags: z.array(z.string().max(32)).max(10).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认写入风控名单'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_upsert_buyer_risk', requiredScope: 'ops:write' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '修改买家风控名单会影响自动发货与客服拦截，必须先向用户确认并传入 confirmed=true');
      }
      const { confirmed: _confirmed, ...rest } = args;
      return backend.opsUpsertBuyerRisk(rest);
    }),
  );

  server.registerTool(
    'ops_delete_buyer_risk',
    {
      title: '移除买家风控名单记录（需确认）',
      description: '从买家风控名单中删除指定记录，恢复正常自动发货与 AI 客服。必须传 confirmed=true。',
      inputSchema: {
        entryId: z.string().uuid(),
        confirmed: z.boolean().describe('必须显式为 true，确认移除风控记录'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_delete_buyer_risk', requiredScope: 'ops:write' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '移除买家风控记录必须先向用户确认并传入 confirmed=true');
      }
      return backend.opsDeleteBuyerRisk({ entryId: args.entryId });
    }),
  );

  server.registerTool(
    'ops_get_product_pricing',
    {
      title: '查询商品议价底线与类型策略',
      description: '查看指定商品的实物/虚拟属性、挂牌价、首轮可让价、绝对底价红线、库龄放宽状态与关联行情中位价。',
      inputSchema: {
        productId: z.string().uuid(),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_get_product_pricing', requiredScope: 'products:read' }, args, () => backend.opsGetProductPricing(args)),
  );

  server.registerTool(
    'ops_set_product_pricing',
    {
      title: '设置商品类型与议价底线（需确认）',
      description: '配置商品为实物或虚拟，设置首轮可让价、绝对底价红线（单位：元）、包邮门槛与库龄放宽规则。AI 客服将严守底价红线。必须传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid(),
        goodsKind: z.enum(['physical', 'virtual']).optional(),
        firstOfferFloorYuan: z.number().min(0).nullable().optional(),
        hardFloorYuan: z.number().min(0).nullable().optional(),
        freeShippingFloorYuan: z.number().min(0).nullable().optional(),
        agingRelaxEnabled: z.boolean().optional(),
        agingDaysThreshold: z.number().int().min(1).max(365).optional(),
        agingExtraDiscountYuan: z.number().min(0).optional(),
        linkedMarketRuleId: z.string().uuid().nullable().optional(),
        negotiationNotes: z.string().max(1000).nullable().optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认更新商品议价底线'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_set_product_pricing', requiredScope: 'products:write' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '修改商品底价红线会直接影响 AI 客服议价与自动调价下限，必须先向用户确认并传入 confirmed=true');
      }
      const { confirmed: _confirmed, ...rest } = args;
      return backend.opsSetProductPricing(rest);
    }),
  );

  // ---- Operations Center: Business Digest & Coupon Stock Alerts (VS-6) ----
  server.registerTool(
    'ops_get_business_summary',
    {
      title: '获取实时经营汇总与微信简报预览',
      description: '聚合指定时间窗口内的成交额（实物 vs 虚拟分拆）、待人工会话、买家风控拦截、卡密低库存批次、实物滞销清单、盯盘命中与利润摘要。零外部闲鱼请求。',
      inputSchema: {
        accountIds: z.array(z.string().uuid()).optional(),
        windowHours: z.number().int().min(1).max(720).optional().describe('统计窗口小时数，默认 24（周报可传 168）'),
        staleDaysThreshold: z.number().int().min(1).max(365).optional(),
        lowStockThreshold: z.number().int().min(0).max(10000).optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_get_business_summary', requiredScope: 'ops:read' }, args, () => backend.opsGetBusinessSummary(args)),
  );

  server.registerTool(
    'ops_send_digest_now',
    {
      title: '立即推送一次经营日报到微信通知渠道（需确认）',
      description: '生成最新经营简报并立即通过微工作台/Hermes 收件箱/Webhook 投递。必须传 confirmed=true。',
      inputSchema: {
        scheduleId: z.string().uuid().optional().describe('可选：指定已有日程 ID，不传则按即时简报发送'),
        windowHours: z.number().int().min(1).max(720).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认立即发送经营日报通知'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_send_digest_now', requiredScope: 'ops:write' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '立即推送经营日报会向外部通知渠道发消息，必须先向用户确认并传入 confirmed=true');
      }
      return backend.opsSendDigestNow({ scheduleId: args.scheduleId, windowHours: args.windowHours });
    }),
  );

  server.registerTool(
    'ops_check_coupon_stock',
    {
      title: '查询虚拟卡密库存水位与可售天数',
      description: '列出所有在用卡密批次的剩余数量、近 7 天消耗速度、预计可售天数及低库存预警状态。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_check_coupon_stock', requiredScope: 'ops:read' }, args, () => backend.opsCheckCouponStock(args)),
  );

  // ---- Operations Center: Profit Ledger & Inventory Aging (VS-7) ----
  server.registerTool(
    'ops_get_profit_summary',
    {
      title: '查询实物/虚拟真实利润汇总报表',
      description: '返回指定时间段的真实净利润、净利率、ROI、平台服务费（默认 0.6%）、运费、退款及实物/虚拟分拆明细。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        goodsKind: z.enum(['physical', 'virtual']).optional(),
        from: z.string().optional().describe('起始 ISO 时间'),
        to: z.string().optional().describe('截止 ISO 时间'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_get_profit_summary', requiredScope: 'ops:read' }, args, () => backend.opsGetProfitSummary(args)),
  );

  server.registerTool(
    'ops_get_inventory_aging',
    {
      title: '查询实物压货库龄与虚拟卡密库存资金占用',
      description: '统计在售实物占用资金总额、平均在库天数、分档库龄（0-7d/8-14d/15-30d/30d+）及虚拟卡密库存成本总额。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_get_inventory_aging', requiredScope: 'ops:read' }, args, () => backend.opsGetInventoryAging(args)),
  );

  server.registerTool(
    'ops_update_order_cost',
    {
      title: '修正单笔订单采购/运费/退款成本并重算净利（需确认）',
      description: '手工修正单笔订单的采购成本、运费、其他成本、退款或平台服务费（单位：元），立即重算真实净利润。必须传 confirmed=true。',
      inputSchema: {
        orderId: z.string().uuid(),
        goodsKind: z.enum(['physical', 'virtual']).optional(),
        refundYuan: z.number().min(0).optional(),
        itemCostYuan: z.number().min(0).optional(),
        shippingCostYuan: z.number().min(0).optional(),
        extraCostYuan: z.number().min(0).optional(),
        platformFeeYuan: z.number().min(0).optional(),
        note: z.string().max(500).nullable().optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认修改订单成本台账'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_update_order_cost', requiredScope: 'ops:write' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '修改订单利润账本成本必须先向用户确认并传入 confirmed=true');
      }
      const { confirmed: _confirmed, ...rest } = args;
      return backend.opsUpdateOrderCost(rest);
    }),
  );

  // ---- Operations Center: Listing Growth Ops (VS-8) ----
  server.registerTool(
    'ops_list_stale_listings',
    {
      title: '诊断滞销商品与偏离行情的调价建议',
      description: '纯本地分析在售商品的上架天数、近期想要变化、与关联 7d 行情中位价的偏离度及安全建议价（严格不低于商品绝对底价）。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        enqueueSuggestions: z.boolean().optional().describe('是否同步生成待审批阶梯调价任务'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_list_stale_listings', requiredScope: 'ops:read' }, args, () => backend.opsListStaleListings(args)),
  );

  server.registerTool(
    'ops_approve_listing_action',
    {
      title: '审批并执行滞销阶梯调价/擦亮任务（需确认）',
      description: '审批指定 listing_action_job 并按账号低频安全策略执行（dry_run 模式仅演练，live 模式受底价红线、每日上限与风控熔断保护）。必须传 confirmed=true。',
      inputSchema: {
        jobId: z.string().uuid(),
        confirmed: z.boolean().describe('必须显式为 true，确认审批执行该商品运营动作'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_approve_listing_action', requiredScope: 'ops:write' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '审批执行商品调价/擦亮会触发账号外发动作，必须先向用户确认并传入 confirmed=true');
      }
      return backend.opsApproveListingAction({ jobId: args.jobId });
    }),
  );

  server.registerTool(
    'ops_polish_listing',
    {
      title: '触发单件商品低频擦亮（需确认）',
      description: '对指定商品执行一次低频擦亮（受账号权限开关、单品 24h 冷却、单账号每日上限与风控熔断保护，支持 dryRun 演练）。必须传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid(),
        dryRun: z.boolean().optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认触发商品擦亮'),
      },
    },
    async (args) => runTool(backend, { toolName: 'ops_polish_listing', requiredScope: 'ops:write' }, args, async () => {
      if (args.confirmed !== true) {
        throw new ServiceError(409, 'CONFIRMATION_REQUIRED', '触发商品擦亮必须先向用户确认并传入 confirmed=true');
      }
      return backend.opsPolishListing({ productId: args.productId, dryRun: args.dryRun });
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

    async marketSearchItems(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.market.searchPreview({
        adminId,
        accountId: input.accountId,
        keyword: input.keyword,
        minPriceMinor: input.minPriceYuan !== undefined ? Math.round(input.minPriceYuan * 100) : undefined,
        maxPriceMinor: input.maxPriceYuan !== undefined ? Math.round(input.maxPriceYuan * 100) : undefined,
        excludeKeywords: input.excludeKeywords,
        limit: input.limit,
      });
    },

    async marketListRules(input) {
      return { items: await runtime.market.listRules(adminId, input) };
    },

    async marketUpsertRule(input) {
      if (input.monitorAccountId) assertApiKeyAccountAllowed(authContext, input.monitorAccountId);
      const minPriceMinor = input.minPriceYuan !== undefined ? Math.round(input.minPriceYuan * 100) : undefined;
      const maxPriceMinor = input.maxPriceYuan !== undefined ? Math.round(input.maxPriceYuan * 100) : undefined;
      if (input.ruleId) {
        const rule = await runtime.market.updateRule({
          adminId,
          ruleId: input.ruleId,
          monitorAccountId: input.monitorAccountId,
          name: input.name,
          enabled: input.enabled,
          queryKeyword: input.queryKeyword,
          excludeKeywords: input.excludeKeywords,
          targetItemId: input.targetItemId,
          minPriceMinor,
          maxPriceMinor,
          discountThresholdPct: input.discountThresholdPct,
          cityFilter: input.cityFilter,
          freeShippingOnly: input.freeShippingOnly,
          personalSellerOnly: input.personalSellerOnly,
          pollIntervalSeconds: input.pollIntervalSeconds,
          aiFilterEnabled: input.aiFilterEnabled,
          aiMinScore: input.aiMinScore,
          aiCustomCriteria: input.aiCustomCriteria,
          actionMode: input.actionMode,
          inquireTemplate: input.inquireTemplate,
          inquireMaxPerDay: input.inquireMaxPerDay,
          requestId,
          traceId,
        });
        return { rule };
      }
      if (!input.monitorAccountId || !input.name) {
        throw new ServiceError(422, 'VALIDATION_FAILED', '新建规则必须提供 monitorAccountId 与 name');
      }
      const rule = await runtime.market.createRule({
        adminId,
        monitorAccountId: input.monitorAccountId,
        name: input.name,
        ruleType: input.ruleType ?? (input.targetItemId ? 'item_watch' : 'keyword_search'),
        enabled: input.enabled,
        queryKeyword: input.queryKeyword,
        excludeKeywords: input.excludeKeywords,
        targetItemId: input.targetItemId,
        minPriceMinor,
        maxPriceMinor,
        discountThresholdPct: input.discountThresholdPct,
        cityFilter: input.cityFilter,
        freeShippingOnly: input.freeShippingOnly,
        personalSellerOnly: input.personalSellerOnly,
        pollIntervalSeconds: input.pollIntervalSeconds,
        aiFilterEnabled: input.aiFilterEnabled,
        aiMinScore: input.aiMinScore,
        aiCustomCriteria: input.aiCustomCriteria,
        actionMode: input.actionMode,
        inquireTemplate: input.inquireTemplate,
        inquireMaxPerDay: input.inquireMaxPerDay,
        requestId,
        traceId,
      });
      return { rule };
    },

    async marketDeleteRule(input) {
      await runtime.market.deleteRule({ adminId, ruleId: input.ruleId, requestId, traceId });
      return { deleted: true };
    },

    async marketRunRuleNow(input) {
      return { summary: await runtime.market.runRuleNow(adminId, input.ruleId, { skipGap: true }) };
    },

    async marketGetItemHistory(input) {
      return runtime.market.getItemPriceHistory(adminId, input.itemIdOrExternalId, input.limit);
    },

    async marketGetBenchmark(input) {
      return runtime.market.getRuleBenchmarks(adminId, input.ruleId);
    },

    async marketListDeals(input) {
      return {
        items: await runtime.market.listDeals(adminId, {
          ruleId: input.ruleId,
          aiStatus: input.aiStatus as import('./market-domain.js').MarketAiEvalStatus | undefined,
          limit: input.limit,
          since: input.since,
        }),
      };
    },

    async marketEvaluateItem(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.market.evaluateExternalItem({
        adminId,
        externalItemId: input.externalItemId,
        accountId: input.accountId,
        customCriteria: input.customCriteria,
      });
    },

    async marketInquireDeal(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.market.inquireDeal({
        adminId,
        dealId: input.dealId,
        accountId: input.accountId,
        message: input.message,
        triggerSource: 'mcp_hermes',
        requestId,
        traceId,
      });
    },

    async opsListBuyerRisk(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return {
        items: await runtime.opsRiskPricing.listBuyerRisk(adminId, {
          accountId: input.accountId,
          riskLevel: input.riskLevel as import('./ops-domain.js').BuyerRiskLevel | undefined,
          q: input.q,
          limit: input.limit,
        }),
      };
    },

    async opsUpsertBuyerRisk(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      const entry = await runtime.opsRiskPricing.upsertBuyerRisk({
        adminId,
        accountId: input.accountId,
        buyerRef: input.buyerRef,
        buyerNickname: input.buyerNickname,
        riskLevel: input.riskLevel,
        blockAutoDelivery: input.blockAutoDelivery,
        forceHandoff: input.forceHandoff,
        reason: input.reason,
        tags: input.tags,
        source: 'mcp',
        requestId,
        traceId,
      });
      return { entry };
    },

    async opsDeleteBuyerRisk(input) {
      return runtime.opsRiskPricing.deleteBuyerRisk(adminId, input.entryId, requestId, traceId);
    },

    async opsGetProductPricing(input) {
      const policy = await runtime.opsRiskPricing.getProductPricingPolicy(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, policy.accountId);
      return { policy };
    },

    async opsSetProductPricing(input) {
      const existing = await runtime.store.getProduct(adminId, input.productId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      const policy = await runtime.opsRiskPricing.upsertProductPricingPolicy({
        adminId,
        productId: input.productId,
        goodsKind: input.goodsKind,
        firstOfferFloorMinor: input.firstOfferFloorYuan === null ? null : input.firstOfferFloorYuan === undefined ? undefined : Math.round(input.firstOfferFloorYuan * 100),
        hardFloorMinor: input.hardFloorYuan === null ? null : input.hardFloorYuan === undefined ? undefined : Math.round(input.hardFloorYuan * 100),
        freeShippingFloorMinor: input.freeShippingFloorYuan === null ? null : input.freeShippingFloorYuan === undefined ? undefined : Math.round(input.freeShippingFloorYuan * 100),
        agingRelaxEnabled: input.agingRelaxEnabled,
        agingDaysThreshold: input.agingDaysThreshold,
        agingExtraDiscountMinor: input.agingExtraDiscountYuan === undefined ? undefined : Math.round(input.agingExtraDiscountYuan * 100),
        linkedMarketRuleId: input.linkedMarketRuleId,
        negotiationNotes: input.negotiationNotes,
        requestId,
        traceId,
      });
      return { policy };
    },

    async opsGetBusinessSummary(input) {
      for (const id of input.accountIds ?? []) assertApiKeyAccountAllowed(authContext, id);
      return runtime.opsDigest.previewDigest({
        adminId,
        accountIds: input.accountIds,
        windowHours: input.windowHours,
        staleDaysThreshold: input.staleDaysThreshold,
        lowStockThreshold: input.lowStockThreshold,
      });
    },

    async opsSendDigestNow(input) {
      const run = await runtime.opsDigest.sendDigestNow({
        adminId,
        scheduleId: input.scheduleId,
        windowHours: input.windowHours,
        requestId,
        traceId,
      });
      return { run };
    },

    async opsCheckCouponStock(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      const items = await runtime.opsDigest.listCouponStockStatuses(adminId, {
        accountIds: input.accountId ? [input.accountId] : undefined,
      });
      return { items };
    },

    async opsGetProfitSummary(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return { summary: await runtime.opsLedger.getProfitSummary({ adminId, ...input }) };
    },

    async opsGetInventoryAging(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return { aging: await runtime.opsLedger.getInventoryAging(adminId, input.accountId) };
    },

    async opsUpdateOrderCost(input) {
      const entry = await runtime.opsLedger.patchOrderLedger({
        adminId,
        orderId: input.orderId,
        goodsKind: input.goodsKind,
        refundMinor: input.refundYuan === undefined ? undefined : Math.round(input.refundYuan * 100),
        itemCostMinor: input.itemCostYuan === undefined ? undefined : Math.round(input.itemCostYuan * 100),
        shippingCostMinor: input.shippingCostYuan === undefined ? undefined : Math.round(input.shippingCostYuan * 100),
        extraCostMinor: input.extraCostYuan === undefined ? undefined : Math.round(input.extraCostYuan * 100),
        platformFeeMinor: input.platformFeeYuan === undefined ? undefined : Math.round(input.platformFeeYuan * 100),
        note: input.note,
        requestId,
        traceId,
      });
      return { entry };
    },

    async opsListStaleListings(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.opsGrowth.scanDiagnostics({
        adminId,
        accountId: input.accountId,
        enqueueSuggestions: input.enqueueSuggestions === true,
      });
    },

    async opsApproveListingAction(input) {
      const job = await runtime.opsGrowth.approveJob({ adminId, jobId: input.jobId, requestId, traceId });
      return { job };
    },

    async opsPolishListing(input) {
      const prod = await runtime.store.getProduct(adminId, input.productId);
      if (prod) assertApiKeyAccountAllowed(authContext, prod.accountId);
      const job = await runtime.opsGrowth.polishProductNow({
        adminId,
        productId: input.productId,
        dryRun: input.dryRun,
        requestId,
        traceId,
      });
      return { job };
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

  async function apiCall(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<unknown> {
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
    marketSearchItems: (input) => apiCall('POST', '/api/v1/market/search', {
      accountId: input.accountId,
      keyword: input.keyword,
      minPriceMinor: input.minPriceYuan !== undefined ? Math.round(input.minPriceYuan * 100) : undefined,
      maxPriceMinor: input.maxPriceYuan !== undefined ? Math.round(input.maxPriceYuan * 100) : undefined,
      excludeKeywords: input.excludeKeywords,
      limit: input.limit,
    }),
    marketListRules: (input) => apiCall('GET', `/api/v1/market/rules${qs({ enabled: input.enabled === undefined ? undefined : String(input.enabled) })}`),
    marketUpsertRule: (input) => {
      const payload = {
        monitorAccountId: input.monitorAccountId,
        name: input.name,
        ruleType: input.ruleType,
        queryKeyword: input.queryKeyword,
        targetItemId: input.targetItemId,
        excludeKeywords: input.excludeKeywords,
        minPriceMinor: input.minPriceYuan !== undefined ? Math.round(input.minPriceYuan * 100) : undefined,
        maxPriceMinor: input.maxPriceYuan !== undefined ? Math.round(input.maxPriceYuan * 100) : undefined,
        discountThresholdPct: input.discountThresholdPct,
        cityFilter: input.cityFilter,
        freeShippingOnly: input.freeShippingOnly,
        personalSellerOnly: input.personalSellerOnly,
        pollIntervalSeconds: input.pollIntervalSeconds,
        aiFilterEnabled: input.aiFilterEnabled,
        aiMinScore: input.aiMinScore,
        aiCustomCriteria: input.aiCustomCriteria,
        actionMode: input.actionMode,
        inquireTemplate: input.inquireTemplate,
        inquireMaxPerDay: input.inquireMaxPerDay,
        enabled: input.enabled,
      };
      return input.ruleId
        ? apiCall('PATCH', `/api/v1/market/rules/${encodeURIComponent(input.ruleId)}`, payload)
        : apiCall('POST', '/api/v1/market/rules', payload);
    },
    marketDeleteRule: (input) => apiCall('DELETE', `/api/v1/market/rules/${encodeURIComponent(input.ruleId)}`),
    marketRunRuleNow: (input) => apiCall('POST', `/api/v1/market/rules/${encodeURIComponent(input.ruleId)}/run-now`, {}),
    marketGetItemHistory: (input) => apiCall('GET', `/api/v1/market/items/${encodeURIComponent(input.itemIdOrExternalId)}/price-history${qs({ limit: input.limit })}`),
    marketGetBenchmark: (input) => apiCall('GET', `/api/v1/market/rules/${encodeURIComponent(input.ruleId)}/benchmark`),
    marketListDeals: (input) => apiCall('GET', `/api/v1/market/deals${qs(input)}`),
    marketEvaluateItem: (input) => apiCall('POST', `/api/v1/market/items/${encodeURIComponent(input.externalItemId)}/evaluate`, {
      accountId: input.accountId,
      customCriteria: input.customCriteria,
    }),
    marketInquireDeal: (input) => apiCall('POST', `/api/v1/market/deals/${encodeURIComponent(input.dealId)}/inquire`, {
      accountId: input.accountId,
      message: input.message,
    }),
    opsListBuyerRisk: (input) => apiCall('GET', `/api/v1/ops/buyer-risk${qs(input)}`),
    opsUpsertBuyerRisk: (input) => apiCall('POST', '/api/v1/ops/buyer-risk', { ...input, source: 'mcp' }),
    opsDeleteBuyerRisk: (input) => apiCall('DELETE', `/api/v1/ops/buyer-risk/${encodeURIComponent(input.entryId)}`),
    opsGetProductPricing: (input) => apiCall('GET', `/api/v1/products/${encodeURIComponent(input.productId)}/pricing-policy`),
    opsSetProductPricing: (input) => apiCall('PUT', `/api/v1/products/${encodeURIComponent(input.productId)}/pricing-policy`, {
      goodsKind: input.goodsKind,
      firstOfferFloorMinor: input.firstOfferFloorYuan === null ? null : input.firstOfferFloorYuan === undefined ? undefined : Math.round(input.firstOfferFloorYuan * 100),
      hardFloorMinor: input.hardFloorYuan === null ? null : input.hardFloorYuan === undefined ? undefined : Math.round(input.hardFloorYuan * 100),
      freeShippingFloorMinor: input.freeShippingFloorYuan === null ? null : input.freeShippingFloorYuan === undefined ? undefined : Math.round(input.freeShippingFloorYuan * 100),
      agingRelaxEnabled: input.agingRelaxEnabled,
      agingDaysThreshold: input.agingDaysThreshold,
      agingExtraDiscountMinor: input.agingExtraDiscountYuan === undefined ? undefined : Math.round(input.agingExtraDiscountYuan * 100),
      linkedMarketRuleId: input.linkedMarketRuleId,
      negotiationNotes: input.negotiationNotes,
    }),
    opsGetBusinessSummary: (input) => apiCall('POST', '/api/v1/ops/digests/preview', input),
    opsSendDigestNow: (input) => input.scheduleId
      ? apiCall('POST', `/api/v1/ops/digests/schedules/${encodeURIComponent(input.scheduleId)}/send-now`, {})
      : apiCall('POST', '/api/v1/ops/digests/send-now', { windowHours: input.windowHours }),
    opsCheckCouponStock: (input) => apiCall('GET', `/api/v1/ops/stock-alerts${qs(input)}`),
    opsGetProfitSummary: (input) => apiCall('GET', `/api/v1/ops/ledger/summary${qs(input)}`),
    opsGetInventoryAging: (input) => apiCall('GET', `/api/v1/ops/ledger/inventory-aging${qs(input)}`),
    opsUpdateOrderCost: (input) => apiCall('PATCH', `/api/v1/ops/ledger/orders/${encodeURIComponent(input.orderId)}`, {
      goodsKind: input.goodsKind,
      refundMinor: input.refundYuan === undefined ? undefined : Math.round(input.refundYuan * 100),
      itemCostMinor: input.itemCostYuan === undefined ? undefined : Math.round(input.itemCostYuan * 100),
      shippingCostMinor: input.shippingCostYuan === undefined ? undefined : Math.round(input.shippingCostYuan * 100),
      extraCostMinor: input.extraCostYuan === undefined ? undefined : Math.round(input.extraCostYuan * 100),
      platformFeeMinor: input.platformFeeYuan === undefined ? undefined : Math.round(input.platformFeeYuan * 100),
      note: input.note,
    }),
    opsListStaleListings: (input) => input.enqueueSuggestions
      ? apiCall('POST', '/api/v1/ops/growth/diagnostics/scan', { accountId: input.accountId })
      : apiCall('GET', `/api/v1/ops/growth/diagnostics${qs({ accountId: input.accountId })}`),
    opsApproveListingAction: (input) => apiCall('POST', `/api/v1/ops/growth/jobs/${encodeURIComponent(input.jobId)}/approve`, {}),
    opsPolishListing: (input) => apiCall('POST', `/api/v1/ops/growth/products/${encodeURIComponent(input.productId)}/polish-now`, { dryRun: input.dryRun }),
  };
}
