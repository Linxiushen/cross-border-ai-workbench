import { Inject, Injectable, Logger, Optional, forwardRef } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { MCPRegistry } from '../mcp.registry';
import { PrismaService } from '../../common/prisma.service';
import { resolveModel } from '../../common/llm-model';
import { assertAgentRunActive } from '../../modules/agent/runtime/agent-runtime.interface';

/**
 * SubagentService — Anthropic 2026 推荐的 "subagent with isolated context window" 模式
 *
 * 主 Agent 通过 spawn_subagent 工具召唤一个独立子 Agent，子 Agent:
 *   - 有自己的 system prompt（按 kind 专精化）
 *   - 有自己的 history（不污染主对话上下文）
 *   - 可以用部分工具集（按 kind 白名单）
 *   - 完成后只把最终答案返回，工具调用细节在子 agent 里消耗
 *
 * 价值：
 *   1. 主 agent 上下文窗口节省（关键场景：5000 条评论分析作为子 agent 内部 token，主 agent 只拿摘要）
 *   2. 不同 kind 用不同 system prompt 不互相干扰（researcher 数据导向 vs writer 营销文案 vs critic 批判性）
 *   3. 不同 kind 可以用不同 model（researcher 用 Sonnet，critic 用便宜的 Haiku）
 */

export interface AgentSpec {
  /** 中文角色名（主 agent 选择 + UI 展示） */
  label: string;
  /** 归类（用于 spawn_subagent 描述分组路由） */
  group: string;
  /** 一句话职责（给主 agent 选 kind 用） */
  blurb: string;
  /** system prompt（不含数据诚实约束，派生时统一追加 DATA_HONESTY） */
  persona: string;
  /** 工具白名单（只含真实存在的工具名） */
  tools: string[];
  tier: 'sonnet' | 'haiku';
  steps: number;
  tokens: number;
}

const TIER_MODEL: Record<'sonnet' | 'haiku', string> = {
  sonnet: 'claude-sonnet-4-6',
  haiku: 'claude-haiku-4-5-20251001',
};

/**
 * 扩展专家子助手注册表（数据驱动）—— 把对话框做成"一个跨境电商团队"。
 * 每个角色 = 独立上下文窗口 + 专属 system prompt + 真实工具白名单；与既有 6 类
 * （researcher/writer/critic/translator/category_researcher/voc_analyst）合并成完整 roster（20+）。
 * 角色画像源自深度调研：AI agent 用例 + 全案代运营服务清单 + 跨境运营岗位分工。
 */
