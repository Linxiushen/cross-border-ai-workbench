/**
 * `neptune opportunity-finder` — Niche scans, briefs, watchlist promotion.
 *
 * Subcommands:
 *   create-scan  <marketplace> [--seed q] [--category c] [--min-rev cents] [--max-reviews n] [--max-asins n]
 *   list-scans   [--limit n] [--cursor c]
 *   get-scan     <id>
 *   run-scan     <id>
 *   brief        <nicheId> [--constraints text]
 *   watch        <nicheId> [--top n] [--note text]
 *   snapshots    [--niche x] [--asin x] [--scan x] [--limit n]
 */
import { NeptuneClient } from '@neptune-ai/sdk';
import { OpportunityFinderNamespace } from '@neptune-ai/sdk/namespaces/opportunity-finder';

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

function ns(client: NeptuneClient): OpportunityFinderNamespace {
  const c = client as unknown as { opportunityFinder?: OpportunityFinderNamespace };
  if (c.opportunityFinder) return c.opportunityFinder;
  const request = (client as unknown as { request: <T>(p: string, i?: RequestInit) => Promise<T> }).request.bind(client);
  return new OpportunityFinderNamespace(request);
}

export async function cmdOpportunityFinder(args: string[], client: NeptuneClient, c: Color): Promise<void> {
  const [sub, ...rest] = args;
  const o = ns(client);
  switch (sub) {
    case 'create-scan': {
      const [marketplace] = rest;
      if (!marketplace) { console.error(c.red('Usage: neptune opportunity-finder create-scan <marketplace> [--seed q] [--category c]')); process.exit(1); }
      const { scan } = await o.createScan({
        marketplace,
        seedQuery: flag(rest, 'seed'),
        category: flag(rest, 'category'),
        filters: {
          minRevenueCents: flag(rest, 'min-rev') ? Number(flag(rest, 'min-rev')) : undefined,
          maxReviews: flag(rest, 'max-reviews') ? Number(flag(rest, 'max-reviews')) : undefined,
          maxAsins: flag(rest, 'max-asins') ? Number(flag(rest, 'max-asins')) : undefined,
        },
      });
      console.log(c.green(`✓ scan ${scan.id} (${scan.status})`));
      return;
    }
    case 'list-scans': {
      const out = await o.listScans({
        limit: flag(rest, 'limit') ? Number(flag(rest, 'limit')) : undefined,
        cursor: flag(rest, 'cursor'),
      });
      for (const s of out.items) {
        console.log(`${c.dim(s.id.slice(0, 8))} ${(s.seedQuery ?? s.category ?? '').padEnd(30)} ${s.marketplace} ${c.orange(s.status)}`);
      }
      if (out.nextCursor) console.log(c.dim(`-- next: ${out.nextCursor}`));
      return;
    }
    case 'get-scan': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune opportunity-finder get-scan <id>')); process.exit(1); }
      const s = await o.getScan(id);
      console.log(`${c.bold(s.id)} ${s.marketplace} ${c.orange(s.status)}`);
      for (const n of s.topNiches ?? []) {
        console.log(`  ${c.dim(n.id.slice(0, 8))} ${n.label.padEnd(30)} score=${c.orange(String(n.score))} asins=${n.asinCount}`);
      }
      return;
    }
    case 'run-scan': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune opportunity-finder run-scan <id>')); process.exit(1); }
      const s = await o.runScan(id);
      console.log(c.green(`✓ ${s.id} → ${s.status}`));
      return;
    }
    case 'brief': {
      const [nicheId] = rest;
      if (!nicheId) { console.error(c.red('Usage: neptune opportunity-finder brief <nicheId> [--constraints text]')); process.exit(1); }
      const { brief } = await o.generateBrief(nicheId, { extraConstraints: flag(rest, 'constraints') });
      console.log(c.bold('Avatar'));
      console.log(`  ${brief.avatar}`);
      console.log(c.bold('\nCompetitor weaknesses'));
      for (const w of brief.competitorWeaknesses) console.log(`  ${c.red('−')} ${w}`);
      console.log(c.bold('\nUSP'));
      for (const u of brief.uniqueSellingPoints) console.log(`  ${c.green('+')} ${u}`);
      return;
    }
    case 'watch': {
      const [nicheId] = rest;
      if (!nicheId) { console.error(c.red('Usage: neptune opportunity-finder watch <nicheId> [--top n] [--note text]')); process.exit(1); }
      const r = await o.promoteToWatchlist(nicheId, {
        topN: flag(rest, 'top') ? Number(flag(rest, 'top')) : undefined,
        note: flag(rest, 'note'),
      });
      console.log(c.green(`✓ promoted ${r.promoted} ASINs from niche ${r.nicheId}`));
      return;
    }
    case 'snapshots': {
      const out = await o.listAsinSnapshots({
        niche: flag(rest, 'niche'),
        asin: flag(rest, 'asin'),
        scanId: flag(rest, 'scan'),
        limit: flag(rest, 'limit') ? Number(flag(rest, 'limit')) : undefined,
        cursor: flag(rest, 'cursor'),
      });
      for (const s of out.items) {
        const price = s.priceCents != null ? `$${(s.priceCents / 100).toFixed(2)}` : '—';
        console.log(`${s.asin} ${(s.title ?? '').slice(0, 40).padEnd(40)} ${c.orange(price)} ${c.dim(`rev=${s.reviews ?? '?'} ⭐${s.rating ?? '?'}`)}`);
      }
      if (out.nextCursor) console.log(c.dim(`-- next: ${out.nextCursor}`));
      return;
    }
    default:
      console.log(`Usage: neptune opportunity-finder <create-scan|list-scans|get-scan|run-scan|brief|watch|snapshots>`);
  }
}
