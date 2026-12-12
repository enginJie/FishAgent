import { isIP } from 'node:net';
import type { ProductPublishImageInput } from './product-publish.js';
import { ServiceError } from './services.js';

const MAX_IMAGE_COUNT = 9;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);

export interface JsonPublishImageInput {
  filename?: string;
  contentType?: string;
  dataBase64?: string;
  imageUrl?: string;
}

export async function resolvePublishImages(
  value: unknown,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<ProductPublishImageInput[]> {
  const rawItems = Array.isArray(value) ? value : value ? [value] : [];
  if (rawItems.length > MAX_IMAGE_COUNT) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `商品图片数量不能超过 ${MAX_IMAGE_COUNT} 张`);
  }
  const resolved: ProductPublishImageInput[] = [];
  for (let index = 0; index < rawItems.length; index += 1) {
    const item = rawItems[index];
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Record<string, unknown>;
    if (Buffer.isBuffer(candidate.data)) {
      resolved.push({
        filename: String(candidate.filename ?? `image-${index + 1}.jpg`),
        contentType: String(candidate.contentType ?? 'application/octet-stream'),
        data: candidate.data,
      });
      continue;
    }
    if (typeof candidate.dataBase64 === 'string' && candidate.dataBase64.trim()) {
      resolved.push(decodeBase64Image(candidate.dataBase64.trim(), candidate.filename, candidate.contentType, index));
      continue;
    }
    if (typeof candidate.imageUrl === 'string' && candidate.imageUrl.trim()) {
      resolved.push(await downloadPublishImage(candidate.imageUrl.trim(), candidate.filename, index, options.fetchImpl ?? fetch));
      continue;
    }
  }
  return resolved;
}

function decodeBase64Image(
  raw: string,
  filenameRaw: unknown,
  contentTypeRaw: unknown,
  index: number,
): ProductPublishImageInput {
  let contentType = typeof contentTypeRaw === 'string' && contentTypeRaw.trim() ? contentTypeRaw.trim().toLowerCase() : '';
  let base64Body = raw;
  const dataUrlMatch = raw.match(/^data:([^;,]+);base64,(.+)$/is);
  if (dataUrlMatch) {
    contentType = contentType || dataUrlMatch[1]!.trim().toLowerCase();
    base64Body = dataUrlMatch[2]!.trim();
  }
  if (!contentType) contentType = 'image/jpeg';
  if (!ALLOWED_IMAGE_MIME.has(contentType)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `不支持的商品图片格式：${contentType}`);
  }
  const normalized = base64Body.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 !== 0) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片 Base64 编码无效`);
  }
  const data = Buffer.from(normalized, 'base64');
  if (data.length === 0 || data.length > MAX_IMAGE_BYTES) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片大小必须在 1 字节至 5MB 之间`);
  }
  const ext = extensionForMime(contentType);
  const filename = typeof filenameRaw === 'string' && filenameRaw.trim() ? filenameRaw.trim() : `image-${index + 1}${ext}`;
  return { filename, contentType: contentType === 'image/jpg' ? 'image/jpeg' : contentType, data };
}

async function downloadPublishImage(
  rawUrl: string,
  filenameRaw: unknown,
  index: number,
  fetchImpl: typeof fetch,
): Promise<ProductPublishImageInput> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片 URL 格式无效`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ServiceError(422, 'VALIDATION_FAILED', '商品图片 URL 仅支持 http/https 协议');
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new ServiceError(422, 'IMAGE_URL_BLOCKED', '禁止从内网或本机地址拉取商品图片');
  }
  const response = await fetchImpl(parsed.toString(), {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status >= 300 && response.status < 400) {
    throw new ServiceError(422, 'IMAGE_URL_REDIRECT_BLOCKED', '商品图片 URL 不允许跳转重定向');
  }
  if (!response.ok) {
    throw new ServiceError(502, 'IMAGE_DOWNLOAD_FAILED', `拉取第 ${index + 1} 张商品图片失败（HTTP ${response.status}）`);
  }
  const rawMime = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const contentType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  if (!ALLOWED_IMAGE_MIME.has(contentType)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `远程图片类型不受支持：${rawMime || 'unknown'}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片大小必须在 1 字节至 5MB 之间`);
  }
  const ext = extensionForMime(contentType);
  const pathName = parsed.pathname.split('/').pop();
  const filename = typeof filenameRaw === 'string' && filenameRaw.trim()
    ? filenameRaw.trim()
    : (pathName && /\.[a-z0-9]{2,5}$/i.test(pathName) ? pathName : `image-${index + 1}${ext}`);
  return { filename, contentType, data: buffer };
}

function extensionForMime(mime: string): string {
  switch (mime) {
    case 'image/png': return '.png';
    case 'image/webp': return '.webp';
    case 'image/gif': return '.gif';
    default: return '.jpg';
  }
}

function isBlockedHost(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b! >= 16 && b! <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b! >= 64 && b! <= 127) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:') || host.startsWith('::ffff:127.') || host.startsWith('::ffff:10.') || host.startsWith('::ffff:192.168.')) {
      return true;
    }
  }
  return false;
}