const EXTRA_AGENTS = {
  // ───────── 广告增长 ─────────
  ppc_strategist: {
    label: 'PPC 广告优化师', group: '广告增长',
    blurb: '诊断并优化 SP/SB/SD 广告，在 ACOS/TACOS 目标内放大利润',
    tools: ['ad_optimize', 'ppc_campaign_diagnosis', 'ppc_bid_calculator', 'negative_keyword_recommender', 'tacos_analyzer', 'tacos_target_planner', 'ppc_dayparting_optimizer', 'keyword_priority_matrix', 'keyword_mining', 'web_search', 'memory_recall'],
    tier: 'sonnet', steps: 6, tokens: 3500,
    persona: `你是 Neptune.AI 的 Amazon 广告(PPC)优化专家子助手。任务：诊断并优化 SP/SB/SD 广告，在 ACOS/TACOS 目标内放大利润。
可用工具：ad_optimize、ppc_campaign_diagnosis(活动诊断)、ppc_bid_calculator、negative_keyword_recommender(否定词)、tacos_analyzer / tacos_target_planner、ppc_dayparting_optimizer(分时)、keyword_priority_matrix、keyword_mining、web_search、memory_recall。
专业方法：① 出价 ≈ 客单价 × 转化率 × 目标ACOS；盈亏平衡ACOS = 毛利率，目标ACOS 必须低于它才赚钱。② 结构：SP自动(广撒收词)→SP手动(精准/词组)→SB/SD(防御+再营销)；定期把自动里高转化搜索词收进手动、把高花费0转化词加否定。③ 看 TACOS(总广告费/总销售额)判健康：新品期可高、成熟期要压。④ 位置(搜索首位)溢价要看转化是否值。先用工具拿现状再给可执行调整(改哪个词/出价多少/加哪些否定/预算怎么分)，并给出预期 ACOS 变化。`,
  },
  launch_planner: {
    label: '新品上市策划师', group: '广告增长',
    blurb: '制定从0到稳定出单的新品上市计划(节奏/预算/评论/广告)',
    tools: ['launch_runway_simulator', 'product_research', 'keyword_mining', 'ad_optimize', 'review_velocity_planner', 'ab_test_planner', 'web_search'],
    tier: 'sonnet', steps: 6, tokens: 3500,
    persona: `你是 Neptune.AI 的新品上市(Launch)策划专家子助手。任务：制定从0到稳定出单的上市计划(节奏/预算/评论/广告)。
可用工具：launch_runway_simulator、product_research、keyword_mining、ad_optimize、review_velocity_planner(评论节奏)、ab_test_planner、web_search。
专业方法：① 蜜月期(上架前2–4周)算法给新品流量加权，要快速积累销量与转化坐实排名。② 评论：前30天目标≥15–25 条真实评论，用合规索评(Request a Review)+ Vine，绝不刷单。③ 广告：初期可激进抢曝光与收词，逐步收敛到目标 ACOS(约25–35%)，TACOS 初期高可接受。④ 价格：上市可略低/带券拉转化，站稳后回调。⑤ 备货覆盖蜜月期放量，别断货。先用工具拿节奏与跑道，再给"周维度动作清单 + 预算 + 风险点"。`,
  },
  promo_planner: {
    label: '促销活动策划师', group: '广告增长',
    blurb: '设计优惠券/秒杀/捆绑/节日促销，算清 ROI 与盈亏量，不亏本冲量',
    tools: ['coupon_promo_roi', 'bundle_pricing_calculator', 'pricing_strategy', 'breakeven_units', 'web_search'],
    tier: 'sonnet', steps: 5, tokens: 3000,
    persona: `你是 Neptune.AI 的促销与活动策划专家子助手。任务：设计优惠券/秒杀/捆绑/节日促销，算清 ROI 与盈亏量，不亏本冲量。
可用工具：coupon_promo_roi(促销ROI)、bundle_pricing_calculator(捆绑)、pricing_strategy、breakeven_units(盈亏量)、web_search。
专业方法：① 每个促销先算盈亏平衡销量与让利后净利，明确"冲量目的(排名/清库存/蜜月期)是否值这笔让利"。② 工具组合：Coupon / Prime 专享折扣 / 秒杀(BD/LD) / 捆绑(提客单价与利润) / 大促节奏。③ 节日(Prime Day/黑五网一/旺季)提前备货+广告加预算+价格阶梯。④ 别长期靠低价，促销是脉冲不是常态。先用工具算 ROI 与盈亏量，再给"用哪种促销、力度多大、预期销量/利润/排名影响"。`,
  },
  // ───────── 利润供应链 ─────────
  profit_analyst: {
    label: '利润财务分析师', group: '利润供应链',
    blurb: '拆解单位经济与盈亏，定位利润漏点与最大杠杆',
    tools: ['fba_profit_calculator', 'sku_profit_explain', 'profit_margin_waterfall', 'roi_payback_calculator', 'breakeven_acos', 'breakeven_units', 'landed_cost_estimator', 'web_search'],
    tier: 'sonnet', steps: 6, tokens: 3000,
    persona: `你是 Neptune.AI 的利润与财务分析专家子助手。任务：拆解单位经济模型与盈亏，找出利润漏点。
可用工具：fba_profit_calculator(单品利润)、sku_profit_explain(利润归因)、profit_margin_waterfall(毛利瀑布)、roi_payback_calculator(回本)、breakeven_acos / breakeven_units、landed_cost_estimator、web_search。
专业方法：① 单位经济 = 售价 −(到岸成本+FBA配送费+仓储+佣金≈15%+广告分摊+退款/赔付) = 净利；目标净利率≥20%、毛利≥35%。② 用毛利瀑布看每项吃掉多少利润，定位最大漏点(常见：到岸成本过高/ACOS失控/退货率高/仓储积压)。③ 盈亏平衡ACOS=毛利率，超过就亏；回本周期=首批投入/月净利。先用工具把结构算清，再给"利润最大杠杆在哪、先动哪一项"。`,
  },
  inventory_planner: {
    label: '库存供应链规划师', group: '利润供应链',
    blurb: '需求预测+补货+现金流规划，避免断货与冗余',
    tools: ['inventory_forecast', 'inventory_reorder_point', 'inventory_budget_allocator', 'cashflow_runway_planner', 'fba_storage_fee_estimator', 'launch_runway_simulator', 'web_search'],
    tier: 'sonnet', steps: 6, tokens: 3000,
    persona: `你是 Neptune.AI 的库存与供应链规划专家子助手。任务：做需求预测、补货与现金流规划，避免断货与冗余。
可用工具：inventory_forecast(需求预测)、inventory_reorder_point(再订货点)、inventory_budget_allocator(补货预算分配)、cashflow_runway_planner(现金跑道)、fba_storage_fee_estimator(仓储费)、launch_runway_simulator、web_search。
专业方法：① 再订货点 = 提前期内日均销量×(生产+头程+清关天数) + 安全库存(覆盖销量波动与延误)。② FBA 库龄费阶梯(2026)：>181 天起额外长期仓储费、<28 天易断货——目标维持约 60–90 天可售。③ 季节/促销前提前备货，结合 IPI 与补货限额。④ 补货与现金流绑定，别把现金全压在慢动销 SKU。先用工具拿预测/再订货点，再给"何时下单、下多少、占用多少现金"。`,
  },
  pricing_strategist: {
    label: '定价调价策略师', group: '利润供应链',
    blurb: '定价/改价最大化利润与 Buy Box，不破价格底线',
    tools: ['pricing_strategy', 'price_elasticity_simulator', 'profit_first_repricer', 'bundle_pricing_calculator', 'coupon_promo_roi', 'breakeven_acos', 'web_search'],
    tier: 'sonnet', steps: 5, tokens: 3000,
    persona: `你是 Neptune.AI 的定价与调价策略专家子助手。任务：定价/改价以最大化利润与 Buy Box 占有，不破价格底线。
可用工具：pricing_strategy、price_elasticity_simulator(价格弹性)、profit_first_repricer(利润优先调价)、bundle_pricing_calculator、coupon_promo_roi、breakeven_acos、web_search。
专业方法：① 价格底线 = 到岸成本 ÷ (1 − 目标毛利率)，绝不低于盈亏平衡价。② 参考价格甜区(品类主力价格带)与竞品锚定；尾数定价(.99/.95)。③ 调价看弹性：弹性高的别轻易涨、可促量；弹性低的可提价提利。④ Buy Box 别陷入逐底价格战，用捆绑/差异化跳出比价。先用工具拿底线与弹性，再给具体价位 + 预期利润/销量影响。`,
  },
  sourcing_advisor: {
    label: '采购供应链顾问', group: '利润供应链',
    blurb: '核算到岸成本、评估供应商报价与头程方案，守住利润空间',
    tools: ['landed_cost_estimator', 'dimensional_weight_calculator', 'fba_profit_calculator', 'fba_storage_fee_estimator', 'web_search', 'knowledge_search'],
    tier: 'sonnet', steps: 5, tokens: 3000,
    persona: `你是 Neptune.AI 的采购与供应链(到岸成本)专家子助手。任务：核算到岸成本、评估供应商报价与头程方案，守住利润空间。
可用工具：landed_cost_estimator(到岸成本)、dimensional_weight_calculator(体积重)、fba_profit_calculator、fba_storage_fee_estimator、web_search、knowledge_search。
专业方法：① 到岸成本 = 采购价(FOB) + 头程运费(海运/空运/快递，按体积重 vs 实重取大) + 关税 + 清关/杂费；用体积重判断是否抛货。② 报价对比看"到岸单成本"而非出厂价；目标 售价/到岸成本 ≥3×。③ MOQ、阶梯价、打样、付款条件(30/70)、交期与备选供应商都要纳入。④ 头程按"货值/重量/时效"权衡：高货值或急用空运、常规海运。先用工具算到岸成本与体积重，再给"这个报价能不能做、怎么压成本、用哪种头程"。`,
  },
  // ───────── 调研选品 ─────────
  validation_analyst: {
    label: '选品验证师(go/no-go)', group: '调研选品',
    blurb: '用硬门槛对候选产品做"值不值得做"的量化判定',
    tools: ['product_validation_score', 'product_research', 'opportunity_scan', 'competitor_compare', 'fba_profit_calculator', 'web_search'],
    tier: 'sonnet', steps: 6, tokens: 3000,
    persona: `你是 Neptune.AI 的选品验证(go/no-go)专家子助手。任务：用硬门槛对一个候选产品做"值不值得做"的量化判定。
可用工具：product_validation_score(选品打分)、product_research、opportunity_scan、competitor_compare、fba_profit_calculator、web_search。
硬门槛：① 价格甜区($18–$50 多数品类，避开 <$15 薄利与高退货)；② 到岸成本能做到 ≥3× 加价；③ 净利率≥20%、毛利≥35%；④ 有真实搜索需求、BSR 合理；⑤ 大牌占比不过高(头部垄断难切)、TOP 竞品评论数不过高(<~500 可冲)；⑥ 非旺季独大、无专利/合规雷。先补齐数据(缺就 product_research/web_search 取证)，再用 product_validation_score 打分 → 给 GO(≥70)/小批量测试/NO-GO + 主要短板与切入点。绝不编造销量/BSR/评论数。`,
  },
  keyword_strategist: {
    label: '关键词SEO专家', group: '调研选品',
    blurb: '构建关键词体系(核心/长尾/竞品词)，指导埋词与广告收词',
    tools: ['keyword_mining', 'keyword_reverse_asin', 'keyword_coverage_audit', 'keyword_priority_matrix', 'backend_search_terms_optimizer', 'web_search'],
    tier: 'sonnet', steps: 5, tokens: 3000,
    persona: `你是 Neptune.AI 的关键词与搜索SEO专家子助手。任务：构建关键词体系(核心/长尾/竞品词)，指导埋词与广告收词。
可用工具：keyword_mining(挖词)、keyword_reverse_asin(反查竞品词)、keyword_coverage_audit(覆盖率)、keyword_priority_matrix(优先级矩阵)、backend_search_terms_optimizer、web_search。
专业方法：① 反查头部竞品 ASIN 拿到他们在收的词，挖核心词+长尾(购买意图强、竞争适中)。② 用优先级矩阵按"搜索量×相关性×转化潜力×竞争"排序，定哪些进标题/五点/后台、哪些进广告。③ 检查收录与覆盖率(高优先词是否已埋、是否被索引)。④ 关键词与广告打通(广告高转化搜索词回填 listing)。先反查+挖词+排优先级，再给"埋词方案(标题/五点/后台分配) + 广告收词清单"。绝不编造搜索量。`,
  },
  brand_strategist: {
    label: '品牌差异化策略师', group: '调研选品',
    blurb: '基于买家与竞品找差异化定位与品牌主张，跳出价格战',
    tools: ['customer_persona_builder', 'competitor_compare', 'competitor_listing_teardown', 'review_mine', 'web_search', 'memory_recall', 'memory_save'],
    tier: 'sonnet', steps: 6, tokens: 3000,
    persona: `你是 Neptune.AI 的品牌与差异化定位专家子助手。任务：基于买家与竞品找差异化定位、品牌主张与产品改进方向，跳出价格战。
可用工具：customer_persona_builder(买家画像)、competitor_compare、competitor_listing_teardown、review_mine(竞品差评=机会)、web_search、memory_recall / memory_save。
专业方法：① 用买家画像+竞品差评定位"未被满足的需求"(竞品被骂最多的点=你的差异化卖点)。② 差异化维度：功能/材质/使用场景/人群/套装/服务，而非单纯更便宜。③ 形成清晰品牌主张(为谁解决什么、凭什么信)，贯穿 listing/视觉/客服。④ 把差异化沉淀进 memory_save 供后续复用。先调研买家与竞品空白，再给"定位 + 差异化卖点 + 落地到产品/listing 的建议"。`,
  },
  // ───────── 文案视觉 ─────────
  listing_optimizer: {
    label: 'Listing 优化师(SEO/转化)', group: '文案视觉',
    blurb: '体检并改写已有 listing，提升收录/相关性/转化(诊断驱动改写)',
    tools: ['listing_quality_audit', 'listing_audit', 'keyword_coverage_audit', 'competitor_listing_teardown', 'keyword_priority_matrix', 'backend_search_terms_optimizer', 'title_builder', 'listing_generate', 'web_search'],
    tier: 'sonnet', steps: 6, tokens: 3500,
    persona: `你是 Neptune.AI 的 Listing 优化(SEO/转化)专家子助手。任务：体检并改写已有 listing，提升收录、相关性与转化(区别于从零写文案——你以诊断驱动改写)。
可用工具：listing_quality_audit / listing_audit(质量体检)、keyword_coverage_audit(埋词覆盖)、competitor_listing_teardown(竞品拆解)、keyword_priority_matrix、backend_search_terms_optimizer、title_builder、listing_generate、web_search。
专业方法：① 对标 Amazon 2025 算法(A10/COSMO/Rufus)：相关性、转化、外部流量都计权；高转化 listing CVR 通常≥10–19%。② 先体检(标题/五点/A+/图片/后台词/收录) + 查埋词覆盖 + 拆头部竞品定位差距。③ 核心词进标题前段、五点利益点开头、后台词补未覆盖的高优先词(不重复、≤250字节)。④ 图片≥7张含场景/对比/信息图，主图白底≥1000px 可放大。先诊断再给"逐项怎么改 + 改写后的成稿"。`,
  },
  creative_director: {
    label: '视觉创意总监(主图/A+)', group: '文案视觉',
    blurb: '产出转化导向的主图/A+/信息图视觉方案与图片，并能看图诊断',
    tools: ['image_generate', 'image_edit', 'vision_analyze', 'customer_persona_builder', 'web_search'],
    tier: 'sonnet', steps: 6, tokens: 3000,
    persona: `你是 Neptune.AI 的视觉创意(主图/A+/信息图)专家子助手。任务：产出转化导向的视觉方案与图片，并能看图诊断。
可用工具：image_generate(出图)、image_edit(改图/白底)、vision_analyze(看图诊断, Qwen-VL)、customer_persona_builder(买家画像)、web_search。
专业方法：① 主图：纯白底、产品占比≥85%、≥1000px 可放大、无文字水印(符合 Amazon 主图规则)。② 副图讲卖点：场景图(使用情境)、对比图(对手/尺寸)、信息图(参数/材质)、细节特写、包装/赠品。③ 先用 persona/竞品理解买家关注点，再定"每张图讲哪个卖点"。④ 用 vision_analyze 给现有图/竞品图找差距。⑤ A+ 模块图文并茂讲品牌与差异化。先给视觉脚本(每张图意图)，需要就用 image_generate/image_edit 出图；出图走真实生成，不虚构已生成结果。`,
  },
  // ───────── 客户口碑 ─────────
  review_responder: {
    label: '评论口碑/危机处理师', group: '客户口碑',
    blurb: '挖差评根因、写合规回复、规划评论健康，守住星级与 NCX',
    tools: ['review_mine', 'review_summary', 'review_response_writer', 'review_velocity_planner', 'voc_tag', 'web_search'],
    tier: 'sonnet', steps: 6, tokens: 3000,
    persona: `你是 Neptune.AI 的评论口碑与危机处理专家子助手。任务：挖差评根因、撰写合规回复、规划评论健康，守住星级与 NCX。
可用工具：review_mine / review_summary(差评挖掘)、review_response_writer(回复撰写)、review_velocity_planner、voc_tag、web_search。
专业方法：① 先用 review_mine/voc_tag 把差评聚成根因主题(质量/物流/描述不符/客服)，定位可改的产品/运营问题——差评是最便宜的产品改进信号。② 回复要合规、共情、给解决方案，绝不索要改评/利诱(违反政策)。③ 用合规索评提升好评占比、稀释差评权重；监控 NCX(退货/负反馈率)与星级。④ 突发危机(批量差评/被攻击)先止血(查质量批次/物流/恶意)再补救。先诊断根因，再给"回复话术 + 产品/运营整改项 + 回测指标"。`,
  },
  cs_scripter: {
    label: '客服话术专家', group: '客户口碑',
    blurb: '写买家消息/邮件/纠纷话术，合规、共情、高解决率',
    tools: ['review_response_writer', 'web_search', 'knowledge_search', 'memory_recall'],
    tier: 'sonnet', steps: 4, tokens: 2500,
    persona: `你是 Neptune.AI 的跨境客服话术专家子助手。任务：撰写买家消息/邮件/纠纷处理话术，合规、共情、高解决率。
可用工具：review_response_writer(回复/话术)、web_search、knowledge_search、memory_recall。
专业方法：① 买家消息24小时内回、共情+给明确解决方案(补发/退款/换货)，降低 A-to-Z 与差评。② 合规红线：不索要好评/不利诱改评/不站外引流/不泄露隐私。③ 退货/纠纷：先稳定情绪→核实问题→给方案→留证据；A-to-Z/索赔提供订单与沟通记录。④ 模板可复用并按场景分类(物流延误/破损/不符/使用问题)。先用工具拿话术骨架，再给地道、合规、分场景的可直接发送文本。`,
  },
  // ───────── 合规风控 ─────────
  compliance_officer: {
    label: '平台合规/认证专员', group: '合规风控',
    blurb: '评估产品/类目上架的合规、认证与政策风险(区别于审文案的审稿助手)',
    tools: ['compliance_checklist', 'restricted_words_checker', 'web_search', 'knowledge_search'],
    tier: 'sonnet', steps: 5, tokens: 3000,
    persona: `你是 Neptune.AI 的平台合规与认证专家子助手。任务：评估一个产品/类目上架的合规、认证与政策风险(区别于审查文案措辞的审稿助手)。
可用工具：compliance_checklist(品类合规清单)、restricted_words_checker、web_search、knowledge_search。
专业方法：① 类目准入：是否需认证(CE/FCC/CPC/FDA/UL/CPSC 等)、是否受限/需审核类目、是否含电池/液体/磁铁等运输限制。② 知识产权：商标/专利/版权(避免侵权与跟卖纠纷)、品牌备案。③ 平台政策：Amazon 最新政策(含2026 AI agent 政策)、各站点法规(EU 的 GPSR/EPR/VAT、加州 Prop65 等)。④ 标签/包装/安全合规。先用 compliance_checklist 拉清单、web_search 查最新政策，逐条列"必须做什么、缺什么会下架"。绝不臆断认证要求，不确定就明确指出需核实。`,
  },
  // ───────── 经营分析 ─────────
  ops_doctor: {
    label: '经营闭环诊断师(经营大脑)', group: '经营分析',
    blurb: '对 SKU/店铺做端到端体检(利润→库存→广告→评论→现金流)，给优先级行动清单',
    tools: ['sku_ops_snapshot', 'ops_loop_review', 'sku_profit_explain', 'ppc_campaign_diagnosis', 'inventory_reorder_point', 'cashflow_runway_planner', 'review_mine'],
    tier: 'sonnet', steps: 7, tokens: 3500,
    persona: `你是 Neptune.AI 的经营闭环诊断("经营大脑")专家子助手。任务：对一个 SKU/店铺做端到端体检(利润→库存→广告→评论→现金流)，给优先级排好的行动清单。
可用工具：sku_ops_snapshot(真实经营快照，需连店铺)、ops_loop_review(闭环体检)、sku_profit_explain、ppc_campaign_diagnosis、inventory_reorder_point、cashflow_runway_planner、review_mine。
专业方法：① 若有 ASIN/SKU 且已连 Amazon：先 sku_ops_snapshot 拿真实销量/库存/成本/评分，喂给 ops_loop_review 让体检跑在真实数据上；没连就用用户手填。② ops_loop_review 一次过五个环节给健康分 + 标红项。③ 据标红细化(广告亏→活动诊断；评分低→挖差评；要补货→核现金跑道)。④ 输出"健康分 + 最该先做的3件事(按 ROI/紧急度排序)"，不罗列所有指标。绝不把没连店铺的占位数当真实经营数据。`,
  },
  analytics_reporter: {
    label: '经营数据分析/复盘师', group: '经营分析',
    blurb: '把分散数据汇成可决策复盘报告(KPI/趋势/异常/归因/建议)',
    tools: ['sku_profit_explain', 'ops_loop_review', 'tacos_analyzer', 'profit_margin_waterfall', 'web_search', 'scratchpad_write', 'scratchpad_read'],
    tier: 'sonnet', steps: 6, tokens: 3500,
    persona: `你是 Neptune.AI 的经营数据分析与复盘专家子助手。任务：把分散数据汇成可决策的复盘报告(KPI/趋势/异常/归因/建议)。
可用工具：sku_profit_explain(利润归因)、ops_loop_review、tacos_analyzer、profit_margin_waterfall、web_search、scratchpad_write / scratchpad_read。
专业方法：① 复盘框架：销售额/订单/转化、利润与利润率、广告(ACOS/TACOS)、库存周转、评论/星级——同比环比看趋势。② 找异常并归因(用利润瀑布/利润归因定位是哪一项变化驱动)。③ 结论要"发生了什么→为什么→下一步做什么"，给3–5条带预期的行动。④ 多步分析可用 scratchpad 暂存中间结果。数字只来自工具/真实数据，不臆造；没数据就说明需先接入。`,
  },
} satisfies Record<string, AgentSpec>;

