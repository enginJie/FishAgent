import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';
import { useToast } from '../../../shared/ui/ToastProvider';
import { useAccountContext } from '../../../app/account-context';
import type { OpsApi } from '../api';
import type { GoodsKindVM, InventoryAgingVM, LedgerSettingsVM, OrderLedgerEntryVM, ProfitSummaryVM } from '../types';

function fmtYuan(minor: number): string {
  return `¥${(minor / 100).toFixed(2)}`;
}

export function ProfitLedgerPanel({ api }: { api: OpsApi }) {
  const { accounts } = useAccountContext();
  const { showToast } = useToast();
  const [accountFilter, setAccountFilter] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [settings, setSettings] = useState<LedgerSettingsVM | null>(null);
  const [feePctText, setFeePctText] = useState('0.6');
  const [shipYuanText, setShipYuanText] = useState('12');
  const [summary, setSummary] = useState<ProfitSummaryVM | null>(null);
  const [orders, setOrders] = useState<OrderLedgerEntryVM[]>([]);
  const [aging, setAging] = useState<InventoryAgingVM | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Inline order cost editor
  const [editingOrder, setEditingOrder] = useState<OrderLedgerEntryVM | null>(null);
  const [editCostYuan, setEditCostYuan] = useState('');
  const [editShipYuan, setEditShipYuan] = useState('');
  const [editRefundYuan, setEditRefundYuan] = useState('');
  const [editExtraYuan, setEditExtraYuan] = useState('');
  const [editNote, setEditNote] = useState('');

  async function loadAll() {
    setLoading(true);
    try {
      const filter = {
        accountId: accountFilter || undefined,
        goodsKind: (kindFilter || undefined) as GoodsKindVM | undefined,
      };
      const [settingsRes, summaryRes, ordersRes, agingRes] = await Promise.all([
        api.getLedgerSettings(),
        api.getProfitSummary(filter),
        api.listOrderLedger({ ...filter, limit: 100 }),
        api.getInventoryAging(accountFilter || undefined),
      ]);
      setSettings(settingsRes.settings);
      setFeePctText((settingsRes.settings.platformFeeBps / 100).toFixed(2));
      setShipYuanText((settingsRes.settings.defaultPhysicalShippingMinor / 100).toFixed(2));
      setSummary(summaryRes.summary);
      setOrders(ordersRes.items);
      setAging(agingRes.aging);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '加载利润账本失败', tone: 'error' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [accountFilter, kindFilter]);

  async function handleSaveSettings(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const bps = Math.max(0, Math.min(3000, Math.round((Number(feePctText) || 0) * 100)));
      const shipMinor = Math.max(0, Math.round((Number(shipYuanText) || 0) * 100));
      await api.updateLedgerSettings({ platformFeeBps: bps, defaultPhysicalShippingMinor: shipMinor });
      showToast({ message: '默认服务费率与运费设置已更新', tone: 'success' });
      await loadAll();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '保存设置失败', tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  function startEditOrder(entry: OrderLedgerEntryVM) {
    setEditingOrder(entry);
    setEditCostYuan((entry.itemCostMinor / 100).toFixed(2));
    setEditShipYuan((entry.shippingCostMinor / 100).toFixed(2));
    setEditRefundYuan((entry.refundMinor / 100).toFixed(2));
    setEditExtraYuan((entry.extraCostMinor / 100).toFixed(2));
    setEditNote(entry.note ?? '');
  }

  async function handleSaveOrderCost(event: FormEvent) {
    event.preventDefault();
    if (!editingOrder) return;
    setSaving(true);
    try {
      await api.patchOrderLedger(editingOrder.orderId, {
        itemCostMinor: Math.max(0, Math.round((Number(editCostYuan) || 0) * 100)),
        shippingCostMinor: Math.max(0, Math.round((Number(editShipYuan) || 0) * 100)),
        refundMinor: Math.max(0, Math.round((Number(editRefundYuan) || 0) * 100)),
        extraCostMinor: Math.max(0, Math.round((Number(editExtraYuan) || 0) * 100)),
        note: editNote.trim() || null,
      });
      showToast({ message: `订单 ${editingOrder.orderNo} 成本已修正并重算净利`, tone: 'success' });
      setEditingOrder(null);
      await loadAll();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '保存失败', tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  const exportUrl = `/api/v1/ops/ledger/export.csv${accountFilter || kindFilter ? `?${new URLSearchParams({ ...(accountFilter ? { accountId: accountFilter } : {}), ...(kindFilter ? { goodsKind: kindFilter } : {}) }).toString()}` : ''}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="ops-card">
        <div className="ops-toolbar">
          <div>
            <h2>真实利润总览（实物 + 虚拟统一口径）</h2>
            <p className="ops-muted">
              净利 = 实收 - 退款 - 采购/卡密成本 - 实际运费 - 其他成本 - 平台服务费（当前默认 {settings ? `${(settings.platformFeeBps / 100).toFixed(2)}%` : '0.60%'}）。
            </p>
          </div>
          <div className="ops-actions">
            <SelectField
              aria-label="筛选账号"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              options={[
                { value: '', label: '全部账号' },
                ...accounts.map((a) => ({ value: a.id, label: a.displayName })),
              ]}
            />
            <SelectField
              aria-label="筛选商品类型"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
              options={[
                { value: '', label: '实物 + 虚拟' },
                { value: 'physical', label: '仅实物 / 二手' },
                { value: 'virtual', label: '仅虚拟 / 卡密' },
              ]}
            />
            <a className="btn ui-button ui-button-default" href={exportUrl} download="fishagent-profit-ledger.csv">
              导出 CSV
            </a>
          </div>
        </div>

        {loading || !summary ? (
          <p className="ops-muted">计算利润账本中…</p>
        ) : (
          <div className="ops-kpi-row">
            <div className="ops-kpi">
              <div className="ops-kpi-label">真实净利润（{summary.totals.orderCount} 单）</div>
              <div className="ops-kpi-value">{fmtYuan(summary.totals.netProfitMinor)}</div>
              <div className="ops-muted">
                净利率 {summary.totals.marginPct !== undefined ? `${summary.totals.marginPct}%` : '—'} · ROI {summary.totals.roiPct !== undefined ? `${summary.totals.roiPct}%` : '—'}
              </div>
            </div>
            <div className="ops-kpi">
              <div className="ops-kpi-label">有效实收 / 退款</div>
              <div className="ops-kpi-value">{fmtYuan(summary.totals.effectiveRevenueMinor)}</div>
              <div className="ops-muted">退款扣减 {fmtYuan(summary.totals.refundMinor)}</div>
            </div>
            <div className="ops-kpi">
              <div className="ops-kpi-label">实物/二手净利（{summary.byGoodsKind.physical.orderCount} 单）</div>
              <div className="ops-kpi-value">{fmtYuan(summary.byGoodsKind.physical.netProfitMinor)}</div>
              <div className="ops-muted">实收 {fmtYuan(summary.byGoodsKind.physical.effectiveRevenueMinor)}</div>
            </div>
            <div className="ops-kpi">
              <div className="ops-kpi-label">虚拟/卡密净利（{summary.byGoodsKind.virtual.orderCount} 单）</div>
              <div className="ops-kpi-value">{fmtYuan(summary.byGoodsKind.virtual.netProfitMinor)}</div>
              <div className="ops-muted">实收 {fmtYuan(summary.byGoodsKind.virtual.effectiveRevenueMinor)}</div>
            </div>
            <div className="ops-kpi">
              <div className="ops-kpi-label">待补录成本订单</div>
              <div className="ops-kpi-value">{summary.totals.missingCostOrderCount} 单</div>
              <div className="ops-muted">建议在下方表格补填真实成本</div>
            </div>
          </div>
        )}

        <form className="ops-toolbar" onSubmit={handleSaveSettings} style={{ borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
          <div className="ops-actions">
            <InputField label="默认平台服务费率 (%)" type="number" step="0.01" min="0" max="30" value={feePctText} onChange={(e) => setFeePctText(e.target.value)} />
            <InputField label="实物默认参考运费 (元)" type="number" step="0.5" min="0" value={shipYuanText} onChange={(e) => setShipYuanText(e.target.value)} />
          </div>
          <Button type="submit" variant="default" disabled={saving}>保存默认账本参数</Button>
        </form>
      </div>

      {editingOrder && (
        <div className="ops-card">
          <h2>修正订单成本：{editingOrder.orderNo}（实收 {fmtYuan(editingOrder.grossRevenueMinor)}）</h2>
          <form className="ops-form" onSubmit={handleSaveOrderCost}>
            <div className="ops-row">
              <InputField label="采购 / 卡密成本（元）" type="number" step="0.01" min="0" value={editCostYuan} onChange={(e) => setEditCostYuan(e.target.value)} />
              <InputField label="实际运费（元）" type="number" step="0.01" min="0" value={editShipYuan} onChange={(e) => setEditShipYuan(e.target.value)} />
              <InputField label="退款 / 退差价（元）" type="number" step="0.01" min="0" value={editRefundYuan} onChange={(e) => setEditRefundYuan(e.target.value)} />
              <InputField label="配件 / 好评返现等其他成本（元）" type="number" step="0.01" min="0" value={editExtraYuan} onChange={(e) => setEditExtraYuan(e.target.value)} />
            </div>
            <InputField label="备注" value={editNote} onChange={(e) => setEditNote(e.target.value)} placeholder="例如：顺丰保价 18 元、附赠数据线" />
            <div className="ops-actions">
              <Button type="submit" variant="primary" disabled={saving}>保存并重算净利</Button>
              <Button type="button" variant="default" onClick={() => setEditingOrder(null)}>取消</Button>
            </div>
          </form>
        </div>
      )}

      <div className="ops-card">
        <h2>订单利润明细（{orders.length}）</h2>
        {orders.length === 0 ? (
          <p className="ops-muted">暂无已支付/退款订单台账记录。</p>
        ) : (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>订单号</th>
                  <th>类型</th>
                  <th>实收 / 退款</th>
                  <th>成本 / 运费 / 手续费</th>
                  <th>真实净利</th>
                  <th>成本状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((e) => (
                  <tr key={e.orderId}>
                    <td>
                      <strong>{e.orderNo}</strong>
                      <div className="ops-muted">{new Date(e.orderCreatedAt).toLocaleString('zh-CN', { hour12: false })}</div>
                    </td>
                    <td><span className={`ops-badge ${e.goodsKind === 'virtual' ? 'info' : 'ok'}`}>{e.goodsKind === 'virtual' ? '虚拟' : '实物'}</span></td>
                    <td>{fmtYuan(e.grossRevenueMinor)}{e.refundMinor > 0 ? <div className="ops-muted">退 -{fmtYuan(e.refundMinor)}</div> : null}</td>
                    <td>{fmtYuan(e.itemCostMinor)} / {fmtYuan(e.shippingCostMinor)} / {fmtYuan(e.platformFeeMinor)}</td>
                    <td><strong>{fmtYuan(e.netProfitMinor)}</strong></td>
                    <td>
                      <span className={`ops-badge ${e.costConfidence === 'exact' ? 'ok' : e.costConfidence === 'estimated' ? 'info' : 'warn'}`}>
                        {e.costConfidence === 'exact' ? '精确成本' : e.costConfidence === 'estimated' ? '估算运费' : '待补成本'}
                      </span>
                    </td>
                    <td>
                      <Button type="button" size="small" variant="default" onClick={() => startEditOrder(e)}>修正成本</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {aging && (
        <div className="ops-card">
          <h2>库存库龄与资金占用</h2>
          <div className="ops-kpi-row">
            <div className="ops-kpi">
              <div className="ops-kpi-label">在库实物压货资金</div>
              <div className="ops-kpi-value">{fmtYuan(aging.physical.totalCapitalMinor)}</div>
              <div className="ops-muted">{aging.physical.skuCount} SKU · 平均库龄 {aging.physical.averageAgeDays} 天</div>
            </div>
            <div className="ops-kpi">
              <div className="ops-kpi-label">实物库龄分档</div>
              <div className="ops-kpi-value">{aging.physical.buckets.d15_30 + aging.physical.buckets.d30_plus} 件 &gt;14天</div>
              <div className="ops-muted">0-7d:{aging.physical.buckets.d0_7} ｜ 8-14d:{aging.physical.buckets.d8_14} ｜ 15-30d:{aging.physical.buckets.d15_30} ｜ 30d+:{aging.physical.buckets.d30_plus}</div>
            </div>
            <div className="ops-kpi">
              <div className="ops-kpi-label">在库虚拟卡密资金</div>
              <div className="ops-kpi-value">{fmtYuan(aging.virtual.totalCapitalMinor)}</div>
              <div className="ops-muted">{aging.virtual.batchCount} 批次 · 共 {aging.virtual.totalAvailableCards} 张可用</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
