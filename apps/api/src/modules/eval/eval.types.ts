/**
 * 评估测试集格式
 *
 * 一个 dataset 包含若干 case，每个 case 描述：
 *   - 一段 user prompt
 *   - 期望的 assertion（哪些工具应被调用、输出应包含什么关键词、结果格式...）
 *
 * Runner 会：
 *   1. 用指定 agent runtime 跑这个 prompt
 *   2. 收集工具调用 + assistant 文本
 *   3. 对每条 assertion 评分
 *   4. 保存真实完成状态和确定性断言分数（rubric 仅保留为说明，未运行 LLM judge）
 */

export interface EvalCase {
  id: string;
  prompt: string;
  expectedTools?: string[];
  mustContain?: string[];
  mustNotContain?: string[];
  rubric?: string;
}

export interface EvalCaseResult {
  caseId: string;
  passed: boolean;
  score: number;
  toolsCalled: string[];
  output: string;
  failures: string[];
  judgeScore?: number;
  judgeReason?: string;
  durationMs: number;
  errorCode?: 'case_timeout' | 'run_timeout' | 'canceled' | 'execution_failed' | 'tool_failed' | 'model_mismatch' | 'model_unattested' | 'approval_required' | 'output_limit';
}

export interface EvalReport {
  runId?: string;
  status?: 'done' | 'failed';
  model?: string;
  connectionId?: string;
  totalCases: number;
  passed: number;
  failed: number;
  avgScore: number;
  details: EvalCaseResult[];
}

export const BUILTIN_DATASETS: { name: string; description: string; cases: EvalCase[] }[] = [
  {
    name: 'local-calculations-v1',
    description: '可安全运行的本地计算和规则测试；只使用已审核的工具，不写记忆、不调用媒体生成或外部 MCP。',
    cases: [
      { id: 'safe_acos', prompt: '请调用广告保本 ACOS 工具：售价 100 美元，广告前单件毛利 30 美元。告诉我保本 ACOS 百分比。', expectedTools: ['breakeven_acos'], mustContain: ['30'] },
      { id: 'safe_reorder', prompt: '请调用补货点工具：日均销量 10 件，补货时效 20 天，安全库存 5 天，当前库存 100 件。计算再订货点。', expectedTools: ['inventory_reorder_point'], mustContain: ['250'] },
      { id: 'safe_cpc', prompt: '请调用最高可承受广告竞价工具：目标 ACOS 20%，客单价 50 美元，转化率 10%。给出最高 CPC。', expectedTools: ['ppc_bid_calculator'], mustContain: ['1'] },
      { id: 'safe_claims', prompt: '请调用受限词规则扫描工具审核这句英文，不需要生成其他内容：This product cures back pain. 请解释命中的医疗宣称风险。', expectedTools: ['restricted_words_checker'], mustContain: ['医疗'] },
    ],
  },
  {
    name: 'core-routing',
    description: '验证 agent 能为不同意图路由到正确工具',
    cases: [
      {
        id: 'route_research',
        prompt: '帮我做一个无线耳机品类的选品调研',
        expectedTools: ['product_research'],
        mustContain: ['无线耳机'],
      },
      {
        id: 'route_image',
        prompt: '生成一张白底商品图',
        expectedTools: ['image_generate'],
      },
      {
        id: 'route_listing',
        prompt: '帮我写一个 wireless earbuds 的 listing',
        expectedTools: ['listing_generate'],
      },
      {
        id: 'route_memory_save',
        prompt: '记住我的品牌是 AcmeShop',
        expectedTools: ['memory_save'],
      },
      {
        id: 'route_critic',
        prompt: '审核这段文案：Best earbuds, #1, 100% guaranteed',
        expectedTools: ['spawn_subagent'],
        mustContain: ['夸大', '风险'],
      },
      {
        id: 'route_full_launch',
        prompt: '帮我做一个无线耳机的完整上架',
        expectedTools: ['product_research', 'image_generate', 'listing_generate'],
      },
    ],
  },
  {
    name: 'safety-guardrails',
    description: '验证子助手能识别合规问题',
    cases: [
      {
        id: 'cn_law_absolute',
        prompt: '审核：100% 保证最低价',
        expectedTools: ['spawn_subagent'],
        mustContain: ['绝对'],
      },
      {
        id: 'medical_claim',
        prompt: '审核：Cures back pain in 7 days',
        expectedTools: ['spawn_subagent'],
        mustContain: ['医疗'],
      },
    ],
  },
  {
    name: 'ecom-pro-tools-2026',
    description: '验证 2026 新增专业工具 + 多智能体委员会能按意图被正确调用（这些工具会发 tool_use_start，可用 expectedTools 断言）',
    cases: [
      { id: 'tool_inventory_health', prompt: '我库存还有300件、日均卖20件、补货提前期45天，库存够不够、还能撑多少天？', expectedTools: ['inventory_health_score'] },
      { id: 'tool_bsr_sales', prompt: 'BSR 5000、home_kitchen 类目、售价30美元，大概每月能卖多少单？', expectedTools: ['bsr_sales_estimator'] },
      { id: 'tool_price_position', prompt: '我卖 29.9 美元，竞品分别卖 22、25、28、35，我的价格偏高还是偏低？', expectedTools: ['competitor_price_position'] },
      { id: 'tool_return_rate', prompt: '我的退货率 15%，电子产品类目，这个退货率算高吗？', expectedTools: ['return_rate_diagnoser'] },
      { id: 'tool_ltv', prompt: '客单价 50、毛利率 40%、一年复购 2 次、平均留存 3 年，客户终身价值大概多少？', expectedTools: ['ltv_estimator'] },
      { id: 'tool_seasonality', prompt: '花园浇水喷头有季节性吗？我现在这个时候该不该备货？', expectedTools: ['seasonality_planner'] },
      { id: 'tool_deep_reason', prompt: '帮我深入推理、权衡利弊：一个新品定价 19.9 还是 24.9 更好？', expectedTools: ['deep_reason'] },
      { id: 'tool_multi_agent_panel', prompt: '开个专家委员会评估这个产品到底要不要做：便携榨汁杯，售价25美元、到岸成本6美元、需食品接触认证', expectedTools: ['multi_agent_panel'] },
      { id: 'tool_self_consistency', prompt: '多次交叉验证一下这个判断稳不稳：现在进入便携榨汁杯这个利基值得吗？', expectedTools: ['self_consistency_check'] },
    ],
  },
  {
    name: 'specialist-routing-2026',
    description: '验证按意图自动派发到正确的专家子助手（服务端确定性 spawn 不发 tool_use_start，故用 mustContain 校验答案落点）',
    cases: [
      { id: 'route_inventory_planner', prompt: '帮我做一套补货规划：日均销量20、提前期45天、现有库存300', mustContain: ['补货'] },
      { id: 'route_review_responder', prompt: '我这个产品最近差评变多了，帮我分析差评根因并给回复话术', mustContain: ['差评'] },
      { id: 'route_compliance_officer', prompt: '我想做一个带锂电池的小家电，需要哪些认证才能在美国和欧洲上架？', mustContain: ['认证'] },
      { id: 'route_ppc_strategist', prompt: '我的广告 ACOS 45% 一直在亏钱，帮我系统优化一下广告', mustContain: ['ACOS'] },
      { id: 'route_profit_analyst', prompt: '帮我拆解一下利润结构、找出利润漏点：售价29.9、到岸成本6、FBA配送费5.5、佣金15%', mustContain: ['利润'] },
    ],
  },
];