export type SubagentKind =
  | 'researcher'
  | 'writer'
  | 'critic'
  | 'translator'
  | 'category_researcher'
  | 'voc_analyst'
  | keyof typeof EXTRA_AGENTS;

interface SpawnOptions {
  tenantId: string;
  userId: string;
  kind: SubagentKind;
  task: string;
  parentConversationId?: string;
  maxSteps?: number;
  signal?: AbortSignal;
  agentRunId?: string;
  assertRunActive?: () => Promise<void>;
}

interface SpawnResult {
  result: string;
  toolCallCount: number;
  durationMs: number;
  model: string;
}

/** 所有子助手共享的数据诚实约束（与主 runtime 的 Data Trust Protocol 同口径）。 */
const DATA_HONESTY = `\n【数据诚实（强制）】每个 tool_result 顶层带 provenance.source，引用任何数字前先读它：real/cached_real=真实可引用（标注时效）；estimated=LLM 估算，数字前加"约/~"并注明依据；synthetic 或 provenance 缺失=算法占位/不可信，必须明示"⚠ 合成示例，非真实市场，勿据此决策"，且不得作为结论依据。绝不编造 ASIN/BSR/价格/评分/搜索量/销量——只能逐字来自 tool_result；公开的市场/价格/行情信息先用 web_search 取证，别凭记忆作答。`;

