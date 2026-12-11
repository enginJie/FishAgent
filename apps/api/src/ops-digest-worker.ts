import type { OpsDigestAndStockService } from './ops-digest-service.js';

export interface OpsDigestWorkerOptions {
  pollMs?: number;
  onError?: (error: unknown) => void;
}

export class OpsDigestAndStockWorker {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private readonly pollMs: number;
  private readonly onError?: (error: unknown) => void;

  constructor(
    private readonly service: OpsDigestAndStockService,
    options: OpsDigestWorkerOptions = {},
  ) {
    this.pollMs = Math.max(5_000, options.pollMs ?? 60_000);
    this.onError = options.onError;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.pollMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async pollOnce(nowMs = Date.now()): Promise<{ digestsSent: number; stockAlerted: number }> {
    if (this.running) return { digestsSent: 0, stockAlerted: 0 };
    this.running = true;
    try {
      const digestRes = await this.service.runDueSchedulesOnce(nowMs);
      const stockRes = await this.service.sweepAllStockAlertsOnce(nowMs);
      return { digestsSent: digestRes.sent, stockAlerted: stockRes.alerted };
    } catch (error) {
      this.onError?.(error);
      return { digestsSent: 0, stockAlerted: 0 };
    } finally {
      this.running = false;
    }
  }
}
