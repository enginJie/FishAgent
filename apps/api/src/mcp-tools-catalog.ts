import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  assertMcpConfirmed,
  runMcpTool,
  type FishAgentMcpBackend,
} from './mcp-types.js';

const publishImageSchema = z.object({
  filename: z.string().max(180).optional().describe('可选：文件名，如 photo1.jpg'),
  contentType: z.string().max(80).optional().describe('可选：MIME 类型，如 image/jpeg'),
  dataBase64: z.string().optional().describe('图片 Base64 内容（支持 data:image/...;base64,...）'),
  imageUrl: z.string().url().optional().describe('公开 HTTPS/HTTP 图片地址（禁内网地址）'),
});

const publishLocationSchema = z.union([
  z.string().max(200),
  z.object({
    province: z.string().max(60).optional(),
    city: z.string().max(60).optional(),
    area: z.string().max(60).optional(),
    poiName: z.string().max(120).optional(),
    poiId: z.string().max(80).optional(),
    aoiId: z.string().max(80).optional(),
    aoiName: z.string().max(120).optional(),
    divisionId: z.string().max(40).optional(),
    cainiaoDivision: z.string().max(40).optional(),
    addressType: z.number().int().optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
  }),
]);

const publishSpecOverrideSchema = z.object({
  propertyId: z.string().min(1).max(80),
  propertyName: z.string().min(1).max(80),
  text: z.string().min(1).max(120),
  valueId: z.string().max(80).optional(),
  valueName: z.string().max(120).optional(),
  channelCatId: z.string().max(80).optional(),
  catId: z.string().max(80).optional(),
  catName: z.string().max(120).optional(),
  tbCatId: z.string().max(80).optional(),
});

const productAutomationConfigSchema = z.object({
  paidAutoDelivery: z.object({
    enabled: z.boolean().optional(),
    couponBatchIds: z.array(z.string().min(1)).max(20).optional(),
    autoConfirm: z.boolean().optional(),
    maxAttempts: z.number().int().min(1).max(10).optional(),
    retryBackoffSeconds: z.number().int().min(5).max(3600).optional(),
  }).optional(),
  unpaidAutoReprice: z.object({
    enabled: z.boolean().optional(),
    mode: z.enum(['fixed']).optional(),
    targetPriceYuan: z.number().min(0).optional().describe('未付款自动改价目标价（单位：元）'),
    targetPriceMinor: z.number().int().min(0).optional().describe('可选：目标价（单位：分，优先使用 targetPriceYuan）'),
    message: z.string().max(500).optional(),
    maxAttempts: z.number().int().min(1).max(10).optional(),
    retryBackoffSeconds: z.number().int().min(5).max(3600).optional(),
  }).optional(),
  reviewGift: z.object({
    enabled: z.boolean().optional(),
    couponBatchIds: z.array(z.string().min(1)).max(20).optional(),
    maxAttempts: z.number().int().min(1).max(10).optional(),
    retryBackoffSeconds: z.number().int().min(5).max(3600).optional(),
  }).optional(),
  reviewReminder: z.object({
    enabled: z.boolean().optional(),
    firstDelayMinutes: z.number().int().min(1).max(43200).optional(),
    repeatIntervalMinutes: z.number().int().min(1).max(43200).optional(),
    maxReminders: z.number().int().min(1).max(10).optional(),
    message: z.string().min(1).max(500).optional(),
  }).optional(),
});

const couponMetadataSchema = z.object({
  description: z.string().max(1000).optional(),
  delaySeconds: z.number().int().min(0).max(86400).optional(),
  useNoLogisticsForm: z.boolean().optional(),
  multiSpec: z.boolean().optional(),
  specName: z.string().max(100).optional(),
  specValue: z.string().max(100).optional(),
  textContent: z.string().max(4000).optional(),
  dataContent: z.string().max(20000).optional(),
  apiConfig: z.object({
    url: z.string().url(),
    method: z.enum(['GET', 'POST']),
    timeout: z.number().int().min(1).max(120).optional(),
    headers: z.string().max(4000).optional(),
    params: z.string().max(4000).optional(),
  }).optional(),
}).optional();

