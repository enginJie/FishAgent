import { useEffect, useState } from 'react';
import type { ProductDetailState, ProductMutationError } from '../types';
import { InputField } from '../../../shared/ui/InputField';
import { TextAreaField } from '../../../shared/ui/TextAreaField';
import { ProductDetailStateView } from './ProductStateView';

type RemoteActionConfirm = null | 'delete_draft' | 'downshelf' | 'reshelf' | 'remote_delete' | 'remote_edit';

export function ProductDetailPanel({
  state,
  onClose,
  onRetry,
  onEdit,
  onDeleteDraft,
  onDownshelf,
  onRemoteEdit,
  onReshelf,
  onRemoteDelete,
  deleting = false,
  error = null,
}: {
  state: ProductDetailState;
  onClose: () => void;
  onRetry: () => void;
  onEdit?: (product: NonNullable<ProductDetailState['data']>) => void;
  onDeleteDraft?: (product: NonNullable<ProductDetailState['data']>) => Promise<boolean> | boolean | void;
  onDownshelf?: (product: NonNullable<ProductDetailState['data']>) => Promise<boolean> | boolean | void;
  onRemoteEdit?: (product: NonNullable<ProductDetailState['data']>, patch: { title?: string; description?: string; priceMinor?: number }) => Promise<boolean> | boolean | void;
  onReshelf?: (product: NonNullable<ProductDetailState['data']>) => Promise<boolean> | boolean | void;
  onRemoteDelete?: (product: NonNullable<ProductDetailState['data']>) => Promise<boolean> | boolean | void;
  deleting?: boolean;
  error?: ProductMutationError | null;
}) {
  const [activeAction, setActiveAction] = useState<RemoteActionConfirm>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editPriceYuan, setEditPriceYuan] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const product = state.data;

  const canDeleteDraft = Boolean(
    product
    && product.status === 'draft'
    && !product.externalProductRef
    && product.source !== 'xianyu'
    && onDeleteDraft,
  );
  const hasRemoteRef = Boolean(product && product.externalProductRef);
  const canDownshelf = Boolean(hasRemoteRef && product?.status === 'published' && onDownshelf);
  const canRemoteEdit = Boolean(hasRemoteRef && product?.status === 'published' && onRemoteEdit);
  const canReshelf = Boolean(hasRemoteRef && product?.status === 'archived' && onReshelf);
  const canRemoteDelete = Boolean(hasRemoteRef && (product?.status === 'published' || product?.status === 'archived') && onRemoteDelete);

  useEffect(() => {
    setActiveAction(null);
    if (product) {
      setEditTitle(product.title);
      setEditPriceYuan(product.priceMinor !== undefined ? (product.priceMinor / 100).toFixed(2) : '');
      setEditDescription(product.description ?? '');
    }
  }, [product?.id, product?.configVersion, state.phase]);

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
            {canDeleteDraft && activeAction !== 'delete_draft' && (
              <button className="btn ghost" type="button" data-testid="product-delete-draft-trigger" disabled={deleting} onClick={() => setActiveAction('delete_draft')}>
                删除草稿
              </button>
            )}
            {canRemoteEdit && activeAction !== 'remote_edit' && (
              <button className="btn ghost" type="button" data-testid="product-remote-edit-trigger" disabled={deleting} onClick={() => setActiveAction('remote_edit')}>
                远端编辑
              </button>
            )}
            {canDownshelf && activeAction !== 'downshelf' && (
              <button className="btn ghost" type="button" data-testid="product-downshelf-trigger" disabled={deleting} onClick={() => setActiveAction('downshelf')}>
                下架闲鱼
              </button>
            )}
            {canReshelf && activeAction !== 'reshelf' && (
              <button className="btn ghost" type="button" data-testid="product-reshelf-trigger" disabled={deleting} onClick={() => setActiveAction('reshelf')}>
                重新上架
              </button>
            )}
            {canRemoteDelete && activeAction !== 'remote_delete' && (
              <button className="btn ghost" type="button" data-testid="product-remote-delete-trigger" disabled={deleting} onClick={() => setActiveAction('remote_delete')}>
                删除线上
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
        {canDeleteDraft && activeAction === 'delete_draft' && product && (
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
                  if (deleted === false) setActiveAction(null);
                }}
              >
                {deleting ? '删除中...' : '确认删除'}
              </button>
              <button className="btn ghost btn-small" type="button" disabled={deleting} onClick={() => setActiveAction(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        {canDownshelf && activeAction === 'downshelf' && product && (
          <div className="products-inline-error" role="alert" data-testid="product-downshelf-confirm">
            <span>确认下架闲鱼商品「{product.title}」（闲鱼编号 {product.externalProductRef}）？下架后立即停售，可随时重新上架。</span>
            <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
              <button
                className="btn primary btn-small"
                type="button"
                data-testid="product-downshelf-confirm-btn"
                disabled={deleting}
                onClick={async () => {
                  const ok = await onDownshelf?.(product);
                  if (ok) setActiveAction(null);
                }}
              >
                {deleting ? '下架中...' : '确认下架'}
              </button>
              <button className="btn ghost btn-small" type="button" disabled={deleting} onClick={() => setActiveAction(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        {canReshelf && activeAction === 'reshelf' && product && (
          <div className="products-inline-error" role="alert" data-testid="product-reshelf-confirm">
            <span>确认将已下架商品「{product.title}」重新上架到闲鱼恢复公开售卖？</span>
            <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
              <button
                className="btn primary btn-small"
                type="button"
                data-testid="product-reshelf-confirm-btn"
                disabled={deleting}
                onClick={async () => {
                  const ok = await onReshelf?.(product);
                  if (ok) setActiveAction(null);
                }}
              >
                {deleting ? '上架中...' : '确认重新上架'}
              </button>
              <button className="btn ghost btn-small" type="button" disabled={deleting} onClick={() => setActiveAction(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        {canRemoteDelete && activeAction === 'remote_delete' && product && (
          <div className="products-inline-error" role="alert" data-testid="product-remote-delete-confirm">
            <span>高危操作：确认永久删除闲鱼线上商品「{product.title}」（编号 {product.externalProductRef}）？此操作不可撤销，通常建议优先使用「下架闲鱼」。</span>
            <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
              <button
                className="btn primary btn-small"
                type="button"
                data-testid="product-remote-delete-confirm-btn"
                disabled={deleting}
                onClick={async () => {
                  const ok = await onRemoteDelete?.(product);
                  if (ok) setActiveAction(null);
                }}
              >
                {deleting ? '删除中...' : '确认删除线上'}
              </button>
              <button className="btn ghost btn-small" type="button" disabled={deleting} onClick={() => setActiveAction(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        {canRemoteEdit && activeAction === 'remote_edit' && product && (
          <div className="products-inline-error" role="region" aria-label="远端编辑闲鱼商品" data-testid="product-remote-edit-form" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <span>实时修改闲鱼线上商品（将同步更新至闲鱼与本地商品库）：</span>
            <InputField label="标题" type="text" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} maxLength={200} />
            <InputField label="售价（元）" type="number" step="0.01" min="0.01" value={editPriceYuan} onChange={(e) => setEditPriceYuan(e.target.value)} />
            <TextAreaField label="描述" rows={3} value={editDescription} onChange={(e) => setEditDescription(e.target.value)} maxLength={5000} />
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                className="btn primary btn-small"
                type="button"
                data-testid="product-remote-edit-submit-btn"
                disabled={deleting}
                onClick={async () => {
                  const parsedPrice = editPriceYuan.trim() ? Math.round(Number(editPriceYuan) * 100) : undefined;
                  const patch: { title?: string; description?: string; priceMinor?: number } = {};
                  if (editTitle.trim() && editTitle.trim() !== product.title) patch.title = editTitle.trim();
                  if (editDescription.trim() && editDescription.trim() !== (product.description ?? '')) patch.description = editDescription.trim();
                  if (parsedPrice && Number.isInteger(parsedPrice) && parsedPrice !== product.priceMinor) patch.priceMinor = parsedPrice;
                  if (Object.keys(patch).length === 0) {
                    setActiveAction(null);
                    return;
                  }
                  const ok = await onRemoteEdit?.(product, patch);
                  if (ok) setActiveAction(null);
                }}
              >
                {deleting ? '提交中...' : '确认提交到闲鱼'}
              </button>
              <button className="btn ghost btn-small" type="button" disabled={deleting} onClick={() => setActiveAction(null)}>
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