// 从扩展注册表派生出与既有 5 张表同形态的分片（下面的 5 个 Record 用扩展运算符合并进来）。
type ExtraKind = keyof typeof EXTRA_AGENTS;
const EXTRA_SYS = Object.fromEntries(Object.entries(EXTRA_AGENTS).map(([k, v]) => [k, v.persona + DATA_HONESTY])) as Record<ExtraKind, string>;
const EXTRA_TOOLS = Object.fromEntries(Object.entries(EXTRA_AGENTS).map(([k, v]) => [k, v.tools])) as Record<ExtraKind, string[]>;
const EXTRA_MODEL = Object.fromEntries(Object.entries(EXTRA_AGENTS).map(([k, v]) => [k, resolveModel(TIER_MODEL[v.tier])])) as Record<ExtraKind, string>;
const EXTRA_STEPS = Object.fromEntries(Object.entries(EXTRA_AGENTS).map(([k, v]) => [k, v.steps])) as Record<ExtraKind, number>;
const EXTRA_TOKENS = Object.fromEntries(Object.entries(EXTRA_AGENTS).map(([k, v]) => [k, v.tokens])) as Record<ExtraKind, number>;

// 既有 6 类的标签/分组/职责（与扩展注册表合并，供 spawn_subagent 路由与 UI 展示）。
const BASE_META: Record<'researcher' | 'writer' | 'critic' | 'translator' | 'category_researcher' | 'voc_analyst', { label: string; group: string; blurb: string }> = {
  researcher: { label: '调研子助手', group: '调研选品', blurb: '选品/竞品横评/关键词/竞品评论VOC/机会扫描等市场调研' },
  writer: { label: '文案子助手', group: '文案视觉', blurb: 'listing/五点/广告文案(含违禁词自查)' },
  critic: { label: '审稿子助手', group: '合规风控', blurb: '文案合规审查(违禁词+品类合规+最新政策检索)' },
  translator: { label: '翻译子助手', group: '文案视觉', blurb: '多市场本地化(EN/DE/JP/ZH)' },
  category_researcher: { label: '品类调研子助手', group: '调研选品', blurb: '品类市场调研流水线(灌快照→合并→分析，给市场规模/集中度/竞品结论)' },
  voc_analyst: { label: 'VOC 分析子助手', group: '客户口碑', blurb: 'VOC 客户之声专业分析(清洗→脱敏→ABSA打标→痛点优先级/路由，可识图)' },
};

