import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProductDetailState, ProductVM } from '../types';
import { ProductDetailPanel } from './ProductDetailPanel';

const baseProduct: ProductVM = {
  id: 'product-draft-1',
  accountId: 'account-1',
  title: '本地测试草稿',
  attributesJson: {},
  configVersion: 1,
  status: 'draft',
  source: 'local',
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
  skuCount: 0,
  assetCount: 0,
};

function makeState(product: ProductVM): ProductDetailState {
  return { phase: 'success', productId: product.id, data: product, error: null };
}

describe('ProductDetailPanel', () => {
  it('renders delete draft trigger strictly for unpublished local drafts', () => {
    const draftHtml = renderToStaticMarkup(createElement(ProductDetailPanel, {
      state: makeState(baseProduct),
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onDeleteDraft: vi.fn(),
    }));
    expect(draftHtml).toContain('data-testid="product-delete-draft-trigger"');
    expect(draftHtml).toContain('删除草稿');

    const publishedHtml = renderToStaticMarkup(createElement(ProductDetailPanel, {
      state: makeState({ ...baseProduct, status: 'published', externalProductRef: '99887766' }),
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onDeleteDraft: vi.fn(),
    }));
    expect(publishedHtml).not.toContain('product-delete-draft-trigger');

    const syncedDraftHtml = renderToStaticMarkup(createElement(ProductDetailPanel, {
      state: makeState({ ...baseProduct, source: 'xianyu', externalProductRef: '99887766' }),
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onDeleteDraft: vi.fn(),
    }));
    expect(syncedDraftHtml).not.toContain('product-delete-draft-trigger');
  });

  it('displays mutation errors visibly inside the detail modal above the backdrop', () => {
    const html = renderToStaticMarkup(createElement(ProductDetailPanel, {
      state: makeState(baseProduct),
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onDeleteDraft: vi.fn(),
      error: { code: 'UNKNOWN', message: '该商品草稿已关联订单记录，无法删除', retryable: false },
    }));
    expect(html).toContain('data-testid="product-detail-error"');
    expect(html).toContain('该商品草稿已关联订单记录，无法删除');
  });

  it('renders remote downshelf/edit triggers for published Xianyu items and reshelf/delete for archived items', () => {
    const publishedHtml = renderToStaticMarkup(createElement(ProductDetailPanel, {
      state: makeState({ ...baseProduct, status: 'published', source: 'xianyu', externalProductRef: '1105121955103' }),
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onDownshelf: vi.fn(),
      onRemoteEdit: vi.fn(),
      onReshelf: vi.fn(),
      onRemoteDelete: vi.fn(),
    }));
    expect(publishedHtml).toContain('data-testid="product-downshelf-trigger"');
    expect(publishedHtml).toContain('data-testid="product-remote-edit-trigger"');
    expect(publishedHtml).toContain('data-testid="product-remote-delete-trigger"');
    expect(publishedHtml).not.toContain('product-reshelf-trigger');

    const archivedHtml = renderToStaticMarkup(createElement(ProductDetailPanel, {
      state: makeState({ ...baseProduct, status: 'archived', source: 'xianyu', externalProductRef: '1105121955103' }),
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onDownshelf: vi.fn(),
      onRemoteEdit: vi.fn(),
      onReshelf: vi.fn(),
      onRemoteDelete: vi.fn(),
    }));
    expect(archivedHtml).toContain('data-testid="product-reshelf-trigger"');
    expect(archivedHtml).toContain('data-testid="product-remote-delete-trigger"');
    expect(archivedHtml).not.toContain('product-downshelf-trigger');
  });
});
