export interface CatalogItem {
  id: string;
  kind: 'subscription' | 'credit_topup';
  label: string;
  amountUsdCents: number;
  amountCnyFen: number;
  credits: number;
  description: string;
}

export const CATALOG: CatalogItem[] = [
  // 积分加购包
  { id: 'topup_500',   kind: 'credit_topup', label: '500 积分包',   amountUsdCents: 199,  amountCnyFen: 1000,  credits: 500,   description: '约 12 张 AI 模特图 / 16 张白底图 / 10 套 Listing' },
  { id: 'topup_2000',  kind: 'credit_topup', label: '2000 积分包',  amountUsdCents: 599,  amountCnyFen: 3600,  credits: 2000,  description: '高频用户首选 · 单价低 25%' },
  { id: 'topup_10000', kind: 'credit_topup', label: '10000 积分包', amountUsdCents: 2499, amountCnyFen: 18000, credits: 10000, description: '团队推荐 · 单价低 38%' },

  // 订阅套餐
  { id: 'sub_basic',  kind: 'subscription', label: '基础版 · 月付',  amountUsdCents: 999,   amountCnyFen: 6620,  credits: 3500,  description: '42,000 积分/年，10 并发任务，无水印' },
  { id: 'sub_pro',    kind: 'subscription', label: '高级版 · 月付',  amountUsdCents: 3999,  amountCnyFen: 28700, credits: 21000, description: '252,000 积分/年，30 并发任务，优先队列' },
  { id: 'sub_team',   kind: 'subscription', label: '团队标准 · 月付', amountUsdCents: 6999,  amountCnyFen: 47900, credits: 36000, description: '432,000 积分/年，5 人团队' },
];

export function findItem(id: string): CatalogItem | undefined {
  return CATALOG.find((i) => i.id === id);
}