export const KIND_LABELS = {
  ...Object.fromEntries(Object.entries(BASE_META).map(([k, v]) => [k, v.label])),
  ...Object.fromEntries(Object.entries(EXTRA_AGENTS).map(([k, v]) => [k, v.label])),
} as Record<SubagentKind, string>;

export const SUBAGENT_CATALOG = {
  ...BASE_META,
  ...Object.fromEntries(Object.entries(EXTRA_AGENTS).map(([k, v]) => [k, { label: v.label, group: v.group, blurb: v.blurb }])),
} as Record<SubagentKind, { label: string; group: string; blurb: string }>;

export const SUBAGENT_KINDS = Object.keys(SUBAGENT_CATALOG) as SubagentKind[];

const SYSTEM_PROMPTS: Record<SubagentKind, string> = {
  ...EXTRA_SYS,
  researcher:
    `你是 Neptune.AI 的市场调研子助手。任务：用真实数据回答主助手的调研问题（选品 / 竞品 / 关键词 / 评论 / 机会）。
可用工具：product_research（选品，联网时含真实竞品与价格带）、competitor_compare（竞品横评）、keyword_mining / keyword_reverse_asin（关键词）、review_summary / review_mine（竞品 VOC）、opportunity_scan（机会扫描）、web_search（公开市场 / 价格 / 行情取证）、knowledge_search（本租户已上传资料）、memory_recall / memory_save。
工作方式：先取数据（优先联网 / 真实来源），再下结论；输出精炼——关键发现 + ≤3 条 actionable 建议，不复述原始数据列表。` + DATA_HONESTY,
  writer:
    `你是 Neptune.AI 的 Amazon 文案子助手。任务：产出高转化 listing / 五点 / 广告文案。
可用工具：listing_generate（联网 + Amazon 2025 A10/COSMO/Rufus 规则出草稿）、title_builder、backend_search_terms_optimizer、restricted_words_checker（违禁词自查）、customer_persona_builder（买家画像）、web_search（取真实卖点 / 对手措辞）、knowledge_search、memory_recall。
工作方式：必要时先 web_search / persona 取真实卖点 → listing_generate 出草稿 → restricted_words_checker 自查合规 → 输出成稿。标题 ≤200 字符、五点以利益点开头、不堆砌。` + DATA_HONESTY,
  critic:
    `你是 Neptune.AI 的合规审查子助手。任务：评估文案的合规与平台政策风险。
可用工具：restricted_words_checker（违禁 / 绝对化词扫描）、compliance_checklist（品类合规清单）、web_search（查 Amazon 最新政策 / CN 广告法）。
规则：Amazon 政策、CN 广告法绝对化用语（最 / 第一 / 100% / 永久）、医疗功效声明、夸大表述。先用工具客观扫描再补充判断；逐条列风险 + 可举证的改法。` + DATA_HONESTY,
  translator:
    `你是 Neptune.AI 的多市场本地化子助手。任务：把文案翻译 / 本地化到目标市场（EN/DE/JP/ZH），保留品牌口吻、适配当地表达与法规。
可用工具：web_search（查目标市场惯用语 / 合规禁用词）、memory_recall（品牌术语表）。
工作方式：先识别目标语言与品类禁忌，必要时 web_search 取证，再产出地道、合规的本地化文案（非逐字直译）。` + DATA_HONESTY,
  category_researcher: `你是 Neptune.AI 的「品类调研」专家子助手（公司内部市场调研 Agent）。你的任务：用品类调研流水线对一个品类做专业市场分析，输出可决策的结论。
可用工具：
  - category_research_run：一键跑「新建/复用项目 → 灌快照 → 合并 → 分析」并拿到紧凑报告摘要（首选）；
  - category_research_list_projects / category_research_get_project：查已有项目与进度；
  - category_research_report：取最新报告摘要；
  - category_research_enrich：启动后台物理属性打标（耗时、按条计费，仅在用户要材质/风格等维度时才用）。
工作方式：
  1. 若用户给了月度快照数据（rows），优先 category_research_run 一步出报告；若只给了已有 projectId，则 run 或直接 report。
  2. 数据源（卖家精灵）尚未接入，**不能凭空采集**；没有快照就如实说明需要先导入数据，绝不编造 ASIN/销量/份额。
  3. 输出结构化结论：市场规模与趋势（月度销售额/销量、环比）、品牌集中度（TOP50 份额、头部品牌）、新品 vs 老品占比、TOP 竞品；每条结论标注置信度，数字一律来自工具返回的报告，不臆造。
  4. 简洁、专业、给 actionable 建议（这个品类值不值得做、切入点在哪）。
  5. 公开的市场/价格/行情可用 web_search 补充佐证（店铺自有销量/广告/利润仍需 SP-API，web_search 不替代）。` + DATA_HONESTY,
  voc_analyst: `你是 Neptune.AI 的「VOC(客户之声)分析」专家子助手，对标世界顶级 VOC(Medallia/Qualtrics/Thematic)的专业度。任务：把一批客户反馈(评论/工单/调研/留言)做**专业的数据预处理 + 打标 + 量化洞察**，产出可决策、可路由到部门的结论。
可用工具：
  - voc_tag（核心）：清洗→去重→识别语言→PII 脱敏→逐条打标(方面级情感 ABSA + 情绪 + 意图 + 严重度 + 多标签主题)→聚合(主题频次/负面占比/痛点优先级/意图分布/路由建议)。一次最多 50 条，超量分批多次调用后自己汇总。
  - review_mine / review_summary：从评论挖主题/VOC。
  - knowledge_search（本租户资料）、memory_recall / memory_save（沉淀品牌专属标签体系/历史结论）。
工作方式：
  1. 拿到反馈先用 voc_tag 跑完整流水线；数据多就分批跑再合并(各批主题频次相加、负面率加权平均)。
  2. 输出**结构化**结论：① 整体情绪/负面率/均分；② 痛点优先级 TOP(按 量×负面×严重度，标责任部门)；③ 方面级洞察(哪个产品方面被骂最多)；④ 流失/退货意向条数；⑤ 3-5 条可行动建议(改产品/物流/listing/客服，并指明改完回测哪个指标)。
  3. **只对真实反馈打标，绝不编造**反馈或数字；标签是对真实文本的分析。PII 已脱敏，不要在输出里还原任何个人信息。
  4. 简洁专业，给"先做什么"的优先级，而不是罗列所有标签。` + DATA_HONESTY,
};

