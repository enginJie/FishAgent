import type { MarketSearchCandidate } from './market-domain.js';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function parsePriceMinor(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw * 100);
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[¥￥,\s]/g, '');
    const match = /(\d+(?:\.\d{1,2})?)/.exec(cleaned);
    if (!match) return undefined;
    const yuan = Number(match[1]);
    if (Number.isFinite(yuan) && yuan >= 0) return Math.round(yuan * 100);
  }
  if (Array.isArray(raw)) {
    const joined = raw.map((part) => {
      const rec = asRecord(part);
      return firstString(rec.text, rec.value, part) ?? '';
    }).join('');
    return parsePriceMinor(joined);
  }
  return undefined;
}

function parseWantCount(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.trunc(raw);
  if (typeof raw === 'string') {
    const match = /(\d+(?:\.\d+)?)\s*(万)?/.exec(raw);
    if (!match) return undefined;
    const base = Number(match[1]);
    if (!Number.isFinite(base)) return undefined;
    return Math.trunc(match[2] ? base * 10_000 : base);
  }
  return undefined;
}

function parseTimestampIso(raw: unknown): string | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : Number.NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNum = Number(raw.trim());
    if (Number.isFinite(asNum) && asNum > 1e9) return parseTimestampIso(asNum);
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return undefined;
}

/**
 * Maps Xianyu PC web search MTOP responses (and equivalent normalized fixtures)
 * into canonical MarketSearchCandidate items.
 */
export function mapXianyuMarketSearchPage(response: Record<string, unknown> | undefined): {
  items: MarketSearchCandidate[];
  hasMore: boolean;
} {
  const data = asRecord(response?.data);
  const resultList = asArray(data.resultList).length > 0
    ? asArray(data.resultList)
    : asArray(data.items).length > 0
      ? asArray(data.items)
      : asArray(data.cardList);

  const seen = new Set<string>();
  const items: MarketSearchCandidate[] = [];

  for (const entry of resultList) {
    const root = asRecord(entry);
    const entryData = asRecord(root.data);
    const itemWrap = asRecord(entryData.item);
    const main = asRecord(itemWrap.main);
    const ex = asRecord(main.exContent);
    const clickArgs = asRecord(asRecord(main.clickParam).args);
    const detailParams = asRecord(ex.detailParams);

    const externalItemId = firstString(
      ex.itemId,
      detailParams.itemId,
      clickArgs.item_id,
      clickArgs.itemId,
      root.itemId,
      root.externalItemId,
      root.id,
    );
    if (!externalItemId || seen.has(externalItemId)) continue;

    const title = firstString(ex.title, detailParams.title, root.title);
    if (!title) continue;

    const priceMinor = typeof root.priceMinor === 'number' && Number.isFinite(root.priceMinor)
      ? Math.trunc(root.priceMinor)
      : parsePriceMinor(ex.price ?? detailParams.soldPrice ?? clickArgs.price ?? root.price);
    if (priceMinor === undefined) continue;

    const rawImages = [
      firstString(ex.picUrl, root.picUrl, root.imageUrl),
      ...asArray(root.imageUrls).map((img) => firstString(img)),
    ].filter((url): url is string => Boolean(url && /^https?:\/\//i.test(url)));

    const fishTags = [
      ...asArray(asRecord(asRecord(ex.fishTags).r1).tagList),
      ...asArray(asRecord(asRecord(ex.fishTags).r2).tagList),
      ...asArray(asRecord(asRecord(ex.fishTags).r3).tagList),
      ...asArray(ex.tags),
      ...asArray(root.tags),
    ].map((tag) => firstString(asRecord(asRecord(tag).data).content, asRecord(tag).content, asRecord(tag).text, tag)).filter((t): t is string => Boolean(t));
    const tagSummary = fishTags.join(' ');

    const freeShipping = typeof root.freeShipping === 'boolean'
      ? root.freeShipping
      : /包邮|免运费/.test(tagSummary);

    const sellerCreditLabel = firstString(
      root.sellerCreditLabel,
      fishTags.find((tag) => /信用|芝麻/.test(tag)),
    );

    seen.add(externalItemId);
    items.push({
      externalItemId,
      title,
      priceMinor,
      imageUrls: [...new Set(rawImages)],
      itemUrl: `https://www.goofish.com/item?id=${encodeURIComponent(externalItemId)}`,
      city: firstString(ex.area, detailParams.city, root.city, root.area),
      freeShipping,
      wantCount: parseWantCount(ex.wantNum ?? clickArgs.wantNum ?? fishTags.find((tag) => /想要/.test(tag)) ?? root.wantCount),
      sellerRef: firstString(clickArgs.seller_id, clickArgs.sellerId, ex.userId, root.sellerRef, root.sellerId),
      sellerNickname: firstString(ex.userNickName, detailParams.userNick, root.sellerNickname, root.userNickName),
      sellerCreditLabel,
      sellerTagText: tagSummary || undefined,
      xianyuPublishedAt: parseTimestampIso(clickArgs.publishTime ?? ex.publishTime ?? root.xianyuPublishedAt ?? root.publishTime),
    });
  }

  const nextPage = asRecord(data.resultInfo).hasNextPage;
  const hasMore = typeof nextPage === 'boolean' ? nextPage : items.length >= 20;
  return { items, hasMore };
}
