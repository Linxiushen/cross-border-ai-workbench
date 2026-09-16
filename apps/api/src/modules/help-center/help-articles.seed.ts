/**
 * Help Center seed content.
 *
 * Articles live as plain TypeScript so they ship with the API binary and need
 * no separate filesystem mount in production. Each article is keyed by `slug`,
 * grouped by `category`, and the body is a markdown string rendered by the
 * frontend with the same renderer used by `/blog`.
 *
 * To add a new article: append an entry here, keep the slug kebab-case, and
 * choose one of the existing categories so the index groups cleanly.
 */

export type HelpCategory =
  | 'getting-started'
  | 'billing'
  | 'integrations'
  | 'security'
  | 'troubleshooting';

export interface HelpArticle {
  slug: string;
  title: string;
  category: HelpCategory;
  /** One-line teaser shown on the index page. */
  summary: string;
  /** Markdown body. Code fences and headings render via the shared renderer. */
  content: string;
  /** ISO date — used for "last updated" badges and ordering within a category. */
  updatedAt: string;
}

export const HELP_CATEGORY_LABELS: Record<HelpCategory, { zh: string; en: string }> = {
  'getting-started': { zh: '快速开始', en: 'Getting started' },
  billing: { zh: '账单与配额', en: 'Billing & quota' },
  integrations: { zh: '集成与导入', en: 'Integrations' },
  security: { zh: '安全与合规', en: 'Security & compliance' },
  troubleshooting: { zh: '故障排查', en: 'Troubleshooting' },
};

