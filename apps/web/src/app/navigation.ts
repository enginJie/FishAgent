export type PageKey =
  | 'dashboard'
  | 'workspace'
  | 'accounts'
  | 'messages'
  | 'products'
  | 'coupons'
  | 'orders'
  | 'market'
  | 'ops'
  | 'agent-dynamics'
  | 'settings';

export interface NavItem {
  key: PageKey;
  label: string;
  sub: string;
  icon: string;
}

/** Primary navigation for the first operational console release. */
export const navItems: NavItem[] = [
  { key: 'dashboard', label: '仪表盘', sub: '数据概览', icon: 'grid' },
  { key: 'workspace', label: 'Workspace', sub: 'Agent 工作台', icon: 'message' },
  { key: 'accounts', label: '账号管理', sub: '登录与状态', icon: 'user' },
  { key: 'messages', label: '在线聊天', sub: '会话与回复', icon: 'inbox' },
  { key: 'products', label: '商品管理', sub: '商品与发布', icon: 'box' },
  { key: 'coupons', label: '卡券管理', sub: '交付配置与生成', icon: 'ticket' },
  { key: 'orders', label: '订单管理', sub: '交易与发货', icon: 'cart' },
  { key: 'market', label: '选品与盯盘', sub: '历史价与捡漏', icon: 'radar' },
  { key: 'ops', label: '经营中心', sub: '风控底价与账本', icon: 'shield' },
  { key: 'agent-dynamics', label: 'Agent 动态', sub: '运行监控', icon: 'activity' },
  { key: 'settings', label: '设置', sub: '策略与凭证', icon: 'gear' },
];

/** URL skeleton retained while the prototype still switches pages in memory. */
export function pathForPage(page: PageKey): `/${PageKey}` {
  return `/${page}`;
}
