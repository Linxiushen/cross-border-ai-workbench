import { BadgeCheck, BarChart3, Blocks, Calculator, Code2, Headphones, Languages, Megaphone, MessageSquareText, Package, Palette, PenLine, Radar, Scale, Search, type LucideIcon } from 'lucide-react';

const ICONS: Record<string, LucideIcon> = {
  search: Search, code: Code2, pen: PenLine, chart: BarChart3, palette: Palette, scale: Scale, languages: Languages,
  radar: Radar, 'badge-check': BadgeCheck, calculator: Calculator, package: Package, messages: MessageSquareText,
  '🔍': Search, '📝': PenLine, '📣': Megaphone, '🎧': Headphones, '📊': BarChart3,
};

export function SkillIcon({ icon, size = 20, className }: { icon: string; size?: number; className?: string }) {
  const Icon = ICONS[icon] ?? Blocks;
  return <Icon size={size} className={className} aria-hidden />;
}

const REQUIREMENTS: Record<string, string> = {
  'model-connection': '模型连接',
  'web-search-or-browser': '联网检索或浏览工具',
  'uploaded-data': '已上传的数据文件',
  'uploaded-data-or-bound-review-source': '已上传数据或已绑定评论源',
  'media-provider-for-rendering': '图像或视频生成服务',
  'research-source': '联网资料来源',
  'market-evidence': '真实市场资料',
  'listing-workbench': 'Listing 审查或生成工具',
  'claim-safety': '声明与敏感词检查工具',
  'unit-economics-calculator': '单品利润计算工具',
  'data-analysis': '数据文件分析工具',
  'ads-report-analysis': '广告报表分析工具',
  'ppc-diagnosis': 'PPC 诊断工具',
  'replenishment-calculator': '补货或预测工具',
  'customer-voice-source': '评论、VOC 或数据分析工具',
  reserved: '待配置的目录入口',
};
const TOOL_LABELS: Record<string, string> = {
  web_search: '联网检索', browser_navigate: '浏览器导航', browser_snapshot: '网页内容读取', browser_screenshot: '网页截图', browser_close: '关闭浏览器',
  export_data: '文件导出', ssh_list_hosts: '远程主机列表', ssh_run: '远程命令执行', data_file_analyze: '数据文件分析', data_file_compare: '数据文件对比', chart_generate: '图表生成',
  image_generate: '图像生成', image_edit: '图像编辑', video_generate: '视频生成', restricted_words_checker: '敏感词检查', backend_search_terms_optimizer: '搜索词优化', keyword_coverage_audit: '关键词覆盖检查',
  fba_profit_calculator: 'FBA 利润计算', breakeven_acos: '盈亏平衡 ACOS', landed_cost_estimator: '到岸成本估算', profit_margin_waterfall: '利润分解',
};

export function requirementLabel(requirement: string): string {
  if (REQUIREMENTS[requirement]) return REQUIREMENTS[requirement];
  if (requirement.startsWith('tool:')) {
    const tool = requirement.slice(5);
    return `工具：${TOOL_LABELS[tool] ?? tool}`;
  }
  return requirement;
}
