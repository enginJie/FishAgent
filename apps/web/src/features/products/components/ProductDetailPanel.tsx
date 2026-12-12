import { useEffect, useState } from 'react';
import type { ProductDetailState, ProductMutationError } from '../types';
import { ProductDetailStateView } from './ProductStateView';

export function ProductDetailPanel({ state, onClose, onRetry, onEdit, onDeleteDraft, deleting = false, error = null }: {
  state: ProductDetailState;
  onClose: () => void;
  onRetry: () => void;
  onEdit?: (product: NonNullable<ProductDetailState['data']>) => void;
  onDeleteDraft?: (product: NonNullable<ProductDetailState['data']>) => Promise<boolean> | boolean | void;
  deleting?: boolean;
  error?: ProductMutationError | null;
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const product = state.data;
  const canDeleteDraft = Boolean(
    product
    && product.status === 'draft'
    && !product.externalProductRef
    && product.source !== 'xianyu'
    && onDeleteDraft,
  );

  useEffect(() => {
    setConfirmingDelete(false);
  }, [product?.id, state.phase]);

  if (state.phase === 'idle') return null;

  return (
    <div className="products-detail-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="products-detail-panel" role="dialog" aria-modal="true" aria-label="商品详情">
        <header>
          <div>
            <p className="eyebrow">Product Detail</p>
            <h2>{product?.title ?? '商品详情'}</h2>
          </div>
          <div className="products-detail-header-actions">
            {product && product.status === 'draft' && (
              <button className="btn ghost" type="button" onClick={() => onEdit?.(product)}>编辑草稿</button>
            )}
            {canDeleteDraft && !confirmingDelete && (
              <button className="btn ghost" type="button" data-testid="product-delete-draft-trigger" disabled={deleting} onClick={() => setConfirmingDelete(true)}>
                删除草稿
              </button>
            )}
            <button className="icon-button" type="button" aria-label="关闭商品详情" onClick={onClose}>×</button>
          </div>
        </header>
        {error && (
          <div className="products-inline-error" role="alert" data-testid="product-detail-error">
            {error.message}
          </div>
        )}
        {canDeleteDraft && confirmingDelete && product && (
          <div className="products-inline-error" role="alert" data-testid="product-delete-draft-confirm">
            <span>确认删除本地草稿「{product.title}」？此操作不可撤销（仅删除本地未发布草稿）。</span>
            <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
              <button
                className="btn primary btn-small"
                type="button"
                data-testid="product-delete-draft-confirm-btn"
                disabled={deleting}
                onClick={async () => {
                  const deleted = await onDeleteDraft?.(product);
                  if (deleted === false) setConfirmingDelete(false);
                }}
              >
                {deleting ? '删除中...' : '确认删除'}
              </button>
              <button className="btn ghost btn-small" type="button" disabled={deleting} onClick={() => setConfirmingDelete(false)}>
                取消
              </button>
            </div>
          </div>
        )}
        <ProductDetailStateView state={state} onRetry={onRetry} />
        {product && (
          <div className="products-detail-body">
            <dl>
              <div><dt>商品编号</dt><dd>{product.externalProductRef ?? product.id}</dd></div>
              <div><dt>所属账号</dt><dd>{product.accountId}</dd></div>
              <div><dt>状态</dt><dd>{product.status}</dd></div>
              <div><dt>价格</dt><dd>{product.priceMinor === undefined ? '—' : `¥${(product.priceMinor / 100).toFixed(2)}`}</dd></div>
              <div><dt>配置版本</dt><dd>{product.configVersion}</dd></div>
              <div><dt>SKU / 素材</dt><dd>{product.skuCount} / {product.assetCount}</dd></div>
            </dl>
            <section>
              <h3>描述</h3>
              <p>{product.description || '暂无商品描述'}</p>
            </section>
          </div>
        )}
      </aside>
    </div>
  );
}
