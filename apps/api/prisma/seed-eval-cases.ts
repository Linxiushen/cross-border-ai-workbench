/**
 * Seed Eval Datasets — 6 modules × 6 cases = 36 cases
 *
 * EvalDataset 表没有 unique(name)，因此使用 findFirst → update/create 的手工 upsert。
 * 全部以 isPublic=true 注入（无 tenantId），供所有租户共享、按 Run all 一键回归。
 *
 * 用法：
 *   pnpm --filter @linkfox/api exec tsx prisma/seed-eval-cases.ts
 * 或加入 package.json scripts：
 *   "prisma:seed:eval": "tsx prisma/seed-eval-cases.ts"
 */
import { PrismaClient } from '@prisma/client';

import { KEYWORD_INTEL_CASES } from '../src/modules/eval/seed-cases/keyword-intel.cases';
import { LISTING_STUDIO_CASES } from '../src/modules/eval/seed-cases/listing-studio.cases';
import { OPPORTUNITY_FINDER_CASES } from '../src/modules/eval/seed-cases/opportunity-finder.cases';
import { PPC_AUTOPILOT_CASES } from '../src/modules/eval/seed-cases/ppc-autopilot.cases';
import { PROFIT_PULSE_CASES } from '../src/modules/eval/seed-cases/profit-pulse.cases';
import { REVIEW_MINING_CASES } from '../src/modules/eval/seed-cases/review-mining.cases';

const prisma = new PrismaClient();

const DATASETS = [
  {
    name: 'keyword-intel',
    description: 'Keyword Intel · 6 cases · 关键词调研路由与结构化输出',
    cases: KEYWORD_INTEL_CASES,
  },
  {
    name: 'review-mining',
    description: 'Review Mining · 6 cases · 评论挖掘与洞察提炼',
    cases: REVIEW_MINING_CASES,
  },
  {
    name: 'ppc-autopilot',
    description: 'PPC Autopilot · 6 cases · 广告优化与合规拦截',
    cases: PPC_AUTOPILOT_CASES,
  },
  {
    name: 'opportunity-finder',
    description: 'Opportunity Finder · 6 cases · 选品机会与风险识别',
    cases: OPPORTUNITY_FINDER_CASES,
  },
  {
    name: 'profit-pulse',
    description: 'Profit Pulse · 6 cases · 利润分析与现金流推演',
    cases: PROFIT_PULSE_CASES,
  },
  {
    name: 'listing-studio',
    description: 'Listing Studio · 6 cases · Listing 生成与合规审核',
    cases: LISTING_STUDIO_CASES,
  },
];

async function main() {
  let totalCases = 0;
  for (const ds of DATASETS) {
    const existing = await prisma.evalDataset.findFirst({
      where: { name: ds.name, isPublic: true },
    });
    if (existing) {
      await prisma.evalDataset.update({
        where: { id: existing.id },
        data: {
          description: ds.description,
          cases: ds.cases as unknown as object,
        },
      });
      console.log(`[eval-seed] updated dataset "${ds.name}" (${ds.cases.length} cases)`);
    } else {
      await prisma.evalDataset.create({
        data: {
          name: ds.name,
          description: ds.description,
          cases: ds.cases as unknown as object,
          isPublic: true,
        },
      });
      console.log(`[eval-seed] created dataset "${ds.name}" (${ds.cases.length} cases)`);
    }
    totalCases += ds.cases.length;
  }
  console.log(`[eval-seed] done · ${DATASETS.length} datasets · ${totalCases} cases total`);
}

main()
  .catch((e) => {
    console.error('[eval-seed] failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
