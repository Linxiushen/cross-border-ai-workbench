/**
 * Reviewed, versioned skill catalog.
 *
 * LinkFox intentionally does not download or execute skill code from URLs. The
 * public source/reference URLs below are provenance only; executable behavior
 * is limited to the already-registered tool grants in this repository.
 */

export type SkillStatus = 'reserved' | 'active';
export type SkillRunMode = 'direct' | 'agent-chat';
export type SkillInputType = 'string' | 'number' | 'boolean';

export interface SkillInputProperty {
  type: SkillInputType;
  title: string;
  description?: string;
  format?: 'single-line' | 'textarea' | 'select';
  enum?: string[];
  enumLabels?: Record<string, string>;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  default?: string | number | boolean;
}

export interface SkillInputSchema {
  type: 'object';
  additionalProperties: false;
  properties: Record<string, SkillInputProperty>;
  required: string[];
}

export interface SkillToolRequirement {
  key: string;
  description: string;
  /** At least one registered tool in this set must be available. */
  anyOf: string[];
}

export interface SkillDef {
  /** Stable Agent Skills-compatible slug used in URLs and runtime selection. */
  key: string;
  name: string;
  /** Describes both what the skill does and when it should be used. */
  description: string;
  category: string;
  categoryKey: string;
  icon: string;
  status: SkillStatus;
  instructions: string;
  inputHint?: string;
  inputSchema: SkillInputSchema;
  examples?: string[];
  /** Maximum tool grant. This is not the same as a hard dependency. */
  tools?: string[];
  /** Hard tool dependencies, expressed as alternative groups. */
  toolRequirements?: SkillToolRequirement[];
  modelRequirements: { toolCalling: boolean; vision: boolean };
  runMode: SkillRunMode;
  defaultProfileId: string;
  model?: string;
  estCredits?: number;
  source?: 'builtin';
  sourceUrl?: string;
  referenceUrls?: string[];
  license?: string;
  version: string;
  compatibility: string;
  requirements?: string[];
  allowExternalTools?: boolean;
}

const CATEGORIES: Array<{ key: string; label: string; icon: string }> = [
  { key: 'research', label: '选品 & 调研', icon: 'search' },
  { key: 'content', label: 'Listing & 内容', icon: 'pen' },
  { key: 'ads', label: '广告 & 流量', icon: 'megaphone' },
  { key: 'ops', label: '运营 & 客服', icon: 'headphones' },
  { key: 'analytics', label: '数据 & 分析', icon: 'chart' },
];

const MARKETPLACES = ['US', 'CA', 'MX', 'UK', 'DE', 'FR', 'IT', 'ES', 'JP', 'AU'];
const SOURCE_URL = 'https://github.com/Linxiushen/cross-border-ai-workbench/blob/main/apps/api/src/modules/skills/skill-catalog.ts';
const DESIGN_REFERENCES = [
  'https://agentskills.io/specification',
  'https://agentskills.io/skill-creation/best-practices',
];

const text = (title: string, description: string, options: Partial<SkillInputProperty> = {}): SkillInputProperty => ({
  type: 'string', title, description, format: 'textarea', minLength: 1, maxLength: 12_000, ...options,
});
const number = (title: string, description: string, options: Partial<SkillInputProperty> = {}): SkillInputProperty => ({
  type: 'number', title, description, ...options,
});
const select = (title: string, description: string, values: string[], defaultValue?: string, labels?: Record<string, string>): SkillInputProperty => ({
  type: 'string', title, description, format: 'select', enum: values, ...(defaultValue ? { default: defaultValue } : {}), ...(labels ? { enumLabels: labels } : {}),
});
const objectSchema = (properties: Record<string, SkillInputProperty>, required: string[]): SkillInputSchema => ({
  type: 'object', additionalProperties: false, properties, required,
});
const requestSchema = (title: string, hint: string): SkillInputSchema => objectSchema({ request: text(title, hint) }, ['request']);
const tools = (...names: string[]) => [...new Set(names)];
const toolGroup = (key: string, description: string, ...anyOf: string[]): SkillToolRequirement => ({ key, description, anyOf });

