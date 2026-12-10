import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';
import { useToast } from '../../../shared/ui/ToastProvider';
import {
  NOTIFICATION_EVENT_OPTIONS,
  type NotificationChannelKindVM,
  type NotificationChannelVM,
  type NotificationDeliveryVM,
  type NotificationsApi,
} from '../notifications-api';
import './settings-extensions.css';

const DEFAULT_EVENTS = NOTIFICATION_EVENT_OPTIONS.map((item) => item.value);

const CHANNEL_KIND_META: Record<NotificationChannelKindVM, { title: string; badge: string; desc: string }> = {
  wecom_app: {
    title: '微工作台（企业微信插件）',
    badge: '个人微信秒推主通道',
    desc: '个人微信扫码关注企业微信「微工作台」后，无需安装企业微信 App 即可原生秒收带主图、折价率与直达链接的图文卡片。',
  },
  hermes_inbox: {
    title: 'Hermes Weixin Gateway 收件箱',
    badge: 'MCP 双向交互',
    desc: '将低价命中与高优告警写入待消费队列，供 Hermes 通过 MCP 拉取推送至个人微信并支持自然语言对话跟进。',
  },
  webhook: {
    title: '签名 Webhook（可选）',
    badge: '通用事件总线',
    desc: '事件产生后 1 秒内以 HMAC-SHA256 签名 POST 至本机 Hermes 桥接服务、n8n 或自建系统。',
  },
};

function statusBadge(status: NotificationDeliveryVM['status']): { label: string; tone: 'ok' | 'warn' | 'danger' | 'info' } {
  if (status === 'sent') return { label: '已发送', tone: 'ok' };
  if (status === 'consumed') return { label: 'Hermes 已消费', tone: 'ok' };
  if (status === 'pending' || status === 'processing') return { label: '待投递/待拉取', tone: 'info' };
  if (status === 'suppressed') return { label: '静默跳过', tone: 'warn' };
  return { label: '发送失败', tone: 'danger' };
}

function formatDateTime(value?: string): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString('zh-CN', { hour12: false }) : value;
}

