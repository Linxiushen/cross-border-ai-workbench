import { Injectable } from '@nestjs/common';
import type { SubagentKind } from '../../../mcp/tools/subagent.service';

/**
 * PlaybookService —— 跨境电商常见任务的**确定性执行手册**。
 *
 * 与 LLM planner 的关系：对"新品上架/listing 优化/选品/竞品/广告/品类调研"这类**已知工作流**，
 * 用确定性 playbook 给主 agent 一条可靠、带并行标注的工具链（比 LLM 现场生成的 DAG 更稳、且省一次 planner 调用）；
 * 命中 playbook 就跳过 LLM planner，未命中再 fall back 到 planner。
 *
 * 注入方式同 planner：渲染成一个 system block，每一步都重新注入（持续把 agent 拉回手册）。
 * 一个 step 里有多个工具 = **可在同一轮里并行调用**（runtime 对同轮多 tool_use 已并行执行）。
 */
export interface PlaybookStep {
  /** 本步要调的工具；>1 个 = 该步内并行（同一轮一次性发起）。 */
  tools: string[];
  /** 本步目标（给 agent 看的意图说明）。 */
  goal: string;
}
export interface Playbook {
  id: string;
  name: string;
  steps: PlaybookStep[];
  /** 专家子助手路由：强制第一步 spawn_subagent，禁止用直接工具替代（否则 qwen 会绕开子助手自己算）。 */
  mustSpawn?: boolean;
  /** mustSpawn 时指定的子助手 kind —— 供 runtime 在服务端"确定性"预执行（不依赖 qwen 选对 kind）。 */
  spawnKind?: SubagentKind;
}

