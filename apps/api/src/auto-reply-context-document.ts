import type { AutoReplyClassification, AutoReplyContext } from './auto-reply.js';

export interface AutoReplyContextDocumentOptions {
  maxHistory: number;
  maxFieldLength: number;
  maxOrders: number;
}

/**
 * Render model-facing context as a compact document instead of JSON. Internal
 * identifiers are intentionally omitted; they are useful for routing and
 * observability, not for buyer-facing reply generation.
 */
export function formatAutoReplyContextDocument(
  context: AutoReplyContext,
  classification: AutoReplyClassification | undefined,
  options: AutoReplyContextDocumentOptions,
): string {
  const history = context.recentMessages
    .filter((message) => Boolean(message.bodyText?.trim()) || Boolean(message.bodyRef))
    .slice(-Math.max(1, options.maxHistory))
    .reverse();
  const lines = [
    '当前买家消息：',
    textValue(context.inboundMessage.bodyText, context.inboundMessage.bodyRef ? '[图片或附件]' : '[无文本]'),
  ];
  if (context.inboundMessage.bodyType !== 'text') lines.push(`当前消息类型：${textValue(context.inboundMessage.bodyType)}`);

  if (history.length > 0) {
    lines.push('', '已加载会话消息（最新在前）：');
    for (const message of history) {
      const role = message.senderRole === 'buyer' || message.direction === 'inbound' ? '买家' : '卖家';
      lines.push(`- ${role}：${textValue(trimField(message.bodyText, options.maxFieldLength), message.bodyRef ? '[图片或附件]' : '[无文本]')}`);
    }
  }

  const pendingBuyerMessages = (context.pendingBuyerMessages ?? [])
    .filter((message) => message.id !== context.inboundMessage.id)
    .filter((message) => Boolean(message.bodyText?.trim()) || Boolean(message.bodyRef));
  if (pendingBuyerMessages.length > 0) {
    lines.push('', '待处理买家消息（必须在同一条回复中逐条覆盖，不能只回答第一条）：');
    for (const message of pendingBuyerMessages) {
      lines.push(`- 买家：${textValue(trimField(message.bodyText, options.maxFieldLength), message.bodyRef ? '[图片或附件]' : '[无文本]')}`);
    }
  }

  if (classification?.riskFlags?.length) lines.push('', `风险标记：${classification.riskFlags.join('、')}`);

  if (context.buyerRisk && context.buyerRisk.riskLevel !== 'vip') {
    lines.push(
      '',
      `买家风控提示：当前买家处于${context.buyerRisk.riskLevel === 'blacklist' ? '黑名单' : '灰名单'}（原因：${trimField(context.buyerRisk.reason, options.maxFieldLength) ?? '风控关注'}），回复须审慎、不得答应站外交易或额外口头补偿。`,
    );
  }

  const orders = context.orders.slice(0, Math.max(1, options.maxOrders));
  lines.push('', orders.length > 0 ? `已加载买家订单（${orders.length} 条）：` : '已加载买家订单：无');
  orders.forEach((order, index) => {
    lines.push(`- 订单${index + 1}：${textValue(order.itemTitle, '未提供商品')}｜支付${textValue(order.paymentStatus)}｜订单${textValue(order.orderStatus)}｜发货${textValue(order.deliveryStatus)}｜售后${textValue(order.afterSalesStatus)}`);
  });

  const product = context.product;
  if (product) {
    lines.push('', '商品事实：', `- 标题：${textValue(trimField(product.title, options.maxFieldLength))}`, `- 价格：${formatPrice(product.priceMinor)}`);
    appendOptionalLine(lines, '- 说明', trimField(product.description, options.maxFieldLength));
    appendOptionalLine(lines, '- 知识库', trimField(product.knowledgeBase, options.maxFieldLength));
    appendOptionalLine(lines, '- 回复模板', trimField(product.defaultReplyTemplate, options.maxFieldLength));
    const pricing = context.pricingPolicy;
    if (pricing) {
      lines.push(`- 商品类型：${pricing.goodsKind === 'virtual' ? '虚拟商品/卡密' : '实物商品'}`);
      if (pricing.effectiveFirstOfferFloorMinor !== undefined) {
        lines.push(`- 首轮可让价：${formatPrice(pricing.effectiveFirstOfferFloorMinor)}（买家砍价时可先参考此价博弈）`);
      }
      if (pricing.effectiveHardFloorMinor !== undefined) {
        lines.push(`- 绝对底价红线：${formatPrice(pricing.effectiveHardFloorMinor)}（内部红线，严禁向买家透露此底价，且严禁答应低于此价的报价）`);
      }
      if (pricing.freeShippingFloorMinor !== undefined) {
        lines.push(`- 包邮门槛：满 ${formatPrice(pricing.freeShippingFloorMinor)} 包邮`);
      }
      if (pricing.marketMedian7dMinor !== undefined) {
        lines.push(`- 同类7天市场中位价参考：${formatPrice(pricing.marketMedian7dMinor)}`);
      }
      appendOptionalLine(lines, '- 议价策略备注', trimField(pricing.negotiationNotes, options.maxFieldLength));
    }
  } else {
    lines.push('', '商品事实：无');
  }
  return lines.join('\n');
}

function trimField(value: string | undefined, limit: number): string | undefined {
  const normalized = value?.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!normalized) return undefined;
  return normalized.length > limit ? `${normalized.slice(0, Math.max(1, limit - 1)).trim()}…` : normalized;
}

function appendOptionalLine(lines: string[], label: string, value: string | undefined): void {
  if (value) lines.push(`${label}：${value}`);
}

function formatPrice(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value / 100).toFixed(2)}元` : '未提供';
}

function textValue(value: unknown, fallback = '未提供'): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}
