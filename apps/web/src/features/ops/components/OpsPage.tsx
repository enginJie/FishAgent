import { useState } from 'react';
import type { ProductsApi } from '../../products/api';
import type { OpsApi } from '../api';
import { BuyerRiskPanel } from './BuyerRiskPanel';
import { DigestAndStockPanel } from './DigestAndStockPanel';
import { ProductPricingPanel } from './ProductPricingPanel';
import '../ops.css';

type OpsTabKey = 'buyerRisk' | 'pricing' | 'digest';

export function OpsPage({ opsApi, productsApi }: { opsApi: OpsApi; productsApi: ProductsApi }) {
  const [tab, setTab] = useState<OpsTabKey>('buyerRisk');

  return (
    <section className="page-stack ops-page" data-ops-page>
      <div className="ops-header">
        <div>
          <h1>经营中心 · 实物与虚拟混合风控、底价与微信日报</h1>
          <p className="ops-header-sub">
            保护虚拟卡密不被黑名单骗发、守住实物二手砍价底价红线，并每日自动推送微信经营简报与卡密低库存预警。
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
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'digest'}
          className={`ops-tab ${tab === 'digest' ? 'active' : ''}`}
          onClick={() => setTab('digest')}
        >
          经营日报与库存告警
        </button>
      </div>

      {tab === 'buyerRisk' ? (
        <BuyerRiskPanel api={opsApi} />
      ) : tab === 'pricing' ? (
        <ProductPricingPanel opsApi={opsApi} productsApi={productsApi} />
      ) : (
        <DigestAndStockPanel api={opsApi} />
      )}
    </section>
  );
}