const activeDefaults = {
  status: 'active' as const,
  source: 'builtin' as const,
  sourceUrl: SOURCE_URL,
  referenceUrls: DESIGN_REFERENCES,
  license: 'MIT',
  version: '1.0.0',
  compatibility: 'LinkFox Workstation; requires a tenant model connection and only uses registered LinkFox tools.',
};

const active: SkillDef[] = [
  {
    ...activeDefaults,
    key: 'evidence-research', name: '循证研究', description: '核实公开资料并形成带来源、时效和不确定性说明的研究结论；适用于政策、市场、竞品和供应链事实核查。',
    category: '选品 & 调研', categoryKey: 'research', icon: 'search', defaultProfileId: 'research', runMode: 'direct',
    inputHint: '写明研究问题、市场、时间范围和需要形成的决策。',
    inputSchema: requestSchema('研究任务', '写明问题、市场、时间范围、已知事实和需要形成的决策。'),
    examples: ['核实 2026 年 Amazon DE 包装法相关要求，并列出卖家上线前检查项。'],
    tools: tools('web_search', 'browser_navigate', 'browser_snapshot', 'browser_screenshot', 'browser_close', 'export_data'),
    toolRequirements: [toolGroup('research-source', '至少需要一种可追溯的联网资料工具', 'web_search', 'browser_snapshot')],
    modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'web-search-or-browser'], allowExternalTools: true,
    instructions: '触发条件：用户要求核实政策、市场、竞品、供应链或其他时效性事实。先拆出必须核实的问题和适用市场/日期，再优先查官方政策、平台帮助页、监管机构或一手数据；关键结论至少交叉核对一次。每项事实附来源 URL 与发布日期或访问日期，分开写事实、推断和未知。来源冲突时保留冲突并说明采用依据。交付：结论摘要、证据表、影响、尚未证实项和下一步。联网失败时停止事实扩写，禁止编造引用。',
  },
  {
    ...activeDefaults,
    key: 'code-review', name: '工程代码审查', description: '按正确性、安全性、并发与维护成本审查代码；适用于提交前审查、事故复盘和高风险改动检查。',
    category: '工程', categoryKey: 'coding', icon: 'code', defaultProfileId: 'coding', runMode: 'direct',
    inputHint: '粘贴代码、变更说明、错误日志或审查范围。', inputSchema: requestSchema('审查材料', '提供代码、diff、日志、约束和期望行为。'),
    tools: tools('web_search', 'ssh_list_hosts', 'ssh_run', 'export_data'), modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection'], allowExternalTools: true,
    instructions: '触发条件：用户明确要求审查代码、diff、架构改动或故障修复。先还原真实行为和约束，只报告可复现、可证实且可行动的问题。按严重程度列出位置、触发条件、影响、修复建议和验证方法；优先正确性、安全、权限、数据一致性、并发和回滚风险。不要把风格偏好当 Bug。未读取完整上下文或未运行测试时明确说明。远程读取或修改必须遵守工具审批，不得声称未验证的结果。',
  },
  {
    ...activeDefaults,
    key: 'content-brief', name: '专业内容生产', description: '把已确认素材转成面向指定受众和渠道的可审阅内容；适用于文章、邮件、说明和营销内容初稿。',
    category: 'Listing & 内容', categoryKey: 'content', icon: 'pen', defaultProfileId: 'content', runMode: 'direct',
    inputHint: '提供受众、渠道、目的、语气和已确认事实。', inputSchema: requestSchema('内容简报', '提供受众、渠道、目的、语气、事实素材和禁用表达。'),
    tools: tools('web_search', 'export_data', 'restricted_words_checker', 'backend_search_terms_optimizer', 'keyword_coverage_audit'), modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection'],
    instructions: '先提取受众、目的、渠道、语气和可核实事实；关键信息不足时只采用已标注的假设。先给紧凑结构，再交付完整稿件，并逐项检查事实、数字、敏感声明和渠道限制。禁止补造产品参数、认证、客户证言或效果承诺。交付成稿、事实待核项和必要的版本差异。',
  },
  {
    ...activeDefaults,
    key: 'data-audit', name: '数据审计与洞察', description: '检查上传表格的粒度、质量和经营指标并输出可复核结论；适用于销售、广告、库存和利润数据。',
    category: '数据 & 分析', categoryKey: 'analytics', icon: 'chart', defaultProfileId: 'analysis', runMode: 'agent-chat',
    inputHint: '在 Agent 对话中上传数据文件，并说明字段、时间范围和决策问题。', inputSchema: requestSchema('分析目标', '说明已上传文件的字段、时间范围、口径和需要回答的经营问题。'),
    tools: tools('data_file_analyze', 'data_file_compare', 'chart_generate', 'export_data', 'fba_profit_calculator', 'breakeven_acos', 'landed_cost_estimator', 'profit_margin_waterfall'),
    toolRequirements: [toolGroup('data-analysis', '需要数据文件分析工具', 'data_file_analyze')], modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'uploaded-data'],
    referenceUrls: [...DESIGN_REFERENCES, 'https://github.com/openai/plugins/tree/main/plugins/data-analytics/skills/analyze-data-quality'],
    instructions: '仅在用户提供真实数据文件或明确数据表时执行。先确认数据粒度、字段、单位、币种、时区、时间范围、主键、缺失和重复，再选择指标。计算过程必须可复核；比较比例而不只比较数量，并按关键时间或业务分组定位异常。任何异常都要说明证据、经营影响、严重度和可能原因。不得把相关性写成因果，不得用示例数替代缺失数据。交付：数据概览、检查项、关键发现、口径、风险、修复或监控建议。',
  },
  {
    ...activeDefaults,
    key: 'visual-direction', name: '视觉创意方案', description: '形成适配电商渠道的构图、材质、光线和生成提示词；适用于主图、场景图和短视频创意规划。',
    category: '创意', categoryKey: 'creative', icon: 'palette', defaultProfileId: 'creative', runMode: 'direct',
    inputHint: '描述产品、渠道、受众、画幅、品牌约束和必须保持的产品特征。', inputSchema: requestSchema('视觉任务', '描述产品事实、渠道、画幅、受众、品牌约束和必须保持的结构。'),
    tools: tools('image_generate', 'image_edit', 'video_generate', 'chart_generate', 'export_data'), modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'media-provider-for-rendering'],
    instructions: '先记录产品不可变特征、渠道规格、受众、画幅和品牌约束，再提出一致的构图、材质、色彩、光线、镜头和文字层级。输出可执行提示词、负面约束和验收检查。只有媒体工具真实返回产物时才能声称已生成；服务未配置或失败时仅交付创意方案并明确缺口。不得改变产品结构、数量、配件或认证标识。',
  },
  {
    ...activeDefaults,
    key: 'decision-memo', name: '决策备忘录', description: '用明确标准比较方案、证据、可逆性和风险；适用于选品、渠道、供应商和预算决策。',
    category: '选品 & 调研', categoryKey: 'research', icon: 'scale', defaultProfileId: 'research', runMode: 'direct',
    inputHint: '写明决策、候选方案、约束、时间和已有证据。', inputSchema: requestSchema('决策问题', '提供决策问题、方案、硬约束、评估标准、时限和已有证据。'),
    tools: tools('web_search', 'data_file_analyze', 'data_file_compare', 'chart_generate', 'export_data'), modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection'],
    instructions: '明确决策问题、候选方案、硬约束和评估标准。只用真实证据比较成本、收益、风险、可逆性和执行条件；证据不足项标未知，关键假设做敏感性说明。交付：建议、反对证据、何时应改变建议、执行条件和仍需确认的决策点。',
  },
  {
    ...activeDefaults,
    key: 'localization', name: '专业本地化', description: '在保留事实、术语和品牌口吻的前提下完成地区化表达；适用于 Listing、客服和站外内容。',
    category: 'Listing & 内容', categoryKey: 'content', icon: 'languages', defaultProfileId: 'content', runMode: 'direct',
    inputHint: '提供原文、目标语言/地区、渠道、术语表和不可改动信息。', inputSchema: objectSchema({
      source: text('原文', '需要本地化的完整内容。'),
      locale: text('目标语言与地区', '例如 de-DE、fr-FR 或 English (US)。', { format: 'single-line', maxLength: 80 }),
      constraints: text('术语与约束', '可选：品牌术语、字符限制、禁用词和不可改动字段。', { minLength: 0, maxLength: 3000 }),
    }, ['source', 'locale']),
    tools: tools('web_search', 'export_data', 'restricted_words_checker'), modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection'],
    instructions: '识别源语言、目标语言、地区、渠道和字符限制，保持数字、规格、专名、链接、法律含义和品牌术语准确。使用目标市场自然表达，不逐字硬译；对歧义、双关或无法确认的法规信息加简短译注。禁止增加原文没有的参数、认证和承诺。交付完整译文；术语密集时附术语表和待确认项。',
  },
  {
    ...activeDefaults,
    key: 'market-opportunity-dossier', name: '市场机会档案', description: '把品类、竞品、需求信号、利润约束和证据风险合成选品档案；适用于新市场立项和候选品淘汰。',
    category: '选品 & 调研', categoryKey: 'research', icon: 'radar', defaultProfileId: 'research', runMode: 'direct',
    inputHint: '提供站点、产品方向、目标价格和必须满足的约束。', inputSchema: objectSchema({
      marketplace: select('Amazon 站点', '目标市场站点。', MARKETPLACES, 'US'),
      productIdea: text('产品方向', '品类、关键词、ASIN 或待验证的产品假设。', { format: 'single-line', maxLength: 500 }),
      targetPrice: number('目标售价', '可选；使用目标站点币种。', { minimum: 0, maximum: 1_000_000 }),
      constraints: text('约束与淘汰条件', '预算、尺寸重量、认证、毛利、季节性或供应链限制。', { minLength: 0, maxLength: 4000 }),
    }, ['marketplace', 'productIdea']),
    examples: ['US 站浴室收纳，售价 25-40 美元，标准件，目标毛利率不低于 25%。'],
    tools: tools('product_research', 'opportunity_scan', 'competitor_compare', 'keyword_mining', 'keyword_reverse_asin', 'review_summary', 'fba_profit_calculator', 'product_validation_score', 'web_search', 'export_data'),
    toolRequirements: [toolGroup('market-evidence', '需要至少一种真实市场资料工具', 'product_research', 'opportunity_scan', 'web_search')],
    modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'market-evidence'],
    instructions: '先把输入转成可验证的市场、价格、合规、利润和供应链假设。优先使用真实市场或公开资料工具；没有真实数据的字段必须为空或标未知，严禁把演示/合成结果当市场事实。按需求信号、竞争强度、价格带、差评机会、关键词空间、费用与合规门槛建立证据表。利润只在输入足够时计算并列公式。交付：机会摘要、证据与来源、淘汰条件、关键风险、下一步最小验证实验，以及明确的 go / conditional / no-go 建议。',
  },
  {
    ...activeDefaults,
    key: 'listing-compliance-localization', name: 'Listing 合规本地化', description: '审计或重写跨境 Listing，同时检查事实、敏感声明、关键词覆盖和目标地区表达；适用于上架前与版本迁移。',
    category: 'Listing & 内容', categoryKey: 'content', icon: 'badge-check', defaultProfileId: 'content', runMode: 'direct',
    inputHint: '提供站点、语言、产品事实、现有 Listing 和任务目标。', inputSchema: objectSchema({
      marketplace: select('Amazon 站点', 'Listing 所属站点。', MARKETPLACES, 'US'),
      locale: text('目标语言与地区', '例如 en-US、de-DE、fr-FR。', { format: 'single-line', maxLength: 40 }),
      productFacts: text('已确认产品事实', '材质、尺寸、包装、功能、认证和限制；未知项不要猜。'),
      currentListing: text('现有 Listing', '可选；粘贴标题、五点、描述和后台搜索词。', { minLength: 0 }),
      goal: select('任务', '选择审计、重写或两者。', ['audit', 'rewrite', 'audit-and-rewrite'], 'audit-and-rewrite', { audit: '仅审计', rewrite: '仅重写', 'audit-and-rewrite': '审计并重写' }),
    }, ['marketplace', 'locale', 'productFacts', 'goal']),
    tools: tools('listing_quality_audit', 'listing_audit', 'listing_generate', 'title_builder', 'restricted_words_checker', 'compliance_checklist', 'keyword_coverage_audit', 'backend_search_terms_optimizer', 'web_search', 'export_data'),
    toolRequirements: [
      toolGroup('listing-workbench', '需要 Listing 审查或生成工具', 'listing_quality_audit', 'listing_audit', 'listing_generate'),
      toolGroup('claim-safety', '需要声明与敏感词检查工具', 'restricted_words_checker', 'compliance_checklist'),
    ],
    modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'listing-workbench', 'claim-safety'],
    instructions: '把产品事实与营销表达严格分开。先检查现有内容中的缺失事实、相互矛盾、绝对化/医疗/环保/认证声明、站点字符限制和关键词堆砌；政策类结论需要当前来源。重写时只使用已确认事实，按目标地区自然表达并保持品牌术语一致。工具检查结果是风险提示，不替代法律意见。交付：阻断问题、建议修订、可直接审阅的标题/五点/描述/后台词、关键词覆盖和仍需证明的声明清单。',
  },
  {
    ...activeDefaults,
    key: 'unit-economics', name: '单品经济模型', description: '计算单品利润、盈亏平衡广告空间和成本敏感性；适用于定价、供应商报价和投放边界决策。',
    category: '数据 & 分析', categoryKey: 'analytics', icon: 'calculator', defaultProfileId: 'analysis', runMode: 'direct',
    inputHint: '填写站点、币种、售价、采购及头程成本；费用未知时明确标注。', inputSchema: objectSchema({
      marketplace: select('Amazon 站点', '费用与币种所属站点。', MARKETPLACES, 'US'),
      currency: text('币种', 'ISO 4217 代码，例如 USD、EUR、GBP。', { format: 'single-line', minLength: 3, maxLength: 3 }),
      salePrice: number('售价', '含税或不含税必须在备注说明。', { minimum: 0, maximum: 1_000_000 }),
      productCost: number('采购成本', '单件采购或制造成本。', { minimum: 0, maximum: 1_000_000 }),
      inboundCost: number('头程及到岸成本', '单件头程、关税和清关等；未知可留空。', { minimum: 0, maximum: 1_000_000 }),
      otherCosts: text('其他费用与假设', 'FBA 费、佣金、退货率、税、优惠、广告占比、尺寸重量和数据来源。', { minLength: 0, maxLength: 4000 }),
    }, ['marketplace', 'currency', 'salePrice', 'productCost']),
    tools: tools('fba_profit_calculator', 'landed_cost_estimator', 'profit_margin_waterfall', 'breakeven_acos', 'breakeven_units', 'roi_payback_calculator', 'dimensional_weight_calculator', 'fba_storage_fee_estimator', 'export_data'),
    toolRequirements: [toolGroup('unit-economics-calculator', '需要至少一种单品利润计算工具', 'fba_profit_calculator', 'profit_margin_waterfall')],
    modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'unit-economics-calculator'],
    instructions: '先核对币种、税口径、售价是否含税、费用周期和单件/批次口径。缺失费用不能默认为零；分别列已知、未知和假设。用工具计算基础情景，并对售价、采购/头程、平台费、退货和广告做高低情景。每个结论附公式或工具输入，避免双重计费。交付：单位利润瀑布、毛利/净利、盈亏平衡 ACOS、敏感性、最大可承受成本和需要补齐的数据。',
  },
  {
    ...activeDefaults,
    key: 'ppc-search-term-triage', name: 'PPC 搜索词分诊', description: '从真实广告报表识别浪费、否定词、出价和预算动作；适用于周度优化和异常 ACOS 排查。',
    category: '广告 & 流量', categoryKey: 'ads', icon: 'megaphone', defaultProfileId: 'analysis', runMode: 'agent-chat',
    inputHint: '在 Agent 对话中上传搜索词或广告活动报表，并说明站点、归因窗口和目标。', inputSchema: objectSchema({
      marketplace: select('Amazon 站点', '广告所属站点。', MARKETPLACES, 'US'),
      objective: select('优化目标', '本轮优先目标。', ['profit', 'growth', 'launch', 'efficiency'], 'efficiency', { profit: '利润', growth: '增长', launch: '新品启动', efficiency: '效率' }),
      attributionWindow: text('归因窗口', '例如 7 天点击 / 14 天点击。', { format: 'single-line', minLength: 0, maxLength: 100 }),
      constraints: text('预算与约束', '目标 ACOS/TACOS、预算、品牌词保护和不得调整的活动。', { minLength: 0, maxLength: 3000 }),
    }, ['marketplace', 'objective']),
    tools: tools('data_file_analyze', 'ppc_campaign_diagnosis', 'negative_keyword_recommender', 'ppc_bid_calculator', 'tacos_analyzer', 'tacos_target_planner', 'ppc_dayparting_optimizer', 'keyword_priority_matrix', 'chart_generate', 'export_data'),
    toolRequirements: [toolGroup('ads-report-analysis', '需要广告报表分析工具', 'data_file_analyze'), toolGroup('ppc-diagnosis', '需要 PPC 诊断工具', 'ppc_campaign_diagnosis', 'tacos_analyzer')],
    modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'uploaded-data', 'ads-report-analysis', 'ppc-diagnosis'],
    instructions: '只基于用户上传的真实广告报表分析。先确认站点、归因窗口、币种、报表层级、目标 ACOS/TACOS 和数据日期；检查重复、缺失和零转化长尾。把动作分成否定、降价、提价、迁移、扩词、观察，并为每项给出触发数据和风险。不得在低样本下做确定性结论，不得把 ACOS 与 TACOS 混用。交付：异常摘要、优先动作表、建议否定词、预算/出价边界、需要人工确认项和下次复盘指标。',
  },
  {
    ...activeDefaults,
    key: 'inventory-replenishment', name: '补货与断货防线', description: '根据销量、库存、在途和交期计算补货点与情景风险；适用于采购排期、旺季备货和现金约束协调。',
    category: '运营 & 客服', categoryKey: 'ops', icon: 'package', defaultProfileId: 'analysis', runMode: 'direct',
    inputHint: '填写 SKU、日均销量、交期、安全天数、现货和在途。', inputSchema: objectSchema({
      sku: text('SKU / ASIN', '需要规划的产品标识。', { format: 'single-line', maxLength: 120 }),
      marketplace: select('Amazon 站点', '库存所属站点。', MARKETPLACES, 'US'),
      averageDailyUnits: number('日均销量', '注明所用时间窗口和是否含促销。', { minimum: 0, maximum: 10_000_000 }),
      leadTimeDays: number('总交期（天）', '生产、质检、运输、清关和入仓总和。', { minimum: 0, maximum: 730 }),
      safetyDays: number('安全库存天数', '根据波动和缺货代价设置。', { minimum: 0, maximum: 365, default: 14 }),
      onHandUnits: number('可售库存', '当前真实可售数量。', { minimum: 0, maximum: 1_000_000_000 }),
      inboundUnits: number('在途库存', '已下单且可确认的在途数量。', { minimum: 0, maximum: 1_000_000_000, default: 0 }),
      notes: text('季节性与约束', '促销、旺季、MOQ、现金预算和仓储限制。', { minLength: 0, maxLength: 3000 }),
    }, ['sku', 'marketplace', 'averageDailyUnits', 'leadTimeDays', 'safetyDays', 'onHandUnits']),
    tools: tools('inventory_reorder_point', 'inventory_forecast', 'inventory_budget_allocator', 'cashflow_runway_planner', 'fba_storage_fee_estimator', 'seasonality_planner', 'export_data'),
    toolRequirements: [toolGroup('replenishment-calculator', '需要补货点或需求预测工具', 'inventory_reorder_point', 'inventory_forecast')],
    modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'replenishment-calculator'],
    instructions: '先核对销量窗口、库存口径、在途可信度和总交期组成。用工具计算需求覆盖天数、再订货点和建议数量，并分别给基础、增长和延误情景。促销或旺季销量不能直接用普通日均外推；缺少波动数据时明确安全库存只是输入假设。交付：预计断货日、最晚下单日、建议补货量、现金与仓储影响、情景表和需要监控的预警值。',
  },
  {
    ...activeDefaults,
    key: 'voc-action-plan', name: 'VOC 产品改进闭环', description: '把真实评论或客服反馈聚类为产品、Listing、包装和客服动作；适用于差评复盘与版本迭代。',
    category: '运营 & 客服', categoryKey: 'ops', icon: 'messages', defaultProfileId: 'analysis', runMode: 'agent-chat',
    inputHint: '在 Agent 对话中上传评论/客服数据，或提供已绑定真实评论源的 ASIN。', inputSchema: objectSchema({
      marketplace: select('Amazon 站点', '评论或反馈所属站点。', MARKETPLACES, 'US'),
      asin: text('ASIN', '可选；仅在已绑定真实评论源时使用。', { format: 'single-line', minLength: 0, maxLength: 20 }),
      sourceNotes: text('数据来源与范围', '说明上传文件、SP-API、客服工单或公开资料，以及日期和样本范围。'),
      decision: text('要支持的决策', '例如产品改版、包装改进、Listing 修订或客服 SOP。', { maxLength: 1000 }),
    }, ['marketplace', 'sourceNotes', 'decision']),
    tools: tools('data_file_analyze', 'review_mine', 'review_summary', 'voc_tag', 'review_response_writer', 'return_rate_diagnoser', 'chart_generate', 'export_data'),
    toolRequirements: [toolGroup('customer-voice-source', '需要评论、VOC 或数据文件分析工具', 'review_mine', 'review_summary', 'voc_tag', 'data_file_analyze')],
    modelRequirements: { toolCalling: true, vision: false }, requirements: ['model-connection', 'uploaded-data-or-bound-review-source', 'customer-voice-source'],
    instructions: '只把真实上传数据或明确标注来源的评论当客户声音。先记录来源、日期、样本量、站点、星级覆盖和可能的选择偏差；工具返回合成或占位数据时必须排除，不能计入支持数。按问题、场景、严重度、频次和可控性聚类，并把证据映射到产品、包装、Listing、物流或客服动作。交付：主题与证据、影响用户、优先级、根因假设、责任动作、验证指标和示例回复；禁止利诱改评或承诺未授权补偿。',
  },
];

