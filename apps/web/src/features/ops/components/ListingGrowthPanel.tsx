import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';
import { useToast } from '../../../shared/ui/ToastProvider';
import { useAccountContext } from '../../../app/account-context';
import type { OpsApi } from '../api';
import type { ListingActionJobVM, ListingDiagnosticVM, ListingExecutionModeVM, ListingGrowthPolicyVM } from '../types';

function fmtYuan(minor?: number): string {
  return minor !== undefined ? `¥${(minor / 100).toFixed(2)}` : '—';
}

export function ListingGrowthPanel({ api }: { api: OpsApi }) {
  const { accounts, currentAccountId, setCurrentAccountId } = useAccountContext();
  const { showToast } = useToast();
  const [policy, setPolicy] = useState<ListingGrowthPolicyVM | null>(null);
  const [diagnostics, setDiagnostics] = useState<ListingDiagnosticVM[]>([]);
  const [jobs, setJobs] = useState<ListingActionJobVM[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Editable policy fields
  const [allowPolish, setAllowPolish] = useState(false);
  const [allowPriceStepDown, setAllowPriceStepDown] = useState(false);
  const [executionMode, setExecutionMode] = useState<ListingExecutionModeVM>('approval_required');
  const [windowStart, setWindowStart] = useState('09:30');
  const [windowEnd, setWindowEnd] = useState('21:30');
  const [maxPolish, setMaxPolish] = useState('15');
  const [maxReprice, setMaxReprice] = useState('5');
  const [staleDays, setStaleDays] = useState('7');
  const [stepDownPct, setStepDownPct] = useState('3');

  async function loadAccountGrowth(accId: string) {
    setLoading(true);
    try {
      const [policyRes, diagRes, jobsRes] = await Promise.all([
        api.getGrowthPolicy(accId),
        api.getGrowthDiagnostics(accId),
        api.listGrowthJobs(accId),
      ]);
      const p = policyRes.policy;
      setPolicy(p);
      setAllowPolish(p.allowPolish);
      setAllowPriceStepDown(p.allowPriceStepDown);
      setExecutionMode(p.executionMode);
      setWindowStart(p.polishWindowStart);
      setWindowEnd(p.polishWindowEnd);
      setMaxPolish(String(p.maxPolishPerDay));
      setMaxReprice(String(p.maxRepricePerDay));
      setStaleDays(String(p.staleDaysThreshold));
      setStepDownPct(String(p.stepDownPct));
      setDiagnostics(diagRes.items);
      setJobs(jobsRes.items);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '加载流量运营数据失败', tone: 'error' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!currentAccountId) {
      setPolicy(null);
      setDiagnostics([]);
      setJobs([]);
      return;
    }
    void loadAccountGrowth(currentAccountId);
  }, [currentAccountId]);

  async function handleSavePolicy(event: FormEvent) {
    event.preventDefault();
    if (!currentAccountId) return;
    setBusy(true);
    try {
      await api.saveGrowthPolicy(currentAccountId, {
        allowPolish,
        allowPriceStepDown,
        executionMode,
        polishWindowStart: windowStart,
        polishWindowEnd: windowEnd,
        maxPolishPerDay: Math.max(0, Math.min(100, Math.trunc(Number(maxPolish) || 15))),
        maxRepricePerDay: Math.max(0, Math.min(50, Math.trunc(Number(maxReprice) || 5))),
        staleDaysThreshold: Math.max(1, Math.min(180, Math.trunc(Number(staleDays) || 7))),
        stepDownPct: Math.max(1, Math.min(30, Math.trunc(Number(stepDownPct) || 3))),
      });
      showToast({ message: '低频流量运营策略已保存', tone: 'success' });
      await loadAccountGrowth(currentAccountId);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '保存失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleScanSuggestions() {
    if (!currentAccountId) return;
    setBusy(true);
    try {
      const res = await api.scanGrowthDiagnostics(currentAccountId);
      setDiagnostics(res.items);
      showToast({ message: `诊断完成，新生成 ${res.jobsCreated} 条待审批调价建议`, tone: 'success' });
      await loadAccountGrowth(currentAccountId);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '诊断失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleJobDecision(jobId: string, approve: boolean) {
    if (!currentAccountId) return;
    setBusy(true);
    try {
      const { job } = approve ? await api.approveGrowthJob(jobId) : await api.rejectGrowthJob(jobId);
      showToast({ message: approve ? `任务执行结果：${job.status}${job.errorMessage ? `（${job.errorMessage}）` : ''}` : '已驳回该建议', tone: job.status === 'failed' ? 'error' : 'info' });
      await loadAccountGrowth(currentAccountId);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '操作失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handlePolish(productId: string, dryRun: boolean) {
    if (!currentAccountId) return;
    setBusy(true);
    try {
      const { job } = await api.polishProductNow(productId, dryRun);
      showToast({ message: `${dryRun ? '演练擦亮' : '低频擦亮'}结果：${job.status}${job.errorMessage ? `（${job.errorMessage}）` : ''}`, tone: job.status === 'failed' ? 'error' : 'success' });
      await loadAccountGrowth(currentAccountId);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '擦亮失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="ops-card">
        <div className="ops-toolbar">
          <div>
            <h2>低频流量曝光运营（安全错峰擦亮 + 滞销行情阶梯调价）</h2>
            <p className="ops-muted">
              默认关闭外发且采用「人工审批制」，所有阶梯降价受绝对底价红线硬约束，遇闲鱼风控信号自动熔断 6 小时以保护主号。
            </p>
          </div>
          <SelectField
            aria-label="选择运营账号"
            value={currentAccountId ?? ''}
            onChange={(e) => void setCurrentAccountId(e.target.value)}
            options={[
              { value: '', label: '请选择账号' },
              ...accounts.map((acc) => ({ value: acc.id, label: acc.displayName })),
            ]}
          />
        </div>

        {!currentAccountId ? (
          <p className="ops-muted">请先显式选择一个闲鱼账号查看其流量运营策略与滞销诊断。</p>
        ) : loading || !policy ? (
          <p className="ops-muted">加载流量运营策略中…</p>
        ) : (
          <form className="ops-form" onSubmit={handleSavePolicy}>
            {policy.cooldownUntil && (
              <div className="ops-badge danger">
                当前处于风控熔断冷却至 {new Date(policy.cooldownUntil).toLocaleString('zh-CN', { hour12: false })}
              </div>
            )}
            <div className="ops-checks">
              <label>
                <input type="checkbox" checked={allowPolish} onChange={(e) => setAllowPolish(e.target.checked)} />
                允许低频错峰擦亮（每商品 24h 最多 1 次）
              </label>
              <label>
                <input type="checkbox" checked={allowPriceStepDown} onChange={(e) => setAllowPriceStepDown(e.target.checked)} />
                允许滞销阶梯调价（绝不低于绝对底价）
              </label>
            </div>
            <div className="ops-row">
              <SelectField
                label="执行模式"
                value={executionMode}
                onChange={(e) => setExecutionMode(e.target.value as ListingExecutionModeVM)}
                options={[
                  { value: 'approval_required', label: '人工审批制（推荐：先生成建议再确认）' },
                  { value: 'dry_run', label: '演练模式（仅记录，不调用闲鱼外发接口）' },
                  { value: 'auto', label: '低频自动错峰（仅白天时间窗慢速执行）' },
                ]}
              />
              <InputField label="滞销判定天数（默认 7 天）" type="number" min="1" max="180" value={staleDays} onChange={(e) => setStaleDays(e.target.value)} />
              <InputField label="白天擦亮开始时间 (HH:mm)" value={windowStart} onChange={(e) => setWindowStart(e.target.value)} />
              <InputField label="白天擦亮结束时间 (HH:mm)" value={windowEnd} onChange={(e) => setWindowEnd(e.target.value)} />
              <InputField label="单日最大擦亮次数" type="number" min="0" max="100" value={maxPolish} onChange={(e) => setMaxPolish(e.target.value)} />
              <InputField label="单次阶梯降价比例 (%)" type="number" min="1" max="30" value={stepDownPct} onChange={(e) => setStepDownPct(e.target.value)} />
            </div>
            <div className="ops-actions">
              <Button type="submit" variant="primary" disabled={busy}>保存安全策略</Button>
              <Button type="button" variant="default" disabled={busy} onClick={() => void handleScanSuggestions()}>
                纯本地诊断并生成待审批建议
              </Button>
            </div>
          </form>
        )}
      </div>

      {currentAccountId && (
        <>
          <div className="ops-card">
            <h2>在售商品滞销与行情诊断（{diagnostics.length}）</h2>
            {diagnostics.length === 0 ? (
              <p className="ops-muted">当前账号暂无已发布在售商品。</p>
            ) : (
              <div className="ops-table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>商品</th>
                      <th>当前价 / 底价 / 7d行情</th>
                      <th>上架天数与诊断</th>
                      <th>快捷操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diagnostics.map((d) => (
                      <tr key={d.productId}>
                        <td>
                          <strong>{d.title}</strong>
                          <div className="ops-muted">{d.goodsKind === 'virtual' ? '虚拟/卡密' : '实物/二手'}</div>
                        </td>
                        <td>
                          {fmtYuan(d.currentPriceMinor)} / {fmtYuan(d.hardFloorMinor)} / {fmtYuan(d.marketMedian7dMinor)}
                          {d.suggestedTargetPriceMinor !== undefined && (
                            <div className="ops-muted">建议降至 {fmtYuan(d.suggestedTargetPriceMinor)}</div>
                          )}
                        </td>
                        <td>
                          <span className={`ops-badge ${d.isStale || d.isOverpriced ? 'warn' : 'ok'}`}>
                            在售 {d.ageDays} 天
                          </span>
                          <div className="ops-muted">{d.diagnosisSummary}</div>
                        </td>
                        <td className="ops-actions">
                          <Button type="button" size="small" variant="default" disabled={busy} onClick={() => void handlePolish(d.productId, true)}>
                            演练擦亮
                          </Button>
                          {allowPolish && (
                            <Button type="button" size="small" variant="primary" disabled={busy} onClick={() => void handlePolish(d.productId, false)}>
                              实网擦亮
                            </Button>
                          )}
                          {d.itemUrl && (
                            <a className="btn ui-button ui-button-default ui-button-small" href={d.itemUrl} target="_blank" rel="noreferrer">
                              闲鱼直达
                            </a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="ops-card">
            <h2>调价 / 擦亮审批与执行记录（{jobs.length}）</h2>
            {jobs.length === 0 ? (
              <p className="ops-muted">暂无审批或执行任务，可点击上方「纯本地诊断并生成待审批建议」。</p>
            ) : (
              <div className="ops-table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>动作</th>
                      <th>价格变化（底价）</th>
                      <th>原因 / 结果</th>
                      <th>状态</th>
                      <th>审批</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jobs.map((j) => (
                      <tr key={j.id}>
                        <td><strong>{j.actionKind === 'polish' ? '低频擦亮' : '阶梯降价'}</strong></td>
                        <td>
                          {j.actionKind === 'price_step_down'
                            ? `${fmtYuan(j.beforePriceMinor)} → ${fmtYuan(j.targetPriceMinor)}（底价 ${fmtYuan(j.hardFloorMinor)}）`
                            : '—'}
                        </td>
                        <td>
                          <div>{j.reason}</div>
                          {j.errorMessage && <div className="ops-muted">{j.errorCode}: {j.errorMessage}</div>}
                        </td>
                        <td>
                          <span className={`ops-badge ${j.status === 'executed' || j.status === 'dry_run' ? 'ok' : j.status === 'failed' ? 'danger' : 'info'}`}>
                            {j.status}
                          </span>
                        </td>
                        <td className="ops-actions">
                          {j.status === 'suggested' && (
                            <>
                              <Button type="button" size="small" variant="primary" disabled={busy} onClick={() => void handleJobDecision(j.id, true)}>审批执行</Button>
                              <Button type="button" size="small" variant="danger" disabled={busy} onClick={() => void handleJobDecision(j.id, false)}>驳回</Button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