const PLAYBOOKS: Array<{ match: RegExp; pb: Playbook }> = [
  {
    // 运营闭环体检 / 全面诊断一个产品 / 这个产品下一步怎么做（放在最前，优先于上架）
    match:
      /(运营|经营).{0,4}(闭环|诊断|体检|复盘|健康)|(全面|整体|端到端).{0,4}(诊断|体检|分析|看).{0,4}(产品|sku|listing)?|这(个|款)?产品.{0,8}(怎么(运营|做|优化)|下一步|该做什么|做什么)|(产品|sku).{0,4}(运营|经营).{0,4}(诊断|体检|怎么)/i,
    pb: {
      id: 'ops_loop',
      name: '运营闭环体检（经营大脑）',
      steps: [
        { tools: ['sku_ops_snapshot'], goal: '若用户给了 ASIN/SKU 且已连 Amazon 店铺：先拉真实经营快照(销量/库存/成本/评分)，拿到 opsLoopInput 喂给下一步——让体检跑在真实数据上。没给 ASIN/SKU 或没连店铺就跳过，用用户手填的数据' },
        { tools: ['ops_loop_review'], goal: '用上一步的真实数据(或用户手填)一次性跑闭环体检：利润→库存补货(2026 FBA 费)→广告效率→评论/VOC→现金流，拿到健康分 + 按优先级排好的下一步动作。不要手动一个个去调那 5 个计算器' },
        { tools: ['ppc_campaign_diagnosis', 'review_mine', 'cashflow_runway_planner'], goal: '据体检标红的环节按需细化：广告亏→活动诊断/否定词；评分低→挖差评根因；补货→核现金跑道（哪个红调哪个，不红就跳过）' },
      ],
    },
  },
  {
    // 多专家决策委员会(显式要"委员会/多方/评审团/辩论/拍板/集体评估"时优先；普通 go/no-go 仍走 validate)
    match:
      /(决策)?委员会|评审团|多(方|位|个).{0,4}(专家|评估|视角|意见)|集体.{0,2}(评估|评审|决策)|辩论|debate|panel|拍板|定夺|众说纷纭|拿不定主意|开个.{0,4}(会|委员会|评审)|多.{0,2}专家.{0,4}评/i,
    pb: {
      id: 'panel',
      name: '多专家决策委员会',
      steps: [
        { tools: ['multi_agent_panel'], goal: '调用 multi_agent_panel：把用户的决策问题与已知数据原样作为 question/context 传入(必要时指定 panel 专家 kind 列表，要"辩论"就 rounds=2)，由它召集多位专家子助手独立产出→可选辩论→裁判合并，给出 共识/分歧/少数派/裁决+置信度+下一步。不要自己一个个去问专家。' },
      ],
    },
  },
  {
    // 选品 go/no-go 评估某个具体产品(放在 sourcing 之前，更具体的"值不值得做"先命中)
    match:
      /(值不值得做|要不要做|能不能做|该不该上|值得做吗)|选品.{0,2}(评估|评分|打分|决策|go)|go.{0,3}no.{0,3}go|这(个|款).{0,6}(值不值|能做吗|怎么样.{0,3}做)/i,
    pb: {
      id: 'validate',
      name: '选品评估（go/no-go）',
      steps: [
        { tools: ['product_research'], goal: '若缺竞争/价格带/需求数据，先联网+选品调研补齐(价格、BSR、竞品评论/月销、大牌占比)；用户已给足数据就跳过' },
        { tools: ['product_validation_score'], goal: '用硬门槛(价格甜区/3×加价/净利≥20%/搜索/BSR/黄金信号/大牌占比)打分，给 GO(≥70)/取样/NO-GO 判定 + 主要短板' },
      ],
    },
  },
  {
    // 定时/周期任务（放最前：带"每天/每周/定时"的即便也提到报表也先当定时任务）
    match:
      /(定时|每天|每周|每月|每隔|周期性|定期|自动).{0,8}(跑|执行|提醒|汇总|生成|发我|做一?次|报一?次|检查)|(设|加|创建|建).{0,4}(个|一?个)?.{0,4}(定时|周期|计划)任务|定时任务|管理.{0,3}定时|我的定时任务|cron/i,
    pb: {
      id: 'schedule',
      name: '定时任务（周期性自动跑）',
      steps: [
        { tools: ['schedule_task'], goal: '用 schedule_task 创建周期任务：把用户的周期换成 5 段 UTC cron(北京时间−8，如每天北京9点→`0 1 * * *`) + 要执行的指令 prompt + 任务名。要查看/取消则用 list_scheduled_tasks / cancel_scheduled_task' },
      ],
    },
  },
  {
    // 两份报表对比（带"对比/两份/环比/上月"等才命中，先于单文件分析）
    match:
      /(对比|比较|对照|环比|前后对比).{0,8}(两份|这两|上月|上个月|上周|两个报表|报表|数据|文件)|(本月|这个月|这周).{0,4}(vs|对比|跟|和).{0,4}(上月|上个月|上周)|哪些.{0,6}(掉|涨|变化|降).{0,4}(最|得)/i,
    pb: {
      id: 'compare',
      name: '两份报表对比（变化归因）',
      steps: [
        { tools: ['data_file_compare'], goal: '用 data_file_compare 对比两份报表(a=较早/基准、b=较新，各传 asset_id/url/csv_text 之一)：自动按 SKU/活动/关键词对齐算增减，给总量变化 + 涨跌 TOP + 新增/消失。不要肉眼比' },
      ],
    },
  },
  {
    // A/B 测试结果分析
    match:
      /a\/?b.{0,2}测试|ab.?test|(测试|实验).{0,4}(结果|显著|赢|哪个好)|哪个.{0,4}(版本|方案).{0,4}(好|赢|转化高)|显著性|统计.{0,3}显著/i,
    pb: {
      id: 'abtest',
      name: 'A/B 测试分析',
      steps: [
        { tools: ['ab_test_analyze'], goal: '用 ab_test_analyze 传两组的 visitors+conversions，算转化率/相对提升/显著性(p值)/赢家；不显著就说还需多少样本。别凭感觉判断哪个赢' },
      ],
    },
  },
  {
    // 经营报告（PDF/HTML）
    match:
      /(出|做|生成|给我|写).{0,4}(一?份|个)?.{0,4}(经营|运营|广告|选品|周|月|分析).{0,2}报告|(报告|report).{0,4}(导出|生成|pdf)|pdf.{0,3}报告|打包.{0,4}报告/i,
    pb: {
      id: 'report',
      name: '经营报告生成',
      steps: [
        { tools: ['report_generate'], goal: '用 report_generate 把结论+图表打包成报告：sections=[{heading,text/bullets/kpis/table/chart_url}]；要 PDF 就 format=pdf。可先用 chart_generate 出图、把图 URL 放进 chart_url。返回可分享链接' },
      ],
    },
  },
  {
    // 竞品价格监控
    match:
      /(监控|盯|跟踪|追踪|watch|monitor).{0,4}(竞品|对手)?.{0,4}(价格|降价|涨价|价位)|竞品.{0,4}(降价|价格变化|价格监控)|价格.{0,3}(监控|预警|提醒)/i,
    pb: {
      id: 'competitor_monitor',
      name: '竞品价格监控',
      steps: [
        { tools: ['competitor_monitor'], goal: '用 competitor_monitor 抓竞品 URL 当前价，给了 baseline_price 就算涨跌+降价告警。要"每天自动盯+降价提醒"就再用 schedule_task 创建周期任务(prompt 写明用 competitor_monitor 盯该 URL)' },
      ],
    },
  },
  {
    // 数据可视化（画图）
    match:
      /(画|做|生成|出|给我).{0,4}(个|一?张|一?幅)?.{0,4}(图表?|柱状图|折线图|饼图|趋势图|条形图|可视化|chart|图)|(可视化|图表化)|用.{0,3}图.{0,4}(展示|表示|看)/i,
    pb: {
      id: 'chart',
      name: '数据可视化',
      steps: [
        { tools: ['chart_generate'], goal: '用 chart_generate 把数据画成图(type=bar/line/pie，data 传 [{label,value}])，返回可显示的图片链接。先把要可视化的数据整理成 label/value 点再调；趋势用 line、占比用 pie、对比用 bar' },
      ],
    },
  },
  {
    // 导出/下载成果
    match:
      /(导出|下载|生成|做).{0,6}(成|一?个|一?份)?.{0,4}(可下载|excel|csv|表格|文件|清单|计划表|对比表|矩阵|模板)|导出.{0,4}(给我|下来|出来)|(excel|csv).{0,3}(下载|文件|导出|给我)/i,
    pb: {
      id: 'export',
      name: '导出成果文件',
      steps: [
        { tools: ['export_data'], goal: '用 export_data 把整理好的数据(rows 对象数组 + columns 列顺序)导出成 xlsx/csv 并返回下载链接。先把要导出的内容组织成表格行，再调' },
      ],
    },
  },
  {
    // 竞品 URL 分析
    match:
      /(分析|拆解|扒|看一?下|研究).{0,8}(竞品|对手|这个|该)?.{0,4}(链接|url|网址|页面|listing|商品页)|(竞品|对手).{0,4}(链接|url|网址|页面)|把.{0,4}(这个|这条)?.{0,4}(链接|url|网址).{0,6}(分析|拆)/i,
    pb: {
      id: 'competitor_url',
      name: '竞品页面拆解',
      steps: [
        { tools: ['competitor_url_analyze'], goal: '用 competitor_url_analyze 抓取并拆解该商品/竞品页面 URL(卖点/价格/材质/定位/可差异化短板)。若 Amazon 被反爬拦截，改用 browser_* 工具或请用户粘贴页面内容' },
      ],
    },
  },
  {
    // 数据文件/报表分析（CSV/Excel/上传表格）——带"文件/报表/表格/csv/excel"标记的才命中，避免抢 VOC 的"这批评论"
    match:
      /(分析|解读|看一?下|看看|处理|跑一?下).{0,6}(这份|这个|这张|上传的?|我的|那份)?.{0,4}(报表|表格|文件|csv|excel|xlsx|数据文件|后台报告|业务报告|广告报表|订单报表|库存表|销售报表)|(报表|csv|excel|xlsx|业务报告|后台数据|广告数据).{0,6}(分析|解读|怎么样|看一?下|跑一?下)|上传.{0,4}(的)?.{0,4}(表格|文件|报表|数据|csv|excel)/i,
    pb: {
      id: 'data_file',
      name: '数据文件/报表分析',
      steps: [
        { tools: ['data_file_analyze'], goal: '用 data_file_analyze 解析用户的数据文件(传 asset_id / url / csv_text 之一)：它会自动识别报表类型(销售/广告/评论/库存/关键词)并做确定性聚合(总额/ACOS/均分/低库存等)，数字全部来自文件真实内容、PII 列自动脱敏。不要自己肉眼/口算表格' },
        { tools: ['tacos_analyzer', 'sku_profit_explain', 'voc_tag', 'inventory_health_score'], goal: '据上一步识别出的报表类型，按需调对应分析工具深化(广告→tacos_analyzer/活动诊断；销售→sku_profit_explain；评论→voc_tag；库存→inventory_health_score)。哪类调哪个，不相关就跳过' },
      ],
    },
  },
  {
    // VOC / 批量客户反馈分析 + 打标
    match:
      /VOC|客户之声|(这|一)批.{0,3}(评论|反馈|工单|留言|差评)|(分析|处理|打标|归类|清洗|预处理).{0,5}(评论|反馈|工单|留言|客户声音|客户的话)|情感分析|方面级情感|absa|提取.{0,4}痛点|给.{0,5}(评论|反馈).{0,3}打标/i,
    pb: {
      id: 'voc',
      name: 'VOC 客户反馈分析（打标）',
      steps: [
        { tools: ['voc_tag'], goal: '把用户给的每条反馈**原文逐条**传给 voc_tag(不要自己改写/合并/省略/脱敏)，它会做：清洗→去重→识别语言→PII 脱敏→逐条 ABSA 方面级情感+情绪+意图+严重度+多标签主题打标→聚合出 主题频次/负面占比/痛点优先级/路由建议。一次最多 50 条' },
        { tools: ['spawn_subagent'], goal: '反馈量大(>50 条)或要分批+合并时，用 spawn_subagent(kind=voc_analyst) 交给 VOC 专家子助手分批跑完再汇总(不污染主对话上下文)' },
      ],
    },
  },
  {
    // 新品/完整上架/一整套方案
    match:
      /(新品(?!.{0,8}(计划|打法|节奏|怎么推|起量|冷启动))|(帮|给|做|搞|准备|怎么|如何|想|要|去).{0,5}上架|上架.{0,5}(方案|listing|文案|流程|清单))|完整.{0,4}(listing|方案|上架)|从选品到|做一?套.{0,6}(上架|方案|listing)|一整套|整套方案|listing.{0,4}主图|主图.{0,4}(和|\+|、).{0,4}(文案|listing)|包装(好|一下)?.{0,4}产品|把.{0,8}产品.{0,6}(做好|上架|包装)/i,
    pb: {
      id: 'launch',
      name: '新品上架（选品→关键词→listing+主图→体检）',
      steps: [
        { tools: ['product_research'], goal: '看品类竞争格局/价格带/卖点方向（联网 grounding）' },
        { tools: ['keyword_mining'], goal: '挖核心+长尾关键词，用于标题/五点/后台埋词' },
        { tools: ['listing_generate', 'image_generate'], goal: '并行：写 listing（标题/五点/描述/后台词）+ 出白底主图' },
        { tools: ['listing_quality_audit', 'restricted_words_checker'], goal: '并行：listing 质量体检 + 违禁/绝对化词自查 → 给最终成稿' },
      ],
    },
  },
  {
    // listing 优化/体检/诊断
    match: /(优化|改进|提升|诊断|体检|检查|看一?下).{0,6}listing|listing.{0,6}(优化|改进|体检|诊断|怎么样|有什么问题)/i,
    pb: {
      id: 'listing_opt',
      name: 'Listing 优化',
      steps: [
        { tools: ['listing_quality_audit', 'keyword_coverage_audit', 'competitor_listing_teardown'], goal: '并行：质量体检 + 埋词覆盖率 + 竞品 listing 拆解' },
        { tools: ['listing_generate'], goal: '据上面三项诊断，输出改写后的完整成稿（标题/五点/描述/后台词）' },
      ],
    },
  },
  {
    // 选品
    match: /选品|找(个|款)?(产品|品类)|有什么.{0,6}(值得做|好做)|蓝海|机会(品类|产品|点)|做什么产品/i,
    pb: {
      id: 'sourcing',
      name: '选品调研',
      steps: [
        { tools: ['product_research', 'web_search'], goal: '并行：选品候选（价格带/竞争）+ 联网市场/趋势佐证' },
        { tools: ['opportunity_scan'], goal: '机会扫描（需求/竞争/季节/壁垒多维打分）' },
        { tools: ['competitor_compare'], goal: '头部竞品横向对比，定切入点' },
      ],
    },
  },
  {
    // 竞品分析
    match: /竞品(?!.{0,6}(做)?差异化)|竞争对手|对手.{0,4}(分析|拆解|对比|怎么样)|competitor/i,
    pb: {
      id: 'competitor',
      name: '竞品分析',
      steps: [
        { tools: ['competitor_compare', 'competitor_listing_teardown', 'review_summary'], goal: '并行：横向对比 + listing 拆解 + 竞品评论 VOC → 给差异化建议' },
      ],
    },
  },
  {
    // 品类调研
    match: /品类.{0,2}(调研|分析|趋势|报告|集中度)|市场.{0,2}(调研|分析).{0,6}品类/i,
    pb: {
      id: 'category',
      name: '品类调研',
      steps: [
        { tools: ['category_research_run'], goal: '一键跑品类调研流水线（灌快照→合并→分析）' },
        { tools: ['category_research_report'], goal: '取最新报告摘要（趋势/集中度/新品占比/TOP 竞品）' },
      ],
    },
  },
  // ───────── 量化/诊断型问题 → 专用工具(这些工具内置了行业基准/FBA阈值/标准公式，比口算权威) ─────────
  {
    // 库存够不够 / 可售天数 / 断货风险（"补货规划/策略"这类开放式仍走 inventory_planner 子助手）
    match: /库存.{0,3}(够|健康|状态|够不够|怎么样|够卖|撑得住)|可售.{0,2}(多少|几)?天|还能卖.{0,3}(多少天|多久)|断货.{0,2}风险|会不会断货/i,
    pb: {
      id: 'tool_inventory_health',
      name: '库存健康度诊断',
      steps: [
        { tools: ['inventory_health_score'], goal: '用 inventory_health_score 算可售天数/断货风险/积压风险/健康分(它内置 2026 FBA 长期仓储 181 天阈值与提前期判定)；把日均销量/在仓/在途/提前期传进去，别口算' },
        { tools: ['inventory_reorder_point'], goal: '若上一步判定需补货，再用 inventory_reorder_point 给出再订货点与建议补货量' },
      ],
    },
  },
  {
    // 排名/BSR → 月销量量级
    match: /bsr.{0,14}(多少|月销|销量|能卖|卖多少|多少单|对应|换算)|(排名|排到|排在).{0,14}(月销|销量|能卖|卖多少|多少单|大概卖)|这(个|款)?.{0,6}(排名|bsr).{0,10}(卖|销量|量)/i,
    pb: {
      id: 'tool_bsr_sales',
      name: 'BSR→销量估算',
      steps: [
        { tools: ['bsr_sales_estimator'], goal: '用 bsr_sales_estimator 按品类幂律估月销量/营收区间(传 bsr/category/price)；明确告知用户这是启发式估算、非真实销量，要精确需 SP-API/卖家精灵' },
      ],
    },
  },
  {
    // 我的价格定位（偏高/偏低/有没有竞争力）——"定价策略/怎么定价"仍走 pricing_strategist 子助手
    match: /(我的|这个)?(价格|定价|售价).{0,5}(偏高|偏低|算高|算低|合不合理|有没有竞争力|有竞争力吗|在.{0,6}(中位|什么位置|哪个档)|定位)|比竞品.{0,3}(贵|便宜).{0,4}(多少|吗|合适)/i,
    pb: {
      id: 'tool_price_position',
      name: '价格定位诊断',
      steps: [
        { tools: ['competitor_price_position'], goal: '把你的价格 + 一组竞品价格传入 competitor_price_position 得到分位/价差/定位(低/中/高价)与建议；若手头没有竞品价，先用 web_search 或 competitor_compare 取 3-5 个竞品价再传' },
        { tools: ['pricing_strategy'], goal: '据定位若要进一步给"定到多少"，再调 pricing_strategy(守价格底线/弹性)。只诊断定位就不用' },
      ],
    },
  },
  {
    // 退货率高不高 / 退货太多
    match: /退货率.{0,4}(高|正常|怎么样|多少算|偏高|对标)|退货.{0,3}(太多|很多|多吗|偏高|率)|为什么.{0,4}退货.{0,3}(多|高)/i,
    pb: {
      id: 'tool_return_rate',
      name: '退货率诊断',
      steps: [
        { tools: ['return_rate_diagnoser', 'review_mine'], goal: '并行：return_rate_diagnoser 把你的退货率对标品类行业基准(判偏高/正常)+给根因桶；review_mine 从差评/退货原因挖真实根因。合起来给"高在哪、怎么改"' },
      ],
    },
  },
  {
    // 季节性 / 什么时候备货促销
    match: /季节性|淡旺季|旺季.{0,4}(什么时候|几月|是哪|在何时)|什么时候.{0,4}(备货|上架|促销|推).{0,3}(合适|好|最好)?|几月.{0,3}(卖得好|旺|该备货)|有没有.{0,3}季节/i,
    pb: {
      id: 'tool_seasonality',
      name: '季节性与备货时点',
      steps: [
        { tools: ['seasonality_planner'], goal: '用 seasonality_planner 给 12 月季节指数/旺季月份，并据提前期算"现在下单到货落在旺季还是淡季"；说明是通用季节模型、建议 web_search/Google Trends 校准' },
      ],
    },
  },
  {
    // 客户终身价值 / 能花多少钱获客
    match: /ltv|客户.{0,3}(终身|生命周期|终生)价值|生命周期价值|能花.{0,4}多少.{0,4}(钱)?.{0,3}获客|获客成本.{0,4}(上限|多少|划不划算|划算)|cac.{0,3}(多少|合理)/i,
    pb: {
      id: 'tool_ltv',
      name: '客户终身价值测算',
      steps: [
        { tools: ['ltv_estimator'], goal: '用 ltv_estimator 由 客单价×毛利率×年复购×留存年数 估 LTV，给了 CAC 再算 LTV:CAC(≥3 健康)与单客最高可承受获客成本' },
      ],
    },
  },
  {
    // 深度推理/想清楚/权衡（单视角深推；"开委员会/多方"走 panel）
    match: /深(度|入).{0,3}(推理|分析|想一?想|思考)|想清楚|想透|帮我.{0,4}(权衡|捋一?捋|理清|分析利弊)|一步步.{0,3}(分析|想|推)|逻辑.{0,3}推演|reasoning/i,
    pb: {
      id: 'tool_deep_reason',
      name: '结构化深度推理',
      steps: [
        { tools: ['deep_reason'], goal: '用 deep_reason 做结构化思维链：问题复述→子问题→逐步推理→假设→结论+置信度→待解问题。把用户的完整问题与已知数据原样传入 question/context' },
      ],
    },
  },
  {
    // 自洽性/多次交叉验证（稳健性）
    match: /(多次|反复|交叉|来回).{0,3}(验证|确认|核对|算)|稳不稳|靠不靠谱.{0,3}再|自洽|self.?consistency|结论.{0,3}(稳健|可靠吗)/i,
    pb: {
      id: 'tool_self_consistency',
      name: '自洽性投票',
      steps: [
        { tools: ['self_consistency_check'], goal: '用 self_consistency_check 对该问题独立采样多次、聚合(数值取中位/类别取多数)并报一致度；一致度低就如实提示"问题模糊/依据不足，别轻信"' },
      ],
    },
  },
];

