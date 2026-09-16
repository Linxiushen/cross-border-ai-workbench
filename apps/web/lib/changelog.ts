/**
 * Release notes shown on /changelog.
 *
 * Keep entries newest-first. Each version groups by `kind` so the page can
 * render a colored chip per item (feature / fix / improvement / breaking).
 *
 * When you ship something user-visible, add an entry here in the same PR
 * that ships the change — the page is part of the trust surface, lagging
 * notes erode trust faster than the feature itself adds.
 */

export type ChangelogKind = 'feature' | 'fix' | 'improvement' | 'breaking';

export interface ChangelogItem {
  kind: ChangelogKind;
  title: string;
  /** Optional one-line elaboration, rendered as muted text under the title. */
  detail?: string;
  /** Optional deep link into the app or docs. */
  href?: string;
}

export interface ChangelogEntry {
  version: string;
  /** ISO YYYY-MM-DD. */
  date: string;
  /** Short headline shown next to the version number. */
  headline: string;
  items: ChangelogItem[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.20.0',
    date: '2026-06-05',
    headline: '连接更多 AI 时代的工具：外部 MCP / SSH / SSO',
    items: [
      {
        kind: 'feature',
        title: '外部 MCP 连接',
        detail: '接入第三方 MCP 服务器（streamable-HTTP），其工具自动并入对话，AI 可直接调用。',
        href: '/settings/mcp-client',
      },
      {
        kind: 'feature',
        title: 'SSH 远程命令',
        detail: '登记你的服务器后，AI 可用 ssh_run 在其上执行命令——每条命令执行前需你确认，全程审计。',
        href: '/settings/ssh',
      },
      {
        kind: 'feature',
        title: '自定义 HTTP 工具进对话',
        detail: '你在工具目录注册的 HTTP 端点，现在可被对话里的 AI 直接调用。',
        href: '/tool-catalog/custom',
      },
      {
        kind: 'feature',
        title: '企业单点登录（OIDC SSO）',
        detail: '配置 OIDC IdP 后，可用企业账号登录。',
        href: '/settings/sso',
      },
      {
        kind: 'feature',
        title: '对话记录可删除',
        detail: '鼠标移到左侧对话上，点 🗑 即可删除（不可恢复）。',
        href: '/chat',
      },
    ],
  },
  {
    version: '0.19.0',
    date: '2026-06-04',
    headline: '品类调研模块 + 文件上传增强',
    items: [
      {
        kind: 'feature',
        title: '品类调研（市场调研 Agent）',
        detail: '采集 → 合并 → 富化 → 分析，产出趋势 / 品牌集中度 / 竞品报告。',
        href: '/category-research',
      },
      {
        kind: 'improvement',
        title: '上传支持更多格式 + 整个文件夹',
        detail: 'Excel / Word / PDF / CSV 等都可上传，一次最多 60 份；AI 能真正读懂表格与文档内容。',
        href: '/chat',
      },
      {
        kind: 'fix',
        title: '修复文件上传若干问题',
        detail: '解决「选得了传不了」的类型限制；规范化 MIME 识别。',
      },
      {
        kind: 'improvement',
        title: '回答更准、更抗幻觉',
        detail: '强化数据可信度协议：不编造数字，区分实时 / 估算 / 演示数据。',
      },
    ],
  },
  {
    version: '0.18.0',
    date: '2026-05-28',
    headline: '公开 Help Center / Status 页 + 全新 changelog 时间线',
    items: [
      {
        kind: 'feature',
        title: 'Help Center 上线',
        detail: '6 篇精选文档，覆盖快速开始、计费、集成、安全、排错。',
        href: '/help',
      },
      {
        kind: 'feature',
        title: '公开状态页',
        detail: '24h 滚动 uptime + 事件时间线，无需登录可查。',
        href: '/status',
      },
      {
        kind: 'improvement',
        title: '审计日志增强',
        detail: '新增 marketplace.publish / marketplace.install 两个 action。',
      },
    ],
  },
  {
    version: '0.17.2',
    date: '2026-05-21',
    headline: 'ProfitPulse 异常检测算法升级',
    items: [
      {
        kind: 'improvement',
        title: '利润异常更准',
        detail: '从 z-score 切到 STL 残差，假阳性下降约 38%。',
      },
      {
        kind: 'fix',
        title: '导入 CSV 编码识别',
        detail: '修复 BOM-less UTF-8 被误判为 GBK 导致中文乱码。',
      },
      {
        kind: 'fix',
        title: 'Workflow 编辑器在 Safari 17 下卡顿',
        detail: '迁移到原生 Custom Element 渲染，CPU 占用降低 60%。',
      },
    ],
  },
  {
    version: '0.17.0',
    date: '2026-05-08',
    headline: 'Custom MCP 工具 + Tool Catalog 调试器',
    items: [
      {
        kind: 'feature',
        title: 'Custom MCP 工具上架',
        detail: '租户可以注册自家 HTTP / WebSocket MCP 工具，Agent 自动可用。',
        href: '/tool-catalog',
      },
      {
        kind: 'feature',
        title: 'Tool Catalog 在线调试器',
        detail: '在浏览器里就能用 schema-driven form 触发任意工具，便于排错。',
      },
      {
        kind: 'breaking',
        title: '/mcp/discovery 字段改名',
        detail: '`endpoint` 重命名为 `transport_url`，旧字段保留 30 天后移除。',
      },
    ],
  },
];

/** Helper: flattened list of all items with version + date — used for search. */
export function flattenChangelog(): Array<
  ChangelogItem & { version: string; date: string }
> {
  return CHANGELOG.flatMap((e) =>
    e.items.map((i) => ({ ...i, version: e.version, date: e.date })),
  );
}

export const CHANGELOG_KIND_LABEL: Record<ChangelogKind, { zh: string; en: string }> = {
  feature: { zh: '新增', en: 'New' },
  fix: { zh: '修复', en: 'Fix' },
  improvement: { zh: '优化', en: 'Improved' },
  breaking: { zh: '破坏性', en: 'Breaking' },
};

export const CHANGELOG_KIND_CHIP: Record<ChangelogKind, string> = {
  feature: 'bg-claude-orange/10 text-claude-orange border-claude-orange/30',
  fix: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  improvement: 'bg-sky-50 text-sky-700 border-sky-200',
  breaking: 'bg-rose-50 text-rose-700 border-rose-200',
};
