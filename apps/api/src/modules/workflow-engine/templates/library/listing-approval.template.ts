/**
 * Listing Approval workflow template — multi-stage agentic listing draft + critic + human-in-loop email approval.
 *
 * 流程: knowledge_search → plan → agent_loop(竞品研究) → llm_generate(草稿) → critic → loop_until(精炼≤3次)
 *      → assert(分数≥7) → email_send(发待审稿) → wait_event(approval) → webhook_emit(已批准)
 *
 * 覆盖节点: knowledge_search, plan, agent_loop, llm_generate, critic, loop_until, assert, email_send,
 *         wait_event(若 Stream A 已落库), webhook_emit
 */

import type { TemplateBlueprint } from '../template-types';

export const LISTING_APPROVAL_TEMPLATE: TemplateBlueprint = {
  key: 'listing-approval',
  name: 'Listing 上架审批',
  category: 'listing',
  shortDescription: 'Agentic 竞品研究 → 草稿 → AI 评审 → 自动精炼 → 人工审批闭环。',
  longDescription:
    '为新 SKU 自动生成高转化 Amazon Listing 草稿:先用 knowledge_search 与 agent_loop 抓竞品/卖点,llm_generate 输出标题+5 bullets+description,critic 按合规与转化 rubric 打分,loop_until 在不及格时自动反馈给 generate 节点迭代,assert 卡住低质量草稿不让进入审批,最后邮件抄送负责人并 wait_event 等点击审批后 webhook_emit 通知发布渠道。',
  estimatedDurationSec: 240,
  difficulty: 'advanced',
  tags: ['agentic', 'listing', 'human-in-loop', 'critic-loop'],
  icon: 'check-circle',
  highlights: [
    '6 轴 critic rubric: 合规/卖点/转化/SEO/差异化/语调',
    'loop_until 最多 3 次自动修订,首轮不过分自动重写',
    'wait_event 暂停 24h 等人工审批,带签名链接',
  ],
  inputsForm: [
    { key: 'product_name', label: '产品名', type: 'string', required: true, placeholder: '例: 双层保温咖啡杯 16oz' },
    { key: 'category', label: '类目', type: 'string', required: true, placeholder: '例: Home & Kitchen' },
    { key: 'marketplace', label: '站点', type: 'select', options: ['US', 'UK', 'DE', 'JP'], default: 'US' },
    { key: 'approver_email', label: '审批人邮箱', type: 'string', required: true, placeholder: 'manager@company.com' },
  ],
  definition: {
    inputs: {
      product_name: { type: 'string', required: true, description: '产品名 / 关键词' },
      category: { type: 'string', required: true, description: '类目' },
      marketplace: { type: 'string', required: true, default: 'US', description: '站点' },
      approver_email: { type: 'string', required: true, description: '审批人邮箱' },
    },
    nodes: [
      {
        id: 'research',
        type: 'knowledge_search',
        label: '调研知识库',
        params: { query: '{{inputs.product_name}} {{inputs.category}} 竞品 卖点 痛点', top_k: 8 },
        retries: 2,
        timeoutSec: 30,
      },
      {
        id: 'plan',
        type: 'plan',
        label: '规划步骤',
        params: {
          goal: '为「{{inputs.product_name}}」在 {{inputs.marketplace}} 站点 {{inputs.category}} 类目撰写高转化 Listing',
          maxSteps: 5,
        },
        timeoutSec: 30,
      },
      {
        id: 'agent_research',
        type: 'agent_loop',
        label: '竞品 Agent',
        params: {
          goal: '深挖「{{inputs.product_name}}」的 top3 竞品、差异化卖点、目标人群与高频反对意见',
          tools: ['knowledge_search'],
          maxSteps: 5,
          model: 'sonnet',
        },
        retries: 1,
        timeoutSec: 180,
      },
      {
        id: 'draft',
        type: 'llm_generate',
        label: '草稿生成',
        params: {
          model: 'sonnet',
          system:
            '你是顶尖 Amazon Listing 文案。输出 JSON: { title (<=200字符,含核心关键词), bullets (5条,每条<=255字符,以好处开头),description (<=2000字符,3段) }。严格符合 Amazon 政策:无表情、无 #1、无 best/cheapest 等违禁词。',
          prompt:
            '产品: {{inputs.product_name}}\n类目: {{inputs.category}}\n站点: {{inputs.marketplace}}\n竞品调研:\n{{agent_research.outputs.answer}}\n知识检索:\n{{research.outputs.results}}\n\n请输出 JSON 文案草稿。',
        },
        retries: 2,
        timeoutSec: 60,
      },
      {
        id: 'critic',
        type: 'critic',
        label: 'AI 评审',
        params: {
          content: '{{draft.outputs.text}}',
          rubric:
            '6 轴打分(0-10):1.合规(无违禁词) 2.卖点清晰 3.转化力(行动召唤) 4.SEO 关键词密度 5.差异化 6.语调专业。综合分=平均。',
          passThreshold: 7,
        },
        retries: 1,
        timeoutSec: 60,
      },
      {
        id: 'refine_loop',
        type: 'loop_until',
        label: '不及格则精炼',
        params: {
          condition: 'critic.outputs.pass == true',
          maxIterations: 3,
          child: {
            type: 'llm_generate',
            params: {
              model: 'sonnet',
              system: '你在修订上一版 Listing 草稿,重点回应评审 issues。同样输出 JSON。',
              prompt:
                '上一版草稿:\n{{draft.outputs.text}}\n\n评审 issues:\n{{critic.outputs.issues}}\n\n请输出修订后的 JSON 文案。',
            },
          },
        },
        timeoutSec: 240,
      },
      {
        id: 'gate',
        type: 'assert',
        label: '质量门禁',
        params: {
          condition: 'critic.outputs.score >= 7',
          message: '草稿评分 {{critic.outputs.score}} < 7,拒绝进入审批。',
        },
      },
      {
        id: 'notify_approver',
        type: 'email_send',
        label: '通知审批人',
        params: {
          to_email: '{{inputs.approver_email}}',
          subject: '[Listing 待审] {{inputs.product_name}}',
          body:
            '产品: {{inputs.product_name}}\n站点: {{inputs.marketplace}}\n评分: {{critic.outputs.score}}/10\n\n草稿:\n{{draft.outputs.text}}\n\n请在控制台批准或驳回(链接见正文)。',
          severity: 'info',
        },
        continueOnError: true,
      },
      {
        id: 'await_approval',
        type: 'wait_event',
        label: '等待审批',
        params: {
          eventType: 'listing.approval',
          timeoutSec: 86400,
          matchKey: '{{run.id}}',
        },
        timeoutSec: 86400,
        continueOnError: true,
      },
      {
        id: 'publish_evt',
        type: 'webhook_emit',
        label: '发布通知',
        params: {
          event_type: 'listing.approved',
          data: {
            runId: '{{run.id}}',
            productName: '{{inputs.product_name}}',
            marketplace: '{{inputs.marketplace}}',
            draft: '{{draft.outputs.text}}',
            score: '{{critic.outputs.score}}',
          },
        },
      },
    ],
    edges: [
      { from: 'research', to: 'plan' },
      { from: 'plan', to: 'agent_research' },
      { from: 'agent_research', to: 'draft' },
      { from: 'draft', to: 'critic' },
      { from: 'critic', to: 'refine_loop' },
      { from: 'refine_loop', to: 'gate' },
      { from: 'gate', to: 'notify_approver' },
      { from: 'notify_approver', to: 'await_approval' },
      { from: 'await_approval', to: 'publish_evt' },
    ],
  },
};
