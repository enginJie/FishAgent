import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockApiKeysApi } from '../api-keys-api';
import { createMockNotificationsApi } from '../notifications-api';

const settingsPageSource = readFileSync(fileURLToPath(new URL('./SettingsPage.tsx', import.meta.url)), 'utf8');
const apiKeysPanelSource = readFileSync(fileURLToPath(new URL('./ApiKeysPanel.tsx', import.meta.url)), 'utf8');
const notificationsPanelSource = readFileSync(fileURLToPath(new URL('./NotificationChannelsPanel.tsx', import.meta.url)), 'utf8');

describe('VS-1 Settings extensions (API Keys & WeChat/Hermes Notifications)', () => {
  it('wires notifications and apiKeys tabs in SettingsPage without truncating mobile bottom nav', () => {
    expect(settingsPageSource).toContain("id: 'notifications'");
    expect(settingsPageSource).toContain("id: 'apiKeys'");
    expect(settingsPageSource).not.toContain('.slice(0, 4)');
  });

  it('ApiKeysPanel renders Hermes YAML snippet and one-time plaintext warning', () => {
    expect(apiKeysPanelSource).toContain('mcp_servers:');
    expect(apiKeysPanelSource).toContain('api-key-secret-banner');
    expect(apiKeysPanelSource).toContain('/api/v1/openapi.json');
  });

  it('NotificationChannelsPanel features 微工作台 and Hermes Weixin Gateway guides', () => {
    expect(notificationsPanelSource).toContain('微工作台（企业微信插件）');
    expect(notificationsPanelSource).toContain('Hermes Weixin Gateway 收件箱');
    expect(notificationsPanelSource).toContain('测试通知');
  });

  it('mock ApiKeysApi creates, updates, and revokes keys cleanly', async () => {
    const api = createMockApiKeysApi();
    const created = await api.create({ name: 'Hermes', scopes: ['accounts:read', 'notifications:read'] });
    expect(created.secret.startsWith(created.apiKey.keyPrefix)).toBe(true);
    expect((await api.list()).items).toHaveLength(1);
    const revoked = await api.revoke(created.apiKey.id);
    expect(revoked.apiKey.status).toBe('revoked');
  });

  it('mock NotificationsApi creates wecom_app and hermes_inbox channels and runs test delivery', async () => {
    const api = createMockNotificationsApi();
    const { channel: wecom } = await api.createChannel({
      name: '微工作台',
      kind: 'wecom_app',
      config: { corpId: 'ww1', agentId: 1000002, toUser: '@all', msgType: 'news' },
      secret: 'secret',
      eventTypes: ['market.deal_found', 'account.risk'],
    });
    expect(wecom.hasSecret).toBe(true);
    const tested = await api.testChannel(wecom.id);
    expect(tested.result.ok).toBe(true);
    expect((await api.listDeliveries()).items).toHaveLength(1);
  });
});
