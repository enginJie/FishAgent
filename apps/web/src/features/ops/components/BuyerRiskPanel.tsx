import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';
import { useToast } from '../../../shared/ui/ToastProvider';
import { useAccountContext } from '../../../app/account-context';
import type { OpsApi } from '../api';
import type { BuyerRiskEntryVM, BuyerRiskLevelVM } from '../types';

function levelMeta(level: BuyerRiskLevelVM): { label: string; tone: 'danger' | 'warn' | 'ok' } {
  if (level === 'blacklist') return { label: '黑名单', tone: 'danger' };
  if (level === 'greylist') return { label: '灰名单', tone: 'warn' };
  return { label: 'VIP 白名单', tone: 'ok' };
}

export function BuyerRiskPanel({ api }: { api: OpsApi }) {
  const { accounts } = useAccountContext();
  const { showToast } = useToast();
  const [items, setItems] = useState<BuyerRiskEntryVM[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [filterLevel, setFilterLevel] = useState<string>('');
  const [search, setSearch] = useState('');

  // Form state
  const [buyerRef, setBuyerRef] = useState('');
  const [buyerNickname, setBuyerNickname] = useState('');
  const [accountScope, setAccountScope] = useState<string>('');
  const [riskLevel, setRiskLevel] = useState<BuyerRiskLevelVM>('blacklist');
  const [blockAutoDelivery, setBlockAutoDelivery] = useState(true);
  const [forceHandoff, setForceHandoff] = useState(true);
  const [reason, setReason] = useState('');
  const [tagsText, setTagsText] = useState('');

  async function loadEntries() {
    setLoading(true);
    try {
      const res = await api.listBuyerRisk({
        riskLevel: (filterLevel || undefined) as BuyerRiskLevelVM | undefined,
        q: search.trim() || undefined,
      });
      setItems(res.items);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '加载买家风控名单失败', tone: 'error' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadEntries();
  }, [filterLevel]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!buyerRef.trim() || !reason.trim()) {
      showToast({ message: '请填写精确的买家 ID 与风控原因', tone: 'error' });
      return;
    }
    setSaving(true);
    try {
      await api.upsertBuyerRisk({
        accountId: accountScope || undefined,
        buyerRef: buyerRef.trim(),
        buyerNickname: buyerNickname.trim() || undefined,
        riskLevel,
        blockAutoDelivery: riskLevel === 'vip' ? false : blockAutoDelivery,
        forceHandoff: riskLevel === 'vip' ? false : forceHandoff,
        reason: reason.trim(),
        tags: tagsText.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean),
      });
      showToast({ message: '买家风控名单已保存', tone: 'success' });
      setBuyerRef('');
      setBuyerNickname('');
      setReason('');
      setTagsText('');
      await loadEntries();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '保存失败', tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(entry: BuyerRiskEntryVM) {
    try {
      await api.deleteBuyerRisk(entry.id);
      showToast({ message: `已移除买家 ${entry.buyerRef}`, tone: 'success' });
      await loadEntries();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '移除失败', tone: 'error' });
    }
  }

  return (
    <div className="ops-grid">
      <div className="ops-card">
        <h2>新增 / 更新买家风控</h2>
        <p className="ops-muted">
          按闲鱼精确买家 ID 匹配（自动剥离 @goofish，不按昵称子串误杀）。黑名单将硬阻断虚拟卡密自动发货，并强制 AI 客服转人工。
        </p>
        <form className="ops-form" onSubmit={handleSubmit}>
          <InputField
            label="闲鱼买家 ID（buyerRef）"
            value={buyerRef}
            onChange={(e) => setBuyerRef(e.target.value)}
            placeholder="例如 2683455859 或 2683455859@goofish"
            required
          />
          <InputField
            label="买家昵称备注（可选）"
            value={buyerNickname}
            onChange={(e) => setBuyerNickname(e.target.value)}
            placeholder="便于识别的历史昵称"
          />
          <div className="ops-row">
            <SelectField
              label="风控级别"
              value={riskLevel}
              onChange={(event) => {
                const next = event.target.value as BuyerRiskLevelVM;
                setRiskLevel(next);
                if (next === 'blacklist') {
                  setBlockAutoDelivery(true);
                  setForceHandoff(true);
                } else if (next === 'greylist') {
                  setBlockAutoDelivery(true);
                  setForceHandoff(false);
                } else {
                  setBlockAutoDelivery(false);
                  setForceHandoff(false);
                }
              }}
              options={[
                { value: 'blacklist', label: '黑名单（硬拦截）' },
                { value: 'greylist', label: '灰名单（人工复核）' },
                { value: 'vip', label: 'VIP 白名单' },
              ]}
            />
            <SelectField
              label="生效范围"
              value={accountScope}
              onChange={(event) => setAccountScope(event.target.value)}
              options={[
                { value: '', label: '全部账号生效' },
                ...accounts.map((acc) => ({ value: acc.id, label: acc.displayName })),
              ]}
            />
          </div>
          {riskLevel !== 'vip' && (
            <div className="ops-checks">
              <label>
                <input
                  type="checkbox"
                  checked={blockAutoDelivery}
                  onChange={(e) => setBlockAutoDelivery(e.target.checked)}
                />
                阻断卡密/订单自动发货
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={forceHandoff}
                  onChange={(e) => setForceHandoff(e.target.checked)}
                />
                强制 AI 客服转人工
              </label>
            </div>
          )}
          <InputField
            label="风控原因"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="例如：收到卡密后恶意仅退款 / 到手刀"
            required
          />
          <InputField
            label="标签（逗号分隔，可选）"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="骗卡密, 恶意退款, 到手刀"
          />
          <Button type="submit" disabled={saving}>
            {saving ? '保存中…' : '写入风控名单'}
          </Button>
        </form>
      </div>

      <div className="ops-card">
        <div className="ops-toolbar">
          <h2>风控名单（{items.length}）</h2>
          <div className="ops-actions">
            <SelectField
              aria-label="按风控级别筛选"
              value={filterLevel}
              onChange={(event) => setFilterLevel(event.target.value)}
              options={[
                { value: '', label: '全部级别' },
                { value: 'blacklist', label: '仅黑名单' },
                { value: 'greylist', label: '仅灰名单' },
                { value: 'vip', label: '仅 VIP' },
              ]}
            />
            <InputField
              aria-label="搜索买家 ID 或原因"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜买家 ID / 昵称 / 原因"
            />
            <Button type="button" variant="default" onClick={() => void loadEntries()}>
              查询
            </Button>
          </div>
        </div>

        {loading ? (
          <p className="ops-muted">加载风控名单中…</p>
        ) : items.length === 0 ? (
          <p className="ops-muted">暂无风控记录。可将历史恶意退款、骗卡密或到手刀买家加入黑/灰名单。</p>
        ) : (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>买家 ID / 昵称</th>
                  <th>级别与策略</th>
                  <th>原因与标签</th>
                  <th>拦截命中</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((entry) => {
                  const meta = levelMeta(entry.riskLevel);
                  return (
                    <tr key={entry.id}>
                      <td>
                        <strong>{entry.buyerRef}</strong>
                        {entry.buyerNickname && <div className="ops-muted">{entry.buyerNickname}</div>}
                        <div className="ops-muted">
                          {entry.accountId ? (accounts.find((a) => a.id === entry.accountId)?.displayName ?? '单号生效') : '全账号生效'}
                        </div>
                      </td>
                      <td>
                        <span className={`ops-badge ${meta.tone}`}>{meta.label}</span>
                        <div className="ops-muted">
                          {entry.blockAutoDelivery ? '禁自动发货' : '允许自动发货'} · {entry.forceHandoff ? '强转人工' : '允许 AI 回复'}
                        </div>
                      </td>
                      <td>
                        <div>{entry.reason}</div>
                        {entry.tags.length > 0 && (
                          <div className="ops-muted">标签：{entry.tags.join(' / ')}</div>
                        )}
                      </td>
                      <td>
                        <strong>{entry.hitCount}</strong> 次
                      </td>
                      <td>
                        <Button type="button" variant="danger" size="small" onClick={() => void handleDelete(entry)}>
                          移除
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