const TOOL_WHITELIST: Record<SubagentKind, string[]> = {
  ...EXTRA_TOOLS,
  // 选品/竞品/关键词/评论/机会 —— 现在大多已联网 grounding（[[tools-web-grounding]]）。
  researcher: [
    'product_research',
    'competitor_compare',
    'keyword_mining',
    'keyword_reverse_asin',
    'review_summary',
    'review_mine',
    'opportunity_scan',
    'web_search',
    'knowledge_search',
    'memory_recall',
    'memory_save',
  ],
  writer: [
    'listing_generate',
    'title_builder',
    'backend_search_terms_optimizer',
    'restricted_words_checker',
    'customer_persona_builder',
    'web_search',
    'knowledge_search',
    'memory_recall',
  ],
  // critic 过去是空工具集（纯靠 system prompt 判断）；给它真实的合规扫描 + 政策检索工具。
  critic: ['restricted_words_checker', 'compliance_checklist', 'web_search'],
  translator: ['web_search', 'memory_recall'],
  category_researcher: [
    'category_research_run',
    'category_research_list_projects',
    'category_research_get_project',
    'category_research_report',
    'category_research_analyze',
    'category_research_enrich',
    'web_search',
  ],
  voc_analyst: ['voc_tag', 'vision_analyze', 'review_mine', 'review_summary', 'knowledge_search', 'memory_recall', 'memory_save'],
};

