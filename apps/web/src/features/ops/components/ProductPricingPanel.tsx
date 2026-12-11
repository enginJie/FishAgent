import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';
import { useToast } from '../../../shared/ui/ToastProvider';
import { useAccountContext } from '../../../app/account-context';
import type { ProductsApi } from '../../products/api';
import type { ProductVM } from '../../products/types';
import type { OpsApi } from '../api';
import type { GoodsKindVM, ProductPricingPolicyVM } from '../types';

function minorToYuanText(minor?: number): string {
  if (minor === undefined || !Number.isFinite(minor)) return '';
  return (minor / 100).toFixed(2);
}

function yuanTextToMinor(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export function ProductPricingPanel({ opsApi, productsApi }: { opsApi: OpsApi; productsApi: ProductsApi }) {
  const { accounts, currentAccountId, setCurrentAccountId } = useAccountContext();
  const { showToast } = useToast();
  const [products, setProducts] = useState<ProductVM[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [policy, setPolicy] = useState<ProductPricingPolicyVM | null>(null);
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [saving, setSaving] = useState(false);

  // Editable fields
  const [goodsKind, setGoodsKind] = useState<GoodsKindVM>('physical');
  const [firstOfferYuan, setFirstOfferYuan] = useState('');
  const [hardFloorYuan, setHardFloorYuan] = useState('');
  const [freeShipYuan, setFreeShipYuan] = useState('');
  const [agingRelaxEnabled, setAgingRelaxEnabled] = useState(false);
  const [agingDaysThreshold, setAgingDaysThreshold] = useState('14');
  const [agingExtraYuan, setAgingExtraYuan] = useState('0');
  const [negotiationNotes, setNegotiationNotes] = useState('');

  useEffect(() => {
    if (!currentAccountId) {
      setProducts([]);
      setSelectedProductId('');
      return;
    }
    let active = true;
    setLoadingProducts(true);
    void productsApi.list({ accountId: currentAccountId, page: 1, pageSize: 100 }).then((res) => {
      if (!active) return;
      setProducts(res.items);
      if (res.items.length > 0 && !res.items.some((p) => p.id === selectedProductId)) {
        setSelectedProductId(res.items[0]!.id);
      } else if (res.items.length === 0) {
        setSelectedProductId('');
      }
    }).catch((err) => {
      if (active) showToast({ message: err instanceof Error ? err.message : '加载商品列表失败', tone: 'error' });
    }).finally(() => {
      if (active) setLoadingProducts(false);
    });
    return () => { active = false; };
  }, [currentAccountId]);

  useEffect(() => {
    if (!selectedProductId) {
      setPolicy(null);
      return;
    }
    let active = true;
    setLoadingPolicy(true);
    void opsApi.getProductPricingPolicy(selectedProductId).then(({ policy: next }) => {
      if (!active) return;
      setPolicy(next);
      setGoodsKind(next.goodsKind);
      setFirstOfferYuan(minorToYuanText(next.firstOfferFloorMinor));
      setHardFloorYuan(minorToYuanText(next.hardFloorMinor));
      setFreeShipYuan(minorToYuanText(next.freeShippingFloorMinor));
      setAgingRelaxEnabled(next.agingRelaxEnabled);
      setAgingDaysThreshold(String(next.agingDaysThreshold));
      setAgingExtraYuan(minorToYuanText(next.agingExtraDiscountMinor));
      setNegotiationNotes(next.negotiationNotes ?? '');
    }).catch((err) => {
      if (active) showToast({ message: err instanceof Error ? err.message : '加载底价策略失败', tone: 'error' });
    }).finally(() => {
      if (active) setLoadingPolicy(false);
    });
    return () => { active = false; };
  }, [selectedProductId]);

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (!selectedProductId) return;
    setSaving(true);
    try {
      const { policy: updated } = await opsApi.saveProductPricingPolicy(selectedProductId, {
        goodsKind,
        firstOfferFloorMinor: yuanTextToMinor(firstOfferYuan),
        hardFloorMinor: yuanTextToMinor(hardFloorYuan),
        freeShippingFloorMinor: yuanTextToMinor(freeShipYuan),
        agingRelaxEnabled,
        agingDaysThreshold: Math.max(1, Math.min(365, Math.trunc(Number(agingDaysThreshold) || 14))),
        agingExtraDiscountMinor: Math.max(0, yuanTextToMinor(agingExtraYuan) ?? 0),
        negotiationNotes: negotiationNotes.trim() || null,
      });
      setPolicy(updated);
      showToast({ message: '商品类型与议价底线已保存', tone: 'success' });
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '保存失败', tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  const selectedProduct = products.find((p) => p.id === selectedProductId);

  return (
    <div className="ops-card">
      <div className="ops-toolbar">
        <div>
          <h2>商品类型（实物/虚拟）与结构化议价底线</h2>
          <p className="ops-muted">
            配置后，AI 客服会自动遵循首轮可让价与绝对底价红线；若 AI 拟承诺价低于绝对底价，发送前守卫将硬拦截并推送微信转人工。
          </p>
        </div>
        <SelectField
          aria-label="选择闲鱼账号"
          value={currentAccountId ?? ''}
          onChange={(event) => void setCurrentAccountId(event.target.value)}
          options={[
            { value: '', label: '请选择账号' },
            ...accounts.map((acc) => ({ value: acc.id, label: acc.displayName })),
          ]}
        />
      </div>

      {!currentAccountId ? (
        <p className="ops-muted">请先在上方显式选择要配置的闲鱼账号。</p>
      ) : loadingProducts ? (
        <p className="ops-muted">加载商品中…</p>
      ) : products.length === 0 ? (
        <p className="ops-muted">当前账号暂无商品，请先在「商品管理」同步或新建商品。</p>
      ) : (
        <>
          <SelectField
            label="选择目标商品"
            value={selectedProductId}
            onChange={(event) => setSelectedProductId(event.target.value)}
            options={products.map((p) => ({
              value: p.id,
              label: `${p.title}（挂牌 ¥${p.priceMinor !== undefined ? (p.priceMinor / 100).toFixed(2) : '—'}）`,
            }))}
          />

          {loadingPolicy || !policy ? (
            <p className="ops-muted">读取商品策略中…</p>
          ) : (
            <>
              <div className="ops-kpi-row">
                <div className="ops-kpi">
                  <div className="ops-kpi-label">当前挂牌价</div>
                  <div className="ops-kpi-value">
                    ¥{selectedProduct?.priceMinor !== undefined ? (selectedProduct.priceMinor / 100).toFixed(2) : '—'}
                  </div>
                </div>
                <div className="ops-kpi">
                  <div className="ops-kpi-label">当前有效底价红线</div>
                  <div className="ops-kpi-value">
                    {policy.effectiveHardFloorMinor !== undefined ? `¥${(policy.effectiveHardFloorMinor / 100).toFixed(2)}` : '未设置'}
                  </div>
                  {policy.agingRelaxApplied && <div className="ops-muted">已触发库龄放宽（上架 {policy.productAgeDays} 天）</div>}
                </div>
                <div className="ops-kpi">
                  <div className="ops-kpi-label">商品类型</div>
                  <div className="ops-kpi-value">{policy.goodsKind === 'virtual' ? '虚拟 / 卡密' : '实物 / 二手'}</div>
                </div>
                {policy.marketMedian7dMinor !== undefined && (
                  <div className="ops-kpi">
                    <div className="ops-kpi-label">关联行情 7d 中位价</div>
                    <div className="ops-kpi-value">¥{(policy.marketMedian7dMinor / 100).toFixed(2)}</div>
                  </div>
                )}
              </div>

              <form className="ops-form" onSubmit={handleSave}>
                <div className="ops-row">
                  <SelectField
                    label="商品类型（用于账本与履约分流）"
                    value={goodsKind}
                    onChange={(event) => setGoodsKind(event.target.value as GoodsKindVM)}
                    options={[
                      { value: 'physical', label: '实物 / 二手硬件' },
                      { value: 'virtual', label: '虚拟商品 / 卡密代充' },
                    ]}
                  />
                  <InputField
                    label="包邮门槛（元，留空不限）"
                    type="number"
                    step="0.01"
                    min="0"
                    value={freeShipYuan}
                    onChange={(e) => setFreeShipYuan(e.target.value)}
                    placeholder="例如 3600"
                  />
                </div>
                <div className="ops-row">
                  <InputField
                    label="首轮可让价（元，AI 议价试探位）"
                    type="number"
                    step="0.01"
                    min="0"
                    value={firstOfferYuan}
                    onChange={(e) => setFirstOfferYuan(e.target.value)}
                    placeholder="例如 3700"
                  />
                  <InputField
                    label="绝对底价红线（元，AI 严禁低于此价）"
                    type="number"
                    step="0.01"
                    min="0"
                    value={hardFloorYuan}
                    onChange={(e) => setHardFloorYuan(e.target.value)}
                    placeholder="例如 3500"
                  />
                </div>
                <div className="ops-checks">
                  <label>
                    <input
                      type="checkbox"
                      checked={agingRelaxEnabled}
                      onChange={(e) => setAgingRelaxEnabled(e.target.checked)}
                    />
                    开启库龄自动放宽底价（滞销超过设定天数后允许额外让利）
                  </label>
                </div>
                {agingRelaxEnabled && (
                  <div className="ops-row">
                    <InputField
                      label="滞销触发天数"
                      type="number"
                      min="1"
                      max="365"
                      value={agingDaysThreshold}
                      onChange={(e) => setAgingDaysThreshold(e.target.value)}
                    />
                    <InputField
                      label="额外允许让利（元）"
                      type="number"
                      step="0.01"
                      min="0"
                      value={agingExtraYuan}
                      onChange={(e) => setAgingExtraYuan(e.target.value)}
                    />
                  </div>
                )}
                <InputField
                  label="议价备注（注入 AI 上下文，如邮费/配件/刀客边界）"
                  value={negotiationNotes}
                  onChange={(e) => setNegotiationNotes(e.target.value)}
                  placeholder="例如：顺丰到付、不接屠龙刀、自提可再少 50"
                />
                <div>
                  <Button type="submit" disabled={saving}>
                    {saving ? '保存中…' : '保存商品议价策略'}
                  </Button>
                </div>
              </form>
            </>
          )}
        </>
      )}
    </div>
  );
}
