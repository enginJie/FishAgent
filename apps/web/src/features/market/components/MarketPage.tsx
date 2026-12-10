import { useEffect, useState, type FormEvent } from 'react';
import { useAccountContext } from '../../../app/account-context';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';
import { useToast } from '../../../shared/ui/ToastProvider';
import type { MarketApi } from '../api';
import type {
  AccountMarketPolicyVM,
  MarketBenchmarkVM,
  MarketDealVM,
  MarketInquireLogVM,
  MarketItemVM,
  MarketPriceSnapshotVM,
  MarketRuleTypeVM,
  MarketWatchRuleVM,
} from '../types';
import { PriceHistoryChart } from './PriceHistoryChart';
import './market.css';

type MarketTab = 'deals' | 'rules' | 'history';

function formatYuan(minor?: number): string {
  if (typeof minor !== 'number' || !Number.isFinite(minor)) return '—';
  return `¥${(minor / 100).toFixed(minor % 100 === 0 ? 0 : 2)}`;
}

function formatTime(iso?: string): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : iso;
}

export function MarketPage({ api }: { api: MarketApi }) {
  const { accounts, currentAccountId, setCurrentAccountId } = useAccountContext();
  const { showToast } = useToast();

  const [tab, setTab] = useState<MarketTab>('rules');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [policy, setPolicy] = useState<AccountMarketPolicyVM | null>(null);
  const [rules, setRules] = useState<MarketWatchRuleVM[]>([]);
  const [deals, setDeals] = useState<MarketDealVM[]>([]);
  const [inquiries, setInquiries] = useState<MarketInquireLogVM[]>([]);
  const [items, setItems] = useState<MarketItemVM[]>([]);
  const [selectedHistory, setSelectedHistory] = useState<{ item: MarketItemVM; snapshots: MarketPriceSnapshotVM[] } | null>(null);
  const [selectedBenchmark, setSelectedBenchmark] = useState<{ rule: MarketWatchRuleVM; benchmarks: MarketBenchmarkVM[] } | null>(null);

  // Account proxy configuration (write-only, never echoes credentials)
  const [proxyEditorOpen, setProxyEditorOpen] = useState(false);
  const [proxyInput, setProxyInput] = useState('');

  // Inline deal action composer (mutually exclusive: either inquire or draft-pricing)
  const [activeDealAction, setActiveDealAction] = useState<{ dealId: string; mode: 'inquire' | 'draft' } | null>(null);
  const [inquireDraftMessage, setInquireDraftMessage] = useState('你好，请问这件还在吗？成色和描述一致、无拆修无暗病的话我可以直接拍');
  const [draftResaleYuan, setDraftResaleYuan] = useState('');

  // Rule creation form state (low-frequency safe defaults)
  const [ruleType, setRuleType] = useState<MarketRuleTypeVM>('keyword_search');
  const [name, setName] = useState('');
  const [queryKeyword, setQueryKeyword] = useState('');
  const [targetItemId, setTargetItemId] = useState('');
  const [excludeText, setExcludeText] = useState('定金, 租赁, 配件, 空盒, 零件, 坏');
  const [minPriceYuan, setMinPriceYuan] = useState('');
  const [maxPriceYuan, setMaxPriceYuan] = useState('');
  const [discountPct, setDiscountPct] = useState('15');
  const [pollSeconds, setPollSeconds] = useState('420');
  const [aiFilterEnabled, setAiFilterEnabled] = useState(true);
  const [aiMinScore, setAiMinScore] = useState('70');
  const [aiCustomCriteria, setAiCustomCriteria] = useState('');
  const [actionMode, setActionMode] = useState<'notify_only' | 'notify_and_inquire'>('notify_only');
  const [inquireMaxPerDay, setInquireMaxPerDay] = useState('3');
  const [inquireTemplate, setInquireTemplate] = useState('你好，请问这件还在吗？成色和描述一致、无拆修无暗病的话我可以直接拍');
  const [creating, setCreating] = useState(false);

  const activeAccountId = currentAccountId || (accounts.length === 1 ? accounts[0]?.id ?? '' : '');
  const activeAccount = accounts.find((acc) => acc.id === activeAccountId);

  async function refreshAll() {
    setLoading(true);
    setError(null);
    try {
      const [rulesRes, dealsRes, itemsRes, inquiriesRes, policyRes] = await Promise.all([
        api.listRules(),
        api.listDeals(),
        api.listItems(),
        api.listInquiries({ limit: 30 }),
        activeAccountId ? api.getAccountPolicy(activeAccountId) : Promise.resolve({ policy: null }),
      ]);
      setRules(rulesRes.items);
      setDeals(dealsRes.items);
      setItems(itemsRes.items);
      setInquiries(inquiriesRes.items);
      setPolicy(policyRes.policy);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载选品监控数据失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshAll();
  }, [api, activeAccountId]);

  async function toggleAccountScan(allow: boolean) {
    if (!activeAccountId) return;
    setBusyId('policy');
    try {
      const res = await api.updateAccountPolicy({ accountId: activeAccountId, allowMarketScan: allow });
      setPolicy(res.policy);
      showToast({ id: 'market-toast', tone: 'success', message: allow ? '已开启该账号的低频选品巡检许可' : '已关闭该账号的选品巡检许可' });
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '更新账号巡检策略失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function clearCooldown() {
    if (!activeAccountId) return;
    setBusyId('policy');
    try {
      const res = await api.updateAccountPolicy({ accountId: activeAccountId, clearCooldown: true });
      setPolicy(res.policy);
      showToast({ id: 'market-toast', tone: 'success', message: '已解除巡检冷却状态' });
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '解除冷却失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function saveAccountProxy(clear = false) {
    if (!activeAccountId) return;
    setBusyId('proxy');
    try {
      const res = await api.updateAccountPolicy({
        accountId: activeAccountId,
        proxyUrl: clear ? null : proxyInput.trim(),
      });
      setPolicy(res.policy);
      setProxyInput('');
      setProxyEditorOpen(false);
      showToast({ id: 'market-toast', tone: 'success', message: clear ? '已清除当前账号的代理配置，恢复直连' : `代理已加密保存（${res.policy.proxyMasked ?? '已配置'}）` });
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '保存账号代理失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateRule(event: FormEvent) {
    event.preventDefault();
    if (!activeAccountId) {
      showToast({ id: 'market-toast', tone: 'error', message: '请先绑定并选择一个闲鱼账号' });
      return;
    }
    if (!policy?.allowMarketScan) {
      showToast({ id: 'market-toast', tone: 'error', message: '请先在上方开启当前账号的「允许低频选品巡检」开关' });
      return;
    }
    setCreating(true);
    try {
      const excludeKeywords = excludeText.split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean);
      const minMinor = minPriceYuan.trim() ? Math.round(Number(minPriceYuan) * 100) : undefined;
      const maxMinor = maxPriceYuan.trim() ? Math.round(Number(maxPriceYuan) * 100) : undefined;
      const disc = discountPct.trim() ? Number(discountPct) : undefined;
      await api.createRule({
        monitorAccountId: activeAccountId,
        name: name.trim() || (ruleType === 'keyword_search' ? `${queryKeyword.trim()} 低价监控` : `单品盯盘 ${targetItemId.trim().slice(-8)}`),
        ruleType,
        queryKeyword: ruleType === 'keyword_search' ? queryKeyword.trim() : undefined,
        targetItemId: ruleType === 'item_watch' ? targetItemId.trim() : undefined,
        excludeKeywords,
        minPriceMinor: minMinor,
        maxPriceMinor: maxMinor,
        discountThresholdPct: disc && Number.isFinite(disc) ? disc : undefined,
        pollIntervalSeconds: Math.max(180, Math.trunc(Number(pollSeconds) || 420)),
        nightSlowdownEnabled: true,
        aiFilterEnabled,
        aiMinScore: Math.trunc(Number(aiMinScore) || 70),
        aiCustomCriteria: aiCustomCriteria.trim() || undefined,
        actionMode,
        inquireTemplate: actionMode === 'notify_and_inquire' ? inquireTemplate.trim() || undefined : undefined,
        inquireMaxPerDay: actionMode === 'notify_and_inquire' ? Math.max(1, Math.min(20, Math.trunc(Number(inquireMaxPerDay) || 3))) : 0,
      });
      setName('');
      setQueryKeyword('');
      setTargetItemId('');
      showToast({ id: 'market-toast', tone: 'success', message: '监控规则已创建（低频安全节律 + 夜间自动降频）' });
      await refreshAll();
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '创建规则失败' });
    } finally {
      setCreating(false);
    }
  }

  async function handleRunNow(rule: MarketWatchRuleVM) {
    setBusyId(rule.id);
    try {
      const { summary } = await api.runRuleNow(rule.id);
      showToast({
        id: 'market-toast',
        tone: summary.status === 'succeeded' ? 'success' : 'error',
        message: summary.status === 'succeeded'
          ? `巡检完成：扫描 ${summary.scannedCount} 条，新快照 ${summary.snapshotsWritten} 条，命中低价 ${summary.dealsCreated} 条（通知 ${summary.notifiedCount}）`
          : `巡检未完成（${summary.status}）：${summary.error ?? ''}`,
      });
      await refreshAll();
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '执行巡检失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleRule(rule: MarketWatchRuleVM) {
    setBusyId(rule.id);
    try {
      await api.updateRule({ ruleId: rule.id, enabled: !rule.enabled });
      await refreshAll();
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '更新状态失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteRule(rule: MarketWatchRuleVM) {
    if (!window.confirm(`确认删除监控规则「${rule.name}」？已记录的历史价格数据将被保留。`)) return;
    setBusyId(rule.id);
    try {
      await api.deleteRule(rule.id);
      if (selectedBenchmark?.rule.id === rule.id) setSelectedBenchmark(null);
      showToast({ id: 'market-toast', tone: 'success', message: '监控规则已删除，历史价格记录已保留' });
      await refreshAll();
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '删除规则失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function openHistory(itemId: string) {
    setBusyId(itemId);
    try {
      const result = await api.getItemPriceHistory(itemId);
      setSelectedHistory(result);
      setTab('history');
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '读取历史价格失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function openBenchmark(ruleId: string) {
    setBusyId(ruleId);
    try {
      const result = await api.getBenchmark(ruleId);
      setSelectedBenchmark(result);
      setTab('history');
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '读取市场行情失败' });
    } finally {
      setBusyId(null);
    }
  }

  function openDealInquire(deal: MarketDealVM) {
    setInquireDraftMessage('你好，请问这件还在吗？成色和描述一致、无拆修无暗病的话我可以直接拍');
    setActiveDealAction({ dealId: deal.id, mode: 'inquire' });
  }

  function openDealDraft(deal: MarketDealVM) {
    const suggestedMinor = deal.benchmarkMedianMinor && deal.benchmarkMedianMinor > deal.priceMinor
      ? deal.benchmarkMedianMinor
      : deal.priceMinor;
    setDraftResaleYuan((suggestedMinor / 100).toFixed(0));
    setActiveDealAction({ dealId: deal.id, mode: 'draft' });
  }

  async function handleInquireDeal(deal: MarketDealVM) {
    if (!activeAccountId) {
      showToast({ id: 'market-toast', tone: 'error', message: '请先在顶部选择用于发送买方问询的闲鱼账号' });
      return;
    }
    setBusyId(deal.id);
    try {
      await api.inquireDeal({
        dealId: deal.id,
        accountId: activeAccountId,
        message: inquireDraftMessage.trim() || undefined,
      });
      setActiveDealAction(null);
      showToast({ id: 'market-toast', tone: 'success', message: '已发送买方首条问询（会话已强锁为 trade_role=buyer，不会触发卖家 AI 回复）' });
      await refreshAll();
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '发送买方问询失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleConvertDraft(deal: MarketDealVM) {
    if (!activeAccountId) {
      showToast({ id: 'market-toast', tone: 'error', message: '请先在顶部选择目标上架账号' });
      return;
    }
    setBusyId(deal.id);
    try {
      const parsedYuan = draftResaleYuan.trim() ? Number(draftResaleYuan) : Number.NaN;
      const priceMinor = Number.isFinite(parsedYuan) && parsedYuan >= 0 ? Math.round(parsedYuan * 100) : undefined;
      const { product } = await api.convertDealToDraft(deal.id, activeAccountId, { priceMinor });
      setActiveDealAction(null);
      showToast({ id: 'market-toast', tone: 'success', message: `已按 ${formatYuan(product.priceMinor ?? priceMinor)} 转为商品草稿「${product.title}」` });
      await refreshAll();
    } catch (err) {
      showToast({ id: 'market-toast', tone: 'error', message: err instanceof Error ? err.message : '转为商品草稿失败' });
    } finally {
      setBusyId(null);
    }
  }

  const inCooldown = Boolean(policy?.marketCooldownUntil && Date.parse(policy.marketCooldownUntil) > Date.now());

  return (
    <section className="page-stack market-page" data-market-page>
      <article className="card panel market-hero">
        <div>
          <p className="eyebrow">Market Intelligence &amp; Price History</p>
          <h1>选品与盯盘 · 历史价格与低价雷达</h1>
          <p>默认采用低频安全节律（≥ 3 分钟、默认 7 分钟 + 夜间降频 + 单账号串行），沉淀商品历史价格与 7d/30d 市场中位价，经 AI 过滤伪低价后秒推个人微信微工作台与 Hermes。</p>
        </div>
        <div className="market-account-bar">
          {accounts.length > 0 && (
            <SelectField
              aria-label="选择巡检账号"
              value={activeAccountId}
              onChange={(event) => {
                if (event.target.value) void setCurrentAccountId(event.target.value);
              }}
              options={[
                ...(!activeAccountId && accounts.length > 1 ? [{ value: '', label: '请先选择巡检账号…' }] : []),
                ...accounts.map((acc) => ({ value: acc.id, label: acc.displayName || acc.sellerRef })),
              ]}
            />
          )}
          {activeAccountId && (
            <>
              <Button
                variant={policy?.allowMarketScan ? 'ghost' : 'primary'}
                type="button"
                disabled={busyId === 'policy'}
                onClick={() => void toggleAccountScan(!policy?.allowMarketScan)}
              >
                {policy?.allowMarketScan ? '巡检许可：已开启' : '开启当前账号低频巡检'}
              </Button>
              <Button
                variant="ghost"
                type="button"
                disabled={busyId === 'proxy'}
                onClick={() => setProxyEditorOpen((prev) => !prev)}
              >
                {policy?.hasProxy ? `代理：${policy.proxyMasked ?? '已配置'}` : '配置账号代理 IP（可选）'}
              </Button>
            </>
          )}
        </div>
      </article>

      {proxyEditorOpen && activeAccountId && (
        <article className="card panel market-proxy-card" data-market-proxy-panel>
          <div className="panel-head">
            <div>
              <h2>账号级独立代理 IP（可选）</h2>
              <p>代理账号密码采用 AES-GCM 加密落库，保存后接口与页面仅展示脱敏地址。留空不配置时默认直连。</p>
            </div>
            <Button variant="ghost" type="button" onClick={() => setProxyEditorOpen(false)}>收起</Button>
          </div>
          <div className="market-proxy-row">
            <InputField
              label="HTTP / HTTPS 代理地址"
              type="password"
              value={proxyInput}
              onChange={(event) => setProxyInput(event.target.value)}
              placeholder="http://user:pass@proxy.example.com:8080"
            />
            <div className="market-proxy-actions">
              <Button variant="primary" type="button" disabled={busyId === 'proxy' || !proxyInput.trim()} onClick={() => void saveAccountProxy(false)}>加密保存代理</Button>
              {policy?.hasProxy && (
                <Button variant="danger" type="button" disabled={busyId === 'proxy'} onClick={() => void saveAccountProxy(true)}>清除代理</Button>
              )}
            </div>
          </div>
        </article>
      )}

      {inCooldown && policy?.marketCooldownUntil && (
        <article className="card panel market-cooldown-banner" role="alert">
          <div>
            <strong>巡检账号「{activeAccount?.displayName ?? activeAccount?.sellerRef}」处于风控冷却期</strong>
            <span>系统已自动暂停该账号巡检直至 {formatTime(policy.marketCooldownUntil)}，避免连续触发风控。</span>
          </div>
          <Button variant="ghost" type="button" disabled={busyId === 'policy'} onClick={() => void clearCooldown()}>手动解除冷却</Button>
        </article>
      )}

      <div className="market-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'rules'} className={tab === 'rules' ? 'active' : ''} onClick={() => setTab('rules')}>监控规则 ({rules.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'deals'} className={tab === 'deals' ? 'active' : ''} onClick={() => setTab('deals')}>捡漏与降价流 ({deals.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>历史价格与行情 ({items.length})</button>
      </div>

      {error && <div className="settings-state error" role="alert"><strong>{error}</strong><Button variant="ghost" type="button" onClick={() => void refreshAll()}>重试</Button></div>}

      {tab === 'rules' && (
        <div className="market-stack">
          <article className="card panel">
            <div className="panel-head">
              <div>
                <h2>新建低频监控 / 单品盯盘规则</h2>
                <p>关键词搜品按最新发布只扫第 1 页增量；单品盯盘精准追踪指定商品每次调价与售出状态。</p>
              </div>
            </div>
            <form className="market-form" onSubmit={(event) => void handleCreateRule(event)}>
              <div className="settings-form-grid">
                <SelectField
                  label="规则类型"
                  value={ruleType}
                  onChange={(event) => setRuleType(event.target.value as MarketRuleTypeVM)}
                  options={[
                    { value: 'keyword_search', label: '关键词全网低频搜品' },
                    { value: 'item_watch', label: '单品链接 / ID 降价盯盘' },
                  ]}
                />
                <InputField label="规则名称" value={name} onChange={(event) => setName(event.target.value)} placeholder="如：Mac mini M4 低价监控" />
                {ruleType === 'keyword_search' ? (
                  <InputField label="搜索关键词" required value={queryKeyword} onChange={(event) => setQueryKeyword(event.target.value)} placeholder="如：Mac mini M4 16G" />
                ) : (
                  <InputField label="闲鱼商品链接或 ID" required value={targetItemId} onChange={(event) => setTargetItemId(event.target.value)} placeholder="https://www.goofish.com/item?id=... 或纯数字 ID" />
                )}
                <InputField label="巡检间隔（秒，≥180，推荐 420）" type="number" min={180} max={86400} value={pollSeconds} onChange={(event) => setPollSeconds(event.target.value)} />
                <InputField label="最低价（元，过滤 ¥1 引流）" type="number" min={0} value={minPriceYuan} onChange={(event) => setMinPriceYuan(event.target.value)} placeholder="如：1500" />
                <InputField label="目标最高价（元）" type="number" min={0} value={maxPriceYuan} onChange={(event) => setMaxPriceYuan(event.target.value)} placeholder="如：3300" />
                <InputField label="低于 7 日中位价折价阈值 (%)" type="number" min={1} max={90} value={discountPct} onChange={(event) => setDiscountPct(event.target.value)} placeholder="15" />
                <InputField label="AI 最低推荐分 (0-100)" type="number" min={0} max={100} value={aiMinScore} onChange={(event) => setAiMinScore(event.target.value)} />
                <InputField fieldClassName="full" label="排除词（逗号分隔）" value={excludeText} onChange={(event) => setExcludeText(event.target.value)} />
                <InputField fieldClassName="full" label="自定义 AI 验货偏好（可选）" value={aiCustomCriteria} onChange={(event) => setAiCustomCriteria(event.target.value)} placeholder="如：必须国行在保、无拆修、带原装盒" />
                <SelectField
                  label="命中后执行级别"
                  value={actionMode}
                  onChange={(event) => setActionMode(event.target.value as 'notify_only' | 'notify_and_inquire')}
                  options={[
                    { value: 'notify_only', label: 'L1：仅微信通知（默认最稳）' },
                    { value: 'notify_and_inquire', label: 'L2：通知 + 自动买方首句问询（强锁 buyer 角色）' },
                  ]}
                />
                {actionMode === 'notify_and_inquire' && (
                  <>
                    <InputField label="L2 每日自动问询上限（1-20）" type="number" min={1} max={20} value={inquireMaxPerDay} onChange={(event) => setInquireMaxPerDay(event.target.value)} />
                    <InputField fieldClassName="full" label="L2 买方问询话术（支持 {{title}} / {{price}}）" value={inquireTemplate} onChange={(event) => setInquireTemplate(event.target.value)} />
                  </>
                )}
                <label className="settings-checkbox full">
                  <input type="checkbox" checked={aiFilterEnabled} onChange={(event) => setAiFilterEnabled(event.target.checked)} />
                  启用多模态 AI 伪低价过滤（自动识别定金、空盒、配件、暗病与引流帖后再推送微信）
                </label>
              </div>
              <div className="market-form-actions">
                <Button variant="primary" type="submit" disabled={creating}>{creating ? '创建中…' : '创建监控规则'}</Button>
              </div>
            </form>
          </article>

          <article className="card panel credential-list-card">
            <div className="panel-head">
              <div>
                <h2>监控规则列表</h2>
                <p>共 {rules.length} 条规则 · 同一账号串行低频调度。</p>
              </div>
              <Button variant="ghost" type="button" disabled={loading} onClick={() => void refreshAll()}>刷新</Button>
            </div>
            {rules.length === 0 ? (
              <div className="settings-state empty"><strong>暂无监控规则</strong><span>开启上方账号巡检许可后，即可创建关键词低价监控或单品盯盘。</span></div>
            ) : (
              <div className="credential-list">
                {rules.map((rule) => (
                  <div key={rule.id} className="credential-row" data-market-rule-row={rule.id}>
                    <div className="credential-mark">{rule.ruleType === 'item_watch' ? '盯' : '搜'}</div>
                    <div className="credential-main">
                      <div className="credential-title">
                        <strong>{rule.name}</strong>
                        <span className={`status-pill ${rule.enabled ? 'ok' : 'warn'}`}>{rule.enabled ? '运行中' : '已暂停'}</span>
                        {rule.lastStatus && <span className={`status-pill ${rule.lastStatus === 'succeeded' ? 'info' : 'danger'}`}>{rule.lastStatus}</span>}
                      </div>
                      <div className="credential-meta">
                        <span>{rule.ruleType === 'keyword_search' ? `词：${rule.queryKeyword}` : `商品：${rule.targetItemId}`}</span>
                        <span>目标价：{formatYuan(rule.minPriceMinor)} – {formatYuan(rule.maxPriceMinor)}</span>
                        <span>每 {Math.round(rule.pollIntervalSeconds / 60)} 分钟{rule.nightSlowdownEnabled ? '（夜间降频）' : ''}</span>
                        <span>下次：{formatTime(rule.nextRunAt)}</span>
                      </div>
                    </div>
                    <div className="credential-actions">
                      <Button variant="primary" type="button" disabled={busyId === rule.id} onClick={() => void handleRunNow(rule)}>立即巡检</Button>
                      <Button variant="ghost" type="button" disabled={busyId === rule.id} onClick={() => void openBenchmark(rule.id)}>行情中位价</Button>
                      <Button variant="ghost" type="button" disabled={busyId === rule.id} onClick={() => void handleToggleRule(rule)}>{rule.enabled ? '暂停' : '启用'}</Button>
                      <Button variant="danger" type="button" disabled={busyId === rule.id} onClick={() => void handleDeleteRule(rule)}>删除</Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </article>
        </div>
      )}

      {tab === 'deals' && (
        <div className="market-stack">
          <div className="market-deal-grid">
            {deals.length === 0 ? (
              <article className="card panel"><div className="settings-state empty"><strong>暂无命中捡漏或降价记录</strong><span>规则巡检命中符合条件的低价商品后，会同步展示在这里并秒推微信微工作台与 Hermes。</span></div></article>
            ) : (
              deals.map((deal) => {
                const isInquiring = activeDealAction?.dealId === deal.id && activeDealAction.mode === 'inquire';
                const isDrafting = activeDealAction?.dealId === deal.id && activeDealAction.mode === 'draft';
                return (
                  <article key={deal.id} className="card panel market-deal-card" data-market-deal-card={deal.id}>
                    {deal.item?.imageUrls[0] && <img className="market-deal-thumb" src={deal.item.imageUrls[0]} alt={deal.item.title} />}
                    <div className="market-deal-body">
                      <div className="credential-title">
                        <strong>{deal.item?.title ?? deal.marketItemId}</strong>
                        {deal.discountPct !== undefined && deal.discountPct > 0 && <span className="status-pill ok">-{Math.round(deal.discountPct)}%</span>}
                        {deal.aiScore !== undefined && <span className={`status-pill ${deal.aiStatus === 'passed' ? 'info' : 'warn'}`}>AI {deal.aiScore}分</span>}
                        {deal.actionStatus === 'inquired' && <span className="status-pill ok">已买方问询</span>}
                      </div>
                      <div className="market-price-row">
                        <span className="market-price-now">{formatYuan(deal.priceMinor)}</span>
                        {deal.benchmarkMedianMinor && <span className="market-price-ref">近7日中位价 {formatYuan(deal.benchmarkMedianMinor)}</span>}
                        {deal.aiCondition && <span className="status-pill info">{deal.aiCondition}</span>}
                      </div>
                      {deal.aiSummary && <p className="market-ai-summary">{deal.aiSummary}</p>}
                      {deal.aiRiskFlags.length > 0 && <div className="ext-tag-row">{deal.aiRiskFlags.map((flag) => <span key={flag} className="status-pill warn">{flag}</span>)}</div>}
                      <div className="market-deal-actions">
                        {deal.item?.itemUrl && <a className="btn btn-primary" href={deal.item.itemUrl} target="_blank" rel="noreferrer">直达闲鱼</a>}
                        <Button variant="ghost" type="button" onClick={() => void openHistory(deal.marketItemId)}>历史价走势</Button>
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={busyId === deal.id || deal.actionStatus === 'inquired'}
                          onClick={() => isInquiring ? setActiveDealAction(null) : openDealInquire(deal)}
                        >
                          {deal.actionStatus === 'inquired' ? '已问询' : '买方问询'}
                        </Button>
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={busyId === deal.id || Boolean(deal.convertedProductId)}
                          onClick={() => isDrafting ? setActiveDealAction(null) : openDealDraft(deal)}
                        >
                          {deal.convertedProductId ? '已转商品草稿' : '转卖草稿定价'}
                        </Button>
                      </div>

                      {isInquiring && (
                        <div className="market-inline-drawer" data-market-inquire-drawer>
                          <p className="market-inline-note">安全保障：发出前将强制把本地会话标记为 <code>trade_role=buyer</code>（卖家 AI 自动回复绝不触发），且同一卖家 24 小时冷却。</p>
                          <InputField label="首条买方问询内容" value={inquireDraftMessage} onChange={(event) => setInquireDraftMessage(event.target.value)} />
                          <div className="market-deal-actions">
                            <Button variant="primary" type="button" disabled={busyId === deal.id} onClick={() => void handleInquireDeal(deal)}>确认发送买方问询</Button>
                            <Button variant="ghost" type="button" onClick={() => setActiveDealAction(null)}>取消</Button>
                          </div>
                        </div>
                      )}

                      {isDrafting && (
                        <div className="market-inline-drawer" data-market-draft-drawer>
                          <p className="market-inline-note">
                            买入参考价 {formatYuan(deal.priceMinor)}
                            {deal.benchmarkMedianMinor ? ` · 近 7 天市场中位价 ${formatYuan(deal.benchmarkMedianMinor)}（将同步写入商品知识库）` : ''}
                          </p>
                          <InputField label="建议转售定价（元）" type="number" min={0} value={draftResaleYuan} onChange={(event) => setDraftResaleYuan(event.target.value)} />
                          <div className="market-deal-actions">
                            <Button variant="primary" type="button" disabled={busyId === deal.id} onClick={() => void handleConvertDraft(deal)}>确认生成商品草稿</Button>
                            <Button variant="ghost" type="button" onClick={() => setActiveDealAction(null)}>取消</Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>

          {inquiries.length > 0 && (
            <article className="card panel" data-market-inquiries-card>
              <div className="panel-head">
                <div>
                  <h2>近期买方问询记录（{inquiries.length}）</h2>
                  <p>记录所有 L2 自动询盘、控制台手动问询与 Hermes MCP 问询；每条均已强制隔离为 buyer 会话。</p>
                </div>
              </div>
              <div className="credential-list">
                {inquiries.map((log) => (
                  <div key={log.id} className="credential-row">
                    <div className="credential-mark">{log.status === 'sent' ? '询' : '!'}</div>
                    <div className="credential-main">
                      <div className="credential-title">
                        <strong>商品 {log.externalItemId} · 卖家 {log.sellerRef}</strong>
                        <span className={`status-pill ${log.status === 'sent' ? 'ok' : 'danger'}`}>{log.status === 'sent' ? '已发送' : '失败'}</span>
                        <span className="status-pill info">{log.triggerSource === 'auto_l2' ? 'L2 自动' : log.triggerSource === 'mcp_hermes' ? 'Hermes MCP' : '手动问询'}</span>
                      </div>
                      <div className="credential-meta">
                        <span>{log.messageText}</span>
                        <span>{formatTime(log.createdAt)}</span>
                        {log.errorMessage && <span className="danger-text">{log.errorMessage}</span>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </article>
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="market-history-layout">
          <article className="card panel">
            <div className="panel-head">
              <div>
                <h2>已沉淀商品历史价格库</h2>
                <p>点击任意商品查看完整调价曲线与卖家画像。</p>
              </div>
            </div>
            {items.length === 0 ? (
              <div className="settings-state empty"><strong>暂无商品历史记录</strong><span>执行一次规则巡检后即可开始沉淀历史价格曲线。</span></div>
            ) : (
              <div className="credential-list">
                {items.map((item) => (
                  <div key={item.id} className="credential-row">
                    <div className="credential-mark">¥</div>
                    <div className="credential-main">
                      <div className="credential-title">
                        <strong>{item.title}</strong>
                        <span className={`status-pill ${item.status === 'active' ? 'ok' : 'warn'}`}>{item.status === 'active' ? '在售' : '已售/下架'}</span>
                      </div>
                      <div className="credential-meta">
                        <span>现价 {formatYuan(item.currentPriceMinor)}</span>
                        <span>最低 {formatYuan(item.lowestPriceMinor)}</span>
                        <span>最高 {formatYuan(item.highestPriceMinor)}</span>
                        <span>调价 {item.priceChangeCount} 次</span>
                      </div>
                    </div>
                    <div className="credential-actions">
                      <Button variant="ghost" type="button" onClick={() => void openHistory(item.id)}>走势</Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </article>

          <div className="market-stack">
            {selectedBenchmark && (
              <article className="card panel">
                <div className="panel-head">
                  <div>
                    <h2>市场行情基准 · {selectedBenchmark.rule.name}</h2>
                    <p>基于已沉淀样本自动剔除 AI 判定假价后计算分位线。</p>
                  </div>
                </div>
                <div className="market-bench-grid">
                  {selectedBenchmark.benchmarks.map((bench) => (
                    <div key={bench.windowDays} className="market-bench-card">
                      <strong>近 {bench.windowDays} 天（样本 {bench.sampleCount}）</strong>
                      <div>在售中位价：<b>{formatYuan(bench.activeMedianMinor)}</b></div>
                      <div>低价 25% 线：{formatYuan(bench.activeP25Minor)} · 10% 线：{formatYuan(bench.activeP10Minor)}</div>
                      <div>已售/下架中位价：{formatYuan(bench.soldMedianMinor)}</div>
                    </div>
                  ))}
                </div>
              </article>
            )}

            <article className="card panel">
              <div className="panel-head">
                <div>
                  <h2>{selectedHistory ? selectedHistory.item.title : '单品价格变动走势'}</h2>
                  <p>{selectedHistory ? `历史最低 ${formatYuan(selectedHistory.item.lowestPriceMinor)} · 首次发现 ${formatYuan(selectedHistory.item.initialPriceMinor)} · 共 ${selectedHistory.snapshots.length} 个快照` : '从左侧选择任意商品查看历史价格曲线。'}</p>
                </div>
                {selectedHistory?.item.itemUrl && <a className="btn btn-ghost" href={selectedHistory.item.itemUrl} target="_blank" rel="noreferrer">闲鱼原页</a>}
              </div>
              {selectedHistory ? (
                <>
                  <PriceHistoryChart snapshots={selectedHistory.snapshots} />
                  <div className="credential-list">
                    {[...selectedHistory.snapshots].reverse().map((snap) => (
                      <div key={snap.id} className="credential-row">
                        <div className="credential-mark">{snap.changeKind === 'price_drop' ? '↓' : snap.changeKind === 'price_rise' ? '↑' : '·'}</div>
                        <div className="credential-main">
                          <div className="credential-title">
                            <strong>{formatYuan(snap.priceMinor)}</strong>
                            <span className="status-pill info">{snap.changeKind}</span>
                          </div>
                          <div className="credential-meta">
                            <span>{formatTime(snap.observedAt)}</span>
                            {snap.previousPriceMinor !== undefined && <span>原价 {formatYuan(snap.previousPriceMinor)}</span>}
                            <span>状态：{snap.status}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="settings-state empty"><strong>未选择商品</strong><span>点击左侧商品「走势」或捡漏卡片「历史价走势」即可查看价格曲线。</span></div>
              )}
            </article>
          </div>
        </div>
      )}
    </section>
  );
}