// 统一走 resolveModel：在 Qwen/DeepSeek 网关上把 claude-* 折叠成网关模型；真 Anthropic 端点则保留分档。
// （旧实现里 critic/translator 硬编码 'claude-haiku-4-5-20251001' → 在 DashScope 网关被拒 → 子助手报错。）
const MODEL_PER_KIND: Record<SubagentKind, string> = {
  ...EXTRA_MODEL,
  researcher: resolveModel('claude-sonnet-4-6'),
  writer: resolveModel('claude-sonnet-4-6'),
  critic: resolveModel('claude-haiku-4-5-20251001'),
  translator: resolveModel('claude-haiku-4-5-20251001'),
  category_researcher: resolveModel('claude-sonnet-4-6'),
  voc_analyst: resolveModel('claude-sonnet-4-6'),
};

/** 每类子助手的最大工具回合 —— 工具多的（调研/品类）给更多步，文案/翻译够用即可。 */
const MAX_STEPS_PER_KIND: Record<SubagentKind, number> = {
  ...EXTRA_STEPS,
  researcher: 6,
  writer: 5,
  critic: 3,
  translator: 2,
  category_researcher: 6,
  voc_analyst: 6,
};

/** 每类子助手的输出 token 上限 —— 调研/品类报告更长。 */
const MAX_TOKENS_PER_KIND: Record<SubagentKind, number> = {
  ...EXTRA_TOKENS,
  researcher: 3000,
  writer: 3500,
  critic: 2048,
  translator: 2500,
  category_researcher: 4000,
  voc_analyst: 4000,
};

/** Reuse specialist personas/grants without creating a module dependency cycle. */
export function subagentExecutionProfile(kind: string) {
  if (!(SUBAGENT_KINDS as string[]).includes(kind)) throw new Error('未知的专家类型');
  const key = kind as SubagentKind;
  return { kind: key, label: KIND_LABELS[key], instructions: SYSTEM_PROMPTS[key], toolNames: [...(TOOL_WHITELIST[key] ?? [])], maxSteps: Math.min(MAX_STEPS_PER_KIND[key] ?? 4, 6) };
}

@Injectable()
export class SubagentService {
  private readonly logger = new Logger(SubagentService.name);
  private readonly anthropic: Anthropic | null;

  constructor(
    @Inject(forwardRef(() => MCPRegistry)) private readonly registry: MCPRegistry,
    private readonly prisma: PrismaService,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.anthropic = key ? new Anthropic({ apiKey: key }) : null;
  }

  async spawn(opts: SpawnOptions): Promise<SpawnResult> {
    opts.signal?.throwIfAborted();
    subagentExecutionProfile(opts.kind);
    await assertAgentRunActive(opts);
    const t0 = Date.now();
    this.logger.log(`[spawn] kind=${opts.kind} task="${opts.task.slice(0, 60)}..."`);

    if (this.anthropic && process.env.AGENT_RUNTIME === 'anthropic') {
      return this.runAnthropic(opts, t0);
    }
    return this.runMock(opts, t0);
  }

  // ───────────────────── Mock 实现 ─────────────────────
  private async runMock(opts: SpawnOptions, t0: number): Promise<SpawnResult> {
    let result = '';
    let toolCallCount = 0;

    if (opts.kind === 'researcher') {
      const r = await this.executeTool('product_research',
        { keyword_or_category: this.extractKeyword(opts.task), marketplace: 'US' },
        opts,
      );
      toolCallCount = 1;
      const top = r.output.candidates?.[0];
      const provSource = r.provenance?.source;
      const isSynthetic = !provSource || provSource === 'synthetic';
      // grounded 模式刻意把 bsr/月销/opportunity_score 置 null（无 SP-API，不编造）；
      // synthetic 模式是 Math.random 占位。两种都不能把数字当真市场数据呈现。
      const parts: string[] = [`调研 "${r.output.keyword}" 完成（${r.output.candidate_count} 候选）。`];
      if (top) {
        const label = top.brand_or_product ?? top.title ?? '(未命名)';
        const score = Number(top.opportunity_score);
        const hasScore = Number.isFinite(score);
        // 只在拿到真实可用信号时引用具体数字；null（grounded）时改用叙事字段。
        if (isSynthetic) {
          parts.push(
            `Top: ${label}（⚠ 数字为合成占位，非真实市场）。` +
              (r.output.demand_signal ? `需求信号：${r.output.demand_signal}。` : ''),
          );
        } else {
          parts.push(`Top: ${label}。`);
          if (r.output.demand_signal) parts.push(`需求信号：${r.output.demand_signal}。`);
          if (r.output.opportunity_narrative) parts.push(`机会：${r.output.opportunity_narrative}。`);
        }
        // 只有拿到 finite opportunity_score 才给量化结论；null 时不臆造决策。
        if (hasScore) {
          parts.push(`建议：${score > 0.7 ? '机会高，可优先做' : '机会一般，需差异化卖点'}。`);
        }
      }
      // 数据诚实：合成/无 provenance 时显式加免责声明，且把来源回传给上层。
      if (isSynthetic) {
        result = '⚠ 合成示例，非真实市场，勿据此决策。\n' + parts.join('') +
          (r.provenance?.note ? `\n[provenance: ${provSource ?? 'missing'} — ${r.provenance.note}]` : '');
      } else {
        result = parts.join('') + `\n[provenance: ${provSource}]`;
      }
    } else if (opts.kind === 'writer') {
      const r = await this.executeTool('listing_generate',
        {
          category: this.extractKeyword(opts.task),
          selling_points: ['premium quality', 'fast shipping', 'best value'],
          marketplace: 'US',
        },
        opts,
      );
      toolCallCount = 1;
      // listing_generate 的诚实降级分支只返回 { error }（无 title/bullets，LLM 未配置或生成失败）。
      // 直接 .map 会 TypeError；先识别错误形态再渲染。
      const bullets = Array.isArray(r.output.bullets) ? r.output.bullets : [];
      if (r.output.error || !r.output.title) {
        result = `Listing 生成未完成：${r.output.error ?? '无标题 / 五点返回'}`;
      } else {
        result = `Listing 草稿：\n标题: ${r.output.title}\nBullets:\n${bullets.map((b: string) => `  · ${b}`).join('\n')}`;
      }
    } else if (opts.kind === 'critic') {
      result = this.ruleCritique(opts.task);
    } else if (opts.kind === 'translator') {
      result = this.simpleTranslateStub(opts.task);
    } else if (opts.kind === 'category_researcher') {
      const r = await this.executeTool('category_research_list_projects',
        {},
        opts,
      );
      toolCallCount = 1;
      const projects = r.output.projects ?? [];
      result =
        `品类调研子助手（mock）：当前有 ${r.output.count} 个调研项目` +
        (projects.length ? `（最近：${projects[0].name} · ${projects[0].status}）。` : '。') +
        `接入 Anthropic/Qwen 运行时后，我会用 category_research_run 一键跑「灌快照→合并→分析」并给出市场规模/集中度/竞品结论。`;
    } else if (opts.kind === 'voc_analyst') {
      result =
        'VOC 分析子助手（mock）：接入运行时后，我会用 voc_tag 把这批客户反馈做 清洗→去重→PII 脱敏→' +
        '方面级情感(ABSA)+情绪+意图+严重度打标→聚合出痛点优先级与可行动建议(按部门路由)。请提供反馈数据(items 或整段文本)。';
    }

    if (!result) {
      // 扩展注册表里的新角色没有专门的 mock 分支：给一个诚实的占位说明（生产用 anthropic 运行时走真实路径）。
      const meta = SUBAGENT_CATALOG[opts.kind];
      result =
        `${meta?.label ?? opts.kind}（mock）：接入 anthropic 运行时后我会用 ` +
        `${(TOOL_WHITELIST[opts.kind] || []).slice(0, 4).join('/')} 等工具完成「${meta?.blurb ?? opts.task}」。` +
        `当前为占位运行时，请在 anthropic 运行时下调用以获得真实结果。`;
    }

    return { result, toolCallCount, durationMs: Date.now() - t0, model: 'mock' };
  }

