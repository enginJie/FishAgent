import type { ListingGrowthService } from './ops-growth-service.js';

export interface ListingGrowthWorkerOptions {
  pollMs?: number;
  onError?: (error: unknown) => void;
}

export class ListingGrowthWorker {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private readonly pollMs: number;
  private readonly onError?: (error: unknown) => void;

  constructor(
    private readonly service: ListingGrowthService,
    options: ListingGrowthWorkerOptions = {},
  ) {
    // Low-frequency default: 10 minutes between sweeps; spreads 1 polish per account per tick.
    this.pollMs = Math.max(60_000, options.pollMs ?? 600_000);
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

  async pollOnce(nowMs = Date.now()): Promise<{ accountsChecked: number; actionsExecuted: number }> {
    if (this.running) return { accountsChecked: 0, actionsExecuted: 0 };
    this.running = true;
    try {
      return await this.service.runAutoSweepOnce(nowMs);
    } catch (error) {
      this.onError?.(error);
      return { accountsChecked: 0, actionsExecuted: 0 };
    } finally {
      this.running = false;
    }
  }
}
