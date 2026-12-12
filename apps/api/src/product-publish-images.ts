import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { ProductPublishImageInput } from './product-publish.js';
import { ServiceError } from './services.js';

const MAX_IMAGE_COUNT = 9;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4;
const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);

export interface JsonPublishImageInput {
  filename?: string;
  contentType?: string;
  dataBase64?: string;
  imageUrl?: string;
}

export type PublishImageLookup = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: PublishImageLookup = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

export async function resolvePublishImages(
  value: unknown,
  options: { fetchImpl?: typeof fetch; lookupImpl?: PublishImageLookup } = {},
): Promise<ProductPublishImageInput[]> {
  const rawItems = Array.isArray(value) ? value : value ? [value] : [];
  if (rawItems.length > MAX_IMAGE_COUNT) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `商品图片数量不能超过 ${MAX_IMAGE_COUNT} 张`);
  }
  const resolved: ProductPublishImageInput[] = [];
  for (let index = 0; index < rawItems.length; index += 1) {
    const item = rawItems[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张商品图片格式无效`);
    }
    const candidate = item as Record<string, unknown>;
    if (Buffer.isBuffer(candidate.data)) {
      if (candidate.data.length === 0 || candidate.data.length > MAX_IMAGE_BYTES) {
        throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片大小必须在 1 字节至 5MB 之间`);
      }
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
      resolved.push(await downloadPublishImage(
        candidate.imageUrl.trim(),
        candidate.filename,
        index,
        options.fetchImpl ?? fetch,
        options.lookupImpl ?? defaultLookup,
      ));
      continue;
    }
    throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张商品图片必须提供 dataBase64 或 imageUrl`);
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
  if (normalized.length > MAX_BASE64_CHARS) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片大小必须在 1 字节至 5MB 之间`);
  }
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
  lookupImpl: PublishImageLookup,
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
  if (parsed.username || parsed.password) {
    throw new ServiceError(422, 'VALIDATION_FAILED', '商品图片 URL 不能包含认证凭据');
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new ServiceError(422, 'IMAGE_URL_BLOCKED', '禁止从内网或本机地址拉取商品图片');
  }
  const normalizedHost = stripHostBrackets(parsed.hostname);
  if (isIP(normalizedHost) === 0) {
    let resolvedAddresses: Array<{ address: string; family: number }>;
    try {
      resolvedAddresses = await lookupImpl(normalizedHost);
    } catch {
      throw new ServiceError(502, 'IMAGE_DOWNLOAD_FAILED', `第 ${index + 1} 张商品图片域名解析失败`);
    }
    if (!resolvedAddresses.length || resolvedAddresses.some((entry) => isBlockedIp(entry.address))) {
      throw new ServiceError(422, 'IMAGE_URL_BLOCKED', '禁止从内网或本机地址拉取商品图片');
    }
  }
  const response = await fetchImpl(parsed.toString(), {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new ServiceError(422, 'IMAGE_URL_REDIRECT_BLOCKED', '商品图片 URL 不允许跳转重定向');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ServiceError(502, 'IMAGE_DOWNLOAD_FAILED', `拉取第 ${index + 1} 张商品图片失败（HTTP ${response.status}）`);
  }
  const rawMime = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const contentType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  if (!ALLOWED_IMAGE_MIME.has(contentType)) {
    await response.body?.cancel().catch(() => undefined);
    throw new ServiceError(422, 'VALIDATION_FAILED', `远程图片类型不受支持：${rawMime || 'unknown'}`);
  }
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declaredSize = Number(contentLengthHeader);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_IMAGE_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片大小必须在 1 字节至 5MB 之间`);
    }
  }
  const buffer = await readBoundedResponseBytes(response, MAX_IMAGE_BYTES, index);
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

async function readBoundedResponseBytes(response: Response, maxBytes: number, index: number): Promise<Buffer> {
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片大小必须在 1 字节至 5MB 之间`);
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图片大小必须在 1 字节至 5MB 之间`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
}

function extensionForMime(mime: string): string {
  switch (mime) {
    case 'image/png': return '.png';
    case 'image/webp': return '.webp';
    case 'image/gif': return '.gif';
    default: return '.jpg';
  }
}

function stripHostBrackets(rawHost: string): string {
  return rawHost.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
}

export function isBlockedHost(rawHost: string): boolean {
  const host = stripHostBrackets(rawHost);
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (isIP(host) !== 0) {
    return isBlockedIp(host);
  }
  return false;
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase();
  const version = isIP(ip);
  if (version === 4) {
    const octets = ip.split('.').map(Number);
    return isBlockedIpv4Octets(octets);
  }
  if (version === 6) {
    const hextets = parseIpv6Hextets(ip);
    if (!hextets) return true;
    const isAllZero = hextets.every((h) => h === 0);
    if (isAllZero) return true; // ::
    const isLoopback = hextets.slice(0, 7).every((h) => h === 0) && hextets[7] === 1;
    if (isLoopback) return true; // ::1
    // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
    const firstFiveZero = hextets.slice(0, 5).every((h) => h === 0);
    if (firstFiveZero && (hextets[5] === 0xffff || hextets[5] === 0)) {
      const hi = hextets[6]!;
      const lo = hextets[7]!;
      return isBlockedIpv4Octets([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if (hextets[0] === 0x0064 && hextets[1] === 0xff9b && hextets.slice(2, 6).every((h) => h === 0)) {
      const hi = hextets[6]!;
      const lo = hextets[7]!;
      return isBlockedIpv4Octets([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    const h0 = hextets[0]!;
    if ((h0 & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique Local
    if ((h0 & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-Local
    if ((h0 & 0xffc0) === 0xfec0) return true; // fec0::/10 Site-Local
    if ((h0 & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
    if (h0 === 0x2001 && hextets[1] === 0x0db8) return true; // 2001:db8::/32 Documentation
    return false;
  }
  return true;
}

function isBlockedIpv4Octets(parts: number[]): boolean {
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 Link-Local / Cloud Metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 Private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 Private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 Benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // Multicast & Reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function parseIpv6Hextets(ip: string): number[] | undefined {
  let normalized = ip;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) to two hex hextets
  const ipv4TailMatch = normalized.match(/:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (ipv4TailMatch) {
    const octets = ipv4TailMatch[1]!.split('.').map(Number);
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return undefined;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = normalized.slice(0, normalized.length - ipv4TailMatch[1]!.length) + `${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return undefined;
  if (halves.length === 2 && missing < 1) return undefined;
  const full = halves.length === 2 ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return undefined;
  const out: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return undefined;
    out.push(Number.parseInt(part, 16));
  }
  return out;
}