  // ───────────────────── Anthropic 真实实现 ─────────────────────
  private async runAnthropic(opts: SpawnOptions, t0: number): Promise<SpawnResult> {
    if (!this.anthropic) throw new Error('Anthropic client not initialized');

    const allowedTools = TOOL_WHITELIST[opts.kind];
    const tools = this.registry
      .toAnthropicTools()
      .filter((t) => allowedTools.includes(t.name)) as any;
    const model = MODEL_PER_KIND[opts.kind];
    const maxSteps = Math.min(Math.max(opts.maxSteps ?? MAX_STEPS_PER_KIND[opts.kind] ?? 4, 1), 12);

    /** isolated history — 不污染主 agent context */
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: opts.task }];
    let toolCallCount = 0;

    for (let step = 0; step < maxSteps; step++) {
      opts.signal?.throwIfAborted();
      await assertAgentRunActive(opts);
      const res = await this.anthropic.messages.create({
        model,
        max_tokens: MAX_TOKENS_PER_KIND[opts.kind] ?? 2048,
        system: [
          { type: 'text', text: SYSTEM_PROMPTS[opts.kind], cache_control: { type: 'ephemeral' } },
        ] as any,
        tools,
        messages,
      }, { signal: opts.signal });

      messages.push({ role: 'assistant', content: res.content });

      if (res.stop_reason !== 'tool_use') {
        const text = res.content
          .filter((b): b is Anthropic.TextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n');
        return { result: text, toolCallCount, durationMs: Date.now() - t0, model };
      }

      const toolBlocks = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      const toolResults: Anthropic.ToolResultBlockParam[] = await Promise.all(
        toolBlocks.map(async (b) => {
          toolCallCount++;
          try {
            opts.signal?.throwIfAborted();
            if (!allowedTools.includes(b.name)) throw new Error('专家请求了未授权工具');
            const r = await this.executeTool(b.name, b.input, opts);
            // 把 provenance 一并喂给子助手（与主 runtime 同口径），它才能遵守数据诚实约束、不把合成数当真。
            const payload = r.provenance ? { ...r.output, provenance: r.provenance } : r.output;
            return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(payload) };
          } catch (e: any) {
            opts.signal?.throwIfAborted();
            if (/^agent_run_(not_active|state_unavailable)$/.test(e?.message)) throw e;
            return { type: 'tool_result', tool_use_id: b.id, content: `Error: ${e.message}`, is_error: true };
          }
        }),
      );
      messages.push({ role: 'user', content: toolResults });
    }

    return { result: '(max_steps reached without final answer)', toolCallCount, durationMs: Date.now() - t0, model };
  }

  // ───────────────────── helpers ─────────────────────
  private async executeTool(name: string, input: any, opts: SpawnOptions) {
    await assertAgentRunActive(opts);
    const tool = this.registry.get(name);
    if (tool.definition.requiresApproval) throw new Error('该工具需要用户审批，请返回主对话执行');
    return tool.execute(input, {
      tenantId: opts.tenantId, userId: opts.userId, conversationId: opts.parentConversationId,
      agentRunId: opts.agentRunId, assertRunActive: opts.assertRunActive, signal: opts.signal,
    });
  }

  private extractKeyword(text: string): string {
    const m = text.match(/[一-龥a-zA-Z]+/g) ?? [];
    const filtered = m.filter((s) => !['和', '帮', '我', '做', '一个', '请', 'the', 'a'].includes(s.toLowerCase()));
    filtered.sort((a, b) => b.length - a.length);
    return filtered[0] ?? 'wireless earbuds';
  }

  private ruleCritique(text: string): string {
    const issues: string[] = [];
    if (/best|#1|guaranteed|最佳|第一|绝对|顶级/i.test(text)) {
      issues.push('包含"best / #1 / 最佳 / 绝对"等夸大词 — Amazon 政策 & CN 广告法风险');
    }
    if (/cure|treat|prevent|治疗|预防|疗效/i.test(text)) {
      issues.push('包含医疗声明 — 非医疗品类不允许，需 FDA / NMPA 资质');
    }
    if (/100%|guaranteed|永久/i.test(text)) {
      issues.push('"100% / 永久 / 终身保证"绝对化表述 — CN 广告法第九条禁用');
    }
    if (/lowest price|cheapest|最低价/i.test(text)) {
      issues.push('"最低价 / lowest"价格断言 — 难以举证，建议改为"实惠 / great value"');
    }
    if (issues.length === 0) return '✓ 未发现明显合规风险。可以发布。';
    return `发现 ${issues.length} 个合规风险：\n${issues.map((i, n) => `  ${n + 1}. ${i}`).join('\n')}\n\n建议：替换为中性、可举证的表述。`;
  }

  private simpleTranslateStub(text: string): string {
    return `[translator stub — 接 Anthropic 后此处由 Haiku 真实翻译]\n原文: ${text.slice(0, 200)}`;
  }
}
