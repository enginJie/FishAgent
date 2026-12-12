import { useState } from 'react';
import type { ProductsApi } from '../../products/api';
import type { OpsApi } from '../api';
import { BuyerRiskPanel } from './BuyerRiskPanel';
import { DigestAndStockPanel } from './DigestAndStockPanel';
import { ListingGrowthPanel } from './ListingGrowthPanel';
import { ProductPricingPanel } from './ProductPricingPanel';
import { ProfitLedgerPanel } from './ProfitLedgerPanel';
import '../ops.css';

type OpsTabKey = 'ledger' | 'buyerRisk' | 'pricing' | 'digest' | 'growth';

export function OpsPage({ opsApi, productsApi }: { opsApi: OpsApi; productsApi: ProductsApi }) {
  const [tab, setTab] = useState<OpsTabKey>('ledger');

  return (
    <section className="page-stack ops-page" data-ops-page>
      <div className="ops-header">
        <div>
          <h1>经营中心 · 利润账本、风控底价、微信日报与流量运营</h1>
          <p className="ops-header-sub">
            实物与虚拟统一算清真实净利润与压货库龄，守住虚拟卡密黑名单拦截与实物砍价底线，低频安全擦亮与滞销行情调价。
          </p>
        </div>
      </div>

      <div className="ops-tabs" role="tablist" aria-label="经营中心分类">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ledger'}
          className={`ops-tab ${tab === 'ledger' ? 'active' : ''}`}
          onClick={() => setTab('ledger')}
        >
          利润账本与库龄
        </button>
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
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'growth'}
          className={`ops-tab ${tab === 'growth' ? 'active' : ''}`}
          onClick={() => setTab('growth')}
        >
          流量运营（擦亮与调价）
        </button>
      </div>

      {tab === 'ledger' ? (
        <ProfitLedgerPanel api={opsApi} />
      ) : tab === 'buyerRisk' ? (
        <BuyerRiskPanel api={opsApi} />
      ) : tab === 'pricing' ? (
        <ProductPricingPanel opsApi={opsApi} productsApi={productsApi} />
      ) : tab === 'digest' ? (
        <DigestAndStockPanel api={opsApi} />
      ) : (
        <ListingGrowthPanel api={opsApi} />
      )}
    </section>
  );
}
