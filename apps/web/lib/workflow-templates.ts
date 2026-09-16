/**
 * Workflows 模板库 —— 10 个面向亚马逊卖家的"立刻能跑、有真实落地价值"的专业 SOP。
 *
 * 设计依据(2026 现行 Amazon SOP 综合):
 *   - 新品上架按 Phase 1/2/3(0-30d / 31-90d / 90d+),ACoS 40-60% 预算上、追跑量与评论数
 *   - Listing 优化 = 7 个转化杠杆:主图 / 第一屏 bullets / Q&A / A+ / 价格 / 评价 / 风险信号
 *   - PPC SOP 周期:日 5-10 min 预算/出价、周 30-45 min Search-Term Harvest、月 1-2h 战略
 *   - 差评防御:≤3 星 → SLA 24h、根因聚类、再喂回 listing 迭代
 *   - 多市场本地化:不直译、计量/合规/文化禁忌按市场拆;旺季备货按 30/60/90d 提前量
 *
 * 这些模板只用现有 6 个 workflow 工具搭出来:product_research / image_generate /
 * listing_generate / memory_save / memory_recall / spawn_subagent(kind: researcher/writer/critic/translator)。
 * "更专业"= 多阶段管线 + 并行分支 + critic 质控闸 + 记忆回填,而不是一两个节点的玩具。
 *
 * 节点位置按从左到右的 pipeline 排,horizontal-flow,新手也看得懂"先做什么"。
 */

import type { WorkflowGraph } from './api-ext';

export interface WorkflowTemplateDef {
  /** 唯一 key,用于模板选择 */
  key: string;
  /** 显示名,带 emoji 视觉锚 */
  name: string;
  /** 一句话价值定位 */
  tagline: string;
  /** 适用场景 */
  fit: string;
  /** 类别 tag */
  category: '上架' | '日常运营' | '优化' | '风险' | '增长';
  /** 预计耗时(给用户预期管理) */
  duration: string;
  /** workflow 图 */
  graph: WorkflowGraph;
}

// ─── 工具:节点构造器 + 位置 ───
const X0 = 80;
const Y0 = 120;
const DX = 250;
const DY = 150;
function pos(col: number, row = 0): { x: number; y: number } {
  return { x: X0 + col * DX, y: Y0 + row * DY };
}

// 节点工厂 —— 收紧模板字面量,减少噪音
type Tool = 'product_research' | 'image_generate' | 'listing_generate' | 'memory_save' | 'memory_recall' | 'spawn_subagent';
function node(id: string, tool: Tool, label: string, input: Record<string, any>, col: number, row = 0) {
  return { id, tool, label, input, position: pos(col, row) };
}
const research = (id: string, label: string, kw: string, col: number, row = 0, mkt = 'US') =>
  node(id, 'product_research', label, { keyword_or_category: kw, marketplace: mkt }, col, row);
const agent = (id: string, label: string, kind: 'researcher' | 'writer' | 'critic' | 'translator', task: string, col: number, row = 0) =>
  node(id, 'spawn_subagent', label, { kind, task }, col, row);
const listing = (id: string, label: string, category: string, col: number, row = 0, brand = 'YourBrand', mkt = 'US') =>
  node(id, 'listing_generate', label, { category, marketplace: mkt, brand }, col, row);
const image = (id: string, label: string, prompt: string, col: number, row = 0, feature = 'v03_compose_scene', market = 'us') =>
  node(id, 'image_generate', label, { feature_code: feature, prompt, market }, col, row);
const save = (id: string, label: string, key: string, value: string, category: string, col: number, row = 0) =>
  node(id, 'memory_save', label, { key, value, category }, col, row);
const recall = (id: string, label: string, category: string, search: string, col: number, row = 0) =>
  node(id, 'memory_recall', label, { category, search }, col, row);
const E = (source: string, target: string) => ({ source, target });

