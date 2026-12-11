import type { MarketRepository } from './market-repository.js';
import type { MarketService } from './market-service.js';

export interface MarketMonitorWorkerOptions {
  enabled?: boolean;
  pollMs?: number;
  batchSize?: number;
  onError?: (error: unknown) => void;
}

export class MarketMonitorWorker {
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<number>;
  private stopping = false;
  private readonly pollMs: number;
  private readonly batchSize: number;

  constructor(
    private readonly repository: MarketRepository,
    private readonly service: MarketService,
    private readonly options: MarketMonitorWorkerOptions = {},
  ) {
    this.pollMs = Math.max(5_000, Math.trunc(options.pollMs ?? 15_000));
    this.batchSize = Math.max(1, Math.min(20, Math.trunc(options.batchSize ?? 10)));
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
    const dueRules = await this.repository.listDueRules(this.batchSize, now);
    let processed = 0;
    for (const rule of dueRules) {
      if (this.stopping) break;
      try {
        await this.service.executeRule(rule);
        processed += 1;
      } catch (error) {
        this.options.onError?.(error);
      }
    }
    return processed;
  }
}
