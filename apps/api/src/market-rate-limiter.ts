import { MARKET_DEFAULT_POLL_INTERVAL_SECONDS, MARKET_MIN_POLL_INTERVAL_SECONDS } from './market-domain.js';

export function isBeijingNightWindow(now = new Date()): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const total = hour * 60 + minute;
    // 23:30 - 08:00 Beijing Time
    return total >= 23 * 60 + 30 || total < 8 * 60;
  } catch {
    const bjHour = (now.getUTCHours() + 8) % 24;
    return bjHour >= 23 || bjHour < 8;
  }
}

/**
 * Computes next poll timestamp using low-frequency safe jitter (±25%)
 * and automatic 3.5x nighttime slowdown (23:30-08:00 Asia/Shanghai).
 */
export function computeNextMarketRunAt(input: {
  pollIntervalSeconds?: number;
  nightSlowdownEnabled?: boolean;
  now?: Date;
  random?: () => number;
}): string {
  const now = input.now ?? new Date();
  const base = Math.max(
    MARKET_MIN_POLL_INTERVAL_SECONDS,
    Math.trunc(input.pollIntervalSeconds ?? MARKET_DEFAULT_POLL_INTERVAL_SECONDS),
  );
  const nightMultiplier = input.nightSlowdownEnabled !== false && isBeijingNightWindow(now) ? 3.5 : 1;
  const rng = input.random ?? Math.random;
  const jitterFactor = 0.75 + Math.max(0, Math.min(1, rng())) * 0.5; // [0.75, 1.25]
  const delaySeconds = Math.max(MARKET_MIN_POLL_INTERVAL_SECONDS, Math.round(base * nightMultiplier * jitterFactor));
  return new Date(now.getTime() + delaySeconds * 1000).toISOString();
}

/**
 * Escalating risk cooldown ladder:
 * 1st failure -> 30 minutes
 * 2nd failure -> 2 hours
 * 3rd+ failure -> 12 hours + caller pauses rules for that account until manual check.
 */
export function computeRiskCooldown(consecutiveFailures: number, now = new Date()): {
  cooldownUntil: string;
  shouldPauseRules: boolean;
  minutes: number;
} {
  if (consecutiveFailures <= 1) {
    return { cooldownUntil: new Date(now.getTime() + 30 * 60_000).toISOString(), shouldPauseRules: false, minutes: 30 };
  }
  if (consecutiveFailures === 2) {
    return { cooldownUntil: new Date(now.getTime() + 120 * 60_000).toISOString(), shouldPauseRules: false, minutes: 120 };
  }
  return { cooldownUntil: new Date(now.getTime() + 12 * 60 * 60_000).toISOString(), shouldPauseRules: true, minutes: 720 };
}

/**
 * Per-account in-process serialization queue ensuring a single Xianyu account
 * never executes concurrent market scans and preserves a calm gap between runs.
 */
export class PerAccountScanCoordinator {
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly lastFinishedAt = new Map<string, number>();

  constructor(
    private readonly minGapMs = 12_000,
    private readonly maxGapMs = 25_000,
    private readonly sleepFn: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async runExclusive<T>(accountId: string, work: () => Promise<T>, options: { skipGap?: boolean } = {}): Promise<T> {
    const previous = this.chains.get(accountId) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(async () => {
      if (!options.skipGap) {
        const last = this.lastFinishedAt.get(accountId);
        if (last) {
          const requiredGap = this.minGapMs + Math.floor(Math.random() * Math.max(1, this.maxGapMs - this.minGapMs));
          const remaining = last + requiredGap - Date.now();
          if (remaining > 0) await this.sleepFn(remaining);
        }
      }
      try {
        return await work();
      } finally {
        this.lastFinishedAt.set(accountId, Date.now());
      }
    });
    this.chains.set(accountId, task);
    try {
      return await task;
    } finally {
      if (this.chains.get(accountId) === task) {
        this.chains.delete(accountId);
      }
    }
  }
}
