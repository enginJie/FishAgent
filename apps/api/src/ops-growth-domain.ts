export const LISTING_EXECUTION_MODES = ['dry_run', 'approval_required', 'auto'] as const;
export type ListingExecutionMode = (typeof LISTING_EXECUTION_MODES)[number];

export const LISTING_ACTION_KINDS = ['polish', 'price_step_down'] as const;
export type ListingActionKind = (typeof LISTING_ACTION_KINDS)[number];

export type ListingActionJobStatus =
  | 'suggested'
  | 'approved'
  | 'executing'
  | 'executed'
  | 'dry_run'
  | 'rejected'
  | 'failed'
  | 'skipped';

export interface ListingGrowthPolicyRecord {
  accountId: string;
  adminId: string;
  allowPolish: boolean;
  allowPriceStepDown: boolean;
  executionMode: ListingExecutionMode;
  polishWindowStart: string; // HH:mm
  polishWindowEnd: string;   // HH:mm
  maxPolishPerDay: number;
  maxRepricePerDay: number;
  minActionGapSeconds: number;
  staleDaysThreshold: number;
  stepDownPct: number;
  stepDownCooldownHours: number;
  cooldownUntil?: string;
  updatedAt: string;
}

export interface ListingMetricsSnapshotRecord {
  id: string;
  adminId: string;
  accountId: string;
  productId: string;
  priceMinor: number;
  browseCount?: number;
  wantCount?: number;
  status: string;
  capturedAt: string;
}

export interface ListingActionJobRecord {
  id: string;
  adminId: string;
  accountId: string;
  productId: string;
  actionKind: ListingActionKind;
  status: ListingActionJobStatus;
  beforePriceMinor?: number;
  targetPriceMinor?: number;
  hardFloorMinor?: number;
  marketMedianMinor?: number;
  reason: string;
  errorCode?: string;
  errorMessage?: string;
  approvedAt?: string;
  executedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ListingDiagnosticItem {
  productId: string;
  accountId: string;
  externalProductRef?: string;
  title: string;
  goodsKind: 'physical' | 'virtual';
  currentPriceMinor?: number;
  hardFloorMinor?: number;
  marketMedian7dMinor?: number;
  overMarketPct?: number;
  ageDays: number;
  wantDelta7d?: number;
  isStale: boolean;
  isOverpriced: boolean;
  suggestedTargetPriceMinor?: number;
  blockedByHardFloor: boolean;
  diagnosisSummary: string;
  itemUrl?: string;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseHHMM(raw: string): number | undefined {
  const m = HHMM_RE.exec(raw.trim());
  if (!m) return undefined;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isWithinBeijingWindow(startHHMM: string, endHHMM: string, nowMs = Date.now()): boolean {
  const startMin = parseHHMM(startHHMM);
  const endMin = parseHHMM(endHHMM);
  if (startMin === undefined || endMin === undefined) return true;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(nowMs));
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '12') % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const current = hour * 60 + minute;
  if (startMin <= endMin) return current >= startMin && current <= endMin;
  return current >= startMin || current <= endMin;
}

/**
 * Computes a safe step-down target price (rounded to whole yuan in minor units)
 * that NEVER breaches the product's effective hard floor.
 */
export function computeStepDownTargetPrice(input: {
  currentPriceMinor: number;
  stepDownPct: number;
  hardFloorMinor?: number;
}): { targetPriceMinor?: number; blockedByHardFloor: boolean } {
  const current = Math.trunc(input.currentPriceMinor);
  if (!Number.isFinite(current) || current <= 100) {
    return { blockedByHardFloor: false };
  }
  const floor = input.hardFloorMinor !== undefined && Number.isFinite(input.hardFloorMinor)
    ? Math.max(0, Math.trunc(input.hardFloorMinor))
    : undefined;

  if (floor !== undefined && current <= floor) {
    return { blockedByHardFloor: true };
  }

  const pct = Math.max(1, Math.min(30, input.stepDownPct));
  const rawStep = Math.max(100, Math.round((current * pct) / 100 / 100) * 100);
  let target = Math.max(100, current - rawStep);
  if (floor !== undefined && target < floor) {
    target = floor;
  }
  if (target >= current) {
    return { blockedByHardFloor: floor !== undefined && current <= floor };
  }
  return { targetPriceMinor: target, blockedByHardFloor: false };
}