export function registerCatalogMcpTools(server: McpServer, backend: FishAgentMcpBackend): void {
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
    async (args) => runMcpTool(backend, { toolName: 'shop_list_accounts', requiredScope: 'accounts:read' }, args, () => backend.listAccounts(args)),
  );

  server.registerTool(
    'shop_get_account',
    {
      title: '查看单个闲鱼账号详情与连接状态',
      description: '读取指定闲鱼账号的概览信息、自动回复开关、登录状态、风控状态与 IM 连接视图（不含 Cookie/密钥）。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_account', requiredScope: 'accounts:read' }, args, () => backend.getAccount(args)),
  );

  server.registerTool(
    'shop_verify_account_connection',
    {
      title: '检测闲鱼账号连接与登录态（需确认）',
      description: '向闲鱼触发一次登录态实时检测，并按结果同步凭证状态或拉起监听。属于主动外部请求，必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('目标闲鱼账号 ID'),
        confirmed: z.boolean().describe('必须显式为 true，确认触发一次实网连接检测'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_verify_account_connection', requiredScope: 'ops:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '检测账号登录态会发起实网闲鱼接口校验，请先向用户确认并传入 confirmed=true');
      return backend.verifyAccountConnection({ accountId: args.accountId });
    }),
  );

  server.registerTool(
    'shop_list_risk_notifications',
    {
      title: '查看账号风控告警',
      description: '读取当前未读的闲鱼账号安全验证/风控状态通知。',
      inputSchema: {},
    },
    async () => runMcpTool(backend, { toolName: 'shop_list_risk_notifications', requiredScope: 'accounts:read' }, {}, () => backend.listRiskNotifications()),
  );

  server.registerTool(
    'shop_mark_risk_notification_read',
    {
      title: '标记账号风控通知为已读（需确认）',
      description: '将指定账号风控通知 ID 标记为已读。必须传 confirmed=true。',
      inputSchema: {
        notificationId: z.string().uuid().describe('风控通知 ID'),
        confirmed: z.boolean().describe('必须显式为 true，确认标记已读'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_mark_risk_notification_read', requiredScope: 'notifications:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '标记风控通知为已读请先向用户确认并传入 confirmed=true');
      return backend.markRiskNotificationRead({ notificationId: args.notificationId });
    }),
  );

  server.registerTool(
    'shop_get_account_market_policy',
    {
      title: '查看账号低频巡检与冷却策略',
      description: '查看指定账号是否开启选品巡检许可、当前风控冷却截止时间与代理脱敏状态（不返回任何密钥）。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_account_market_policy', requiredScope: 'market:read' }, args, () => backend.getAccountMarketPolicy(args)),
  );

  server.registerTool(
    'shop_update_account_market_policy',
    {
      title: '更新账号低频巡检开关或清除冷却（需确认）',
      description: '仅修改非敏感配置（开关 allowMarketScan 或清除市场巡检冷却）；加密代理凭据必须在浏览器控制台维护。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        allowMarketScan: z.boolean().optional().describe('是否允许该账号执行低频选品巡检'),
        clearCooldown: z.boolean().optional().describe('是否手动清除风控冷却期'),
        confirmed: z.boolean().describe('必须显式为 true，确认更新账号市场巡检策略'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_update_account_market_policy', requiredScope: 'market:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改账号市场巡检开关或清除冷却前请先向用户确认并传入 confirmed=true');
      return backend.updateAccountMarketPolicy({
        accountId: args.accountId,
        allowMarketScan: args.allowMarketScan,
        clearCooldown: args.clearCooldown,
      });
    }),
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
    async (args) => runMcpTool(backend, { toolName: 'shop_get_dashboard', requiredScope: 'analytics:read' }, args, () => backend.getDashboard(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'shop_get_agent_dynamics', requiredScope: 'analytics:read' }, args, () => backend.getAgentDynamics(args)),
  );

  // ---- Products ----
  server.registerTool(
    'shop_list_products',
    {
      title: '查询店铺商品列表',
      description: '检索闲鱼账号下的商品标题、价格（单位分）、状态、来源、配置版本号、卡券绑定与商品知识库概况。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        keyword: z.string().max(100).optional(),
        status: z.enum(['draft', 'ready', 'publishing', 'published', 'failed', 'archived']).optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_list_products', requiredScope: 'products:read' }, args, () => backend.listProducts(args)),
  );

  server.registerTool(
    'shop_get_product',
    {
      title: '查询单个商品完整详情',
      description: '按 productId 读取商品完整本地信息（标题、描述、价格分、状态、source、configVersion、知识库、默认回复模板、关联卡券、SKU 与素材数）。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_product', requiredScope: 'products:read' }, args, () => backend.getProduct(args)),
  );

  server.registerTool(
    'shop_get_product_xianyu_detail',
    {
      title: '查看商品闲鱼详情快照',
      description: '读取商品已落库的闲鱼详情（浏览量、想要数、收藏数、图文描述、图片与更新时间）；若本地尚未缓存则会拉取一次详情。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_product_xianyu_detail', requiredScope: 'products:read' }, args, () => backend.getProductXianyuDetail(args)),
  );

  server.registerTool(
    'shop_refresh_product_xianyu_detail',
    {
      title: '强制从闲鱼刷新商品详情（需确认）',
      description: '向闲鱼发起一次商品详情抓取并回写本地缓存与图片。属于主动外部请求，必须传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
        confirmed: z.boolean().describe('必须显式为 true，确认触发闲鱼详情刷新'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_refresh_product_xianyu_detail', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '强制刷新闲鱼商品详情会发起实网请求，请先向用户确认并传入 confirmed=true');
      return backend.refreshProductXianyuDetail({ productId: args.productId });
    }),
  );

  server.registerTool(
    'shop_sync_products',
    {
      title: '从闲鱼同步账号在售商品目录（需确认）',
      description: '拉取指定闲鱼账号的线上商品并同步至本地目录（跳过未发布的本地草稿）。属于主动外部同步，必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('目标闲鱼账号 ID'),
        pageSize: z.number().int().min(1).max(100).optional(),
        maxPages: z.number().int().min(1).max(100).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认执行闲鱼商品目录同步'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_sync_products', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '同步闲鱼商品会发起多页外部抓取请求，请先向用户确认并传入 confirmed=true');
      return backend.syncProducts({ accountId: args.accountId, pageSize: args.pageSize, maxPages: args.maxPages });
    }),
  );

  server.registerTool(
    'shop_create_product_draft',
    {
      title: '创建本地商品草稿（需确认）',
      description: '在 FishAgent 本地创建一个未发布的商品草稿（不会立即上架到闲鱼）。价格参数 priceYuan 单位为元。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('所属闲鱼账号 ID'),
        title: z.string().min(1).max(200).describe('商品标题'),
        description: z.string().max(5000).optional().describe('商品描述'),
        categoryCode: z.string().max(64).optional().describe('类目编码'),
        priceYuan: z.number().min(0).optional().describe('商品价格（单位：元）'),
        defaultReplyTemplate: z.string().max(4000).optional().describe('默认客服回复模板'),
        knowledgeBase: z.string().max(8000).optional().describe('商品知识库（供 AI 客服检索）'),
        confirmed: z.boolean().describe('必须显式为 true，确认创建本地商品草稿'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_create_product_draft', requiredScope: 'products:write' }, { accountId: args.accountId, title: args.title, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '创建本地商品草稿前请先向用户确认内容与价格并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.createProductDraft(rest);
    }),
  );

  server.registerTool(
    'shop_update_product',
    {
      title: '编辑商品本地信息或知识库（需确认）',
      description: '更新本地商品草稿/记录的标题、描述、价格（priceYuan，单位：元）、类目、默认回复模板或知识库（仅改本地库，不直接修改闲鱼远端挂单）。需传乐观锁 expectedVersion（来自 shop_get_product.configVersion）与 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
        expectedVersion: z.number().int().min(1).describe('当前 configVersion（乐观锁）'),
        title: z.string().min(1).max(200).optional(),
        description: z.string().max(5000).nullable().optional(),
        categoryCode: z.string().max(64).nullable().optional(),
        priceYuan: z.number().min(0).nullable().optional().describe('价格（单位：元）；传 null 清空'),
        defaultReplyTemplate: z.string().max(4000).nullable().optional(),
        knowledgeBase: z.string().max(8000).nullable().optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认更新商品信息'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_update_product', requiredScope: 'products:write' }, { productId: args.productId, expectedVersion: args.expectedVersion, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '修改商品本地信息/知识库前请先向用户确认修改内容并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.updateProduct(rest);
    }),
  );

  server.registerTool(
    'shop_delete_product_draft',
    {
      title: '安全删除本地未发布商品草稿（需确认）',
      description: '仅允许删除本地未发布且未关联订单的草稿（status=draft、无 externalProductRef、source!=xianyu）；已发布或已同步的闲鱼商品会被拒绝。必须传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('待删除的本地草稿 UUID'),
        confirmed: z.boolean().describe('必须显式为 true，确认永久删除该本地草稿'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_delete_product_draft', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '删除本地商品草稿不可撤销，请先向用户核对标题与 ID 后再传入 confirmed=true');
      return backend.deleteProductDraft({ productId: args.productId });
    }),
  );

  server.registerTool(
    'shop_get_product_remote_edit_detail',
    {
      title: '读取闲鱼线上商品可编辑详情',
      description: '通过闲鱼 PC 编辑详情接口（mtop.idle.pc.idleitem.editDetail）拉取已上架/已下架商品当前的远端标题、描述、售价（分）、邮费模式与图片列表（纯只读）。',
      inputSchema: {
        productId: z.string().uuid().describe('本地商品 UUID（须已绑定闲鱼 externalProductRef）'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_product_remote_edit_detail', requiredScope: 'products:read' }, args, () => backend.getProductRemoteEditDetail({ productId: args.productId })),
  );

  server.registerTool(
    'shop_downshelf_product',
    {
      title: '远端下架闲鱼已上架商品（需确认）',
      description: '调用闲鱼下架接口（mtop.taobao.idle.item.downshelf）将线上在售商品立即下架停售，并将本地状态同步为 archived。高风险外部写操作：必须向用户核对商品标题与编号并获明确确认后才传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('待下架的本地商品 UUID'),
        reason: z.string().max(300).optional().describe('可选下架备注（写入审计日志）'),
        confirmed: z.boolean().describe('必须显式为 true，确认对闲鱼线上商品执行下架'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_downshelf_product', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '远端下架闲鱼商品会立即停止线上售卖，请先向用户核对商品标题、售价与编号后传入 confirmed=true');
      return backend.downshelfProduct({ productId: args.productId, reason: args.reason });
    }),
  );

  server.registerTool(
    'shop_edit_remote_product',
    {
      title: '远端修改闲鱼已上架商品（需确认）',
      description: '通过闲鱼 PC 编辑链路（editDetail -> edit）实时修改已上架闲鱼商品的标题、描述、售价（priceYuan，单位：元）或邮费模式，并同步更新本地商品库。内置绝对底价红线保护。必须传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('本地商品 UUID'),
        title: z.string().min(1).max(200).optional().describe('新商品标题'),
        description: z.string().min(1).max(5000).optional().describe('新商品描述'),
        priceYuan: z.number().positive().max(1000000).optional().describe('新售价（单位：元，例如 199.90）'),
        originalPriceYuan: z.number().min(0).max(1000000).optional().describe('新原价/划线价（单位：元）'),
        postageMode: z.enum(['free', 'fixed', 'buyer_pays_on_delivery']).optional().describe('邮费模式：free 包邮 / fixed 固定运费 / buyer_pays_on_delivery 到付'),
        postageYuan: z.number().min(0).max(10000).optional().describe('固定运费金额（单位：元，postageMode=fixed 时必填）'),
        allowBelowHardFloor: z.boolean().optional().describe('默认 false（严守绝对底价红线）；仅在用户明确授权突破底价时传 true'),
        confirmed: z.boolean().describe('必须显式为 true，确认将修改实时提交到闲鱼线上挂单'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_edit_remote_product', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '远端修改会实时改动闲鱼线上商品标题/描述/价格，请先向用户复述改动明细后传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.editRemoteProduct(rest);
    }),
  );

  server.registerTool(
    'shop_reshelf_product',
    {
      title: '将已下架闲鱼商品重新上架（需确认）',
      description: '通过闲鱼 PC 编辑重上架链路将已下架/archived 的闲鱼商品恢复在售，并支持顺带修改标题、描述、售价（priceYuan，单位：元）或邮费。必须传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('本地商品 UUID'),
        title: z.string().min(1).max(200).optional().describe('可选新标题'),
        description: z.string().min(1).max(5000).optional().describe('可选新描述'),
        priceYuan: z.number().positive().max(1000000).optional().describe('可选新售价（单位：元）'),
        originalPriceYuan: z.number().min(0).max(1000000).optional().describe('可选新原价（单位：元）'),
        postageMode: z.enum(['free', 'fixed', 'buyer_pays_on_delivery']).optional().describe('可选邮费模式'),
        postageYuan: z.number().min(0).max(10000).optional().describe('可选固定运费（单位：元）'),
        allowBelowHardFloor: z.boolean().optional().describe('是否允许低于绝对底价红线，默认 false'),
        confirmed: z.boolean().describe('必须显式为 true，确认将商品重新上架到闲鱼'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_reshelf_product', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '重新上架会将闲鱼商品恢复为公开可拍状态，请先向用户确认标题与售价后传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.reshelfProduct(rest);
    }),
  );

  server.registerTool(
    'shop_delete_remote_product',
    {
      title: '彻底删除闲鱼线上商品（极高危需确认）',
      description: '调用闲鱼删除接口（mtop.alibaba.idle.seller.pc.item.delete）永久删除闲鱼线上商品链接，并在本地归档（若存在未完结订单会被自动拦截）。不可逆操作：必须向用户重点确认后才传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('待删除的本地商品 UUID'),
        reason: z.string().max(300).optional().describe('可选删除原因（写入审计日志）'),
        confirmed: z.boolean().describe('必须显式为 true，确认永久删除闲鱼线上商品'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_delete_remote_product', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '删除闲鱼线上商品不可撤销，请先向用户重点核对标题与编号，建议优先考虑下架；明确确认后才传入 confirmed=true');
      return backend.deleteRemoteProduct({ productId: args.productId, reason: args.reason });
    }),
  );

  server.registerTool(
    'shop_optimize_product_description',
    {
      title: 'AI 优化闲鱼商品文案',
      description: '使用当前账号配置的模型将商品标题与原始描述润色为自然可信的闲鱼发布文案（不入库、不外发闲鱼）。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        title: z.string().max(200).describe('商品标题'),
        description: z.string().max(5000).describe('当前商品描述'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_optimize_product_description', requiredScope: 'products:write' }, { accountId: args.accountId, titleLength: args.title.length }, () => backend.optimizeProductDescription(args)),
  );

  server.registerTool(
    'shop_preview_product_publish',
    {
      title: '预览闲鱼商品发布类目与规格推荐（需确认）',
      description: '上传图片并调用闲鱼规格推荐接口预览发布类目和属性选项（不实际发布商品，但会访问闲鱼上传与推荐接口）。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        title: z.string().min(1).max(200),
        description: z.string().min(1).max(5000),
        images: z.array(publishImageSchema).min(1).max(9).describe('1~9 张图片（支持 dataBase64 或公开 imageUrl）'),
        confirmed: z.boolean().describe('必须显式为 true，确认上传图片并请求闲鱼类目规格预览'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_preview_product_publish', requiredScope: 'products:write' }, { accountId: args.accountId, title: args.title, imageCount: args.images.length, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '发布预览会上传图片至闲鱼并请求类目推荐，请先向用户确认并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.previewProductPublish(rest);
    }),
  );

  server.registerTool(
    'shop_publish_product',
    {
      title: '正式发布商品到闲鱼（高风险，需确认）',
      description: '将商品图文正式上架发布到闲鱼平台！高风险外部写操作：请务必向用户复述账号、标题、售价（元）、邮费模式与图片数量，获明确确认后才传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('发布账号 ID'),
        title: z.string().min(1).max(200).describe('商品标题'),
        description: z.string().min(1).max(5000).describe('商品描述'),
        categoryCode: z.string().max(64).optional(),
        priceYuan: z.number().positive().describe('售价（单位：元，必须大于 0）'),
        originalPriceYuan: z.number().min(0).optional().describe('可选：原价（单位：元）'),
        postageMode: z.enum(['free', 'distance', 'fixed', 'none']).describe('邮费模式：free 包邮 / distance 按距离 / fixed 一口价 / none 无需物流自提'),
        postageYuan: z.number().min(0).optional().describe('postageMode=fixed 时的邮费（单位：元）'),
        location: publishLocationSchema.optional().describe('发货地文本（如“广东省 深圳市 南山区”）或结构化地址对象'),
        specOverrides: z.array(publishSpecOverrideSchema).max(20).optional().describe('来自 shop_preview_product_publish 的规格覆盖项'),
        images: z.array(publishImageSchema).min(1).max(9).describe('1~9 张商品图片'),
        confirmed: z.boolean().describe('必须显式为 true，确认正式发布到闲鱼'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_publish_product', requiredScope: 'products:write' }, { accountId: args.accountId, title: args.title, priceYuan: args.priceYuan, postageMode: args.postageMode, imageCount: args.images.length, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '正式发布商品到闲鱼属于不可逆外部上架操作，必须先向用户复述标题、价格、邮费与图片，获明确确认后再传 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.publishProduct(rest);
    }),
  );

  server.registerTool(
    'shop_get_product_automation',
    {
      title: '查看商品自动化规则配置',
      description: '查询指定商品的 4 项自动化规则（付款自动发卡/发货、未付款自动改价、好评自动赠品、自动催评）及当前 configVersion。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_product_automation', requiredScope: 'products:read' }, args, () => backend.getProductAutomation(args)),
  );

  server.registerTool(
    'shop_update_product_automation',
    {
      title: '更新单个商品自动化规则（需确认）',
      description: '修改商品的自动发货、未付改价、好评赠品或催评规则。需先通过 shop_get_product_automation 读取 configVersion 并传 expectedVersion 与 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
        expectedVersion: z.number().int().min(1).describe('当前自动化配置乐观锁版本号'),
        config: productAutomationConfigSchema.describe('要更新的自动化规则局部配置'),
        confirmed: z.boolean().describe('必须显式为 true，确认保存自动化规则'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_update_product_automation', requiredScope: 'products:write' }, { productId: args.productId, expectedVersion: args.expectedVersion, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '修改商品自动化规则会影响自动发卡/改价/催评行为，请先向用户确认并传入 confirmed=true');
      return backend.updateProductAutomation({ productId: args.productId, expectedVersion: args.expectedVersion, config: args.config });
    }),
  );

  server.registerTool(
    'shop_batch_update_product_automation',
    {
      title: '批量更新多个商品自动化规则（需确认）',
      description: '对同一账号下的多个商品原子批量更新自动化规则。必须提供每个商品的 expectedConfigVersions 与 confirmed=true。',
      inputSchema: {
        productIds: z.array(z.string().uuid()).min(1).max(100).describe('同一账号下的商品 UUID 列表'),
        expectedConfigVersions: z.record(z.string(), z.number().int().min(1)).describe('productId -> 当前 configVersion 映射'),
        config: productAutomationConfigSchema.describe('统一应用的自动化规则局部配置'),
        confirmed: z.boolean().describe('必须显式为 true，确认批量修改商品自动化规则'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_batch_update_product_automation', requiredScope: 'products:write' }, { productCount: args.productIds.length, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '批量修改多个商品自动化规则影响面大，请先向用户确认商品清单与规则并传入 confirmed=true');
      return backend.batchUpdateProductAutomation({
        productIds: args.productIds,
        expectedConfigVersions: args.expectedConfigVersions,
        config: args.config,
      });
    }),
  );

  server.registerTool(
    'shop_generate_product_knowledge_base',
    {
      title: '从历史买家对话提炼并追加商品知识库（需确认）',
      description: '自动脱敏历史买家问题与人工回复并由 AI 提炼追加至商品知识库（自动过滤链接/密码/卡密等敏感内容）。必须传 expectedVersion 与 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
        expectedVersion: z.number().int().min(1).describe('当前商品 configVersion'),
        confirmed: z.boolean().describe('必须显式为 true，确认生成并写入商品知识库'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_generate_product_knowledge_base', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '提炼并写入商品知识库会更新 AI 客服知识来源，请先向用户确认并传入 confirmed=true');
      return backend.generateProductKnowledgeBase({ productId: args.productId, expectedVersion: args.expectedVersion });
    }),
  );

  server.registerTool(
    'shop_optimize_product_knowledge_base',
    {
      title: 'AI 优化整理已有商品知识库（需确认）',
      description: '对商品已有知识库去重、拆分长段落、优化检索结构（保持脱敏且不虚构事实）。必须传 expectedVersion 与 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
        expectedVersion: z.number().int().min(1).describe('当前商品 configVersion'),
        confirmed: z.boolean().describe('必须显式为 true，确认优化并保存商品知识库'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_optimize_product_knowledge_base', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '优化并覆盖商品知识库前请先向用户确认并传入 confirmed=true');
      return backend.optimizeProductKnowledgeBase({ productId: args.productId, expectedVersion: args.expectedVersion });
    }),
  );

  server.registerTool(
    'ops_get_product_cost',
    {
      title: '查询商品采购成本与库龄档案',
      description: '查看指定商品的采购成本、整备配件费、默认运费、在库件数与入库时间。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_get_product_cost', requiredScope: 'products:read' }, args, () => backend.opsGetProductCost(args)),
  );

  server.registerTool(
    'ops_set_product_cost',
    {
      title: '设置商品采购与整备成本档案（需确认）',
      description: '登记或更新商品的采购价、整备配件费、参考运费（单位：元）、在库数量与入库时间，用于真实利润与资金占用核算。必须传 confirmed=true。',
      inputSchema: {
        productId: z.string().uuid().describe('商品 UUID'),
        purchaseCostYuan: z.number().min(0).nullable().optional().describe('采购成本（单位：元）'),
        refurbishCostYuan: z.number().min(0).optional().describe('整备/配件成本（单位：元）'),
        defaultShippingCostYuan: z.number().min(0).nullable().optional().describe('默认单件运费（单位：元）'),
        quantityOnHand: z.number().int().min(0).max(1000000).optional().describe('当前在库件数'),
        acquiredAt: z.string().nullable().optional().describe('入库 ISO 时间'),
        sourceNote: z.string().max(500).nullable().optional().describe('采购来源备注'),
        confirmed: z.boolean().describe('必须显式为 true，确认写入商品成本档案'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_set_product_cost', requiredScope: 'products:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改商品成本档案会影响利润与库存资金占用核算，请先向用户确认并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.opsSetProductCost(rest);
    }),
  );

  // ---- Coupons ----
  server.registerTool(
    'shop_list_coupons',
    {
      title: '查询卡券/卡密批次',
      description: '查看卡券批次类型（文本/批量卡密/图片/API）、可用库存与状态。',
      inputSchema: {
        accountId: z.string().uuid().optional(),
        keyword: z.string().max(100).optional(),
        status: z.enum(['draft', 'active', 'paused', 'closed', 'voided']).optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_list_coupons', requiredScope: 'coupons:read' }, args, () => backend.listCoupons(args)),
  );

  server.registerTool(
    'shop_get_coupon_batch',
    {
      title: '查询单个卡券批次详情',
      description: '读取指定卡券批次（支持序号 ID 或 UUID）的状态、元数据、绑定商品及条目状态概览（不泄露卡密明文）。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_coupon_batch', requiredScope: 'coupons:read' }, args, () => backend.getCouponBatch(args)),
  );

  server.registerTool(
    'shop_create_coupon_batch',
    {
      title: '创建卡券/卡密批次（需确认）',
      description: '在指定账号下创建新的卡券批次（text 固定文本 / data 批量卡密 / api 接口取码 / image 图片）。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('所属闲鱼账号 ID'),
        label: z.string().min(1).max(120).optional().describe('批次名称'),
        purpose: z.enum(['text', 'data', 'api', 'image']).describe('卡券类型'),
        metadata: couponMetadataSchema,
        confirmed: z.boolean().describe('必须显式为 true，确认创建卡券批次'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_create_coupon_batch', requiredScope: 'coupons:write' }, { accountId: args.accountId, label: args.label, purpose: args.purpose, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '创建卡券批次前请先向用户确认名称与类型并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.createCouponBatch(rest);
    }),
  );

  server.registerTool(
    'shop_update_coupon_batch',
    {
      title: '更新卡券批次信息或状态（需确认）',
      description: '修改卡券批次名称、类型、启用/暂停状态或配置元数据。必须传 confirmed=true。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
        label: z.string().min(1).max(120).optional(),
        purpose: z.enum(['text', 'data', 'api', 'image']).optional(),
        status: z.enum(['draft', 'active', 'paused', 'closed', 'voided']).optional(),
        metadata: couponMetadataSchema,
        confirmed: z.boolean().describe('必须显式为 true，确认更新卡券批次'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_update_coupon_batch', requiredScope: 'coupons:write' }, { batchId: args.batchId, status: args.status, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '修改卡券批次配置或状态可能影响自动发货，请先向用户确认并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.updateCouponBatch(rest);
    }),
  );

  server.registerTool(
    'shop_delete_coupon_batch',
    {
      title: '删除（作废保留审计）卡券批次（需确认）',
      description: '软删除卡券批次（标记为 voided 并保留历史审计记录）。必须传 confirmed=true。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
        confirmed: z.boolean().describe('必须显式为 true，确认删除该卡券批次'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_delete_coupon_batch', requiredScope: 'coupons:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '删除卡券批次会停用其自动发货能力，请先向用户确认并传入 confirmed=true');
      return backend.deleteCouponBatch({ batchId: args.batchId });
    }),
  );

  server.registerTool(
    'shop_import_coupon_items',
    {
      title: '批量导入卡密条目（需确认）',
      description: '向指定卡券批次批量导入 1~1000 条卡密内容（重复或无效条目会在 rejected 中返回）。必须传 confirmed=true。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
        items: z.array(z.string().min(1).max(4000)).min(1).max(1000).describe('待导入的卡密文本列表'),
        confirmed: z.boolean().describe('必须显式为 true，确认导入卡密条目'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_import_coupon_items', requiredScope: 'coupons:write' }, { batchId: args.batchId, itemCount: args.items.length, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '导入卡密库存前请先向用户确认目标批次与条数并传入 confirmed=true');
      return backend.importCouponItems({ batchId: args.batchId, items: args.items });
    }),
  );

  server.registerTool(
    'shop_bind_coupon_product',
    {
      title: '将卡券批次绑定到商品（需确认）',
      description: '建立同账号下卡券批次与商品的关联绑定。必须传 confirmed=true。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
        productId: z.string().uuid().describe('商品 UUID'),
        confirmed: z.boolean().describe('必须显式为 true，确认绑定卡券与商品'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_bind_coupon_product', requiredScope: 'coupons:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '绑定卡券批次到商品前请先向用户确认并传入 confirmed=true');
      return backend.bindCouponProduct({ batchId: args.batchId, productId: args.productId });
    }),
  );

  server.registerTool(
    'shop_unbind_coupon_product',
    {
      title: '解绑卡券批次与商品（需确认）',
      description: '解除卡券批次与指定商品的关联关系。必须传 confirmed=true。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
        productId: z.string().uuid().describe('商品 UUID'),
        confirmed: z.boolean().describe('必须显式为 true，确认解绑'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_unbind_coupon_product', requiredScope: 'coupons:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '解绑卡券与商品可能影响自动发货，请先向用户确认并传入 confirmed=true');
      return backend.unbindCouponProduct({ batchId: args.batchId, productId: args.productId });
    }),
  );

  server.registerTool(
    'shop_void_coupon_batch',
    {
      title: '作废卡券批次（不可逆，需确认）',
      description: '永久作废指定卡券批次，剩余未发卡密将不可再被自动发货。必须传 confirmed=true。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
        confirmed: z.boolean().describe('必须显式为 true，确认作废该卡券批次'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_void_coupon_batch', requiredScope: 'coupons:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '作废卡券批次不可逆，请先向用户确认并传入 confirmed=true');
      return backend.voidCouponBatch({ batchId: args.batchId });
    }),
  );

  server.registerTool(
    'ops_get_coupon_batch_cost',
    {
      title: '查询卡密批次单张采购成本',
      description: '读取指定虚拟卡密批次的单张采购成本（分）与供应商备注。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_get_coupon_batch_cost', requiredScope: 'coupons:read' }, args, () => backend.opsGetCouponBatchCost(args)),
  );

  server.registerTool(
    'ops_set_coupon_batch_cost',
    {
      title: '设置卡密批次单张采购成本（需确认）',
      description: '设置虚拟卡密批次的单张进货成本（unitCostYuan，单位：元）与供应商备注，供利润账本自动核算。必须传 confirmed=true。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
        unitCostYuan: z.number().min(0).describe('单张卡密采购成本（单位：元）'),
        supplierNote: z.string().max(500).nullable().optional().describe('可选：货源备注'),
        confirmed: z.boolean().describe('必须显式为 true，确认更新卡密批次采购成本'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_set_coupon_batch_cost', requiredScope: 'coupons:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改卡密批次采购成本会影响虚拟订单利润核算，请先向用户确认并传入 confirmed=true');
      return backend.opsSetCouponBatchCost({
        batchId: args.batchId,
        unitCostYuan: args.unitCostYuan,
        supplierNote: args.supplierNote,
      });
    }),
  );

  server.registerTool(
    'ops_get_coupon_stock_alert',
    {
      title: '查看卡密批次低库存预警阈值',
      description: '读取指定卡券批次的低库存张数阈值、可售天数阈值及告警冷却时间。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_get_coupon_stock_alert', requiredScope: 'coupons:read' }, args, () => backend.opsGetCouponStockAlert(args)),
  );

  server.registerTool(
    'ops_set_coupon_stock_alert',
    {
      title: '配置卡密批次低库存预警阈值（需确认）',
      description: '更新指定卡券批次的低库存预警开关、剩余张数阈值、可售天数阈值与告警冷却小时数。必须传 confirmed=true。',
      inputSchema: {
        batchId: z.string().min(1).max(80).describe('卡券批次 ID 或数字序号'),
        enabled: z.boolean().optional(),
        lowStockThreshold: z.number().int().min(0).max(10000).optional(),
        lowDaysThreshold: z.number().int().min(0).max(365).optional(),
        cooldownHours: z.number().int().min(1).max(168).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认保存低库存告警配置'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'ops_set_coupon_stock_alert', requiredScope: 'coupons:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '修改卡密低库存预警阈值前请先向用户确认并传入 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.opsSetCouponStockAlert(rest);
    }),
  );

  // ---- Orders ----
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
    async (args) => runMcpTool(backend, { toolName: 'shop_list_orders', requiredScope: 'orders:read' }, args, () => backend.listOrders(args)),
  );

  server.registerTool(
    'shop_get_order',
    {
      title: '查询单个订单详情',
      description: '按订单号读取完整订单信息（金额分、买家信息、支付/售后/发货状态、绑定商品与交付记录）。',
      inputSchema: {
        orderNo: z.string().min(1).max(120).describe('订单号'),
        accountId: z.string().uuid().optional().describe('可选：指定所属闲鱼账号 ID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_order', requiredScope: 'orders:read' }, args, () => backend.getOrder(args)),
  );

  server.registerTool(
    'shop_refresh_orders',
    {
      title: '从闲鱼刷新同步订单（需确认）',
      description: '向闲鱼拉取最新订单并更新本地状态（若开启商品自动化可能会触发自动发货检查）。属于主动外部同步，必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().optional().describe('目标闲鱼账号 ID（多账号时必填）'),
        pageSize: z.number().int().min(1).max(100).optional(),
        maxPages: z.number().int().min(1).max(100).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认从闲鱼刷新订单'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_refresh_orders', requiredScope: 'orders:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '刷新同步闲鱼订单会发起外部抓取并可能触发自动化履约，请先向用户确认并传入 confirmed=true');
      return backend.refreshOrders({ accountId: args.accountId, pageSize: args.pageSize, maxPages: args.maxPages });
    }),
  );

  server.registerTool(
    'shop_preview_order_delivery',
    {
      title: '发货前合规与库存预检',
      description: '零外部副作用本地预检指定订单是否满足发货条件（账号状态、支付、售后、卡密批次有效性、物流单号校验）。执行 shop_deliver_order 前推荐先调用本工具。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        orderNo: z.string().min(1).max(120).describe('订单号'),
        deliveryType: z.enum(['manual', 'no_logistics', 'coupon_only', 'mixed']).optional(),
        couponBatchIds: z.array(z.string().min(1)).max(20).optional(),
        trackingRef: z.string().max(120).optional(),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_preview_order_delivery', requiredScope: 'orders:write' }, args, () => backend.previewOrderDelivery(args)),
  );

  server.registerTool(
    'shop_deliver_order',
    {
      title: '执行订单发货/发卡密（高风险，需确认）',
      description: '对已支付订单执行真实发货或卡密交付。高风险外部动作：必须先通过 shop_preview_order_delivery 核验并向用户复述订单号与交付方式，获得确认后再传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        orderNo: z.string().min(1).max(120).describe('订单号'),
        deliveryType: z.enum(['manual', 'no_logistics', 'coupon_only', 'mixed']).optional(),
        couponBatchIds: z.array(z.string().min(1)).max(20).optional(),
        trackingRef: z.string().max(120).optional().describe('人工发货单号或交付引用'),
        tradeText: z.string().max(500).optional().describe('可选：无物流发货附言'),
        idempotencyKey: z.string().max(120).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认执行真实订单交付'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_deliver_order', requiredScope: 'orders:write' }, { accountId: args.accountId, orderNo: args.orderNo, deliveryType: args.deliveryType, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '执行订单发货/发卡密属于不可逆外部履约操作，请先核验订单详情并获得用户明确确认后再传 confirmed=true');
      const { confirmed: _confirmed, ...rest } = args;
      return backend.deliverOrder(rest);
    }),
  );

  server.registerTool(
    'shop_retry_order_delivery',
    {
      title: '重试失败/未知状态的订单交付（需确认）',
      description: '对失败或未知外部状态的订单交付执行对账/重试。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        orderNo: z.string().min(1).max(120).describe('订单号'),
        idempotencyKey: z.string().max(120).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认重试交付'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_retry_order_delivery', requiredScope: 'orders:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '重试订单发货可能触发外部重发或状态对账，请先向用户确认并传入 confirmed=true');
      return backend.retryOrderDelivery({ accountId: args.accountId, orderNo: args.orderNo, idempotencyKey: args.idempotencyKey });
    }),
  );

  server.registerTool(
    'shop_cancel_order_delivery',
    {
      title: '取消待处理或失败的本地交付记录（需确认）',
      description: '将 pending/running/failed 状态的订单交付记录标记为 cancelled。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        orderNo: z.string().min(1).max(120).describe('订单号'),
        confirmed: z.boolean().describe('必须显式为 true，确认取消该订单交付记录'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_cancel_order_delivery', requiredScope: 'orders:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '取消订单交付记录前请先向用户确认并传入 confirmed=true');
      return backend.cancelOrderDelivery({ accountId: args.accountId, orderNo: args.orderNo });
    }),
  );

  // ---- Conversations & Auto-Reply ----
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
    async (args) => runMcpTool(backend, { toolName: 'shop_list_conversations', requiredScope: 'messages:read' }, args, () => backend.listConversations(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'shop_get_conversation_messages', requiredScope: 'messages:read' }, args, () => backend.listConversationMessages(args)),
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
    async (args) => runMcpTool(backend, { toolName: 'shop_send_message', requiredScope: 'messages:write' }, { conversationId: args.conversationId, confirmed: args.confirmed, textLength: args.text.length }, async () => {
      assertMcpConfirmed(args.confirmed, '发送外部聊天消息属于高风险操作，请先向用户复述目标会话与消息内容，获得明确确认后再传 confirmed=true 调用。');
      return backend.sendConversationMessage(args);
    }),
  );

  server.registerTool(
    'shop_mark_conversation_read',
    {
      title: '标记聊天会话已读（需确认）',
      description: '清空指定会话未读数并同步已读状态。必须传 confirmed=true。',
      inputSchema: {
        conversationId: z.string().uuid().describe('目标会话 ID'),
        confirmed: z.boolean().describe('必须显式为 true，确认标记会话已读'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_mark_conversation_read', requiredScope: 'messages:write' }, args, async () => {
      assertMcpConfirmed(args.confirmed, '标记会话已读会同步已读状态，请先向用户确认并传入 confirmed=true');
      return backend.markConversationRead({ conversationId: args.conversationId });
    }),
  );

  server.registerTool(
    'shop_get_auto_reply_settings',
    {
      title: '查看账号自动回复客服配置',
      description: '读取指定闲鱼账号的自动回复开关、发送模式（simulate/live）、系统提示词、延时参数与 configVersion（不含任何模型 API Key）。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_get_auto_reply_settings', requiredScope: 'messages:read' }, args, () => backend.getAutoReplySettings(args)),
  );

  server.registerTool(
    'shop_update_auto_reply_settings',
    {
      title: '更新账号自动回复客服配置（需确认）',
      description: '修改指定账号的自动回复开关、发送模式、提示词、回复上限与延时参数（需先调用 shop_get_auto_reply_settings 获取 configVersion 并传 expectedVersion）。必须传 confirmed=true。',
      inputSchema: {
        accountId: z.string().uuid().describe('闲鱼账号 ID'),
        expectedVersion: z.number().int().min(0).describe('当前 configVersion（首次未保存为 0）'),
        enabled: z.boolean().optional().describe('是否开启自动回复'),
        sendMode: z.enum(['simulate', 'live']).optional().describe('simulate 仅演练 / live 实发'),
        systemPrompt: z.string().min(1).max(20000).optional(),
        userPromptTemplate: z.string().min(1).max(20000).optional(),
        maxLoops: z.number().int().min(1).max(12).optional(),
        maxToolCalls: z.number().int().min(1).max(32).optional(),
        toolTimeoutSeconds: z.number().min(0.1).max(120).optional(),
        totalTimeoutSeconds: z.number().min(1).max(600).optional(),
        maxHistory: z.number().int().min(0).max(100).optional(),
        maxReplyLength: z.number().int().min(30).max(4000).optional(),
        replySegmentDelaySeconds: z.number().min(0).max(30).optional(),
        sendDelaySeconds: z.number().int().min(0).max(86400).optional(),
        confirmed: z.boolean().describe('必须显式为 true，确认保存自动回复配置'),
      },
    },
    async (args) => runMcpTool(backend, { toolName: 'shop_update_auto_reply_settings', requiredScope: 'messages:write' }, { accountId: args.accountId, expectedVersion: args.expectedVersion, enabled: args.enabled, sendMode: args.sendMode, confirmed: args.confirmed }, async () => {
      assertMcpConfirmed(args.confirmed, '修改自动回复客服开关、发送模式或提示词会直接影响买家回复，请先向用户确认并传入 confirmed=true');
      const { accountId, expectedVersion, confirmed: _confirmed, ...patch } = args;
      return backend.updateAutoReplySettings({ accountId, expectedVersion, patch });
    }),
  );
}
