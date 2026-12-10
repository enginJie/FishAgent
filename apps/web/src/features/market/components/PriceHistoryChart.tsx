import type { MarketPriceSnapshotVM } from '../types';

function formatYuan(minor: number): string {
  return `¥${(minor / 100).toFixed(0)}`;
}

function formatShortDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function PriceHistoryChart({ snapshots }: { snapshots: MarketPriceSnapshotVM[] }) {
  if (snapshots.length === 0) {
    return <div className="market-chart-empty">暂无价格快照点</div>;
  }

  const width = 560;
  const height = 180;
  const padX = 48;
  const padY = 24;
  const prices = snapshots.map((s) => s.priceMinor);
  const minP = Math.min(...prices);
  const maxP = Math.max(...prices);
  const span = Math.max(100, maxP - minP);

  const points = snapshots.map((snap, index) => {
    const x = snapshots.length === 1
      ? width / 2
      : padX + (index / (snapshots.length - 1)) * (width - padX * 2);
    const y = height - padY - ((snap.priceMinor - minP) / span) * (height - padY * 2);
    return { x, y, snap };
  });

  const polylinePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <div className="market-chart-wrap" data-price-history-chart>
      <svg viewBox={`0 0 ${width} ${height}`} className="market-chart-svg" role="img" aria-label="商品历史价格走势图">
        <line x1={padX} y1={padY} x2={width - padX} y2={padY} className="market-chart-grid" />
        <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} className="market-chart-grid" />
        <text x={4} y={padY + 4} className="market-chart-label">{formatYuan(maxP)}</text>
        <text x={4} y={height - padY + 4} className="market-chart-label">{formatYuan(minP)}</text>
        {points.length > 1 && <polyline fill="none" points={polylinePoints} className="market-chart-line" />}
        {points.map((pt) => (
          <g key={pt.snap.id}>
            <circle cx={pt.x} cy={pt.y} r={4} className="market-chart-dot">
              <title>{`${formatShortDate(pt.snap.observedAt)} · ${formatYuan(pt.snap.priceMinor)}`}</title>
            </circle>
          </g>
        ))}
      </svg>
      <div className="market-chart-axis">
        <span>首次观测：{formatShortDate(snapshots[0]!.observedAt)}</span>
        <span>最新观测：{formatShortDate(snapshots.at(-1)!.observedAt)}</span>
      </div>
    </div>
  );
}
