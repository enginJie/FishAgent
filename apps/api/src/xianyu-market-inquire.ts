import type { ConversationRecord, Store } from './domain.js';
import { ServiceError } from './services.js';
import type { XianyuImService } from './xianyu-im-service.js';
import type { XianyuMtopClient } from './xianyu-mtop.js';

export const XIANYU_IM_SESSION_CREATE_API = 'mtop.taobao.idlemessage.pc.session.create';

export interface MarketInquireDispatchInput {
  adminId: string;
  accountId: string;
  externalItemId: string;
  itemTitle: string;
  itemImageUrl?: string;
  sellerRef: string;
  sellerNickname?: string;
  messageText: string;
  requestId: string;
  traceId: string;
}

export interface MarketInquireDispatchResult {
  conversationId: string;
  externalConversationRef?: string;
  externalMessageRef?: string;
}

export interface MarketInquirePort {
  sendBuyerInquiry(input: MarketInquireDispatchInput): Promise<MarketInquireDispatchResult>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function extractExternalSessionRef(response: Record<string, unknown> | undefined): string | undefined {
  const data = asRecord(response?.data);
  const candidates = [
    data.sessionId,
    data.cid,
    data.conversationId,
    asRecord(data.session).sessionId,
    asRecord(data.session).cid,
    asRecord(data.result).sessionId,
    asRecord(data.result).cid,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().replace(/@goofish$/i, '');
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate);
  }
  return undefined;
}

/**
 * Guarantees that a market inquiry conversation is persisted and explicitly locked to
 * `tradeRole = 'buyer'` (`tradeRoleSource = 'market_inquire'`, `tradeRoleItemRef = externalItemId`)
 * BEFORE any IM message hits the Xianyu wire, so seller AutoReply strictly ignores seller replies.
 */
export async function ensureBuyerInquiryConversation(
  store: Store,
  input: {
    adminId: string;
    accountId: string;
    externalConversationRef: string;
    sellerRef: string;
    sellerNickname?: string;
    externalItemId: string;
    itemTitle: string;
    itemImageUrl?: string;
    now?: string;
  },
): Promise<ConversationRecord> {
  const now = input.now ?? new Date().toISOString();
  const normalizedSellerRef = input.sellerRef.replace(/@goofish$/i, '').trim();
  const existing = await store.findConversationByExternalRef(input.adminId, input.accountId, input.externalConversationRef);
  if (existing && existing.tradeRole === 'seller' && existing.itemRef && existing.itemRef !== input.externalItemId) {
    throw new ServiceError(
      409,
      'MARKET_INQUIRE_SELLER_ROLE_CONFLICT',
      '目标外部会话已被标记为卖家收单会话，为防止角色串线已拒绝自动写入买方问询',
    );
  }
  const conversation = await store.upsertExternalConversation({
    adminId: input.adminId,
    accountId: input.accountId,
    externalConversationRef: input.externalConversationRef,
    buyerRef: normalizedSellerRef,
    buyerDisplayName: input.sellerNickname,
    itemRef: input.externalItemId,
    itemTitle: input.itemTitle,
    itemImageUrl: input.itemImageUrl,
    tradeRole: 'buyer',
    tradeRoleSource: 'market_inquire',
    tradeRoleItemRef: input.externalItemId,
    itemSellerRef: normalizedSellerRef,
    tradeRoleVerifiedAt: now,
  });
  const locked = await store.updateConversationTradeRole({
    adminId: input.adminId,
    conversationId: conversation.id,
    tradeRole: 'buyer',
    tradeRoleSource: 'market_inquire',
    tradeRoleItemRef: input.externalItemId,
    itemSellerRef: normalizedSellerRef,
    tradeRoleVerifiedAt: now,
  });
  return locked ?? conversation;
}

/**
 * Production MarketInquirePort backed by XianyuMtopClient (session bootstrap)
 * and XianyuImService (outbound IM send).
 */
export class XianyuMarketInquireAdapter implements MarketInquirePort {
  constructor(
    private readonly store: Store,
    private readonly mtop: XianyuMtopClient,
    private readonly xianyuIm: XianyuImService,
  ) {}

  async sendBuyerInquiry(input: MarketInquireDispatchInput): Promise<MarketInquireDispatchResult> {
    const normalizedSellerRef = input.sellerRef.replace(/@goofish$/i, '').trim();
    if (!normalizedSellerRef) {
      throw new ServiceError(409, 'MARKET_INQUIRE_SELLER_MISSING', '缺少卖家 ID，无法发起买方问询');
    }

    // 1. Reuse an already-known buyer conversation for this (account, seller, item) if present
    let externalConversationRef: string | undefined;
    const recent = await this.store.listConversations(input.adminId, { accountId: input.accountId, limit: 50 });
    const existing = recent.items.find(
      (conv) => conv.externalConversationRef
        && conv.buyerRef.replace(/@goofish$/i, '') === normalizedSellerRef
        && conv.itemRef === input.externalItemId
        && conv.tradeRole !== 'seller',
    );
    if (existing?.externalConversationRef) {
      externalConversationRef = existing.externalConversationRef;
    }

    // 2. Otherwise bootstrap an external session via Xianyu MTOP
    if (!externalConversationRef) {
      const createdSession = await this.mtop.callApi(
        input.adminId,
        input.accountId,
        XIANYU_IM_SESSION_CREATE_API,
        '1.0',
        {
          itemId: input.externalItemId,
          peerUserId: normalizedSellerRef,
          receiverUserId: normalizedSellerRef,
          sessionType: 1,
        },
        { spm_cnt: 'a21ybx.item.0.0' },
        { referer: `https://www.goofish.com/item?id=${encodeURIComponent(input.externalItemId)}` },
      );
      if (!createdSession.success) {
        throw new ServiceError(
          createdSession.accountInvalid ? 401 : 502,
          createdSession.errorCode ?? 'MARKET_INQUIRE_SESSION_CREATE_FAILED',
          createdSession.message ?? '创建闲鱼买方咨询会话失败',
        );
      }
      externalConversationRef = extractExternalSessionRef(createdSession.response);
      if (!externalConversationRef) {
        throw new ServiceError(502, 'MARKET_INQUIRE_SESSION_REF_MISSING', '闲鱼建会话响应未包含会话 ID');
      }
    }

    // 3. CRITICAL: Lock local conversation as tradeRole='buyer' BEFORE wire send
    const conversation = await ensureBuyerInquiryConversation(this.store, {
      adminId: input.adminId,
      accountId: input.accountId,
      externalConversationRef,
      sellerRef: normalizedSellerRef,
      sellerNickname: input.sellerNickname,
      externalItemId: input.externalItemId,
      itemTitle: input.itemTitle,
      itemImageUrl: input.itemImageUrl,
    });

    // 4. Send message via XianyuImService (human/direct path, not seller auto-reply)
    const sent = await this.xianyuIm.sendText(
      input.adminId,
      input.accountId,
      conversation.id,
      input.messageText,
      input.requestId,
      input.traceId,
    ) as { externalMessageRef?: string } | undefined;

    return {
      conversationId: conversation.id,
      externalConversationRef,
      externalMessageRef: sent?.externalMessageRef,
    };
  }
}