export const HELP_ARTICLES: HelpArticle[] = [
  {
    slug: 'welcome-to-neptune',
    title: '欢迎使用 Neptune.AI',
    category: 'getting-started',
    summary: '5 分钟跑通第一个 AI 工作流：注册、邀请团队、跑通一个 listing 生成。',
    updatedAt: '2026-04-12',
    content: `# 欢迎使用 Neptune.AI

Neptune.AI 把跨境电商 30+ 个零散工具收敛到一个对话框里。
从注册到第一个 listing 生成，预计 5 分钟。

## 1. 注册账号

打开首页右上角的 **免费注册**，邮箱即可，注册后默认进入 **Free** 计划，含
首月 500 积分（约 100 张图 / 50 篇 listing）。

## 2. 邀请团队

在 **Settings → Members** 里输入同事邮箱，可分配 \`owner\` / \`admin\` / \`member\` 三种角色。

\`\`\`
owner   可计费、可删除工作区
admin   可改成员、可改集成
member  只能跑自己的任务
\`\`\`

## 3. 跑通第一个 listing

1. 进入 **Chat**，输入：\`帮我给一只蓝牙耳机写 Amazon listing\`
2. Agent 会自动拆解为 5 步：调研 → 关键词 → 标题 → bullets → A+
3. 每一步都可以点 **Regenerate**，最终结果一键发布到草稿箱

## 下一步

* 阅读 [积分与计费](/help/billing-and-credits) 了解定价
* 阅读 [对接 Amazon 卖家中心](/help/connecting-amazon-sp-api) 把销售数据接进来
`,
  },
  {
    slug: 'billing-and-credits',
    title: '积分与计费机制',
    category: 'billing',
    summary: '积分如何消耗、如何升级套餐、如何下载发票。',
    updatedAt: '2026-04-20',
    content: `# 积分与计费

Neptune 用 **积分 (credits)** 统一计量所有 AI 用量。一张图、一段文本、一次
工作流执行都会按预算化的成本扣减积分，避免按 token 计费的"心智负担"。

## 价目表

| 操作 | 大约消耗 |
| --- | --- |
| 1024×1024 图像生成 | 5 积分 |
| Listing 全套生成 | 10 积分 |
| Workflow 1 次执行 | 按步骤累加 |
| MCP 工具调用 | 1 积分 / 次 |

## 套餐

* **Free** — 月送 500 积分，单工作区 2 个成员
* **Basic** — ¥199/月，5000 积分，10 个成员
* **Pro** — ¥899/月，30000 积分，无人数上限
* **Enterprise** — 量身定制，含 SLA / SSO / DPA

## 下载发票

进入 **Settings → Billing → Invoices**，每张已支付订单都可下载 PDF。
开票主体信息可在同页 **Tax info** 里维护。

## 退款

未消耗积分按比例可退；已消耗部分按当月每日定额折算。
详见 [退款政策](/help/refund-policy)。
`,
  },
  {
    slug: 'connecting-amazon-sp-api',
    title: '对接 Amazon Selling Partner API',
    category: 'integrations',
    summary: '一步步授权 SP-API，把销售、库存、广告数据接进 Neptune。',
    updatedAt: '2026-05-01',
    content: `# 对接 Amazon SP-API

接入后，**ProfitPulse / Listing Studio / PPC Autopilot** 三个产品立即可用真实数据。

## 步骤

1. 打开 **Settings → Integrations → Amazon**
2. 点 **Connect** 跳转到 Amazon Seller Central 授权页
3. 勾选 \`Orders\`, \`Listings\`, \`Inventory\`, \`Advertising\` 四个 scope
4. 跳回 Neptune，状态变成 **Connected**
5. 首次同步约 5–10 分钟，完成后会在 **Notifications** 里收到提醒

## 常见问题

**Q: 授权失败 / 跳回后报 \`invalid_grant\`?**
A: 大概率是你登录的 Seller Central 账号没有 admin 权限。让管理员重新授权即可。

**Q: 想接多个店铺？**
A: 当前一个工作区可挂 5 个店铺，在 **Settings → Sellers** 里按市场切换。

**Q: 接入后数据多久更新一次？**
A: 订单 5 分钟、库存 1 小时、广告 6 小时。可在 **ProfitPulse → Settings** 里调高频率（按需消耗积分）。
`,
  },
  {
    slug: 'security-and-data-residency',
    title: '安全与数据驻留',
    category: 'security',
    summary: 'Neptune 如何保护你的数据：加密、隔离、合规、留存策略。',
    updatedAt: '2026-05-08',
    content: `# 安全与数据驻留

Neptune 把"卖家数据"视为最高敏感资产。

## 加密

* **传输** — 全站强制 TLS 1.3
* **静态** — Postgres、S3、Redis 均启用 AES-256-GCM
* **密钥** — 用 KMS 托管，每 90 天自动轮换

## 多租户隔离

* 所有业务表都带 \`tenant_id\`，所有 Prisma 查询都强制 tenant scope
* RBAC：\`owner\` / \`admin\` / \`member\`，可在 [审计日志](/help/audit-logs) 里追溯
* SSO（SAML / OIDC）对 Pro 以上用户开放

## 数据驻留

* **国内** — 阿里云华东 1（杭州）
* **海外** — AWS \`us-east-1\` 与 \`eu-central-1\`
* 你可在 **Settings → Workspace → Region** 里选择

## 合规

* GDPR — 提供完整的 [DSAR 流程](/help/dsar-export-delete)
* SOC 2 Type 2 — 报告可申请 NDA 后下载
* ISO 27001 — 进行中，2026Q4 预计完成

## 删除与留存

* 删除帐户后，原始数据保留 30 天用于回滚，之后物理擦除
* 备份保留 90 天，加密分级冷存
`,
  },
  {
    slug: 'troubleshooting-image-generation',
    title: '图片生成失败如何排查',
    category: 'troubleshooting',
    summary: '常见错误码、限流、credit 不足、模型降级、如何提交工单。',
    updatedAt: '2026-05-15',
    content: `# 图片生成失败排查

如果你在 **Studio** 里看到红色的失败 toast，按下面顺序排查。

## 1. 看错误码

| 错误码 | 含义 | 处理 |
| --- | --- | --- |
| \`E_CREDITS\` | 积分不足 | 充值或换套餐 |
| \`E_RATE_LIMIT\` | 短时间内并发过多 | 等 60s 重试 |
| \`E_NSFW\` | 触发安全过滤 | 修改 prompt |
| \`E_MODEL_DOWN\` | 上游模型暂时不可用 | 自动降级到 backup 模型，30s 内自愈 |

## 2. 看 [Status 页](/status)

如果有进行中的事件 (incident)，请耐心等待——平台正在处理。

## 3. 复现并提交工单

打开 **Studio → 失败任务**，点 **Copy diagnostics** 会复制：

* tenantId / requestId
* prompt 摘要
* 上游模型 / latency
* 失败 stage

把这段信息粘到工单里，我们能直接定位 trace。

## 4. 自检清单

* prompt 是否非常长（>1500 字符）？尝试精简
* 上传的参考图是否超过 8 MB？尝试压缩
* 是否使用了非常规分辨率？非 64 的倍数会被拒
`,
  },
  {
    slug: 'audit-logs',
    title: '审计日志怎么看',
    category: 'security',
    summary: '审计日志记录了什么、如何过滤、如何导出。',
    updatedAt: '2026-05-22',
    content: `# 审计日志

每一次"会改变状态"的操作都会落审计日志：登录、改成员、删工作流、发布到
marketplace、改积分、改账单等。

## 在哪看

**Settings → Security → Audit log**

支持按时间范围、操作者、动作类型过滤。

## 字段说明

* \`at\` — 操作发生时间（UTC）
* \`actor\` — 操作人 email（系统动作显示 \`system\`）
* \`action\` — 形如 \`member.invite\` / \`workflow.delete\`
* \`target\` — 受影响资源（带 link）
* \`ip\` — 来源 IP
* \`meta\` — 任意 JSON 上下文

## 导出

点右上角 **Export CSV** 即可下载（仅 owner / admin 可用）。
最大 10 万行，超过部分请分时间段导出。

## 留存

* Pro 及以下：90 天
* Enterprise：730 天，可配置归档到客户自己的 S3
`,
  },
];

/** Lookup helpers — small wrappers so the controller stays trivial. */
export function findArticle(slug: string): HelpArticle | undefined {
  return HELP_ARTICLES.find((a) => a.slug === slug);
}

export function listArticles(): Array<Omit<HelpArticle, 'content'>> {
  // Strip the body for the index endpoint — index pages don't need it and the
  // response stays small enough to cache aggressively at the CDN edge.
  return HELP_ARTICLES.map(({ content: _content, ...rest }) => rest);
}
