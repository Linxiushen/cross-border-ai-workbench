/**
 * `neptune review-mining` — VOC ingestion, theme extraction, drill-down.
 *
 * Subcommands:
 *   ingest      <asin> <marketplace> [source]
 *   cluster     <asin> [--since iso]
 *   report      <asin>
 *   list        <asin> [--sentiment positive|neutral|negative] [--theme x] [--page n] [--page-size n]
 *   push        <reportId> <draftId>
 */
import { NeptuneClient } from '@neptune-ai/sdk';
import { ReviewMiningNamespace, ReviewSource, ReviewSentiment } from '@neptune-ai/sdk/namespaces/review-mining';

type Color = {
  dim: (s: string) => string;
  bold: (s: string) => string;
  orange: (s: string) => string;
  green: (s: string) => string;
  red: (s: string) => string;
};

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  return args[i + 1];
}

function ns(client: NeptuneClient): ReviewMiningNamespace {
  const c = client as unknown as { reviewMining?: ReviewMiningNamespace };
  if (c.reviewMining) return c.reviewMining;
  const request = (client as unknown as { request: <T>(p: string, i?: RequestInit) => Promise<T> }).request.bind(client);
  return new ReviewMiningNamespace(request);
}

export async function cmdReviewMining(args: string[], client: NeptuneClient, c: Color): Promise<void> {
  const [sub, ...rest] = args;
  const r = ns(client);
  switch (sub) {
    case 'ingest': {
      const [asin, marketplace, source] = rest;
      if (!asin || !marketplace) { console.error(c.red('Usage: neptune review-mining ingest <asin> <marketplace> [source]')); process.exit(1); }
      const out = await r.ingest({ asin, marketplace, source: source as ReviewSource | undefined });
      console.log(c.green(`✓ job ${out.jobId} (${out.enqueued} enqueued)`));
      return;
    }
    case 'cluster': {
      const [asin] = rest;
      if (!asin) { console.error(c.red('Usage: neptune review-mining cluster <asin> [--since iso]')); process.exit(1); }
      const rep = await r.cluster({ asin, since: flag(rest, 'since') });
      console.log(`${c.bold(rep.asin)} — ${rep.reviewsAnalyzed} reviews`);
      console.log(c.bold('\nPain points'));
      for (const p of rep.painPoints.slice(0, 10)) console.log(`  ${c.red('!')} ${p.label}  ${c.dim(`sev=${p.severity}`)}`);
      console.log(c.bold('\nFeature requests'));
      for (const f of rep.featureRequests.slice(0, 10)) console.log(`  ${c.orange('+')} ${f.label}  ${c.dim(`w=${f.weight}`)}`);
      return;
    }
    case 'report': {
      const [asin] = rest;
      if (!asin) { console.error(c.red('Usage: neptune review-mining report <asin>')); process.exit(1); }
      const rep = await r.getLatestReport(asin);
      console.log(JSON.stringify(rep, null, 2));
      return;
    }
    case 'list': {
      const [asin] = rest;
      if (!asin) { console.error(c.red('Usage: neptune review-mining list <asin> [--sentiment X] [--theme Y]')); process.exit(1); }
      const out = await r.listReviews({
        asin,
        sentiment: flag(rest, 'sentiment') as ReviewSentiment | undefined,
        theme: flag(rest, 'theme'),
        page: flag(rest, 'page') ? Number(flag(rest, 'page')) : undefined,
        pageSize: flag(rest, 'page-size') ? Number(flag(rest, 'page-size')) : undefined,
      });
      for (const rev of out.items) {
        const sent = rev.sentiment ? c.dim(`[${rev.sentiment}]`) : '';
        console.log(`${c.orange('★'.repeat(rev.rating))} ${sent} ${rev.title ?? ''}`);
        console.log(`  ${c.dim(rev.body.slice(0, 140))}`);
      }
      console.log(c.dim(`-- page ${out.page} / total ${out.total}`));
      return;
    }
    case 'push': {
      const [reportId, draftId] = rest;
      if (!reportId || !draftId) { console.error(c.red('Usage: neptune review-mining push <reportId> <draftId>')); process.exit(1); }
      const out = await r.pushToListing(reportId, draftId);
      console.log(c.green(`✓ linked report ${out.reportId} → draft ${out.draftId} @ ${out.linkedAt}`));
      return;
    }
    default:
      console.log(`Usage: neptune review-mining <ingest|cluster|report|list|push>`);
  }
}