export function NotificationChannelsPanel({ api }: { api: NotificationsApi }) {
  const [channels, setChannels] = useState<NotificationChannelVM[]>([]);
  const [deliveries, setDeliveries] = useState<NotificationDeliveryVM[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [kind, setKind] = useState<NotificationChannelKindVM>('wecom_app');
  const [name, setName] = useState('个人微信 · 微工作台');
  const [corpId, setCorpId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [toUser, setToUser] = useState('@all');
  const [msgType, setMsgType] = useState<'news' | 'textcard' | 'markdown' | 'text'>('news');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(true);
  const [secret, setSecret] = useState('');
  const [eventTypes, setEventTypes] = useState<string[]>([...DEFAULT_EVENTS]);
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietStart, setQuietStart] = useState('23:30');
  const [quietEnd, setQuietEnd] = useState('07:30');
  const { showToast } = useToast();

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [channelResult, deliveryResult] = await Promise.all([api.listChannels(), api.listDeliveries(30)]);
      setChannels(channelResult.items);
      setDeliveries(deliveryResult.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取通知渠道失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [api]);

  function selectNewKind(nextKind: NotificationChannelKindVM) {
    setEditingId(null);
    setKind(nextKind);
    setSecret('');
    setName(nextKind === 'wecom_app' ? '个人微信 · 微工作台' : nextKind === 'hermes_inbox' ? 'Hermes 微信收件箱' : 'Hermes / 自动化 Webhook');
    setEventTypes([...DEFAULT_EVENTS]);
  }

  function startEdit(channel: NotificationChannelVM) {
    setEditingId(channel.id);
    setKind(channel.kind);
    setName(channel.name);
    setSecret('');
    setEventTypes([...channel.eventTypes]);
    setQuietEnabled(Boolean(channel.quietHours));
    setQuietStart(channel.quietHours?.start ?? '23:30');
    setQuietEnd(channel.quietHours?.end ?? '07:30');
    if (channel.kind === 'wecom_app') {
      setCorpId(String(channel.config.corpId ?? ''));
      setAgentId(String(channel.config.agentId ?? ''));
      setToUser(String(channel.config.toUser ?? '@all'));
      setMsgType((String(channel.config.msgType ?? 'news') as 'news' | 'textcard' | 'markdown' | 'text'));
    } else if (channel.kind === 'webhook') {
      setWebhookUrl(String(channel.config.url ?? ''));
      setAllowPrivateNetwork(channel.config.allowPrivateNetwork === true);
    }
  }

  function toggleEventType(value: string) {
    setEventTypes((current) => (current.includes(value) ? current.filter((item) => item !== value) : [...current, value]));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      showToast({ id: 'notify-feedback', tone: 'error', message: '请填写通知渠道名称' });
      return;
    }
    if (eventTypes.length === 0) {
      showToast({ id: 'notify-feedback', tone: 'error', message: '请至少勾选一个订阅事件' });
      return;
    }
    const config: Record<string, unknown> = kind === 'wecom_app'
      ? { corpId: corpId.trim(), agentId: Number(agentId), toUser: toUser.trim() || '@all', msgType }
      : kind === 'webhook'
        ? { url: webhookUrl.trim(), timeoutMs: 10000, allowPrivateNetwork }
        : { label: 'Hermes Weixin Gateway' };
    const quietHours = quietEnabled
      ? { timezone: 'Asia/Shanghai', start: quietStart, end: quietEnd, bypassSeverities: ['critical' as const] }
      : null;

    setSaving(true);
    try {
      if (editingId) {
        await api.updateChannel({
          channelId: editingId,
          name: name.trim(),
          config,
          ...(secret.trim() ? { secret: secret.trim() } : {}),
          eventTypes,
          quietHours,
        });
        showToast({ id: 'notify-feedback', tone: 'success', message: '通知渠道已更新' });
      } else {
        await api.createChannel({
          name: name.trim(),
          kind,
          enabled: true,
          config,
          ...(secret.trim() ? { secret: secret.trim() } : {}),
          eventTypes,
          ...(quietHours ? { quietHours } : {}),
        });
        showToast({ id: 'notify-feedback', tone: 'success', message: '通知渠道已创建' });
      }
      setEditingId(null);
      setSecret('');
      await loadAll();
    } catch (err) {
      showToast({ id: 'notify-feedback', tone: 'error', message: err instanceof Error ? err.message : '保存通知渠道失败' });
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(channel: NotificationChannelVM) {
    setBusyId(channel.id);
    try {
      const outcome = await api.testChannel(channel.id);
      if (outcome.result.ok) {
        showToast({
          id: 'notify-feedback',
          tone: 'success',
          message: channel.kind === 'hermes_inbox' ? '测试事件已写入 Hermes 收件箱，等待 MCP 拉取' : '测试通知发送成功，请在个人微信查收',
        });
      } else {
        showToast({
          id: 'notify-feedback',
          tone: 'error',
          message: outcome.result.errorMessage ?? outcome.result.errorCode ?? '测试通知发送失败',
        });
      }
      await loadAll();
    } catch (err) {
      showToast({ id: 'notify-feedback', tone: 'error', message: err instanceof Error ? err.message : '发送测试通知失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(channel: NotificationChannelVM) {
    setBusyId(channel.id);
    try {
      await api.updateChannel({ channelId: channel.id, enabled: !channel.enabled });
      showToast({ id: 'notify-feedback', tone: 'success', message: channel.enabled ? '渠道已暂停' : '渠道已启用' });
      await loadAll();
    } catch (err) {
      showToast({ id: 'notify-feedback', tone: 'error', message: err instanceof Error ? err.message : '切换状态失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(channel: NotificationChannelVM) {
    if (!window.confirm(`确认删除通知渠道「${channel.name}」及其投递记录？`)) return;
    setBusyId(channel.id);
    try {
      await api.deleteChannel(channel.id);
      if (editingId === channel.id) setEditingId(null);
      showToast({ id: 'notify-feedback', tone: 'success', message: '通知渠道已删除' });
      await loadAll();
    } catch (err) {
      showToast({ id: 'notify-feedback', tone: 'error', message: err instanceof Error ? err.message : '删除失败' });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="settings-content" data-notifications-panel>
      <article className="card panel settings-hero">
        <div>
          <p className="eyebrow">WeChat &amp; Hermes Notifications</p>
          <h2>微信与事件通知中心</h2>
          <p>双通道协同：<strong>微工作台</strong>负责个人微信秒级图文直达，<strong>Hermes Weixin Gateway</strong> 通过收件箱与 MCP 负责微信对话式查价、改规则与人工审批。</p>
        </div>
      </article>

      <div className="ext-channel-cards">
        {(['wecom_app', 'hermes_inbox', 'webhook'] as const).map((itemKind) => {
          const meta = CHANNEL_KIND_META[itemKind];
          const active = !editingId && kind === itemKind;
          return (
            <button
              key={itemKind}
              type="button"
              className={`card ext-channel-guide${active ? ' is-selected' : ''}`}
              onClick={() => selectNewKind(itemKind)}
            >
              <div className="ext-guide-head">
                <strong>{meta.title}</strong>
                <span className="status-pill info">{meta.badge}</span>
              </div>
              <p>{meta.desc}</p>
            </button>
          );
        })}
      </div>

      <article className="card panel">
        <div className="panel-head">
          <div>
            <h2>{editingId ? `编辑渠道 · ${CHANNEL_KIND_META[kind].title}` : `新增渠道 · ${CHANNEL_KIND_META[kind].title}`}</h2>
            <p>密钥类字段使用 AES 加密落库，保存后永不向前端明文回显。</p>
          </div>
          {editingId && <Button variant="ghost" type="button" onClick={() => selectNewKind(kind)}>取消编辑</Button>}
        </div>

        <form className="ext-form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="settings-form-grid">
            <InputField label="渠道名称" required value={name} onChange={(event) => setName(event.target.value)} placeholder="如：个人微信 · 微工作台" />

            {kind === 'wecom_app' && (
              <>
                <InputField label="企业 ID (corpId)" required value={corpId} onChange={(event) => setCorpId(event.target.value)} placeholder="wwxxxxxxxxxxxxxxxx" />
                <InputField label="应用 AgentId" required type="number" min={1} value={agentId} onChange={(event) => setAgentId(event.target.value)} placeholder="1000002" />
                <InputField label={editingId ? '应用 Secret（留空保持不变）' : '应用 Secret (corpSecret)'} required={!editingId} type="password" value={secret} onChange={(event) => setSecret(event.target.value)} placeholder="在企业微信管理后台自建应用页获取" />
                <InputField label="接收成员 (toUser)" value={toUser} onChange={(event) => setToUser(event.target.value)} placeholder="@all 或成员账号" />
                <SelectField
                  label="卡片样式"
                  value={msgType}
                  onChange={(event) => setMsgType(event.target.value as 'news' | 'textcard' | 'markdown' | 'text')}
                  options={[
                    { value: 'news', label: '图文卡片（news · 推荐，个人微信显示主图）' },
                    { value: 'textcard', label: '文本卡片（textcard）' },
                    { value: 'text', label: '纯文本（text）' },
                    { value: 'markdown', label: 'Markdown（仅企业微信 App 渲染）' },
                  ]}
                />
              </>
            )}

            {kind === 'webhook' && (
              <>
                <InputField label="Webhook URL" required value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} placeholder="http://127.0.0.1:8787/fishagent-hook" />
                <InputField label={editingId ? '签名密钥（留空保持不变）' : '签名密钥（可选，HMAC-SHA256）'} type="password" value={secret} onChange={(event) => setSecret(event.target.value)} placeholder="用于校验 X-FishAgent-Signature" />
                <label className="settings-checkbox full">
                  <input type="checkbox" checked={allowPrivateNetwork} onChange={(event) => setAllowPrivateNetwork(event.target.checked)} />
                  允许访问本机/内网地址（对接同机运行的 Hermes / n8n 时开启）
                </label>
              </>
            )}
          </div>

          <div className="ext-field-group">
            <span className="ext-group-label">订阅事件</span>
            <div className="ext-chip-grid">
              {NOTIFICATION_EVENT_OPTIONS.map((option) => {
                const checked = eventTypes.includes(option.value);
                return (
                  <label key={option.value} className={`ext-check-chip${checked ? ' is-checked' : ''}`}>
                    <input type="checkbox" checked={checked} onChange={() => toggleEventType(option.value)} />
                    <span>{option.label}</span>
                    <small>{option.value}</small>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="ext-quiet-row">
            <label className="settings-checkbox">
              <input type="checkbox" checked={quietEnabled} onChange={(event) => setQuietEnabled(event.target.checked)} />
              启用夜间静默时段（严重风控告警仍实时穿透）
            </label>
            {quietEnabled && (
              <div className="ext-quiet-inputs">
                <InputField label="开始时间" value={quietStart} onChange={(event) => setQuietStart(event.target.value)} placeholder="23:30" />
                <InputField label="结束时间" value={quietEnd} onChange={(event) => setQuietEnd(event.target.value)} placeholder="07:30" />
              </div>
            )}
          </div>

          <div className="ext-form-actions">
            <Button variant="primary" type="submit" disabled={saving}>{saving ? '保存中…' : editingId ? '保存修改' : '保存通知渠道'}</Button>
          </div>
        </form>
      </article>

      <article className="card panel credential-list-card">
        <div className="panel-head">
          <div>
            <h2>已配置通知渠道</h2>
            <p>共 {channels.length} 个渠道 · 支持一键发送真实测试消息验证微工作台与 Hermes 收件箱连通性。</p>
          </div>
          <Button variant="ghost" type="button" disabled={loading} onClick={() => void loadAll()}>{loading ? '刷新中…' : '刷新'}</Button>
        </div>

        {error && <div className="settings-state error" role="alert"><strong>{error}</strong><Button variant="ghost" type="button" onClick={() => void loadAll()}>重试</Button></div>}
        {!error && loading && <div className="settings-state loading"><span className="settings-spinner" />正在加载通知渠道…</div>}
        {!error && !loading && channels.length === 0 && (
          <div className="settings-state empty">
            <strong>尚未配置微信或事件通知渠道</strong>
            <span>推荐同时添加一个「微工作台」用于秒推卡片，和一个「Hermes 收件箱」用于微信对话联动。</span>
          </div>
        )}
        {!error && !loading && channels.length > 0 && (
          <div className="credential-list">
            {channels.map((channel) => (
              <div key={channel.id} className="credential-row" data-notification-channel-row={channel.id}>
                <div className="credential-mark">{channel.kind === 'wecom_app' ? '微' : channel.kind === 'hermes_inbox' ? 'H' : 'W'}</div>
                <div className="credential-main">
                  <div className="credential-title">
                    <strong>{channel.name}</strong>
                    <span className={`status-pill ${channel.enabled ? 'ok' : 'warn'}`}>{channel.enabled ? '已启用' : '已暂停'}</span>
                    <span className="status-pill info">{CHANNEL_KIND_META[channel.kind].title}</span>
                  </div>
                  <div className="credential-meta">
                    {channel.kind === 'wecom_app' && <span>Agent {String(channel.config.agentId ?? '—')} · {String(channel.config.toUser ?? '@all')}</span>}
                    {channel.kind === 'webhook' && <span>{String(channel.config.url ?? '')}</span>}
                    <span>{channel.hasSecret ? '已加密保存密钥' : '无密钥'}</span>
                    <span>订阅 {channel.eventTypes.length} 类事件</span>
                    {channel.quietHours && <span>静默 {channel.quietHours.start}–{channel.quietHours.end}</span>}
                  </div>
                </div>
                <div className="credential-actions">
                  <Button variant="primary" type="button" disabled={busyId === channel.id} onClick={() => void handleTest(channel)}>
                    {busyId === channel.id ? '测试中…' : '测试通知'}
                  </Button>
                  <Button variant="ghost" type="button" disabled={busyId === channel.id} onClick={() => startEdit(channel)}>编辑</Button>
                  <Button variant="ghost" type="button" disabled={busyId === channel.id} onClick={() => void handleToggle(channel)}>{channel.enabled ? '暂停' : '启用'}</Button>
                  <Button variant="danger" type="button" disabled={busyId === channel.id} onClick={() => void handleDelete(channel)}>删除</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </article>

      <article className="card panel credential-list-card">
        <div className="panel-head">
          <div>
            <h2>最近投递记录</h2>
            <p>展示最近 30 条微工作台、Hermes 收件箱及 Webhook 投递与重试状态。</p>
          </div>
        </div>
        {deliveries.length === 0 ? (
          <div className="settings-state empty">
            <strong>暂无投递记录</strong>
            <span>点击渠道上的「测试通知」或触发告警事件后，这里会实时记录发送结果。</span>
          </div>
        ) : (
          <div className="credential-list">
            {deliveries.map((item) => {
              const badge = statusBadge(item.status);
              return (
                <div key={item.id} className="credential-row ext-delivery-row" data-delivery-row={item.id}>
                  <div className="credential-mark">{item.severity === 'critical' ? '!' : '✓'}</div>
                  <div className="credential-main">
                    <div className="credential-title">
                      <strong>{item.title}</strong>
                      <span className={`status-pill ${badge.tone}`}>{badge.label}</span>
                    </div>
                    <div className="credential-meta">
                      <span>{item.channelName ?? item.channelId.slice(0, 8)}</span>
                      <span>{item.eventType}</span>
                      <span>尝试 {item.attemptCount} 次</span>
                      <span>{formatDateTime(item.createdAt)}</span>
                    </div>
                    {item.lastError && <p className="ext-delivery-error">{item.lastError}</p>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </article>
    </div>
  );
}
