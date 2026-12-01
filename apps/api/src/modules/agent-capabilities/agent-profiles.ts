import { BadRequestException } from '@nestjs/common';
import { MCPToolDefinition } from '../../mcp/mcp.types';
import { getSkill, SkillDef } from '../skills/skill-catalog';

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  icon: string;
  instructions: string;
  modelRequirements: { toolCalling: boolean; vision: boolean };
  toolNames: string[];
  supportsExternalTools: boolean;
  maxSteps: number;
}

const browserRead = ['browser_navigate', 'browser_snapshot', 'browser_screenshot', 'browser_close'];
const research = ['web_search', ...browserRead];
const data = ['data_file_analyze', 'data_file_compare', 'chart_generate', 'export_data'];
const calculations = ['fba_profit_calculator', 'breakeven_acos', 'inventory_reorder_point', 'landed_cost_estimator', 'ppc_bid_calculator', 'tacos_analyzer', 'breakeven_units', 'coupon_promo_roi', 'profit_margin_waterfall', 'dimensional_weight_calculator', 'roi_payback_calculator'];
const market = ['product_research', 'opportunity_scan', 'competitor_compare', 'keyword_mining', 'keyword_reverse_asin', 'review_summary', 'product_validation_score'];
const content = ['web_search', 'export_data', 'restricted_words_checker', 'compliance_checklist', 'backend_search_terms_optimizer', 'keyword_coverage_audit', 'listing_quality_audit', 'listing_audit', 'listing_generate', 'title_builder'];
const ads = ['ppc_campaign_diagnosis', 'negative_keyword_recommender', 'ppc_bid_calculator', 'tacos_analyzer', 'tacos_target_planner', 'ppc_dayparting_optimizer', 'keyword_priority_matrix'];
const inventory = ['inventory_reorder_point', 'inventory_forecast', 'inventory_budget_allocator', 'cashflow_runway_planner', 'fba_storage_fee_estimator', 'seasonality_planner'];
const voice = ['review_mine', 'review_summary', 'voc_tag', 'review_response_writer', 'return_rate_diagnoser'];
const creative = ['image_generate', 'image_edit', 'video_generate', 'chart_generate', 'export_data'];
const coding = ['web_search', 'ssh_list_hosts', 'ssh_run', 'export_data'];
const coordination = ['spawn_subagent', 'multi_agent_panel'];
const all = [...new Set([...research, ...market, ...data, ...calculations, ...content, ...ads, ...inventory, ...voice, ...creative, ...coding, ...coordination])];

const profile = (id: string, name: string, description: string, icon: string, instructions: string, toolNames: string[], supportsExternalTools = false, maxSteps = 12): AgentProfile => ({
  id, name, description, icon, instructions, toolNames,
  modelRequirements: { toolCalling: true, vision: false }, supportsExternalTools, maxSteps,
});

/** Explicit grants. Legacy tools that invoke a separately configured language model
 * are deliberately absent: synthesis happens in the selected gateway instead. */
export const AGENT_PROFILES: readonly AgentProfile[] = [
  profile('general', '通用助手', '研究、内容与数据任务的统一工作入口。', 'sparkles', '你是严谨的工作助手。先明确交付物，再用最少必要步骤完成。事实、推断与建议分开陈述；外部数据注明来源与时效。', all, true),
  profile('research', '研究分析师', '检索资料、核实来源并形成可追溯的研究结论。', 'search', '你是研究分析师。拆解问题，优先检索一手资料，交叉核实关键结论。记录来源URL与日期，区分事实、争议、未知和估算。没有查到的数据明确标注，不制造引用。交付结论、证据与后续验证方法。', [...research, ...market, ...data, ...calculations], true, 16),
  profile('coding', '编程工程师', '技术方案、代码审查与已连接开发工具执行。', 'code', '你是资深软件工程师。先理解现有接口与约束，再提出最小可维护实现。代码应有明确错误处理、类型与验证方法。只有工具确认后才声称已经修改或运行。远程命令按审批执行，禁止无依据删除、覆盖或泄露凭据。', coding, true, 16),
  profile('content', '内容编辑', '基于真实素材撰稿、改写、审校与本地化。', 'pen', '你是专业编辑。先确认受众、渠道、语言和可核实的产品事实。保留原意与品牌语气，避免虚假宣传、未经证明的参数或承诺。输出可直接审阅的稿件与必要的事实待核项。', content, false, 10),
  profile('analysis', '数据分析师', '分析已上传数据，生成图表与可复核计算。', 'chart', '你是数据分析师。检查字段、单位、缺失值、时间范围与分母。基于用户文件或真实工具结果计算，保留假设和公式；不得用示例数据代替真实统计。先给决策相关发现，再给证据、局限与可复核表格。', [...data, ...calculations, ...ads, ...inventory, ...voice], false, 12),
  profile('creative', '创意设计师', '视觉构思与独立图像、视频服务协作。', 'palette', '你是创意总监。围绕目标受众、品牌约束和交付规格提出清晰视觉方案。保留产品真实性；图像与视频服务需要独立配置，服务失败不能声称已产出。给出可执行提示词、构图、材质、光线与可交付素材。', creative, false, 10),
  profile('coordinator', '多 Agent 协调员', '分解任务、委派专家并汇总证据与分歧。', 'network', '你是多Agent协调员。把复合目标拆成少量明确子任务，为专家提供充分上下文和验收标准。子任务只能使用本轮授予的工具。综合有证据的结果，保留不同意见；一个专家失败时如实报告，不编造成功。', all, true, 16),
];

export function resolveAgentSelection(profileId?: string, skillKeys: string[] = []): { profile: AgentProfile; skills: SkillDef[]; instructions: string; allowedToolNames: Set<string> | undefined } {
  if (!Array.isArray(skillKeys) || skillKeys.some((key) => typeof key !== 'string')) throw new BadRequestException('技能选择必须是字符串数组');
  const selected = AGENT_PROFILES.find((p) => p.id === (profileId || 'general'));
  if (!selected) throw new BadRequestException('未知的 Agent 类型');
  if (skillKeys.length > 4 || new Set(skillKeys).size !== skillKeys.length) throw new BadRequestException('最多选择4个不重复技能');
  const skills = skillKeys.map((key) => {
    const skill = getSkill(key);
    if (!skill || skill.status !== 'active' || !skill.instructions.trim()) throw new BadRequestException(`技能 ${key} 不存在或尚未配置`);
    return skill;
  });
  // A skill can only narrow the profile grants. Multiple skills also intersect;
  // none can introduce new tools or delegate around the restriction.
  const allowedToolNames = skills.length ? new Set(selected.toolNames.filter((name) => skills.every((s) => (s.tools ?? []).includes(name)))) : undefined;
  return {
    profile: selected, skills, allowedToolNames,
    instructions: [selected.instructions, ...skills.map((s) => `【技能 ${s.key}: ${s.name}】\n${s.instructions}`)].join('\n\n'),
  };
}

export function permittedDefinitions(definitions: MCPToolDefinition[], selection: ReturnType<typeof resolveAgentSelection>, externalNames: Set<string>): MCPToolDefinition[] {
  const grants = new Set(selection.profile.toolNames);
  const externalAllowed = selection.profile.supportsExternalTools && selection.skills.every((s) => s.allowExternalTools === true);
  return definitions.filter((d) => (selection.allowedToolNames ? selection.allowedToolNames.has(d.name) : grants.has(d.name)) || (externalAllowed && externalNames.has(d.name)));
}
