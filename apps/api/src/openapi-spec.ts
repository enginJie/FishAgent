import { API_KEY_SCOPES } from './api-key-domain.js';
import { NOTIFICATION_EVENT_TYPES } from './notification-domain.js';

export function buildOpenApiSpec(serverUrl = '/'): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'FishAgent Open API',
      version: '0.4.0',
      description: 'FishAgent 自托管闲鱼 AI 运营平台开放 REST API。支持通过 Authorization: Bearer fa_live_... API Key 鉴权与细粒度 Scope 授权；凭据、模型密钥、邀请码与认证管理接口保持严格 session_only。',
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        bearerApiKey: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'FishAgent API Key (fa_live_<prefix>_<secret>)',
        },
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'session_id',
        },
      },
      schemas: {
        ApiKeyScope: {
          type: 'string',
          enum: [...API_KEY_SCOPES],
        },
        NotificationChannelKind: {
          type: 'string',
          enum: ['wecom_app', 'hermes_inbox', 'webhook'],
        },
        NotificationEventType: {
          type: 'string',
          enum: [...NOTIFICATION_EVENT_TYPES],
        },
        Envelope: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: ['string', 'null'] },
            data: {},
            error: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                details: {},
              },
            },
            requestId: { type: 'string' },
            traceId: { type: 'string' },
          },
          required: ['success', 'requestId', 'traceId'],
        },
      },
    },
    security: [{ bearerApiKey: [] }],
    paths: {
      '/healthz': {
        get: { summary: '服务健康检查', security: [], responses: { '200': { description: 'OK' } } },
      },
      '/api/v1/openapi.json': {
        get: { summary: '获取 OpenAPI 3.1 规范', security: [], responses: { '200': { description: 'OpenAPI JSON' } } },
      },
      '/mcp': {
        post: {
          summary: 'FishAgent 原生 MCP Server（Streamable HTTP，无状态）',
          description: '支持 Hermes Agent、Claude Desktop、Cursor 等标准 MCP Client 通过 Authorization: Bearer fa_live_... API Key 挂载。',
          responses: { '200': { description: 'JSON-RPC 2.0 MCP response' }, '401': { description: 'Missing or invalid API key' } },
        },
      },
      '/api/v1/accounts': {
        get: { summary: '列出授权闲鱼账号与健康概览', 'x-required-scope': 'accounts:read', responses: { '200': { description: 'Account list' } } },
      },
      '/api/v1/accounts/{accountId}': {
        get: { summary: '读取单个闲鱼账号概览', 'x-required-scope': 'accounts:read', responses: { '200': { description: 'Account detail' } } },
      },
      '/api/v1/accounts/{accountId}/connection': {
        get: { summary: '读取单个闲鱼账号连接状态视图', 'x-required-scope': 'accounts:read', responses: { '200': { description: 'Connection status' } } },
      },
      '/api/v1/accounts/{accountId}/connection/verify': {
        post: { summary: '触发闲鱼账号登录态实时检测', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Verification outcome' } } },
      },
      '/api/v1/accounts/risk-notifications': {
        get: { summary: '读取未读账号风控告警', 'x-required-scope': 'accounts:read', responses: { '200': { description: 'Risk notifications' } } },
      },
      '/api/v1/accounts/risk-notifications/{notificationId}/read': {
        post: { summary: '标记账号风控通知为已读', 'x-required-scope': 'notifications:write', responses: { '200': { description: 'Acknowledged' } } },
      },
      '/api/v1/accounts/{accountId}/market-policy': {
        get: { summary: '查看账号低频巡检许可、加密代理状态与风控冷却状态', 'x-required-scope': 'market:read', responses: { '200': { description: 'Market policy' } } },
        patch: { summary: '开关账号低频巡检许可或解除冷却（API Key 不可改写代理密钥）', 'x-required-scope': 'market:write', responses: { '200': { description: 'Policy updated' } } },
      },
      '/api/v1/dashboard/snapshot': {
        get: {
          summary: '读取指定账号经营仪表盘快照',
          'x-required-scope': 'analytics:read',
          parameters: [
            { name: 'accountId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'range', in: 'query', schema: { type: 'string', enum: ['today', '3d', '7d', '1m', 'custom'] } },
          ],
          responses: { '200': { description: 'Dashboard snapshot' } },
        },
      },
      '/api/v1/auto-reply/activity/summary': {
        get: { summary: '读取自动回复 Agent 运行动态概览', 'x-required-scope': 'analytics:read', responses: { '200': { description: 'Activity summary' } } },
      },
      '/api/v1/auto-reply/runs': {
        get: { summary: '分页查询自动回复运行记录', 'x-required-scope': 'analytics:read', responses: { '200': { description: 'Run list' } } },
      },
      '/api/v1/settings/agent': {
        get: { summary: '读取指定账号的非敏感自动回复客服配置', 'x-required-scope': 'messages:read', responses: { '200': { description: 'Auto-reply agent settings' } } },
        patch: { summary: '更新指定账号的非敏感自动回复客服配置（乐观锁）', 'x-required-scope': 'messages:write', responses: { '200': { description: 'Auto-reply agent settings updated' } } },
      },
      '/api/v1/products': {
        get: { summary: '分页查询商品目录', 'x-required-scope': 'products:read', responses: { '200': { description: 'Product list' } } },
        post: { summary: '创建本地商品草稿', 'x-required-scope': 'products:write', responses: { '201': { description: 'Product created' } } },
      },
      '/api/v1/products/sync': {
        post: { summary: '从闲鱼同步账号在售商品目录', 'x-required-scope': 'products:write', responses: { '200': { description: 'Sync summary' } } },
      },
      '/api/v1/products/publish/optimize-description': {
        post: { summary: 'AI 润色优化闲鱼商品文案', 'x-required-scope': 'products:write', responses: { '200': { description: 'Optimized copy' } } },
      },
      '/api/v1/products/publish/preview': {
        post: { summary: '预览闲鱼商品发布类目与规格推荐（支持 multipart 或 JSON Base64/URL 图片）', 'x-required-scope': 'products:write', responses: { '200': { description: 'Publish preview' } } },
      },
      '/api/v1/products/{id}/remote-edit-detail': {
        get: { tags: ['Products'], summary: '读取闲鱼线上商品可编辑详情（mtop.idle.pc.idleitem.editDetail）', responses: { '200': { description: 'OK' } } },
      },
      '/api/v1/products/{id}/downshelf': {
        post: { tags: ['Products'], summary: '远端下架闲鱼已上架商品（mtop.taobao.idle.item.downshelf）', responses: { '200': { description: 'OK' } } },
      },
      '/api/v1/products/{id}/remote-edit': {
        post: { tags: ['Products'], summary: '远端修改闲鱼已上架商品（标题/描述/价格/邮费）', responses: { '200': { description: 'OK' } } },
      },
      '/api/v1/products/{id}/reshelf': {
        post: { tags: ['Products'], summary: '将已下架闲鱼商品重新上架', responses: { '200': { description: 'OK' } } },
      },
      '/api/v1/products/{id}/remote-delete': {
        post: { tags: ['Products'], summary: '彻底删除闲鱼线上商品（未完结订单自动拦截）', responses: { '200': { description: 'OK' } } },
      },
      '/api/v1/products/publish': {
        post: { summary: '正式发布商品到闲鱼（支持 multipart 或 JSON Base64/URL 图片）', 'x-required-scope': 'products:write', responses: { '201': { description: 'Published product' } } },
      },
      '/api/v1/products/automation/batch': {
        post: { summary: '批量更新多个商品自动化规则', 'x-required-scope': 'products:write', responses: { '200': { description: 'Batch updated' } } },
      },
      '/api/v1/products/{productId}': {
        get: { summary: '获取单个商品完整详情', 'x-required-scope': 'products:read', responses: { '200': { description: 'Product detail' } } },
        patch: { summary: '编辑商品本地信息或知识库（乐观锁）', 'x-required-scope': 'products:write', responses: { '200': { description: 'Product updated' } } },
        delete: { summary: '安全删除未发布且无订单关联的本地商品草稿', 'x-required-scope': 'products:write', responses: { '200': { description: 'Draft deleted' }, '409': { description: 'Published/synced or order-linked product cannot be deleted' } } },
      },
      '/api/v1/products/{productId}/xianyu-detail': {
        get: { summary: '获取商品闲鱼详情快照（支持 /detail 别名）', 'x-required-scope': 'products:read', responses: { '200': { description: 'Xianyu detail snapshot' } } },
      },
      '/api/v1/products/{productId}/xianyu-detail/refresh': {
        post: { summary: '强制从闲鱼刷新商品详情与图片缓存', 'x-required-scope': 'products:write', responses: { '200': { description: 'Refreshed Xianyu detail' } } },
      },
      '/api/v1/products/{productId}/automation': {
        get: { summary: '读取商品 4 项自动化规则配置', 'x-required-scope': 'products:read', responses: { '200': { description: 'Automation config' } } },
        put: { summary: '更新商品自动化规则配置（乐观锁）', 'x-required-scope': 'products:write', responses: { '200': { description: 'Automation updated' } } },
      },
      '/api/v1/products/{productId}/knowledge-base/generate-from-conversations': {
        post: { summary: '从脱敏历史对话提炼并追加商品知识库', 'x-required-scope': 'products:write', responses: { '200': { description: 'Knowledge base updated' } } },
      },
      '/api/v1/products/{productId}/knowledge-base/optimize': {
        post: { summary: 'AI 优化整理已有商品知识库', 'x-required-scope': 'products:write', responses: { '200': { description: 'Knowledge base optimized' } } },
      },
      '/api/v1/products/{productId}/pricing-policy': {
        get: { summary: '获取商品实物/虚拟属性与结构化议价底线', 'x-required-scope': 'products:read', responses: { '200': { description: 'Pricing policy' } } },
        put: { summary: '配置商品实物/虚拟属性、首轮可让价、绝对底价红线与库龄放宽规则', 'x-required-scope': 'products:write', responses: { '200': { description: 'Pricing policy updated' } } },
      },
      '/api/v1/products/{productId}/cost-profile': {
        get: { summary: '查询商品采购成本、维修配件费与在库数量', 'x-required-scope': 'products:read', responses: { '200': { description: 'Product cost profile' } } },
        put: { summary: '登记或更新商品采购成本、配件费、参考运费与入库时间', 'x-required-scope': 'products:write', responses: { '200': { description: 'Cost profile updated' } } },
      },
      '/api/v1/orders': {
        get: { summary: '分页查询订单与履约状态', 'x-required-scope': 'orders:read', responses: { '200': { description: 'Order list' } } },
      },
      '/api/v1/orders/refresh': {
        post: { summary: '从闲鱼刷新同步订单', 'x-required-scope': 'orders:write', responses: { '200': { description: 'Order refresh summary' } } },
      },
      '/api/v1/orders/{orderNo}': {
        get: { summary: '查询单个订单详情', 'x-required-scope': 'orders:read', responses: { '200': { description: 'Order detail' } } },
      },
      '/api/v1/orders/{orderNo}/delivery-preview': {
        post: { summary: '发货前合规与库存预检', 'x-required-scope': 'orders:write', responses: { '200': { description: 'Delivery preview' } } },
      },
      '/api/v1/orders/{orderNo}/deliver': {
        post: { summary: '执行订单手动或卡密发货', 'x-required-scope': 'orders:write', responses: { '200': { description: 'Delivery result' } } },
      },
      '/api/v1/orders/{orderNo}/retry': {
        post: { summary: '重试失败或未知状态的订单交付', 'x-required-scope': 'orders:write', responses: { '200': { description: 'Retry result' } } },
      },
      '/api/v1/orders/{orderNo}/cancel': {
        post: { summary: '取消待处理或失败的交付记录', 'x-required-scope': 'orders:write', responses: { '200': { description: 'Delivery cancelled' } } },
      },
      '/api/v1/coupons/batches': {
        get: { summary: '查询卡券批次列表', 'x-required-scope': 'coupons:read', responses: { '200': { description: 'Coupon batches' } } },
        post: { summary: '创建卡券批次', 'x-required-scope': 'coupons:write', responses: { '201': { description: 'Batch created' } } },
      },
      '/api/v1/coupons/batches/{batchId}': {
        get: { summary: '查询单个卡券批次详情', 'x-required-scope': 'coupons:read', responses: { '200': { description: 'Coupon batch detail' } } },
        patch: { summary: '更新卡券批次配置或状态', 'x-required-scope': 'coupons:write', responses: { '200': { description: 'Batch updated' } } },
        delete: { summary: '软删除（作废）卡券批次', 'x-required-scope': 'coupons:write', responses: { '200': { description: 'Batch deleted' } } },
      },
      '/api/v1/coupons/batches/{batchId}/items/import': {
        post: { summary: '批量导入卡密条目', 'x-required-scope': 'coupons:write', responses: { '200': { description: 'Import result' } } },
      },
      '/api/v1/coupons/batches/{batchId}/bind': {
        post: { summary: '绑定卡券批次到商品', 'x-required-scope': 'coupons:write', responses: { '200': { description: 'Bound' } } },
      },
      '/api/v1/coupons/batches/{batchId}/unbind': {
        post: { summary: '解绑卡券批次与商品', 'x-required-scope': 'coupons:write', responses: { '200': { description: 'Unbound' } } },
      },
      '/api/v1/coupons/batches/{batchId}/void': {
        post: { summary: '永久作废卡券批次', 'x-required-scope': 'coupons:write', responses: { '200': { description: 'Voided' } } },
      },
      '/api/v1/coupons/batches/{batchId}/stock-alert': {
        get: { summary: '查看指定卡密批次的低库存告警阈值配置', 'x-required-scope': 'coupons:read', responses: { '200': { description: 'Alert rule' } } },
        put: { summary: '配置指定卡密批次的低库存张数、可售天数与冷却时间', 'x-required-scope': 'coupons:write', responses: { '200': { description: 'Alert rule saved' } } },
      },
      '/api/v1/coupons/batches/{batchId}/cost': {
        get: { summary: '查询虚拟卡密批次单张采购成本', 'x-required-scope': 'coupons:read', responses: { '200': { description: 'Coupon batch cost' } } },
        put: { summary: '设置虚拟卡密批次单张采购成本', 'x-required-scope': 'coupons:write', responses: { '200': { description: 'Batch cost updated' } } },
      },
      '/api/v1/conversations': {
        get: { summary: '查询买家会话列表', 'x-required-scope': 'messages:read', responses: { '200': { description: 'Conversation list' } } },
      },
      '/api/v1/conversations/{conversationId}/messages': {
        get: { summary: '查询会话消息历史', 'x-required-scope': 'messages:read', responses: { '200': { description: 'Message list' } } },
        post: { summary: '发送人工文本消息', 'x-required-scope': 'messages:write', responses: { '200': { description: 'Message sent' } } },
      },
      '/api/v1/conversations/{conversationId}/read': {
        post: { summary: '标记会话已读', 'x-required-scope': 'messages:write', responses: { '200': { description: 'Conversation marked read' } } },
      },
      '/api/v1/notifications/channels': {
        get: { summary: '列出通知渠道（微工作台 / Hermes 收件箱 / Webhook）', 'x-required-scope': 'notifications:read', responses: { '200': { description: 'Channel list' } } },
        post: { summary: '创建非敏感通知渠道（设置密钥/apiBaseUrl/allowPrivateNetwork 需浏览器会话认证）', 'x-required-scope': 'notifications:write', responses: { '201': { description: 'Channel created' } } },
      },
      '/api/v1/notifications/channels/{channelId}': {
        patch: { summary: '更新通知渠道非敏感配置或启停状态（修改密钥/apiBaseUrl/allowPrivateNetwork 需浏览器会话认证）', 'x-required-scope': 'notifications:write', responses: { '200': { description: 'Channel updated' } } },
        delete: { summary: '删除通知渠道', 'x-required-scope': 'notifications:write', responses: { '200': { description: 'Channel deleted' } } },
      },
      '/api/v1/notifications/channels/{channelId}/test': {
        post: { summary: '发送真实测试通知并回显渠道响应', 'x-required-scope': 'notifications:write', responses: { '200': { description: 'Test delivery result' } } },
      },
      '/api/v1/notifications/deliveries': {
        get: { summary: '分页查询通知投递日志', 'x-required-scope': 'notifications:read', responses: { '200': { description: 'Delivery list' } } },
      },
      '/api/v1/notifications/inbox/poll': {
        post: { summary: '拉取未消费的 Hermes 收件箱事件', 'x-required-scope': 'notifications:read', responses: { '200': { description: 'Pending inbox events' } } },
      },
      '/api/v1/notifications/inbox/ack': {
        post: { summary: '确认 Hermes 收件箱事件已推送至微信', 'x-required-scope': 'notifications:write', responses: { '200': { description: 'Acknowledged count' } } },
      },
      '/api/v1/workspace/runs': {
        post: { summary: '发起 Workspace Agent 任务', 'x-required-scope': 'workspace:run', responses: { '201': { description: 'Run started' } } },
      },
      '/api/v1/market/rules': {
        get: { summary: '列出关键词搜索与单品盯盘监控规则', 'x-required-scope': 'market:read', responses: { '200': { description: 'Watch rules' } } },
        post: { summary: '创建监控规则（默认 7 分钟低频 + 夜间降频，可选 L2 买方自动询盘）', 'x-required-scope': 'market:write', responses: { '201': { description: 'Rule created' } } },
      },
      '/api/v1/market/rules/{ruleId}/run-now': {
        post: { summary: '手动立即执行一次规则巡检', 'x-required-scope': 'market:write', responses: { '200': { description: 'Run summary' } } },
      },
      '/api/v1/market/rules/{ruleId}/benchmark': {
        get: { summary: '查询 7d/30d 市场行情中位价、P25 与 P10 分位线', 'x-required-scope': 'market:read', responses: { '200': { description: 'Benchmarks' } } },
      },
      '/api/v1/market/search': {
        post: { summary: '即时低频搜索闲鱼在售商品预览', 'x-required-scope': 'market:read', responses: { '200': { description: 'Search items' } } },
      },
      '/api/v1/market/items': {
        get: { summary: '列出已沉淀的市场商品与历史最低/最高价', 'x-required-scope': 'market:read', responses: { '200': { description: 'Market items' } } },
      },
      '/api/v1/market/items/{itemId}/price-history': {
        get: { summary: '查询指定商品的历史价格变动轨迹', 'x-required-scope': 'market:read', responses: { '200': { description: 'Price snapshots' } } },
      },
      '/api/v1/market/items/{externalItemId}/evaluate': {
        post: { summary: '调用 AI 实时验货评估指定闲鱼商品链接或 ID', 'x-required-scope': 'market:read', responses: { '200': { description: 'AI evaluation result' } } },
      },
      '/api/v1/market/deals': {
        get: { summary: '查询低价捡漏与盯盘降价事件流', 'x-required-scope': 'market:read', responses: { '200': { description: 'Deal events' } } },
      },
      '/api/v1/market/deals/{dealId}/inquire': {
        post: { summary: '向卖家发起高意向买方首条咨询（强制标记 trade_role=buyer、日限额与 24h 卖家冷却）', 'x-required-scope': 'market:engage', responses: { '200': { description: 'Inquiry sent' } } },
      },
      '/api/v1/market/inquiries': {
        get: { summary: '查询买方问询记录与冷却历史', 'x-required-scope': 'market:read', responses: { '200': { description: 'Inquire logs' } } },
      },
      '/api/v1/market/deals/{dealId}/convert-to-product-draft': {
        post: { summary: '结合 7d/30d 历史行情定价参考将捡漏商品一键转为卖家端商品草稿', 'x-required-scope': 'market:write', responses: { '201': { description: 'Product draft created' } } },
      },
      '/api/v1/ops/buyer-risk': {
        get: { summary: '查询买家风控灰黑名单与拦截命中统计', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Buyer risk entries' } } },
        post: { summary: '新增或更新买家黑/灰/VIP 风控名单', 'x-required-scope': 'ops:write', responses: { '201': { description: 'Buyer risk entry saved' } } },
      },
      '/api/v1/ops/buyer-risk/{entryId}': {
        patch: { summary: '更新买家风控名单记录', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Updated' } } },
        delete: { summary: '移除买家风控名单记录', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Deleted' } } },
      },
      '/api/v1/ops/digests/schedules': {
        get: { summary: '列出定时经营日报/周报日程', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Digest schedules' } } },
        post: { summary: '创建定时微信经营日报/周报日程', 'x-required-scope': 'ops:write', responses: { '201': { description: 'Schedule created' } } },
      },
      '/api/v1/ops/digests/schedules/{scheduleId}': {
        patch: { summary: '更新定时经营日报日程', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Schedule updated' } } },
        delete: { summary: '删除定时经营日报日程', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Schedule deleted' } } },
      },
      '/api/v1/ops/digests/runs': {
        get: { summary: '查询经营日报历史执行记录', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Digest runs' } } },
      },
      '/api/v1/ops/digests/preview': {
        post: { summary: '实时生成经营汇总与 Markdown 简报预览', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Digest preview' } } },
      },
      '/api/v1/ops/digests/send-now': {
        post: { summary: '立即生成并推送一次经营简报至通知渠道', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Digest sent' } } },
      },
      '/api/v1/ops/stock-alerts': {
        get: { summary: '查看虚拟卡密批次库存水位、7日消耗与预计可售天数', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Stock statuses' } } },
      },
      '/api/v1/ops/stock-alerts/check': {
        post: { summary: '立即执行一次卡密低库存巡检并推送告警', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Check result' } } },
      },
      '/api/v1/ops/ledger/settings': {
        get: { summary: '读取账本默认服务费率（bps）与实物参考运费', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Ledger settings' } } },
        put: { summary: '更新账本默认服务费率与实物参考运费', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Settings updated' } } },
      },
      '/api/v1/ops/ledger/recompute': {
        post: { summary: '按最新成本档案与配置重算订单利润账本', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Recompute summary' } } },
      },
      '/api/v1/ops/ledger/summary': {
        get: { summary: '获取实物/虚拟分拆真实利润汇总与 ROI', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Profit summary' } } },
      },
      '/api/v1/ops/ledger/orders': {
        get: { summary: '查询订单级利润台账明细', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Order ledger entries' } } },
      },
      '/api/v1/ops/ledger/orders/{orderId}': {
        patch: { summary: '手工修正单笔订单采购/运费/退款成本并重算净利', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Updated entry' } } },
      },
      '/api/v1/ops/ledger/inventory-aging': {
        get: { summary: '查询实物压货库龄与虚拟卡密库存资金占用', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Inventory aging report' } } },
      },
      '/api/v1/ops/ledger/export.csv': {
        get: { summary: '导出 UTF-8 BOM 利润台账 CSV 文件', 'x-required-scope': 'ops:read', responses: { '200': { description: 'CSV file' } } },
      },
      '/api/v1/ops/growth/accounts/{accountId}/policy': {
        get: { summary: '查看账号低频擦亮与阶梯调价安全策略', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Growth policy' } } },
        put: { summary: '更新账号低频擦亮时间窗、日上限与调价步长策略', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Policy updated' } } },
      },
      '/api/v1/ops/growth/diagnostics': {
        get: { summary: '查看在售商品滞销与行情偏离诊断', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Diagnostics' } } },
      },
      '/api/v1/ops/growth/diagnostics/scan': {
        post: { summary: '执行滞销诊断并生成待审批阶梯降价建议（严守底价红线）', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Diagnostics & created jobs' } } },
      },
      '/api/v1/ops/growth/jobs': {
        get: { summary: '查询商品擦亮/调价审批与执行任务记录', 'x-required-scope': 'ops:read', responses: { '200': { description: 'Jobs' } } },
      },
      '/api/v1/ops/growth/jobs/{jobId}/approve': {
        post: { summary: '审批并执行指定滞销调价或擦亮任务', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Job executed' } } },
      },
      '/api/v1/ops/growth/jobs/{jobId}/reject': {
        post: { summary: '拒绝指定滞销调价或擦亮建议任务', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Job rejected' } } },
      },
      '/api/v1/ops/growth/products/{productId}/polish-now': {
        post: { summary: '触发单件商品低频擦亮（支持 dryRun 演练）', 'x-required-scope': 'ops:write', responses: { '200': { description: 'Polish job result' } } },
      },
    },
  };
}
