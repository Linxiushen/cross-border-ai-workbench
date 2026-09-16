/**
 * Seller Onboarding — checklist + wait_event + branch.
 *
 * 流程: set_vars(checklist) → email_send(welcome) → wait_event(connect Amazon)
 *      → amazon_pull_report(verify) → branch(成功?) → email(完成) / email(帮助)
 *      → memory_save(onboarding 状态)
 *
 * 覆盖节点: set_vars, email_send, wait_event, amazon_pull_report, branch, memory_save
 */

import type { TemplateBlueprint } from '../template-types';

export const SELLER_ONBOARDING_TEMPLATE: TemplateBlueprint = {
  key: 'seller-onboarding',
  name: '新卖家引导',
  category: 'onboarding',
  shortDescription: '欢迎邮件 → 等连 Amazon → 拉首份报表 → 成功/帮助分流。',
  longDescription:
    '新注册卖家自动跑: set_vars 准备 onboarding checklist,email_send 发欢迎信带连 Amazon 按钮链接,wait_event 暂停最多 7 天等用户点击连接成功(event=amazon.connected),回到流程后 amazon_pull_report 拉首份业绩报表确认 OAuth 真生效,branch 按是否拿到数据分流: 成功发"完成"邮件 + 解锁高阶功能;失败发故障排除邮件 + 触发客服 ticket。memory_save 记录最终 onboarding 阶段供分析 funnel。',
  estimatedDurationSec: 604800,
  difficulty: 'intermediate',
  tags: ['onboarding', 'wait_event', 'funnel', 'lifecycle'],
  icon: 'user-plus',
  highlights: [
    'wait_event 暂停最多 7 天等连接,过期走帮助分支',
    '真的拉一次报表 verify, 不只是 OAuth 回调',
    '记录 funnel 阶段, 分析转化率',
  ],
  inputsForm: [
    { key: 'seller_email', label: '新卖家邮箱', type: 'string', required: true },
    { key: 'seller_id', label: '内部 Seller ID', type: 'string', required: true },
    { key: 'plan', label: '套餐', type: 'select', options: ['free', 'basic', 'pro'], default: 'free' },
  ],
  definition: {
    inputs: {
      seller_email: { type: 'string', required: true },
      seller_id: { type: 'string', required: true },
      plan: { type: 'string', default: 'free' },
    },
    nodes: [
      {
        id: 'checklist',
        type: 'set_vars',
        label: '准备 checklist',
        params: {
          vars: {
            steps: ['connect_amazon', 'first_sync', 'first_workflow', 'first_listing'],
            started_at: 'now()',
            seller_id: 'inputs.seller_id',
          },
        },
      },
      {
        id: 'welcome',
        type: 'email_send',
        label: '欢迎邮件',
        params: {
          to_email: '{{inputs.seller_email}}',
          subject: '欢迎入驻 Neptune.AI — 3 步开始自动化',
          body:
            '欢迎 ({{inputs.plan}}) 套餐!\n\n第一步: 点击下方按钮授权 Amazon SP-API\n[连接 Amazon] → 我们会监听完成事件\n\n完成后我们自动跑首次同步并发完成邮件。',
          severity: 'info',
        },
      },
      {
        id: 'wait_connect',
        type: 'wait_event',
        label: '等 Amazon 连接',
        params: {
          eventType: 'amazon.connected',
          matchKey: '{{inputs.seller_id}}',
          timeoutSec: 604800,
        },
        timeoutSec: 604800,
        continueOnError: true,
      },
      {
        id: 'verify',
        type: 'amazon_pull_report',
        label: '拉首份报表',
        params: { report_type: 'GET_FBA_INVENTORY_AGED_DATA', lookback_days: 30 },
        retries: 2,
        timeoutSec: 180,
        continueOnError: true,
      },
      {
        id: 'check',
        type: 'branch',
        label: '连接成功?',
        params: {
          condition: 'verify.outputs.rows > 0 || verify.outputs.bytes > 100',
        },
      },
      {
        id: 'success_mail',
        type: 'email_send',
        label: '完成邮件',
        params: {
          to_email: '{{inputs.seller_email}}',
          subject: '[Neptune.AI] 自动化已就绪',
          body:
            '已成功拉到首份报表 (rows={{verify.outputs.rows}}) — 现在可以:\n• 创建第一个工作流\n• 试用 listing-approval 模板\n• 加入产品体验交流群',
          severity: 'info',
        },
      },
      {
        id: 'help_mail',
        type: 'email_send',
        label: '故障排除',
        params: {
          to_email: '{{inputs.seller_email}}',
          subject: '[Neptune.AI] 连接 Amazon 遇到问题?',
          body:
            '我们等了 7 天还没收到您的 Amazon 连接事件,可能原因:\n• 未点击授权页\n• SP-API 权限不足\n• 我们的回调未通过您的防火墙\n\n回复本邮件,客服 4 小时内联系您。',
          severity: 'warning',
        },
      },
      {
        id: 'log',
        type: 'memory_save',
        label: '存 funnel',
        params: {
          key: 'onboarding:{{inputs.seller_id}}',
          value: {
            seller_email: '{{inputs.seller_email}}',
            plan: '{{inputs.plan}}',
            connected: '{{check.outputs.branch}}',
            finished_at: '{{run.finishedAt}}',
          },
        },
      },
    ],
    edges: [
      { from: 'checklist', to: 'welcome' },
      { from: 'welcome', to: 'wait_connect' },
      { from: 'wait_connect', to: 'verify' },
      { from: 'verify', to: 'check' },
      { from: 'check', to: 'success_mail', when: 'check.outputs.branch == true' },
      { from: 'check', to: 'help_mail', when: 'check.outputs.branch == false' },
      { from: 'success_mail', to: 'log' },
      { from: 'help_mail', to: 'log' },
    ],
  },
};
