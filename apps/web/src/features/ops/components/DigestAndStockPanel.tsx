import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';
import { useToast } from '../../../shared/ui/ToastProvider';
import type { OpsApi } from '../api';
import type { CouponStockStatusVM, DigestCadenceVM, DigestRunVM, DigestScheduleVM } from '../types';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function DigestAndStockPanel({ api }: { api: OpsApi }) {
  const { showToast } = useToast();
  const [schedules, setSchedules] = useState<DigestScheduleVM[]>([]);
  const [runs, setRuns] = useState<DigestRunVM[]>([]);
  const [stockItems, setStockItems] = useState<CouponStockStatusVM[]>([]);
  const [previewMd, setPreviewMd] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // New schedule form
  const [name, setName] = useState('每日晚间经营日报');
  const [cadence, setCadence] = useState<DigestCadenceVM>('daily');
  const [sendHour, setSendHour] = useState('21');
  const [sendMinute, setSendMinute] = useState('30');
  const [weekday, setWeekday] = useState('1');
  const [staleDays, setStaleDays] = useState('14');
  const [lowStockThreshold, setLowStockThreshold] = useState('5');

  async function loadAll() {
    setLoading(true);
    try {
      const [schedRes, runRes, stockRes] = await Promise.all([
        api.listDigestSchedules(),
        api.listDigestRuns(10),
        api.listStockAlerts(),
      ]);
      setSchedules(schedRes.items);
      setRuns(runRes.items);
      setStockItems(stockRes.items);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '加载简报与库存预警失败', tone: 'error' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleCreateSchedule(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.createDigestSchedule({
        name: name.trim(),
        cadence,
        sendHour: Math.max(0, Math.min(23, Math.trunc(Number(sendHour) || 21))),
        sendMinute: Math.max(0, Math.min(59, Math.trunc(Number(sendMinute) || 0))),
        weekday: cadence === 'weekly' ? Math.max(0, Math.min(6, Math.trunc(Number(weekday) || 1))) : undefined,
        timezone: 'Asia/Shanghai',
        staleDaysThreshold: Math.max(1, Math.trunc(Number(staleDays) || 14)),
        lowStockThreshold: Math.max(0, Math.trunc(Number(lowStockThreshold) || 5)),
        enabled: true,
      });
      showToast({ message: '定时经营简报日程已创建', tone: 'success' });
      await loadAll();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '创建日程失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handlePreview() {
    setBusy(true);
    try {
      const res = await api.previewDigest({ windowHours: 24 });
      setPreviewMd(res.markdownBody);
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '预览失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSendNow(scheduleId?: string) {
    setBusy(true);
    try {
      const { run } = await api.sendDigestNow({ scheduleId, windowHours: 24 });
      setPreviewMd(run.markdownBody);
      showToast({ message: `经营简报已推送（进入 ${run.deliveryCount} 条通知投递）`, tone: 'success' });
      await loadAll();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '推送失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckStock() {
    setBusy(true);
    try {
      const res = await api.checkStockAlerts();
      setStockItems(res.lowStockBatches.length > 0 ? (await api.listStockAlerts()).items : stockItems);
      showToast({ message: `已巡检 ${res.checked} 个卡密批次，低库存 ${res.lowStockBatches.length} 个，触发告警 ${res.alerted} 条`, tone: 'info' });
      await loadAll();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : '巡检失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="ops-grid">
        <div className="ops-card">
          <h2>新增微信定时经营简报</h2>
          <p className="ops-muted">
            纯本地数据聚合（零闲鱼外发请求），按设定时间自动推送至「设置 → 通知渠道」中订阅了 <code>ops.daily_digest</code> 的微工作台或 Hermes 收件箱。
          </p>
          <form className="ops-form" onSubmit={handleCreateSchedule}>
            <InputField label="日程名称" value={name} onChange={(e) => setName(e.target.value)} required />
            <div className="ops-row">
              <SelectField
                label="推送频率"
                value={cadence}
                onChange={(e) => setCadence(e.target.value as DigestCadenceVM)}
                options={[
                  { value: 'daily', label: '每天（日报 · 近 24h）' },
                  { value: 'weekly', label: '每周（周报 · 近 7 天）' },
                ]}
              />
              {cadence === 'weekly' && (
                <SelectField
                  label="每周几发送"
                  value={weekday}
                  onChange={(e) => setWeekday(e.target.value)}
                  options={[
                    { value: '1', label: '周一' },
                    { value: '2', label: '周二' },
                    { value: '3', label: '周三' },
                    { value: '4', label: '周四' },
                    { value: '5', label: '周五' },
                    { value: '6', label: '周六' },
                    { value: '0', label: '周日' },
                  ]}
                />
              )}
            </div>
            <div className="ops-row">
              <InputField label="小时（0-23，北京时间）" type="number" min="0" max="23" value={sendHour} onChange={(e) => setSendHour(e.target.value)} />
              <InputField label="分钟（0-59）" type="number" min="0" max="59" value={sendMinute} onChange={(e) => setSendMinute(e.target.value)} />
            </div>
            <div className="ops-row">
              <InputField label="实物滞销提醒天数" type="number" min="1" max="365" value={staleDays} onChange={(e) => setStaleDays(e.target.value)} />
              <InputField label="卡密默认低库存张数" type="number" min="0" max="10000" value={lowStockThreshold} onChange={(e) => setLowStockThreshold(e.target.value)} />
            </div>
            <div className="ops-actions">
              <Button type="submit" variant="primary" disabled={busy}>保存定时日程</Button>
              <Button type="button" variant="default" disabled={busy} onClick={() => void handlePreview()}>即时预览 24h 日报</Button>
              <Button type="button" variant="default" disabled={busy} onClick={() => void handleSendNow()}>立即推一次微信</Button>
            </div>
          </form>
        </div>

        <div className="ops-card">
          <h2>已配置日程（{schedules.length}）</h2>
          {loading ? (
            <p className="ops-muted">加载中…</p>
          ) : schedules.length === 0 ? (
            <p className="ops-muted">尚未创建定时经营简报，可在左侧一键新建每日早/晚报。</p>
          ) : (
            <div className="ops-table-wrap">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>时间（北京）</th>
                    <th>下次推送</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {schedules.map((s) => (
                    <tr key={s.id}>
                      <td><strong>{s.name}</strong></td>
                      <td>{s.cadence === 'weekly' ? `每周(${s.weekday ?? 1}) ` : '每天 '}{pad2(s.sendHour)}:{pad2(s.sendMinute)}</td>
                      <td className="ops-muted">{s.nextRunAt ? new Date(s.nextRunAt).toLocaleString('zh-CN', { hour12: false }) : '—'}</td>
                      <td><span className={`ops-badge ${s.enabled ? 'ok' : 'warn'}`}>{s.enabled ? '启用' : '暂停'}</span></td>
                      <td className="ops-actions">
                        <Button type="button" size="small" variant="default" onClick={() => void handleSendNow(s.id)}>立即推送</Button>
                        <Button
                          type="button"
                          size="small"
                          variant="default"
                          onClick={() => void api.updateDigestSchedule(s.id, { enabled: !s.enabled }).then(loadAll)}
                        >
                          {s.enabled ? '暂停' : '启用'}
                        </Button>
                        <Button
                          type="button"
                          size="small"
                          variant="danger"
                          onClick={() => void api.deleteDigestSchedule(s.id).then(loadAll)}
                        >
                          删除
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {previewMd && (
            <div style={{ marginTop: 8 }}>
              <div className="ops-muted" style={{ marginBottom: 4 }}>最新简报预览：</div>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: '#f8fafc', padding: 12, borderRadius: 8, border: '1px solid #e2e8f0', margin: 0 }}>
                {previewMd}
              </pre>
            </div>
          )}

          {runs.length > 0 && (
            <div className="ops-muted">
              最近推送记录：{runs.slice(0, 3).map((r) => `${new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false })}（投递 ${r.deliveryCount}）`).join(' ｜ ')}
            </div>
          )}
        </div>
      </div>

      <div className="ops-card">
        <div className="ops-toolbar">
          <div>
            <h2>虚拟卡密库存水位与可售天数预警（{stockItems.length} 批次）</h2>
            <p className="ops-muted">自动统计每批卡密剩余量、近 7 日消耗速度与预计可售天数，跌破水位按冷却周期自动推送 <code>coupon.low_stock</code>。</p>
          </div>
          <Button type="button" variant="primary" disabled={busy} onClick={() => void handleCheckStock()}>
            立即巡检并触发低库存告警
          </Button>
        </div>

        {stockItems.length === 0 ? (
          <p className="ops-muted">当前暂无在用卡密批次。</p>
        ) : (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>卡密批次</th>
                  <th>所属账号</th>
                  <th>可用 / 总数</th>
                  <th>近7日消耗 / 预计可售</th>
                  <th>预警阈值</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {stockItems.map((item) => (
                  <tr key={item.batchId}>
                    <td><strong>{item.label}</strong></td>
                    <td>{item.accountName}</td>
                    <td><strong>{item.availableCount}</strong> / {item.totalCount}</td>
                    <td>{item.consumedLast7d} 张（日均 {item.dailyBurnRate}）{item.estimatedDaysLeft !== undefined ? ` · 约 ${item.estimatedDaysLeft} 天` : ''}</td>
                    <td>≤ {item.lowStockThreshold} 张 / ≤ {item.lowDaysThreshold} 天</td>
                    <td>
                      {item.isLowStock ? (
                        <span className="ops-badge danger">{item.alertReason ?? '低库存预警'}</span>
                      ) : (
                        <span className="ops-badge ok">库存充足</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
