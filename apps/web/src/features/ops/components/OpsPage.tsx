import { useState } from 'react';
import type { ProductsApi } from '../../products/api';
import type { OpsApi } from '../api';
import { BuyerRiskPanel } from './BuyerRiskPanel';
import { ProductPricingPanel } from './ProductPricingPanel';
import '../ops.css';

type OpsTabKey = 'buyerRisk' | 'pricing';

export function OpsPage({ opsApi, productsApi }: { opsApi: OpsApi; productsApi: ProductsApi }) {
  const [tab, setTab] = useState<OpsTabKey>('buyerRisk');

  return (
    <section className="page-stack ops-page" data-ops-page>
      <div className="ops-header">
        <div>
          <h1>经营中心 · 实物与虚拟混合风控及底价策略</h1>
          <p className="ops-header-sub">
            保护虚拟卡密不被黑名单骗发、守住实物二手砍价底价红线（后续切片将同步扩展经营日报、利润账本与低频流量运营）。
          </p>
        </div>
      </div>

      <div className="ops-tabs" role="tablist" aria-label="经营中心分类">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'buyerRisk'}
          className={`ops-tab ${tab === 'buyerRisk' ? 'active' : ''}`}
          onClick={() => setTab('buyerRisk')}
        >
          买家风控名单
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'pricing'}
          className={`ops-tab ${tab === 'pricing' ? 'active' : ''}`}
          onClick={() => setTab('pricing')}
        >
          商品类型与议价底线
        </button>
      </div>

      {tab === 'buyerRisk' ? (
        <BuyerRiskPanel api={opsApi} />
      ) : (
        <ProductPricingPanel opsApi={opsApi} productsApi={productsApi} />
      )}
    </section>
  );
}
