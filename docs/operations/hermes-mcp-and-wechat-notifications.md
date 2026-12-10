# Hermes MCP 与双通道微信通知接入指南

本文档说明如何在 FishAgent 中配置 **个人微信「微工作台」秒推** 与 **Hermes Agent（Weixin Gateway + MCP）双向对话操控**。

---

## 1. 推荐的双通道分工

- **微工作台（企业微信自建应用 + 微信插件）**：作为秒级强可靠推送通道。在个人微信中关注一次企业微信「微工作台」后，无需安装企业微信 App，即可原生接收带主图、摘要与直达链接的图文卡片。
- **Hermes Weixin Gateway + FishAgent MCP Server**：作为微信端双向对话助手。你可以在个人微信中直接向 Hermes 询问经营指标、订单/会话情况、检查未读告警，并在人工确认后执行受控操作；Hermes 也可通过 `notifications_poll_inbox` + `notifications_ack` 消费 `hermes_inbox` 队列事件。

---

## 2. 配置步骤

### 第一步：配置微信通知渠道（微工作台 + Hermes 收件箱）
1. 打开 FishAgent 控制台 → **设置** → **微信与通知**。
2. 点击 **微工作台（企业微信插件）**：
   - 填写企业微信 `corpId`、自建应用 `agentId` 与 `corpSecret`（AES 加密落库，不向前端回显）；
   - `toUser` 默认 `@all` 或填个人成员账号，卡片样式推荐 `news`；
   - 勾选需要推送的事件（低价捡漏、单品降价、账号风控/掉线、AI 客服转人工、发货异常）；
   - 保存后点击 **测试通知**，确认个人微信收到卡片。
3. 点击 **Hermes Weixin Gateway 收件箱**：
   - 勾选同一批事件并保存，作为 Hermes MCP 可靠拉取确认队列。

### 第二步：签发开放 API Key
1. 进入 **设置** → **开放 API 与 MCP**。
2. 点击预设 **Hermes 微信助手（推荐）**（或按最小权限勾选所需 Scope），可选限定闲鱼账号与每分钟限流（RPM）。
3. 点击 **创建 API Key**，立即复制保存一次性明文密钥（`fa_live_...`）。

### 第三步：在 Hermes 挂载 FishAgent MCP Server

#### 方式 A：Streamable HTTP（推荐，适合容器化 / 远程 Hermes）
编辑 `~/.hermes/config.yaml`（若 Hermes 运行在 Docker 容器内且 FishAgent 跑在宿主机，请将 `127.0.0.1` 替换为宿主机可达地址或共享 Docker 网络中的服务名）：

```yaml
mcp_servers:
  fishagent:
    url: "http://127.0.0.1:8080/mcp"
    headers:
      Authorization: "Bearer fa_live_xxxxxxxx_yyyyyyyyyyyyyyyy"
```

#### 方式 B：stdio 本地代理（适合本机 CLI / Cursor / 本地代理）
`stdio` 入口通过标准 HTTP API Key 转发至 FishAgent API 网关，同样受 Scope、限流与审计约束：

```yaml
mcp_servers:
  fishagent:
    command: "node"
    args: ["/root/FishAgent/apps/api/dist/mcp-stdio.js"]
    env:
      FISHAGENT_API_URL: "http://127.0.0.1:8080"
      FISHAGENT_API_KEY: "fa_live_xxxxxxxx_yyyyyyyyyyyyyyyy"
```

重启 Hermes 后即可在微信中直接使用。

---

## 3. MCP 工具列表与安全边界

| 分类 | 工具名 | 所需 Scope | 安全门禁 |
| --- | --- | --- | --- |
| 微信与通知 | `notifications_list_channels` / `notifications_poll_inbox` / `notifications_list_deliveries` | `notifications:read` | 密钥永不返回 |
| | `notifications_ack` / `notifications_test_channel` | `notifications:write` | 审计记录 |
| 账号与经营 | `shop_list_accounts` / `shop_list_risk_notifications` | `accounts:read` | 受 API Key 账号交集限制 |
| | `shop_get_dashboard` / `shop_get_agent_dynamics` | `analytics:read` | 受 API Key 账号交集限制 |
| 商品 / 订单 / 卡券 | `shop_list_products` / `shop_list_orders` / `shop_list_coupons` | 对应 `*:read` | 受 API Key 账号交集限制 |
| 会话与消息 | `shop_list_conversations` / `shop_get_conversation_messages` | `messages:read` | 受 API Key 账号交集限制 |
| | `shop_send_message` | `messages:write` | **必须显式传 `confirmed: true`**，否则拒绝执行 |
| 选品与行情监控 | `market_search_items` / `market_list_rules` / `market_get_item_history` / `market_get_benchmark` / `market_list_deals` / `market_evaluate_item` | `market:read` | 低频即席搜索、历史价、行情中位价与 AI 验货评估 |
| | `market_upsert_rule` / `market_run_rule_now` | `market:write` | 强制 ≥180s 低频节律与账号授权门禁 |
| | `market_delete_rule` | `market:write` | **必须显式传 `confirmed: true`**，否则拒绝执行 |
| | `market_inquire_deal` | `market:engage` | **必须显式传 `confirmed: true`**；先锁 `trade_role=buyer` 防卖家 AI 误触发，受 24h 卖家冷却与日限额保护 |
| Workspace | `workspace_start_run` / `workspace_resolve_confirmation` | `workspace:run` | `confirm` 决策必须 `confirmed: true` |

### 个人微信对话示例（Hermes）

- *“查一下 Mac mini M4 规则最近 7 天闲鱼中位价和 P10 抄底价”* → 调用 `market_list_rules` + `market_get_benchmark`
- *“新增一条闲鱼监控：搜 Mac mini M4，排除定金和空盒，高于 2000 低于 3200，开启个人卖家与 AI 避坑筛选”* → 调用 `market_upsert_rule`
- *“帮我评估这个闲鱼链接是不是真低价：https://www.goofish.com/item?id=8123456789”* → 调用 `market_evaluate_item`
- *“看看刚推送的低价商品历史价格轨迹”* → 调用 `market_list_deals` + `market_get_item_history`
- *“帮我给 #deal 卖家发一句：在吗？成色和描述一致无拆修的话我直接拍”* → Hermes 二次确认后传 `confirmed: true` 调用 `market_inquire_deal`

> **低频搜品与代理安全提示**：使用选品监控前需在 **选品与盯盘** 页面为指定闲鱼账号显式开启「允许低频市场搜品」，并可按需为该账号配置加密 HTTP/HTTPS 代理 IP（凭据 AES-GCM 加密落库、接口仅脱敏回显；若需使用本机/局域网代理，请在服务端配置 `MARKET_PROXY_ALLOW_PRIVATE=true`）。系统默认每轮间隔 420 秒（±25% 抖动）、23:30–08:00 自动降频 3.5 倍、每轮仅扫描第 1 页且最多拉取 5 条详情；遇到滑块/验证码/限流信号会立即进入阶梯冷却并向微工作台推送高优告警。
> **权限安全提示**：API Key 无法访问凭据、模型密钥、邀请码或 API Key 自身管理接口（均返回 `403 SESSION_AUTH_REQUIRED`）；当用户的邀请码被禁用或到期时，对应 API Key 同步实时失效。