export const WORKFLOW_TEMPLATES: WorkflowTemplateDef[] = [
  // ════════════════════════════════════════════════════════════════
  // 1. 新品上架全流程(升级:加品牌回忆 + 竞品深挖 + 定位 critic + A+ 文案 + 3 张视觉)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'launch_new_product',
    name: '🚀 新品上架全流程',
    tagline: '品牌回忆 → 选品/关键词/竞品三路调研 → 定位评审 → Listing+A+ → 三张视觉 → 锁 KPI',
    fit: 'FBA 新品上架第一周,Phase 1(0-30d)冲跑量与评论,一条龙交付可上架资产',
    category: '上架',
    duration: '20-30 分钟生成 / 6-8 周 ramp',
    graph: {
      nodes: [
        recall('brand', '回忆 · 品牌定位', 'brand_profile', '品牌 调性 受众', 0),
        research('mkt', '选品调研', 'wireless earbuds bluetooth 5.3 ANC', 1),
        agent('kw', '调研 · 关键词矩阵', 'researcher',
          '基于调研锁定关键词矩阵:3-4 个主词(高搜索量+合理竞争)、8 个长尾、5 个竞品 ASIN(用于 PPC 商品定向)、后台 Search Terms 250 字节填充词。返回 JSON: { primary_kw[], long_tail[], competitor_asins[], backend_terms }。', 2, -1),
        agent('comp', '调研 · 竞品首屏拆解', 'researcher',
          '抓 BSR Top 5 竞品,逐一拆:主图风格、首屏 5 条 bullets 卖点、A+ 模块结构、价格带、评论速度。汇总成"上架第一周必须打平/超过"的 3 条硬指标。', 2, 1),
        agent('pos', '评审 · 差异化定位', 'critic',
          '综合关键词矩阵 + 竞品拆解,给出本品的一句话定位(人群×场景×核心利益点),并锁定首屏要主打的 3 个卖点(必须是竞品没讲透或讲错的)。', 3),
        listing('list', 'Listing 撰写', 'Electronics > Headphones > Earbuds', 4, -1),
        agent('aplus', '撰稿 · A+ 7 模块脚本', 'writer',
          '基于定位与卖点,写 A+ Content 7 模块脚本:品牌故事 + 核心场景 + 3 张卖点对比图配文 + 规格表 + Q&A。每模块符合 A+ 字数限制,口吻见品牌回忆。', 4, 1),
        image('hero', '主图(白底 Hero)', 'wireless earbuds main image, pure white background #FFFFFF, studio lighting, hero shot, premium minimal, sharp focus, no shadow', 5, -1, 'v03_compose_white_bg'),
        image('life', '场景图(Lifestyle)', 'wireless earbuds lifestyle, young professional commuting, soft morning light, urban context, ANC noise-cancel mood', 5, 0),
        image('info', 'A+ 信息图', 'Amazon A+ info graphic, feature callouts, 3-way comparison overlay, brand colors, ANC + battery + comfort icons', 5, 1, 'v03_compose_a_plus'),
        save('kpi', '锁定 · 上架 KPI', 'launch_kpi_wireless_earbuds',
          'Phase 1(0-30d)目标:ACoS ≤ 60%、评论 ≥ 20、BSR < Top 100、主词自然排名进前 3 页。第 30 天复盘搜索词、剪 ACoS > 100% 的 term、决定是否进 Phase 2。', 'launch_plan', 6),
      ],
      edges: [
        E('brand', 'mkt'), E('mkt', 'kw'), E('mkt', 'comp'),
        E('kw', 'pos'), E('comp', 'pos'),
        E('pos', 'list'), E('pos', 'aplus'),
        E('list', 'hero'), E('list', 'life'), E('aplus', 'info'),
        E('hero', 'kpi'), E('life', 'kpi'), E('info', 'kpi'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 2. 每日 PPC + 库存巡检(升级:PPC / 库存 / BSR 三路并行 + 噪音 critic + 日报)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'daily_ppc_inventory',
    name: '📊 每日 PPC + 库存巡检',
    tagline: 'PPC / 库存 / BSR 三路并行扫昨日 → 噪音过滤 → 排序 5 条 action → 自动写日报',
    fit: '每天 9:00 跑一次,替代手动看后台 30 分钟,只给"今天该动的手"',
    category: '日常运营',
    duration: '每次 2-4 分钟',
    graph: {
      nodes: [
        recall('kpi', '回忆 · 锁定的 KPI', 'launch_plan', 'ACoS BSR 评论 库存', 0),
        agent('ppc', '调研 · PPC 异常', 'researcher',
          '抽昨日广告:1) 预算用满/没用完的 campaign 2) ACoS > 100% 应转负向的 search term 3) 高曝光低点击(主图/价格问题)4) 高点击低转化(listing/评分问题)的词。返回 JSON 列表 + 每条建议动作。', 1, -1),
        agent('inv', '调研 · 库存风险', 'researcher',
          '抽库存:1) 周转 < 14 天有断货风险的 ASIN(算补货量与到货 ETA)2) 滞销 > 90 天产生仓储费的 ASIN 3) 即将进 Aged Inventory Surcharge 的批次。给紧急补货/清货建议。', 1, 0),
        agent('bsr', '调研 · 排名/竞品异动', 'researcher',
          '抽昨日:1) 主词自然排名 / BSR 波动 > 30 名的 ASIN 2) 竞品是否降价/上新/Coupon 抢量。判断是数据噪音还是真趋势。', 1, 1),
        agent('filter', '评审 · 噪音过滤', 'critic',
          '汇总三路结果,剔除单日波动噪音(只保留 ≥3 天趋势或金额影响大的),按"今天不做会亏钱"的紧急度排序,最终只留 5 条 action item(含执行人位)。', 2),
        agent('memo', '撰稿 · 日报', 'writer',
          '把 5 条 action 写成一段 ≤150 字的中文日报:每条 = 现象 + 动作 + 预期影响。语气简洁可转发到运营群。', 3),
        save('log', '保存 · 日报归档', 'daily_ops_memo',
          '{{date}}: 见上一节点日报。归档用于周复盘看哪些 action 真正落地、效果如何。', 'daily_log', 4),
      ],
      edges: [
        E('kpi', 'ppc'), E('kpi', 'inv'), E('kpi', 'bsr'),
        E('ppc', 'filter'), E('inv', 'filter'), E('bsr', 'filter'),
        E('filter', 'memo'), E('memo', 'log'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 3. Listing 7 杠杆优化(升级:竞品 + 差评双输入 → ROI critic → 重写+A++双图)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'listing_seven_levers',
    name: '🎯 Listing 7 杠杆优化',
    tagline: '竞品拆解 + 自家差评双输入 → 漏点 ROI 排序 → 重写 bullets/A+ + 双图变体 → 锁基线测效',
    fit: '在售老品转化率掉 / CTR 低 / 被竞品反超,做一轮系统优化',
    category: '优化',
    duration: '25-35 分钟生成 / 6-12 周观察',
    graph: {
      nodes: [
        recall('base', '回忆 · 旧基线', 'optimization_log', 'CTR CVR 排名', 0),
        research('mkt', '选品调研(基线)', 'yoga mat eco-friendly 6mm TPE', 1),
        agent('comp', '调研 · 竞品深挖', 'researcher',
          '抓 BSR Top 5 竞品,一张表对比:主图风格、首屏 5 bullets、A+ 模块、价格带、评论数与近 30 天速度、Q&A 高频问题。标出我方 7 杠杆(主图/首屏 bullets/Q&A/A+/价格/评价/风险信号)各自的差距。', 2, -1),
        agent('reviews', '调研 · 自家差评根因', 'researcher',
          '聚类自家近 30 天 ≤3 星评论,定位"用户期望落差"——这些就是 bullets/A+ 要主动澄清的点(比如"以为是乳胶其实是 TPE")。返回 top 5 落差点。', 2, 1),
        agent('roi', '评审 · 漏点 ROI 排序', 'critic',
          '综合竞品差距 + 差评落差,筛掉短期无解的(如"评论数少"),按 ROI 排序给 3 个最该改的杠杆:每个标改动成本 / 预期 CTR·CVR 提升 / 验证周期。', 3),
        listing('rewrite', 'Listing 重写', 'Sports & Outdoors > Yoga > Mats', 4, -1),
        agent('aplus', '撰稿 · A+ 重写', 'writer',
          '针对 ROI 排前 3 的杠杆重写 A+:用对比图澄清材质/厚度、用场景图建立信任、把 top 差评落差点写进 Q&A 模块。', 4, 1),
        image('hero', '主图 A/B 变体', 'yoga mat hero variant A: clearer benefit callout, 6mm thickness ruler overlay, eco-leaf icon, non-slip texture closeup inset', 5, -1, 'v03_compose_white_bg'),
        image('info', '卖点对比图', 'yoga mat comparison infographic: TPE vs others, thickness/grip/eco scorecard, brand colors', 5, 1, 'v03_compose_a_plus'),
        save('base2', '保存 · 新基线', 'listing_baseline_yoga_mat',
          '改动前 7 天 CTR / CVR / 主词排名(填实际值)。改了哪 3 个杠杆 + 改法。改动后 6-12 周复测,只看趋势不看单日;若 CVR 无提升回滚再试下一杠杆。', 'optimization_log', 6),
      ],
      edges: [
        E('base', 'mkt'), E('mkt', 'comp'), E('mkt', 'reviews'),
        E('comp', 'roi'), E('reviews', 'roi'),
        E('roi', 'rewrite'), E('roi', 'aplus'),
        E('rewrite', 'hero'), E('aplus', 'info'),
        E('hero', 'base2'), E('info', 'base2'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 4. 差评 24h 防御(升级:扫描 → 根因聚类 → 严重度分诊 → 回复+Listing 修复 → 归档)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'review_defense_24h',
    name: '⭐ 差评 24h 防御',
    tagline: '≤3 星实时扫 → 根因聚类 → 严重度分诊 → 品牌口吻回复 + Listing 修复建议 → 季度归档',
    fit: '上架满 30 天后,把"被动看差评"变成"主动品牌防御 + 产品迭代"闭环',
    category: '风险',
    duration: '每次 4-6 分钟',
    graph: {
      nodes: [
        recall('past', '回忆 · 历史根因', 'risk_log', '差评 根因 召回', 0),
        agent('scan', '调研 · 差评扫描', 'researcher',
          '拉过去 7 天 ≤3 星评论,按 ASIN 分组,每条标:星级、verified、提到的具体问题、情感强度、是否提到竞品。返回结构化 JSON。', 1),
        agent('root', '评审 · 根因聚类', 'critic',
          '聚类成根因:质量缺陷 / 物流 / 期望落差 / 使用方式不清 / 竞品对比。每个根因给受影响 SKU 数、频次、与历史根因(上一节点回忆)对比是否复发。', 2),
        agent('triage', '评审 · 严重度分诊', 'critic',
          '给每个根因打分:安全/合规风险(最高优先,可能下架)> 批量质量缺陷 > 物流 > 期望落差。输出"24h 必处理 / 本周处理 / 观察"三档清单。', 3),
        agent('reply', '撰稿 · 24h 公开回复', 'writer',
          '为 24h 档每条差评写品牌口吻公开回复:承认问题(不甩锅)+ 具体补救 + 联系渠道。≤80 字,符合 Amazon 政策(不能要求改评/补偿换评)。', 4, -1),
        agent('fix', '撰稿 · Listing/产品修复建议', 'writer',
          '把"期望落差/使用不清"类根因转成 Listing 动作(bullets 澄清、A+ 加使用图、Q&A 补充)和产品/包装/QA 动作,各给负责人与验证方式。', 4, 1),
        save('log', '保存 · 季度风险归档', 'review_root_causes_quarterly',
          '本季度 ≤3 星根因排行 + 是否复发 + 已落地的 Listing/产品/包装动作。下季度复盘频次是否下降、哪个根因被真正消灭。', 'risk_log', 5),
      ],
      edges: [
        E('past', 'scan'), E('scan', 'root'), E('root', 'triage'),
        E('triage', 'reply'), E('triage', 'fix'),
        E('reply', 'log'), E('fix', 'log'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 5. 竞品爆款克隆(升级:锁定 → 角度+关键词双挖 → 差异化 critic → 差异化 Listing/A+/三图)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'competitor_hit_clone',
    name: '🔥 竞品爆款克隆',
    tagline: '锁 BSR 飙升 ASIN → 角度+关键词双挖 → 差异化评审 → 你的差异化 Listing/A+/三图 → 6 周跟踪',
    fit: '看到对手 ASIN 90 天里 BSR 从 #5000 冲到 Top 100,你想"骑这一波"但要做出差异',
    category: '增长',
    duration: '35-45 分钟生成 / 4-6 周上量',
    graph: {
      nodes: [
        research('lock', '锁定目标 ASIN', '(把要克隆的对手 ASIN 或品类关键词填这里)', 0),
        agent('angle', '调研 · 差异化角度', 'researcher',
          '深挖目标 ASIN:它解决的核心痛点?差评在抱怨什么(=你的机会)?哪个细分人群被它服务得不够?给 3 个"它没做好"的差异化角度,每个标可验证的需求证据。', 1, -1),
        agent('kw', '调研 · 关键词反查', 'researcher',
          '反查目标 ASIN 的流量词:它靠哪些词来量、哪些是它弱排名(你可抢)的词。返回 { steal_kw[](可抢), defend_kw[](它强你也要打), competitor_asins[] }。', 1, 1),
        agent('diff', '评审 · 差异化定位', 'critic',
          '综合角度 + 关键词,确认差异化是真需求不是伪需求(有搜索量/有差评佐证),锁定一句话差异化定位 + 首屏要打的 3 个差异点 + 定价策略(贴身/溢价/低价卡位)。', 2),
        listing('list', 'Listing(差异化)', '(填同品类)', 3, -1),
        agent('aplus', '撰稿 · 差异化 A+', 'writer',
          '写 A+ 直接对比"对手没做好的点 vs 我方":用对比图 + 场景图把 3 个差异点讲透,不点名竞品但让用户秒懂选你。', 3, 1),
        image('img1', '差异化主图', 'product hero highlighting the differentiation angle decided upstream, white background, callout badge of the key advantage', 4, -1, 'v03_compose_white_bg'),
        image('img2', '差异化场景图', 'lifestyle scene serving the under-served sub-segment identified upstream, authentic context, emotional benefit', 4, 0),
        image('img3', '对比信息图', 'comparison infographic: our 3 differentiation points vs generic competitor, scorecard style, brand colors', 4, 1, 'v03_compose_a_plus'),
        save('track', '保存 · 6 周跟踪', 'wave_riding_target_asin',
          '目标 ASIN / 我方上架 ASIN / 差异化定位。第 4 周对比 BSR·评论数·关键词重叠率;若对手第 6 周回落,准备退场或换波。', 'growth_log', 5),
      ],
      edges: [
        E('lock', 'angle'), E('lock', 'kw'),
        E('angle', 'diff'), E('kw', 'diff'),
        E('diff', 'list'), E('diff', 'aplus'),
        E('list', 'img1'), E('list', 'img2'), E('aplus', 'img3'),
        E('img1', 'track'), E('img2', 'track'), E('img3', 'track'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 6. NEW —— PPC 三阶段 Launch 作战(Phase 1/2/3 广告结构 + 预算节奏)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'ppc_three_phase_launch',
    name: '🎯 PPC 三阶段 Launch 作战',
    tagline: '关键词矩阵 → 广告架构(Auto/Exact/Broad/PT)→ Phase1 冲量 / Phase2 收割 / Phase3 放大 → 锁 Playbook',
    fit: '新品/老品重启广告,要一套有节奏的 30/60/90 天打法而不是瞎开 Auto',
    category: '优化',
    duration: '15-20 分钟生成 / 90 天执行',
    graph: {
      nodes: [
        recall('kpi', '回忆 · 上架 KPI', 'launch_plan', 'ACoS 目标 预算', 0),
        research('mkt', '选品/词量调研', 'wireless earbuds bluetooth ANC', 1),
        agent('kw', '调研 · 关键词分层', 'researcher',
          '把关键词分三层:品牌词 / 高相关精准词(主攻)/ 长尾防守词;每层给搜索量、竞价区间、相关度。再列 5-8 个竞品 ASIN 用于商品定向(PT)。返回 JSON。', 2),
        agent('arch', '撰稿 · 广告架构', 'writer',
          '基于关键词分层设计 campaign 架构:Auto(发现)+ Exact(精准主词)+ Broad/Phrase(扩展)+ PT(竞品定向)。给每个 campaign 的初始日预算占比、起始竞价、否定词策略、命名规范。', 3),
        agent('p1', '撰稿 · Phase 1 冲量(0-30d)', 'writer',
          'Phase 1 打法:容忍 ACoS 上浮到 60-80% 抢曝光与初始转化、每日看 search term 把高 ACoS 词转否定、把 Auto/Broad 跑出的优质词升到 Exact。给每日 10 分钟 checklist。', 4, -1),
        agent('p2', '撰稿 · Phase 2 收割(31-60d)', 'writer',
          'Phase 2:Search-Term Harvest——把转化好的词独立成精准 campaign 提价、把无效词批量否定、PT 攻击高转化竞品。目标 ACoS 收敛到目标线。给每周 30 分钟 checklist。', 4, 0),
        agent('p3', '撰稿 · Phase 3 放大(61-90d)', 'writer',
          'Phase 3:对盈利 campaign 加预算/提竞价抢更多份额、开 SB/SBV 品牌广告与 SD 再营销、按 dayparting 调时段出价。给每月 1-2 小时战略 checklist。', 4, 1),
        agent('audit', '评审 · 架构自检', 'critic',
          '审查整套架构是否有:预算过度集中单 campaign、否定词缺失导致互相竞价、Phase 间没有明确升降级规则。给出修正点。', 5),
        save('play', '保存 · PPC Playbook', 'ppc_playbook',
          '广告架构 + 三阶段 checklist + 目标 ACoS 曲线。每周对照执行,月底复盘哪些词/campaign 该升降级。', 'optimization_log', 6),
      ],
      edges: [
        E('kpi', 'mkt'), E('mkt', 'kw'), E('kw', 'arch'),
        E('arch', 'p1'), E('arch', 'p2'), E('arch', 'p3'),
        E('p1', 'audit'), E('p2', 'audit'), E('p3', 'audit'),
        E('audit', 'play'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 7. NEW —— A+ / 品牌旗舰内容建设(EBC 全套 + 品牌故事 + 多图)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'brand_aplus_build',
    name: '🏛️ A+ 品牌旗舰内容建设',
    tagline: '品牌回忆 → 视觉趋势调研 → 品牌故事 + 7 模块 A+ 脚本 → 对比/场景/信息三图 → 资产归档',
    fit: '通过品牌备案,要一次性建好 A+ / 品牌故事 / Store 的内容与视觉基线',
    category: '增长',
    duration: '25-35 分钟生成',
    graph: {
      nodes: [
        recall('brand', '回忆 · 品牌定位', 'brand_profile', '品牌 故事 受众 调性', 0),
        research('trend', '调研 · 品类视觉趋势', 'premium kitchen knife brand A+ content', 1),
        agent('story', '撰稿 · 品牌故事', 'writer',
          '基于品牌定位 + 视觉趋势,写品牌故事(起源/使命/为谁而做)+ 一句话 slogan + 3 个品牌支柱。口吻匹配受众,可用于 A+ 首模块与 Store 首页。', 2),
        agent('modules', '撰稿 · A+ 7 模块脚本', 'writer',
          '产出 A+ Content 7 模块完整脚本:① 品牌故事横幅 ② 核心使用场景 ③-⑤ 三张卖点对比图配文 ⑥ 规格/对比表 ⑦ Q&A/信任背书。每模块标图片建议尺寸与文案(符合 A+ 字数)。', 3),
        agent('crit', '评审 · 合规与一致性', 'critic',
          '审查文案有无:夸大宣传/医疗违禁词/虚假对比/未备案商标用法;以及品牌口吻与视觉是否前后一致。逐条标记 + 改写建议。', 4),
        image('cmp', '卖点对比图', 'premium A+ comparison module: our product vs generic, 4-row scorecard (material/durability/warranty/design), brand palette, clean infographic', 5, -1, 'v03_compose_a_plus'),
        image('scene', '品牌场景图', 'brand lifestyle hero for A+ top banner, aspirational kitchen scene, warm cinematic light, premium mood, space for logo', 5, 0),
        image('info', '规格信息图', 'A+ spec infographic with icons: dimensions, materials, care instructions, certifications, minimalist brand style', 5, 1, 'v03_compose_a_plus'),
        save('assets', '保存 · 品牌资产基线', 'brand_assets_baseline',
          '品牌故事 + slogan + 3 支柱 + A+ 7 模块脚本 + 三图。后续新品复用同一套品牌语言与视觉,保持旗舰一致性。', 'brand_profile', 6),
      ],
      edges: [
        E('brand', 'trend'), E('trend', 'story'), E('story', 'modules'),
        E('modules', 'crit'),
        E('crit', 'cmp'), E('crit', 'scene'), E('crit', 'info'),
        E('cmp', 'assets'), E('scene', 'assets'), E('info', 'assets'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 8. NEW —— 多市场本地化上架(DE / JP / UK,不直译 + 合规 + 本地视觉)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'multi_market_localization',
    name: '🌍 多市场本地化上架',
    tagline: '美国基线 → 目标市场调研 → 本地化(非直译)→ 各国合规评审 → 本地化 Listing + 视觉 → 归档',
    fit: '美国站跑通后扩 DE/JP/UK,要避免直译翻车、计量/合规/文化禁忌按市场拆',
    category: '增长',
    duration: '20-30 分钟生成 / 每个市场',
    graph: {
      nodes: [
        recall('base', '回忆 · 美国 Listing 基线', 'optimization_log', 'Listing 卖点 关键词', 0),
        research('de', '调研 · 目标市场(DE)', 'yoga mat Amazon.de bestseller', 1),
        agent('local', '本地化 · DE/JP/UK', 'translator',
          '把美国 Listing 本地化到 DE、JP、UK 三市场(不直译):各市场标题/bullets/描述 + 计量单位换算(inch→cm 等)+ 地址/电压/插头差异 + 文化语气调整 + 各国 Amazon 字数限制。返回按市场分块。', 2),
        agent('kw', '调研 · 本地关键词', 'researcher',
          '给 DE/JP/UK 各找本地搜索习惯的主词与长尾(不是英文词直翻),标本地搜索量与竞争度,用于本地后台 Search Terms 与广告。', 3, -1),
        agent('comp', '评审 · 各国合规禁忌', 'critic',
          '逐市场审合规:DE(德语必填项/电子电气法 ElektroG/包装法)、JP(PSE/技适/家庭用品品质法用语)、UK(UKCA/英式拼写/度量)。标必须改的硬合规项 + 文化禁忌词。', 3, 1),
        listing('list', '本地化 Listing(DE)', 'Sports & Outdoors > Yoga > Mats', 4, -1, 'YourBrand', 'DE'),
        image('img', 'DE 本地化主图', 'yoga mat hero for German market, metric ruler (cm) overlay, EU-style minimalist aesthetic, white background', 4, 1, 'v03_compose_white_bg', 'de'),
        save('log', '保存 · 本地化日志', 'localization_log',
          '各市场:本地标题/卖点、本地关键词、硬合规清单(已改/待改)、本地视觉。后续新市场复用同一套本地化流程。', 'growth_log', 5),
      ],
      edges: [
        E('base', 'de'), E('de', 'local'),
        E('local', 'kw'), E('local', 'comp'),
        E('kw', 'list'), E('comp', 'list'), E('comp', 'img'),
        E('list', 'log'), E('img', 'log'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 9. NEW —— 旺季大促备战(Prime Day / Q4:备货 + Deal ROI + 创意 + 邮件)
  // ════════════════════════════════════════════════════════════════
  {
    key: 'peak_season_prep',
    name: '🎁 旺季大促备战',
    tagline: '需求/季节性调研 → 备货就绪评审 → Deal/Coupon ROI 评审 → 大促创意图 + 预热邮件 → 锁方案',
    fit: 'Prime Day / 黑五网一 / Q4 旺季前 30-60 天备战,避免断货或赔本冲量',
    category: '日常运营',
    duration: '20-30 分钟生成 / 提前 30-60 天',
    graph: {
      nodes: [
        recall('kpi', '回忆 · KPI 与利润', 'launch_plan', '利润 ACoS 库存', 0),
        research('demand', '调研 · 季节性需求', 'wireless earbuds Prime Day demand spike trend', 1),
        agent('inv', '调研 · 备货就绪', 'researcher',
          '基于季节性峰值(去年同期 × 增长),倒推各 SKU 大促前需到货量:算安全库存、海运/空运 ETA、最晚下单日。标哪些 SKU 来不及、要不要切空运或限购。', 2, -1),
        agent('deal', '评审 · Deal/Coupon ROI', 'critic',
          '评估参加 Prime Day Deal / Best Deal / Coupon 的盈亏:扣 deal 费 + 折扣 + 提点广告后单件利润还剩多少、要冲多少量才回本、会不会破价格锚。给"参加哪档/折扣几折/限不限量"建议。', 2, 1),
        agent('plan', '撰稿 · 大促作战计划', 'writer',
          '整合备货 + Deal ROI,产出大促作战表:预热期(加预算养排名)/ 爆发期(开 Deal+提竞价+SB 品牌位)/ 返场期(清尾货)。每阶段给日期、动作、预算。', 3),
        image('badge', '大促创意主图', 'product hero with Prime Day / sale event styling, deal badge "Limited Time", energetic but on-brand, white background variant', 4, -1, 'v03_compose_white_bg'),
        agent('email', '撰稿 · 预热邮件', 'writer',
          '写 2 封大促预热营销邮件(订单跟进/老客复购):主题 + preheader + 正文 ≤150 字 + CTA。合规(不诱导评论、无虚假紧迫、无恶意主题行)。', 4, 1),
        save('plan2', '保存 · 大促方案', 'peak_season_plan',
          '备货量与最晚下单日 + Deal 档位与折扣 + 三阶段预算 + 创意/邮件。大促后复盘 ROI 与断货情况,沉淀给下个旺季。', 'growth_log', 5),
      ],
      edges: [
        E('kpi', 'demand'), E('demand', 'inv'), E('demand', 'deal'),
        E('inv', 'plan'), E('deal', 'plan'),
        E('plan', 'badge'), E('plan', 'email'),
        E('badge', 'plan2'), E('email', 'plan2'),
      ],
    },
  },

  // ════════════════════════════════════════════════════════════════
  // 10. NEW —— 退货率根因 & 质量改进闭环
  // ════════════════════════════════════════════════════════════════
  {
    key: 'return_rate_root_cause',
    name: '🔧 退货率根因 & 质量改进',
    tagline: '退货原因扫描 → 根因聚类 → 财务影响排序 → Listing 期望管理 + 包装/QA 动作 → 闭环归档',
    fit: '退货率偏高吃利润 / 被预警"退货率超类目均值",要定位是产品、Listing 还是物流问题',
    category: '风险',
    duration: '每次 5-8 分钟',
    graph: {
      nodes: [
        recall('base', '回忆 · 退货基线', 'risk_log', '退货率 根因 改进', 0),
        agent('scan', '调研 · 退货原因扫描', 'researcher',
          '拉退货报告 + 关联差评/客诉,按 SKU 聚合退货原因(Amazon return reason code + 买家备注),每条标:频次、是否 verified、退货时是否提到"与描述不符"。返回结构化 JSON。', 1),
        agent('root', '评审 · 根因聚类', 'critic',
          '把退货归到根因:① 产品质量/缺陷 ② Listing 期望落差(尺寸/材质/功能写不清)③ 物流/包装破损 ④ 选错型号/尺码 ⑤ 买家原因(不可控)。算每类占比与可控性。', 2),
        agent('impact', '评审 · 财务影响排序', 'critic',
          '给每个可控根因算财务影响:退货件数 × (退款 + 退货运费 + 弃置/翻新成本 + 仓储)。按"改它省最多钱"排序,锁定 top 3 优先改。', 3),
        agent('listing', '撰稿 · Listing 期望管理', 'writer',
          '针对"期望落差/选错型号"根因,改 Listing:bullets/A+ 加尺寸对照图与材质说明、主图加比例尺、加尺码/型号选择指引、Q&A 预答高频误解。', 4, -1),
        agent('qa', '撰稿 · 包装/QA 动作', 'writer',
          '针对"质量/破损"根因,给供应链动作:出货 QC 抽检项、包装加固/防摔方案、易损件单独保护、附使用说明卡降低误用退货。各给负责人与验证方式。', 4, 1),
        save('log', '保存 · 质量改进闭环', 'return_improvement_log',
          'Top 3 可控根因 + 财务影响 + 已落地的 Listing/包装/QA 动作 + 改前退货率基线。下月复测退货率是否下降、哪个根因被消灭。', 'risk_log', 5),
      ],
      edges: [
        E('base', 'scan'), E('scan', 'root'), E('root', 'impact'),
        E('impact', 'listing'), E('impact', 'qa'),
        E('listing', 'log'), E('qa', 'log'),
      ],
    },
  },
];

/** key → template 快查 */
export const TEMPLATE_BY_KEY = new Map(WORKFLOW_TEMPLATES.map((t) => [t.key, t]));
