import { useState } from 'react';
import type { ProductsApi } from '../../products/api';
import type { OpsApi } from '../api';
import { BuyerRiskPanel } from './BuyerRiskPanel';
import { DigestAndStockPanel } from './DigestAndStockPanel';
import { ProductPricingPanel } from './ProductPricingPanel';
import { ProfitLedgerPanel } from './ProfitLedgerPanel';
import '../ops.css';

type OpsTabKey = 'ledger' | 'buyerRisk' | 'pricing' | 'digest';

export function OpsPage({ opsApi, productsApi }: { opsApi: OpsApi; productsApi: ProductsApi }) {
  const [tab, setTab] = useState<OpsTabKey>('ledger');

  return (
    <section className="page-stack ops-page" data-ops-page>
      <div className="ops-header">
        <div>
          <h1>经营中心 · 利润账本、风控底价与微信日报</h1>
          <p className="ops-header-sub">
            实物与虚拟统一算清真实净利润与压货库龄，守住虚拟卡密黑名单拦截与实物砍价底线，每日自动推送微信简报。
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
      </div>

      {tab === 'ledger' ? (
        <ProfitLedgerPanel api={opsApi} />
      ) : tab === 'buyerRisk' ? (
        <BuyerRiskPanel api={opsApi} />
      ) : tab === 'pricing' ? (
        <ProductPricingPanel opsApi={opsApi} productsApi={productsApi} />
      ) : (
        <DigestAndStockPanel api={opsApi} />
      )}
    </section>
  );
}
