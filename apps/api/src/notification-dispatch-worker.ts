import type { NotificationRepository } from './notification-repository.js';
import type { NotificationService } from './notification-service.js';

export interface NotificationDispatchWorkerOptions {
  enabled?: boolean;
  pollMs?: number;
  batchSize?: number;
  onError?: (error: unknown) => void;
}

export class NotificationDispatchWorker {
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<number>;
  private stopping = false;
  private lastCleanupAtMs = 0;
  private readonly pollMs: number;
  private readonly batchSize: number;
  private readonly retentionDays: number;

  constructor(
    private readonly repository: NotificationRepository,
    private readonly service: NotificationService,
    private readonly options: NotificationDispatchWorkerOptions & { retentionDays?: number } = {},
  ) {
    this.pollMs = Math.max(500, Math.trunc(options.pollMs ?? 1_500));
    this.batchSize = Math.max(1, Math.min(50, Math.trunc(options.batchSize ?? 20)));
    this.retentionDays = Math.max(1, Math.min(90, Math.trunc(options.retentionDays ?? 14)));
  }

  start(): void {
    if (this.options.enabled === false || this.timer) return;
    this.stopping = false;
    const tick = () => {
      void this.pollOnce().catch((error) => this.options.onError?.(error));
    };
    tick();
    this.timer = setInterval(tick, this.pollMs);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  async pollOnce(now = new Date().toISOString()): Promise<number> {
    if (this.inFlight) return this.inFlight;
    if (this.options.enabled === false || this.stopping) return 0;
    this.inFlight = this.drain(now).finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async drain(now: string): Promise<number> {
    const claimed = await this.repository.claimDueDeliveries(this.batchSize, now);
    let processed = 0;
    for (const item of claimed) {
      if (this.stopping) break;
      await this.service.dispatchNow(item.channel, item.delivery);
      processed += 1;
    }
    const nowMs = Date.parse(now);
    if (Number.isFinite(nowMs) && nowMs - this.lastCleanupAtMs >= 3_600_000) {
      this.lastCleanupAtMs = nowMs;
      const cutoff = new Date(nowMs - this.retentionDays * 86_400_000).toISOString();
      await this.repository.cleanupDeliveries(cutoff, 1000).catch((error) => this.options.onError?.(error));
    }
    return processed;
  }
}