const reserved: SkillDef[] = CATEGORIES.flatMap((category, categoryIndex) => Array.from({ length: 4 }, (_, index) => {
  const id = String(categoryIndex * 4 + index + 1).padStart(2, '0');
  return {
    key: `skill_${id}`, name: `预留技能 ${id}`, description: '保留的稳定技能入口；当前没有经过评审的指令、依赖和输入契约，因此不可执行。',
    category: category.label, categoryKey: category.key, icon: category.icon, status: 'reserved' as const,
    instructions: '', inputHint: '尚未配置', inputSchema: requestSchema('任务输入', '技能启用后配置。'), tools: [], toolRequirements: [],
    modelRequirements: { toolCalling: false, vision: false }, runMode: 'agent-chat' as const, defaultProfileId: 'general',
    source: 'builtin' as const, sourceUrl: SOURCE_URL, referenceUrls: DESIGN_REFERENCES, license: 'MIT', version: '0.0.0',
    compatibility: 'Reserved LinkFox catalog slot; not executable.', requirements: [], allowExternalTools: false,
  };
}));

export const SKILLS: SkillDef[] = [...active, ...reserved];

export function validateSkillCatalog(skills: readonly SkillDef[] = SKILLS): void {
  const keys = new Set<string>();
  for (const skill of skills) {
    const validKey = skill.status === 'reserved' ? /^skill_\d{2}$/.test(skill.key) : /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.key);
    if (!validKey || skill.key.length > 64) throw new Error(`invalid skill key: ${skill.key}`);
    if (keys.has(skill.key)) throw new Error(`duplicate skill key: ${skill.key}`);
    keys.add(skill.key);
    if (!skill.description.trim() || skill.description.length > 1024) throw new Error(`invalid skill description: ${skill.key}`);
    if (skill.status === 'active' && !skill.instructions.trim()) throw new Error(`active skill has no instructions: ${skill.key}`);
    if (!/^\d+\.\d+\.\d+$/.test(skill.version)) throw new Error(`invalid skill version: ${skill.key}`);
    if (!skill.compatibility.trim() || skill.compatibility.length > 500) throw new Error(`invalid compatibility: ${skill.key}`);
    if (skill.sourceUrl && !skill.sourceUrl.startsWith('https://')) throw new Error(`invalid source URL: ${skill.key}`);
    if (skill.referenceUrls?.some((url) => !url.startsWith('https://'))) throw new Error(`invalid reference URL: ${skill.key}`);
    const granted = new Set(skill.tools ?? []);
    if (granted.size !== (skill.tools ?? []).length) throw new Error(`duplicate tool grant: ${skill.key}`);
    for (const requirement of skill.toolRequirements ?? []) {
      if (!requirement.anyOf.length || requirement.anyOf.some((name) => !granted.has(name))) throw new Error(`invalid tool requirement ${requirement.key}: ${skill.key}`);
    }
    const propertyNames = Object.keys(skill.inputSchema.properties);
    if (skill.inputSchema.type !== 'object' || skill.inputSchema.additionalProperties !== false || !propertyNames.length) throw new Error(`invalid input schema: ${skill.key}`);
    if (skill.inputSchema.required.some((name) => !skill.inputSchema.properties[name])) throw new Error(`unknown required input: ${skill.key}`);
    for (const [name, property] of Object.entries(skill.inputSchema.properties)) {
      if (!/^[a-z][A-Za-z0-9]*$/.test(name) || !property.title.trim()) throw new Error(`invalid input property ${name}: ${skill.key}`);
      if (property.enum && (property.type !== 'string' || !property.enum.length || property.default !== undefined && !property.enum.includes(String(property.default)))) throw new Error(`invalid input enum ${name}: ${skill.key}`);
    }
  }
}

