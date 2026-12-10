import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { useToast } from '../../../shared/ui/ToastProvider';
import { API_KEY_SCOPE_OPTIONS, type ApiKeyVM, type ApiKeysApi } from '../api-keys-api';
import './settings-extensions.css';

const PRESETS: Array<{ label: string; scopes: string[] }> = [
  {
    label: 'Hermes 微信助手（推荐）',
    scopes: ['accounts:read', 'analytics:read', 'products:read', 'orders:read', 'messages:read', 'notifications:read', 'notifications:write', 'market:read', 'market:write'],
  },
  {
    label: '只读监控',
    scopes: ['accounts:read', 'analytics:read', 'products:read', 'orders:read', 'notifications:read', 'market:read'],
  },
  {
    label: '全功能运营',
    scopes: API_KEY_SCOPE_OPTIONS.map((item) => item.value),
  },
];

function formatDateTime(value?: string): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString('zh-CN', { hour12: false }) : value;
}

function buildHermesYamlSnippet(secret: string): string {
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://127.0.0.1:8080';
  return [
    'mcp_servers:',
    '  fishagent:',
    `    url: "${origin}/mcp"`,
    '    headers:',
    `      Authorization: "Bearer ${secret}"`,
  ].join('\n');
}

export function ApiKeysPanel({ api, accounts }: { api: ApiKeysApi; accounts: Array<{ id: string; displayName?: string; sellerRef?: string }> }) {
  const [items, setItems] = useState<ApiKeyVM[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [name, setName] = useState('Hermes Weixin Assistant');
  const [selectedScopes, setSelectedScopes] = useState<string[]>([...PRESETS[0]!.scopes]);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [rateLimitRpm, setRateLimitRpm] = useState('120');
  const [expiresInDays, setExpiresInDays] = useState('90');
  const [createdSecret, setCreatedSecret] = useState<{ secret: string; name: string; keyPrefix: string } | null>(null);
  const { showToast } = useToast();

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const result = await api.list();
      setItems(result.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 API Key 列表失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [api]);

  function toggleScope(scope: string) {
    setSelectedScopes((current) => (current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]));
  }

  function toggleAccount(accountId: string) {
    setSelectedAccountIds((current) => (current.includes(accountId) ? current.filter((item) => item !== accountId) : [...current, accountId]));
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      showToast({ id: 'api-key-feedback', tone: 'error', message: '请填写 API Key 名称' });
      return;
    }
    if (selectedScopes.length === 0) {
      showToast({ id: 'api-key-feedback', tone: 'error', message: '请至少选择一个权限 Scope' });
      return;
    }
    setCreating(true);
    try {
      const rpm = Number(rateLimitRpm);
      const days = expiresInDays.trim() ? Number(expiresInDays) : undefined;
      const result = await api.create({
        name: name.trim(),
        scopes: selectedScopes,
        ...(selectedAccountIds.length > 0 ? { accountIds: selectedAccountIds } : {}),
        rateLimitRpm: Number.isFinite(rpm) ? Math.trunc(rpm) : 120,
        ...(days && Number.isFinite(days) ? { expiresInDays: Math.trunc(days) } : {}),
      });
      setItems((current) => [result.apiKey, ...current]);
      setCreatedSecret({ secret: result.secret, name: result.apiKey.name, keyPrefix: result.apiKey.keyPrefix });
      showToast({ id: 'api-key-feedback', tone: 'success', message: 'API Key 已创建，请立即保存明文密钥' });
    } catch (err) {
      showToast({ id: 'api-key-feedback', tone: 'error', message: err instanceof Error ? err.message : '创建 API Key 失败' });
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(item: ApiKeyVM) {
    if (!window.confirm(`确认吊销 API Key「${item.name}」（${item.keyPrefix}）？吊销后立即失效且不可恢复。`)) return;
    setBusyId(item.id);
    try {
      const result = await api.revoke(item.id);
      setItems((current) => current.map((row) => (row.id === item.id ? result.apiKey : row)));
      showToast({ id: 'api-key-feedback', tone: 'success', message: 'API Key 已吊销' });
    } catch (err) {
      showToast({ id: 'api-key-feedback', tone: 'error', message: err instanceof Error ? err.message : '吊销失败' });
    } finally {
      setBusyId(null);
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast({ id: 'api-key-copy', tone: 'success', message: `${label}已复制到剪贴板` });
    } catch {
      showToast({ id: 'api-key-copy', tone: 'error', message: '复制失败，请手动选中复制' });
    }
  }

  return (
    <div className="settings-content" data-api-keys-panel>
      <article className="card panel settings-hero">
        <div>
          <p className="eyebrow">Open API &amp; MCP Auth</p>
          <h2>开放 API 与 MCP 密钥</h2>
          <p>用于外部脚本、自动化流或 Hermes MCP Client 通过 <code>Authorization: Bearer</code> 鉴权访问。密钥明文仅创建时展示一次，数据库仅保存哈希。</p>
        </div>
        <a className="settings-scope-chip settings-link-chip" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">OpenAPI 3.1 规范</a>
      </article>

      {createdSecret && (
        <article className="card panel ext-secret-banner" data-testid="api-key-secret-banner" role="status">
          <div className="panel-head">
            <div>
              <h2>新密钥已生成：{createdSecret.name}</h2>
              <p>请立即复制保存，关闭此提示后将无法再次查看完整明文密钥。</p>
            </div>
            <Button variant="ghost" type="button" onClick={() => setCreatedSecret(null)}>我已保存</Button>
          </div>
          <div className="ext-code-row">
            <code data-testid="api-key-plaintext">{createdSecret.secret}</code>
            <Button variant="primary" type="button" onClick={() => void copyText(createdSecret.secret, 'API Key')}>复制密钥</Button>
          </div>
          <div className="ext-hermes-snippet">
            <div className="ext-snippet-head">
              <strong>Hermes `~/.hermes/config.yaml` 接入片段（VS-2 MCP 端点就绪后直接可用）</strong>
              <Button variant="ghost" type="button" onClick={() => void copyText(buildHermesYamlSnippet(createdSecret.secret), 'Hermes YAML 配置')}>复制配置</Button>
            </div>
            <pre>{buildHermesYamlSnippet(createdSecret.secret)}</pre>
          </div>
        </article>
      )}

      <article className="card panel">
        <div className="panel-head">
          <div>
            <h2>新建开放 API Key</h2>
            <p>支持细粒度权限 Scope、可选限定到指定闲鱼账号及独立 RPM 限流。</p>
          </div>
          <div className="ext-preset-bar">
            {PRESETS.map((preset) => (
              <Button key={preset.label} variant="ghost" type="button" onClick={() => setSelectedScopes([...preset.scopes])}>
                {preset.label}
              </Button>
            ))}
          </div>
        </div>
        <form className="ext-form" onSubmit={(event) => void handleCreate(event)}>
          <div className="settings-form-grid">
            <InputField label="密钥名称" required value={name} onChange={(event) => setName(event.target.value)} placeholder="如：Hermes 微信助手" />
            <InputField label="限流（次 / 分钟）" type="number" min={10} max={1200} value={rateLimitRpm} onChange={(event) => setRateLimitRpm(event.target.value)} />
            <InputField label="有效期（天，留空永不过期）" type="number" min={1} max={3650} value={expiresInDays} onChange={(event) => setExpiresInDays(event.target.value)} placeholder="90" />
          </div>

          <div className="ext-field-group">
            <span className="ext-group-label">权限 Scope（已选 {selectedScopes.length} 项）</span>
            <div className="ext-chip-grid">
              {API_KEY_SCOPE_OPTIONS.map((scope) => {
                const checked = selectedScopes.includes(scope.value);
                return (
                  <label key={scope.value} className={`ext-check-chip${checked ? ' is-checked' : ''}`}>
                    <input type="checkbox" checked={checked} onChange={() => toggleScope(scope.value)} />
                    <span>{scope.label}</span>
                    <small>{scope.value}</small>
                  </label>
                );
              })}
            </div>
          </div>

          {accounts.length > 0 && (
            <div className="ext-field-group">
              <span className="ext-group-label">限定闲鱼账号（不选则继承当前用户的全部授权账号）</span>
              <div className="ext-chip-grid">
                {accounts.map((account) => {
                  const checked = selectedAccountIds.includes(account.id);
                  return (
                    <label key={account.id} className={`ext-check-chip${checked ? ' is-checked' : ''}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleAccount(account.id)} />
                      <span>{account.displayName || account.sellerRef || account.id.slice(0, 8)}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="ext-form-actions">
            <Button variant="primary" type="submit" disabled={creating}>{creating ? '生成中…' : '创建 API Key'}</Button>
          </div>
        </form>
      </article>

      <article className="card panel credential-list-card">
        <div className="panel-head">
          <div>
            <h2>已有 API Key</h2>
            <p>共 {items.length} 个密钥 · 邀请码停用或到期时对应用户的 API Key 会同步失效。</p>
          </div>
          <Button variant="ghost" type="button" disabled={loading} onClick={() => void load()}>{loading ? '刷新中…' : '刷新'}</Button>
        </div>

        {error && <div className="settings-state error" role="alert"><strong>{error}</strong><Button variant="ghost" type="button" onClick={() => void load()}>重试</Button></div>}
        {!error && loading && <div className="settings-state loading"><span className="settings-spinner" />正在读取 API Key…</div>}
        {!error && !loading && items.length === 0 && (
          <div className="settings-state empty">
            <strong>还没有开放 API Key</strong>
            <span>在上方创建密钥即可让外部脚本或 Hermes Agent 接入 FishAgent。</span>
          </div>
        )}
        {!error && !loading && items.length > 0 && (
          <div className="credential-list">
            {items.map((item) => (
              <div key={item.id} className="credential-row" data-api-key-row={item.id}>
                <div className="credential-mark">K</div>
                <div className="credential-main">
                  <div className="credential-title">
                    <strong>{item.name}</strong>
                    <span className={`status-pill ${item.status === 'active' ? 'ok' : 'danger'}`}>{item.status === 'active' ? '生效中' : '已吊销'}</span>
                  </div>
                  <div className="credential-meta">
                    <span>前缀 {item.keyPrefix}…</span>
                    <span>{item.scopes.length} 项权限</span>
                    <span>{item.rateLimitRpm} RPM</span>
                    <span>账号：{item.accountIds?.length ? `限定 ${item.accountIds.length} 个` : '全部授权账号'}</span>
                    <span>到期：{item.expiresAt ? formatDateTime(item.expiresAt) : '永不过期'}</span>
                    <span>最近使用：{formatDateTime(item.lastUsedAt)}</span>
                  </div>
                  <div className="ext-tag-row">
                    {item.scopes.map((scope) => <span key={scope} className="ext-scope-tag">{scope}</span>)}
                  </div>
                </div>
                <div className="credential-actions">
                  <Button variant="danger" type="button" disabled={item.status !== 'active' || busyId === item.id} onClick={() => void handleRevoke(item)}>
                    {busyId === item.id ? '吊销中…' : '吊销'}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </article>
    </div>
  );
}
