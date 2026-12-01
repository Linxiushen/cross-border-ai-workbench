import { ResourceHeader } from '@/components/marketing-chrome';

export const dynamic = 'force-static';
export const metadata = { title: 'Neptune.AI · Changelog' };

type Entry = { version: string; date: string; tag?: string; items: string[] };

const CHANGELOG: Entry[] = [
  {
    version: '2026.05.07',
    date: '2026-05-30',
    tag: 'Round 7',
    items: [
      '🪪 Neptune AS MCP Server — 用 Claude Desktop / Cursor 直接接入,30+ 工具一键可用',
      '🌐 A2A 协议 — `/.well-known/agent.json` 自动发现,Neptune 成为 Agent Web 一等公民',
      '🔑 BYOK — 租户可绑定自有 LLM key (Anthropic / DeepSeek / OpenAI),自计费',
      '✅ HITL 审批中心 — 危险动作 (发布 listing / 发邮件 / 超额扣费) 必须人工通过',
      '💰 月度预算预测 + 告警阈值 (50/80/100%)',
      '📚 公共 Help / Status / Changelog 页',
    ],
  },
  {
    version: '2026.05.06',
    date: '2026-05-30',
    tag: 'Round 6',
    items: [
      '👋 5 步入门向导 + dashboard banner',
      '💬 Slack / Discord / Lark agent 接收器 (HMAC + Ed25519 + AES 三套签名验证)',
      '👥 Workflow 编辑器实时协作 + presence avatars',
      '🛡️ SSO 管理 UI + Branding 自助 (logo / 主色 / 自定义域名)',
      '🛍️ Marketplace 共享市场 (workflows / prompts / custom MCP tools)',
      '📊 Admin SLO 看板 + Bundle 250kB / route CI 预算',
    ],
  },
  {
    version: '2026.05.05',
    date: '2026-05-29',
    tag: 'Round 5',
    items: [
      '💳 Stripe 自助订阅 (plan / 发票 / 支付方式 / 退订)',
      '📝 Prompt Library + 版本 + A/B 测试',
      '⚔️ Benchmark Arena — 多模型横评',
      '🪝 Webhook 投递控制台 (HMAC + 重试梯度 + 死信)',
      '🔒 DSAR 自助 + Memory 时间线 (GDPR 合规)',
      '🔍 全局搜索 + OpenTelemetry agent.converse span',
    ],
  },
];

export default function ChangelogPage() {
  return (
    <main className="min-h-screen bg-cream-200 pb-10">
      <ResourceHeader active="changelog" />
      <div className="max-w-3xl mx-auto px-6 py-10">
        <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
          PRODUCT CHANGELOG
        </div>
        <h1 className="text-4xl font-semibold text-ink-900 tracking-tight">变更日志</h1>
        <p className="text-sm text-ink-500 mt-2 max-w-xl">
          Neptune.AI 每一轮深度优化的产品 + 工程更新。每一条都可在面板里点开实际验证。
        </p>

        <div className="mt-10 space-y-8">
          {CHANGELOG.map((e) => (
            <article key={e.version} className="material-card bg-white rounded-[24px] p-6">
              <div className="flex items-baseline justify-between gap-2 mb-3">
                <div>
                  <span className="text-lg font-semibold tabular-nums text-ink-900 tracking-tight">v{e.version}</span>
                  {e.tag && (
                    <span className="ml-2 text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium">{e.tag}</span>
                  )}
                </div>
                <span className="text-xs text-ink-500">{e.date}</span>
              </div>
              <ul className="space-y-1.5">
                {e.items.map((it, i) => (
                  <li key={i} className="text-sm text-ink-700 leading-relaxed">{it}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>

        <footer className="mt-10 text-center text-xs text-ink-500">
          <a className="hover:text-claude-orange" href="/status">系统状态 →</a>
          <span className="mx-2">·</span>
          <a className="hover:text-claude-orange" href="/help">帮助中心</a>
        </footer>
      </div>
    </main>
  );
}