/**
 * 专家子助手路由 —— 未命中上面"交付型工作流 playbook"时，按领域意图把请求**自动派给对应专家子 Agent**
 * （spawn_subagent，独立上下文里跑完整条专业链路），用户无需点名。
 * 与 [[subagent-system]] 的 20+ roster 对齐；顺序：具体意图在前、宽泛触发（广告）在最后兜底。
 */
interface SpecialistRoute {
  id: string;
  kind: SubagentKind;
  label: string;
  desc: string;
  match: RegExp;
}
const SPECIALIST_ROUTES: SpecialistRoute[] = [
  { id: 'route_compliance', kind: 'compliance_officer', label: '平台合规/认证专员', desc: '合规与认证风险评估（类目准入/认证/知识产权/各站点法规）',
    match: /(能不能|可不可以|可以|允许).{0,4}(上架|卖|做|销售)|需要.{0,6}(认证|资质|ce认证|fcc|fda|ul|cpc认证|rohs|reach|3c)|(类目|品类).{0,4}(限制|准入|审核|门槛|要求)|合规.{0,2}(风险|要求|审查|评估|问题)|侵权|专利.{0,2}(风险|查|规避)|(gpsr|prop\s?65|epr)/i },
  { id: 'route_review', kind: 'review_responder', label: '评论口碑/危机处理师', desc: '差评根因挖掘 + 合规回复 + 评论健康规划',
    match: /差评.{0,4}(处理|回复|怎么办|应对|根因|删除|太多|变多)|(回复|应对|处理).{0,3}差评|(口碑|星级|评分).{0,4}(下降|掉|低|危机|管理|维护)|被.{0,4}(差评|恶意|攻击|跟卖|捆绑)/i },
  { id: 'route_cs', kind: 'cs_scripter', label: '客服话术专家', desc: '买家消息/邮件/纠纷处理话术（合规、共情、高解决率）',
    match: /客服.{0,4}(话术|回复|模板|怎么说)|买家.{0,4}(消息|邮件|来信|投诉)|(退货|退款|换货).{0,4}(话术|怎么回|沟通|理由)|纠纷.{0,4}(处理|话术)?|a.?to.?z|索赔.{0,4}(话术|处理)?|售后.{0,4}话术/i },
  { id: 'route_inventory', kind: 'inventory_planner', label: '库存供应链规划师', desc: '需求预测 + 补货量 + 现金流占用规划',
    match: /补货|备货|(库存).{0,4}(规划|预测|多少|计划|周转|积压|断货|管理|健康)|再订货|安全库存|要不要.{0,3}(补|备)货|(下|订|备).{0,3}多少.{0,3}货/i },
  { id: 'route_profit', kind: 'profit_analyst', label: '利润财务分析师', desc: '单位经济拆解 + 利润漏点定位 + 提利杠杆',
    match: /利润.{0,4}(分析|拆解|为什么|漏点|太低|不高|怎么提|结构|归因|空间)|赚不赚钱|赚钱吗|有没有利润|(算|核|拆).{0,3}(单品)?利润|单位经济|盈亏平衡/i },
  { id: 'route_pricing', kind: 'pricing_strategist', label: '定价调价策略师', desc: '定价/调价策略（价格底线、弹性、Buy Box、不破价）',
    match: /(定价|价格|售价|卖价).{0,4}(策略|怎么定|定多少|建议|区间|多少合适)|调价|改价|涨价|降价.{0,4}(策略|要不要|多少|合适)?|价格.{0,3}(弹性|战|底线)|该卖多少钱/i },
  { id: 'route_brand', kind: 'brand_strategist', label: '品牌差异化策略师', desc: '差异化定位 + 品牌主张 + 产品改进方向',
    match: /差异化|(品牌).{0,4}(定位|主张|策略|建设|故事)|卖点.{0,4}(挖掘|怎么找|提炼|差异)|怎么.{0,3}(和|跟).{0,3}竞品.{0,4}(区分|不同|拉开)|跳出.{0,3}价格战/i },
  { id: 'route_keyword', kind: 'keyword_strategist', label: '关键词SEO专家', desc: '关键词体系（反查/优先级矩阵）+ 埋词与广告收词方案',
    match: /关键词.{0,4}(体系|布局|策略|矩阵|规划|方案|分层|怎么选)|reverse.?asin|反查.{0,4}(竞品)?.{0,3}(词|关键词|asin)|埋词.{0,4}(策略|方案|布局)|搜索词.{0,3}(布局|布词)|seo.{0,3}(关键词|布词|布局)/i },
  { id: 'route_creative', kind: 'creative_director', label: '视觉创意总监', desc: '主图/A+/信息图视觉方案 + 看图诊断（Qwen-VL）',
    match: /(主图|配图|视觉|a\+|a加|信息图|场景图|详情页图).{0,4}(设计|方案|优化|建议|怎么做|脚本|拍摄|拆解)|做.{0,3}一套.{0,3}(主图|图|视觉)|(看|分析).{0,3}(图|主图|竞品图).{0,4}(诊断|问题|建议|差距)/i },
  { id: 'route_analytics', kind: 'analytics_reporter', label: '经营数据分析/复盘师', desc: 'KPI/趋势/异常/归因的经营复盘报告',
    match: /复盘|经营.{0,3}(报告|分析报告)|(数据|生意|业绩).{0,4}(分析|复盘|报告|总结)|周报|月报|经营.{0,2}总结/i },
  { id: 'route_launch', kind: 'launch_planner', label: '新品上市策划师', desc: '上市节奏/预算/评论/广告的 go-to-market 计划',
    match: /(上市|推新).{0,4}(计划|打法|节奏|怎么推|策略|方案)|(怎么|如何).{0,3}(推爆|打造爆款|起量)|冷启动|launch.{0,3}plan|新品.{0,4}(推广打法|起量|节奏)/i },
  { id: 'route_ops', kind: 'ops_doctor', label: '经营闭环诊断师', desc: '店铺/多 SKU 端到端经营体检（利润→库存→广告→评论→现金流）',
    match: /(全店|整店|所有.{0,2}sku|多个.{0,2}(产品|sku)|批量|逐个).{0,6}(体检|诊断|分析|看一?下|复盘|健康|过一遍)|(店铺|账户|大盘).{0,4}(体检|诊断|健康度)/i },
  { id: 'route_ppc', kind: 'ppc_strategist', label: 'PPC广告优化师', desc: '广告诊断 + 出价/目标ACOS + 否定词 + TACOS + 优化方案',
    match: /广告|ppc|acos|tacos|投放|竞价|出价|cpc|sponsored|sp广告|sb广告|sd广告/i },
];

