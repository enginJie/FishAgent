import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { NOTIFICATION_EVENT_TYPES, NOTIFICATION_SEVERITIES } from './notification-domain.js';
import {
  assertMcpConfirmed,
  runMcpTool,
  type FishAgentMcpBackend,
} from './mcp-types.js';

const notificationEventEnum = z.enum(NOTIFICATION_EVENT_TYPES);
const notificationSeverityEnum = z.enum(NOTIFICATION_SEVERITIES);

const quietHoursSchema = z.object({
  timezone: z.string().min(1).max(80).describe('时区，如 Asia/Shanghai'),
  start: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).describe('静默开始时间 HH:mm'),
  end: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).describe('静默结束时间 HH:mm'),
  bypassSeverities: z.array(notificationSeverityEnum).max(4).optional(),
});

const nonSecretChannelConfigSchema = z.object({
  corpId: z.string().max(120).optional(),
  agentId: z.number().int().min(1).optional(),
  toUser: z.string().max(200).optional(),
  msgType: z.enum(['news', 'textcard', 'markdown', 'text']).optional(),
  label: z.string().max(120).optional(),
  url: z.string().url().optional(),
  timeoutMs: z.number().int().min(500).max(60000).optional(),
});

export function registerOpsAndMarketMcpTools(server: McpServer, backend: FishAgentMcpBackend): void {
  // ---- Notifications & Hermes Inbox ----
  server.registerTool(
    'notifications_list_channels',
    {
      title: '列出通知渠道',
      description: '查看已配置的微信微工作台（企业微信插件）、Hermes 收件箱与签名 Webhook 渠道（已脱敏，不含密钥）。',
      inputSchema: {},
    },
    async () => runMcpTool(backend, { toolName: 'notifications_list_channels', requiredScope: 'notifications:read' }, {}, () => backend.listNotificationChannels()),
  );

  server.registerTool(
    'notifications_update_channel',
    {
      title: '更新通知渠道非敏感配置或启停状态（需确认）',
      description: '启用/停用通知渠道或修改名称、订阅事件、静默时段及非敏感渠道参数（不可修改或清空密钥，密钥维护需使用浏览器控制台）。必须传 confirmed=true。',
      inputSchema: {
        channelId: z.string().uuid().describe('通知渠道 ID'),
        name: z.string().min(1).max(100).optional(),
        enabled: z.boolean().optional().describe('是否启用该通知渠道'),
        eventTypes: z.array(notificationEventEnum).min(1).optional().describe('订阅事件类型列表'),
        accountIds: z.array(z.string().uuid()).nullable().optional().describe('限定账号 ID 列表；传 null 表示全部账号'),
        quietHours: quietHoursSchema.nullable().optional().describe('静默时段配置；传 null 关闭静默时段'),
        config: nonSecretChannelConfigSchema.optional().describe('非敏感渠道配置项（不含密钥）'),
        confirmed: z.boolean().describe('必须显式为 true，确认更新通知渠道配置'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'notifications_update_channel', requiredScope: 'notifications:write' }, { channelId: args.channelId, enabled: args.enabled, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '修改通知渠道开关或订阅事件前请先向用户确认并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.updateNotificationChannel(rest);
    }),
  );

  server.registerTool(
    'notifications_poll_inbox',
    {
      title: '拉取 Hermes 通知收件箱',
      description: '拉取尚未消费的 Hermes 收件箱事件（低价捡漏、降价提醒、账号风控、AI 客服转人工、发货异常、低库存与经营日报）。推送给微信用户后请调用 notifications_ack 确认。',
      inputSchema: {
        channelId: z.string().uuid().optional().describe('可选：指定某个 hermes_inbox 渠道 ID'),
        limit: z.number().int().min(1).max(100).optional().describe('单次拉取上限，默认 20'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'notifications_poll_inbox', requiredScope: 'notifications:read' }, args, () => backend.pollNotificationInbox(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'notifications_ack', requiredScope: 'notifications:write' }, args, () => backend.ackNotificationInbox(args)),
  );

  server.registerTool(
    'notifications_list_deliveries',
    {
      title: '查询通知投递记录',
      description: '查看微工作台、Hermes 收件箱与 Webhook 的近期投递状态和失败原因。',
      inputSchema: {
        channelId: z.string().uuid().optional(),
        eventType: notificationEventEnum.optional(),
        status: z.enum(['pending', 'processing', 'sent', 'consumed', 'failed', 'suppressed']).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'notifications_list_deliveries', requiredScope: 'notifications:read' }, args, () => backend.listNotificationDeliveries(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'notifications_test_channel', requiredScope: 'notifications:write' }, args, () => backend.testNotificationChannel(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'workspace_start_run', requiredScope: 'workspace:run' }, { accountId: args.accountId, sessionId: args.sessionId }, () => backend.startWorkspaceRun(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'workspace_resolve_confirmation', requiredScope: 'workspace:run' }, args, async () => {
      if (args.decision === 'confirm') {
        assertMcpConfirmed(args.confirmed, '确认执行 Workspace 写操作前，必须向用户核对预览清单并传入 confirmed=true。');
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
    async (args) => runMcpTool(backend, { toolName: 'market_search_items', requiredScope: 'market:read' }, args, () => backend.marketSearchItems(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'market_list_rules', requiredScope: 'market:read' }, args, () => backend.marketListRules(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'market_upsert_rule', requiredScope: 'market:write' }, args, () => backend.marketUpsertRule(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'market_delete_rule', requiredScope: 'market:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '删除监控规则前请向用户确认并传入 confirmed=true。');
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
    async (args) => runMcpTool(backend, { toolName: 'market_run_rule_now', requiredScope: 'market:write' }, args, () => backend.marketRunRuleNow(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'market_get_item_history', requiredScope: 'market:read' }, args, () => backend.marketGetItemHistory(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'market_get_benchmark', requiredScope: 'market:read' }, args, () => backend.marketGetBenchmark(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'market_list_deals', requiredScope: 'market:read' }, args, () => backend.marketListDeals(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'market_evaluate_item', requiredScope: 'market:read' }, args, () => backend.marketEvaluateItem(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'market_inquire_deal', requiredScope: 'market:engage' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '向外部卖家发送买方问询属于对外发送操作，必须先向用户确认并传入 confirmed=true');
      return backend.marketInquireDeal({ dealId: args.dealId, accountId: args.accountId, message: args.message });
    }),
  );

  server.registerTool(
    'market_convert_deal_to_draft',
    {
      title: '将低价捡漏线索一键转为卖家商品草稿（需确认）',
      description: '结合 7d/30d 历史行情中位价生成本地转售商品草稿，并自动带入采购成本档案（不立即发布到闲鱼）。可选 priceYuan 单位为元。必须传 confirmed=true。',
      inputSchema: {
        dealId: z.string().uuid().describe('捡漏事件 dealId'),
        targetAccountId: z.string().uuid().describe('目标转售卖家账号 ID'),
        priceYuan: z.number().min(0).optional().describe('可选：覆盖建议转售价（单位：元）'),
        title: z.string().min(1).max(200).optional().describe('可选：自定义草稿标题'),
        confirmed: z.boolean().describe('必须显式为 true，确认生成商品草稿与成本档案'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'market_convert_deal_to_draft', requiredScope: 'market:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '将捡漏线索转为卖家商品草稿前请先向用户确认目标账号与建议转售价并传入 confirmed=true');
      return backend.marketConvertDealToDraft({
        dealId: args.dealId,
        targetAccountId: args.targetAccountId,
        priceYuan: args.priceYuan,
        title: args.title,
      });
    }),
  );

  server.registerTool(
    'market_list_inquiries',
    {
      title: '查询买方问询记录与冷却历史',
      description: '查看历史发起的 L2 买方咨询记录、发送状态、关联会话及卖家冷却情况。',
      inputSchema: {
        ruleId: z.string().uuid().optional(),
        dealEventId: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'market_list_inquiries', requiredScope: 'market:read' }, args, () => backend.marketListInquiries(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_list_buyer_risk', requiredScope: 'ops:read' }, args, () => backend.opsListBuyerRisk(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_upsert_buyer_risk', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改买家风控名单会影响自动发货与客服拦截，必须先向用户确认并传入 confirmed=true');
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
    async (args) => runMcpTool(backend, { toolName: 'ops_delete_buyer_risk', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '移除买家风控记录必须先向用户确认并传入 confirmed=true');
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
    async (args) => runMcpTool(backend, { toolName: 'ops_get_product_pricing', requiredScope: 'products:read' }, args, () => backend.opsGetProductPricing(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_set_product_pricing', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改商品底价红线会直接影响 AI 客服议价与自动调价下限，必须先向用户确认并传入 confirmed=true');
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
    async (args) => runMcpTool(backend, { toolName: 'ops_get_business_summary', requiredScope: 'ops:read' }, args, () => backend.opsGetBusinessSummary(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_send_digest_now', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '立即推送经营日报会向外部通知渠道发消息，必须先向用户确认并传入 confirmed=true');
      return backend.opsSendDigestNow({ scheduleId: args.scheduleId, windowHours: args.windowHours });
    }),
  );

  server.registerTool(
    'ops_list_digest_schedules',
    {
      title: '查询定时经营日报/周报日程',
      description: '列出所有已配置的定时经营简报日程、发送时间、周期、下次执行时间与启用状态。',
      inputSchema: {},
    },
    async () => runMcpTool(backend, { toolName: 'ops_list_digest_schedules', requiredScope: 'ops:read' }, {}, () => backend.opsListDigestSchedules()),
  );

  server.registerTool(
    'ops_upsert_digest_schedule',
    {
      title: '创建或修改定时经营日报/周报日程（需确认）',
      description: '不传 scheduleId 创建新日程，传入 scheduleId 更新已有日程（cadence: daily/weekly，sendHour: 0-23，sendMinute: 0-59）。必须传 confirmed=true。',
      inputSchema: {
        scheduleId: z.string().uuid().optional().describe('传入则更新已有日程，不传则新建'),
        name: z.string().min(1).max(100).optional().describe('新建时必填：日程名称'),
        enabled: z.boolean().optional(),
        cadence: z.enum(['daily', 'weekly']).optional(),
        sendHour: z.number().int().min(0).max(23).optional(),
        sendMinute: z.number().int().min(0).max(59).optional(),
        weekday: z.number().int().min(0).max(6).nullable().optional().describe('weekly 模式下 0=周日 .. 6=周六'),
        timezone: z.string().min(1).max(80).optional().describe('默认 Asia/Shanghai'),
        accountIds: z.array(z.string().uuid()).nullable().optional(),
        staleDaysThreshold: z.number().int().min(1).max(365).optional(),
        lowStockThreshold: z.number().int().min(0).max(10000).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认保存定时经营日报日程'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_upsert_digest_schedule', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '创建或修改定时经营日报日程前请先向用户确认时间与范围并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.opsUpsertDigestSchedule(rest);
    }),
  );

  server.registerTool(
    'ops_delete_digest_schedule',
    {
      title: '删除定时经营日报日程（需确认）',
      description: '删除指定定时经营简报日程。必须传 confirmed=true。',
      inputSchema: {
        scheduleId: z.string().uuid().describe('简报日程 ID'),
        confirmed: z.boolean().describe('必须显式为 true，确认删除该定时简报日程'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_delete_digest_schedule', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '删除定时经营日报日程前请先向用户确认并传入 confirmed=true');
      return backend.opsDeleteDigestSchedule({ scheduleId: args.scheduleId });
    }),
  );

  server.registerTool(
    'ops_list_digest_runs',
    {
      title: '查看经营日报历史推送记录',
      description: '查询近期已生成/发送的经营简报执行记录与摘要内容。',
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_list_digest_runs', requiredScope: 'ops:read' }, args, () => backend.opsListDigestRuns(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_check_coupon_stock', requiredScope: 'ops:read' }, args, () => backend.opsCheckCouponStock(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_get_profit_summary', requiredScope: 'ops:read' }, args, () => backend.opsGetProfitSummary(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_get_inventory_aging', requiredScope: 'ops:read' }, args, () => backend.opsGetInventoryAging(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_update_order_cost', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改订单利润账本成本必须先向用户确认并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.opsUpdateOrderCost(rest);
    }),
  );

  server.registerTool(
    'ops_get_ledger_settings',
    {
      title: '查看利润账本全局默认参数',
      description: '读取默认平台服务费率（platformFeeBps，如 60 = 0.6%）和默认实物参考运费（分）。',
      inputSchema: {},
    },
    async () => runMcpTool(backend, { toolName: 'ops_get_ledger_settings', requiredScope: 'ops:read' }, {}, () => backend.opsGetLedgerSettings()),
  );

  server.registerTool(
    'ops_update_ledger_settings',
    {
      title: '更新利润账本默认费率与参考运费（需确认）',
      description: '修改默认平台服务费率（platformFeeBps，0-3000，60 代表 0.6%）与实物默认参考运费（defaultPhysicalShippingYuan，单位：元）。必须传 confirmed=true。',
      inputSchema: {
        platformFeeBps: z.number().int().min(0).max(3000).optional().describe('平台服务费率万分比（60 = 0.6%）'),
        defaultPhysicalShippingYuan: z.number().min(0).max(100000).optional().describe('默认实物参考运费（单位：元）'),
        confirmed: z.boolean().describe('必须显式为 true，确认保存账本默认参数'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_update_ledger_settings', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改利润账本全局默认费率/运费前请先向用户确认并传入 confirmed=true');
      return backend.opsUpdateLedgerSettings({
        platformFeeBps: args.platformFeeBps,
        defaultPhysicalShippingYuan: args.defaultPhysicalShippingYuan,
      });
    }),
  );

  server.registerTool(
    'ops_recompute_ledger',
    {
      title: '重算订单利润账本（需确认）',
      description: '按最新商品成本档案、卡密批次成本与账本设置重新计算订单利润台账（默认保留手工修正条目，除非 forceOverride=true）。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().optional().describe('可选：仅重算指定账号'),
        forceOverride: z.boolean().optional().describe('是否覆盖已手工修正过的订单成本，默认 false'),
        confirmed: z.boolean().describe('必须显式为 true，确认执行账本重算'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_recompute_ledger', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '重算利润账本会批量刷新订单利润台账，请先向用户确认并传入 confirmed=true');
      return backend.opsRecomputeLedger({ accountId: args.accountId, forceOverride: args.forceOverride });
    }),
  );

  // ---- Operations Center: Listing Growth Ops (VS-8) ----
  server.registerTool(
    'ops_get_growth_policy',
    {
      title: '查看账号低频擦亮与阶梯调价安全策略',
      description: '读取指定账号的擦亮开关、阶梯降价开关、执行模式（dry_run/approval_required/auto）、错峰时间窗、日上限与风控冷却状态。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_get_growth_policy', requiredScope: 'ops:read' }, args, () => backend.opsGetGrowthPolicy(args)),
  );

  server.registerTool(
    'ops_update_growth_policy',
    {
      title: '更新账号低频擦亮与阶梯调价策略（需确认）',
      description: '配置账号的擦亮/调价开关、执行模式、北京错峰时间窗、日上限、最小动作间隔、滞销阈值与阶梯降幅。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        allowPolish: z.boolean().optional(),
        allowPriceStepDown: z.boolean().optional(),
        executionMode: z.enum(['dry_run', 'approval_required', 'auto']).optional(),
        polishWindowStart: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
        polishWindowEnd: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
        maxPolishPerDay: z.number().int().min(0).max(100).optional(),
        maxRepricePerDay: z.number().int().min(0).max(50).optional(),
        minActionGapSeconds: z.number().int().min(15).max(600).optional(),
        staleDaysThreshold: z.number().int().min(1).max(180).optional(),
        stepDownPct: z.number().int().min(1).max(30).optional(),
        stepDownCooldownHours: z.number().int().min(12).max(720).optional(),
        clearCooldown: z.boolean().optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认保存流量运营安全策略'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_update_growth_policy', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改账号擦亮/阶梯调价安全策略会影响自动动作节奏与权限，请先向用户确认并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.opsUpdateGrowthPolicy(rest);
    }),
  );

  server.registerTool(
    'ops_list_stale_listings',
    {
      title: '诊断滞销商品与偏离行情的调价建议',
      description: '纯本地分析在售商品的上架天数、近期想要变化、与关联 7d 行情中位价的偏离度及安全建议价（严格不低于商品绝对底价）。默认只读；若传 enqueueSuggestions=true 生成待审批任务则需 ops:write 权限与 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        enqueueSuggestions: z.boolean().optional().describe('是否同步生成待审批阶梯调价任务（为 true 时必须传 confirmed=true）'),
        confirmed: z.boolean().optional().describe('仅当 enqueueSuggestions=true 时必填且必须为 true'),
      },
    },
    async (args) => runMcpTool(
      backend,
      { toolName: 'ops_list_stale_listings', requiredScope: args.enqueueSuggestions === true ? 'ops:write' : 'ops:read' },
      args,
      async () => {
        if (args.enqueueSuggestions === true) {
          assertMcpConfirmed(args.confirmed === true, '生成待审批阶梯调价任务会写入审批队列并触发通知，请先向用户确认并传入 confirmed=true');
        }
        return backend.opsListStaleListings({
          accountId: args.accountId,
          enqueueSuggestions: args.enqueueSuggestions,
        });
      },
    ),
  );

  server.registerTool(
    'ops_list_growth_jobs',
    {
      title: '查询擦亮与阶梯调价审批任务列表',
      description: '按账号、状态或动作类型查看待审批、已执行、已拒绝或失败的擦亮/调价任务记录。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        status: z.enum(['suggested', 'approved', 'executing', 'executed', 'dry_run', 'rejected', 'failed', 'skipped']).optional(),
        actionKind: z.enum(['polish', 'price_step_down']).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_list_growth_jobs', requiredScope: 'ops:read' }, args, () => backend.opsListGrowthJobs(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'ops_approve_listing_action', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '审批执行商品调价/擦亮会触发账号外发动作，必须先向用户确认并传入 confirmed=true');
      return backend.opsApproveListingAction({ jobId: args.jobId });
    }),
  );

  server.registerTool(
    'ops_reject_listing_action',
    {
      title: '拒绝待审批的滞销调价/擦亮建议（需确认）',
      description: '将指定 suggested 状态的 listing_action_job 标记为 rejected，不执行任何外部调价或擦亮动作。必须传 confirmed=true。',
      inputSchema: {
        jobId: z.string().uuid().describe('待拒绝的 listing_action_job ID'),
        confirmed: z.boolean().describe('必须显式为 true，确认拒绝该建议任务'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_reject_listing_action', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '拒绝待审批调价/擦亮任务前请先向用户确认并传入 confirmed=true');
      return backend.opsRejectListingAction({ jobId: args.jobId });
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
    async (args) => runMcpTool(backend, { toolName: 'ops_polish_listing', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '触发商品擦亮必须先向用户确认并传入 confirmed=true');
      return backend.opsPolishListing({ productId: args.productId, dryRun: args.dryRun });
    }),
  );
}