validateSkillCatalog();

export function listSkills(): SkillDef[] {
  return SKILLS;
}

export function getSkill(key: string): SkillDef | undefined {
  return SKILLS.find((skill) => skill.key === key);
}

function publicInputSchema(schema: SkillInputSchema): SkillInputSchema {
  return {
    type: 'object', additionalProperties: false, required: [...schema.required],
    properties: Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, { ...value, ...(value.enum ? { enum: [...value.enum] } : {}), ...(value.enumLabels ? { enumLabels: { ...value.enumLabels } } : {}) }])),
  };
}

/** Public, inspectable contract. Credentials and executable remote content are never included. */
export function toPublicSkill(skill: SkillDef) {
  return {
    key: skill.key, name: skill.name, description: skill.description, category: skill.category, categoryKey: skill.categoryKey,
    icon: skill.icon, status: skill.status, inputHint: skill.inputHint ?? '', inputSchema: publicInputSchema(skill.inputSchema),
    examples: [...(skill.examples ?? [])], hasTools: !!skill.tools?.length, tools: [...(skill.tools ?? [])],
    toolRequirements: (skill.toolRequirements ?? []).map((item) => ({ ...item, anyOf: [...item.anyOf] })),
    modelRequirements: { ...skill.modelRequirements }, runMode: skill.runMode, defaultProfileId: skill.defaultProfileId,
    instructions: skill.instructions, source: skill.source ?? 'builtin', sourceUrl: skill.sourceUrl ?? '',
    referenceUrls: [...(skill.referenceUrls ?? [])], license: skill.license ?? 'MIT', version: skill.version,
    compatibility: skill.compatibility, requirements: [...(skill.requirements ?? [])], allowExternalTools: !!skill.allowExternalTools,
  };
}