function buildSpawnPlaybook(r: SpecialistRoute): Playbook {
  return {
    id: r.id,
    name: `专家子助手 · ${r.label}`,
    mustSpawn: true,
    spawnKind: r.kind,
    steps: [
      {
        tools: ['spawn_subagent'],
        goal:
          `调用 spawn_subagent，参数 kind 必须严格填 "${r.kind}"（「${r.label}」，不要换成别的 kind），` +
          `把用户的完整原始需求与已给的数据/数字**原样**写进它的 task（不要自己先改写或省略），` +
          `由它在独立上下文里完成「${r.desc}」并给出可直接执行的结论，你再把结果汇总呈现给用户并提示下一步。`,
      },
    ],
  };
}

@Injectable()
export class PlaybookService {
  /** 命中已知工作流则返回对应 playbook；否则按领域意图路由到专家子助手；都没命中返回 null（交给 LLM planner）。 */
  detect(userText: string): Playbook | null {
    if (!userText) return null;
    for (const { match, pb } of PLAYBOOKS) if (match.test(userText)) return pb;
    for (const r of SPECIALIST_ROUTES) if (r.match.test(userText)) return buildSpawnPlaybook(r);
    return null;
  }

  /** 渲染成注入主 LLM 的 system block（与 planner 同口径）。 */
  static render(pb: Playbook): string {
    // 专家子助手路由：强制 spawn，禁止用直接工具替代（否则 qwen 倾向自己直接调计算器绕开子助手）。
    if (pb.mustSpawn) {
      const goal = pb.steps[0]?.goal ?? '';
      return (
        `\n\n[执行手册 · ${pb.name} —— 本任务交给这位专精子助手完成]\n  ${goal}\n` +
        `⚠️ 你的第一个、也是唯一需要的动作就是 spawn_subagent（kind 严格按上面那行填，别换 kind、别因为任务里出现别的关键词就改投其它子助手）。` +
        `不要自己先调 fba_profit_calculator / ad_optimize 等任何计算器/分析工具来"代替或抢跑"子助手——这些工具就在子助手的工具箱里，由它在独立上下文里调更专业、更系统。` +
        `拿到子助手结果后，你再汇总呈现给用户并主动提示下一步。`
      );
    }
    const lines = pb.steps.map((s, i) => {
      const par = s.tools.length > 1 ? '（并行）' : '';
      return `  步骤${i + 1}${par}：${s.tools.join(' + ')} — ${s.goal}`;
    });
    return (
      `\n\n[执行手册 · ${pb.name} —— 这是本任务的推荐工具链；按顺序执行，标"并行"的步骤要在同一轮里一次性发起多个工具调用并行执行；` +
      `可据工具结果灵活增删，但目标是把整条链路跑完、给出可直接用的成果]\n` +
      lines.join('\n') +
      `\n全部跑完后给出最终成果，并主动提示下一步。`
    );
  }
}
