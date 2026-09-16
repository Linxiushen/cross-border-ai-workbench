/**
 * `neptune keyword-intel` — Reverse-ASIN / seed expansion / trackers.
 *
 * Subcommands:
 *   reverse-asin <marketplace> <asin> [asin...]
 *   expand       <marketplace> <seed> [seed...]
 *   create-tracker <asin> <marketplace> [--freq daily] <kw> [kw...]
 *   get-tracker  <asin>
 *   list-terms   [--q text] [--cluster id] [--min-vol n] [--limit n] [--cursor c]
 *   narrate      <clusterId>
 *   recompute    <termId> <termId> ...
 *   snapshot     <trackerId>
 */
import { NeptuneClient } from '@neptune-ai/sdk';
import { KeywordIntelNamespace } from '@neptune-ai/sdk/namespaces/keyword-intel';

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

function stripFlags(args: string[], names: string[]): string[] {
  const drop = new Set<number>();
  for (const n of names) {
    const i = args.indexOf(`--${n}`);
    if (i >= 0) { drop.add(i); drop.add(i + 1); }
  }
  return args.filter((_, idx) => !drop.has(idx));
}

function ns(client: NeptuneClient): KeywordIntelNamespace {
  // The root SDK exposes `client.keywordIntel`; fall back to constructing
  // ad-hoc if running against a client that doesn't yet expose the namespace.
  const c = client as unknown as { keywordIntel?: KeywordIntelNamespace };
  if (c.keywordIntel) return c.keywordIntel;
  const request = (client as unknown as { request: <T>(p: string, i?: RequestInit) => Promise<T> }).request.bind(client);
  return new KeywordIntelNamespace(request);
}

export async function cmdKeywordIntel(args: string[], client: NeptuneClient, c: Color): Promise<void> {
  const [sub, ...rest] = args;
  const k = ns(client);
  switch (sub) {
    case 'reverse-asin': {
      const [marketplace, ...asins] = rest;
      if (!marketplace || asins.length === 0) {
        console.error(c.red('Usage: neptune keyword-intel reverse-asin <marketplace> <asin> [asin...]'));
        process.exit(1);
      }
      const r = await k.reverseAsin({ marketplace, asins });
      console.log(`${c.bold('Job')}      ${r.jobId}`);
      console.log(`${c.bold('Terms')}    ${c.orange(String(r.persistedTerms))}`);
      console.log(`${c.bold('Clusters')} ${r.clusters.length}`);
      for (const cl of r.clusters.slice(0, 10)) {
        console.log(`  ${c.dim(cl.id.slice(0, 8))}  ${cl.label}  ${c.dim(`(${cl.size})`)}`);
      }
      return;
    }
    case 'expand': {
      const [marketplace, ...seedKeywords] = rest;
      if (!marketplace || seedKeywords.length === 0) {
        console.error(c.red('Usage: neptune keyword-intel expand <marketplace> <seed> [seed...]'));
        process.exit(1);
      }
      const r = await k.expand({ marketplace, seedKeywords });
      console.log(c.green(`✓ ${r.count} terms`));
      for (const t of r.terms.slice(0, 30)) {
        console.log(`  ${t.term}  ${c.dim(`vol=${t.searchVolume ?? '?'}`)}`);
      }
      return;
    }
    case 'create-tracker': {
      const trimmed = stripFlags(rest, ['freq']);
      const [asin, marketplace, ...keywords] = trimmed;
      const frequency = (flag(rest, 'freq') as 'hourly' | 'daily' | 'weekly' | undefined) ?? 'daily';
      if (!asin || !marketplace || keywords.length === 0) {
        console.error(c.red('Usage: neptune keyword-intel create-tracker <asin> <marketplace> [--freq daily] <kw> [kw...]'));
        process.exit(1);
      }
      const { tracker } = await k.createTracker({ asin, marketplace, keywords, frequency });
      console.log(c.green(`✓ tracker ${tracker.id}  (${tracker.frequency})`));
      return;
    }
    case 'get-tracker': {
      const [asin] = rest;
      if (!asin) { console.error(c.red('Usage: neptune keyword-intel get-tracker <asin>')); process.exit(1); }
      const t = await k.getTracker(asin);
      console.log(`${c.bold(t.asin)} ${c.dim(t.marketplace)}  ${c.orange(t.frequency)}`);
      for (const h of (t.history ?? []).slice(0, 20)) {
        console.log(`  ${h.capturedAt}  ${h.keyword.padEnd(30)} ${c.orange(String(h.rank ?? '—'))}`);
      }
      return;
    }
    case 'list-terms': {
      const r = await k.listTerms({
        q: flag(rest, 'q'),
        cluster: flag(rest, 'cluster'),
        minVolume: flag(rest, 'min-vol') ? Number(flag(rest, 'min-vol')) : undefined,
        limit: flag(rest, 'limit') ? Number(flag(rest, 'limit')) : undefined,
        cursor: flag(rest, 'cursor'),
      });
      for (const t of r.items) {
        console.log(`${c.dim(t.id.slice(0, 8))}  ${t.term.padEnd(40)} ${c.orange(String(t.searchVolume ?? '—'))}`);
      }
      if (r.nextCursor) console.log(c.dim(`-- next: ${r.nextCursor}`));
      return;
    }
    case 'narrate': {
      const [clusterId] = rest;
      if (!clusterId) { console.error(c.red('Usage: neptune keyword-intel narrate <clusterId>')); process.exit(1); }
      const r = await k.narrateCluster(clusterId);
      console.log(r.narrative);
      for (const s of r.suggestions ?? []) console.log(c.dim(`• ${s}`));
      return;
    }
    case 'recompute': {
      if (rest.length < 2) { console.error(c.red('Usage: neptune keyword-intel recompute <termId> <termId> ...')); process.exit(1); }
      const r = await k.recomputeClusters(rest);
      console.log(c.green(`✓ ${r.count} clusters`));
      return;
    }
    case 'snapshot': {
      const [trackerId] = rest;
      if (!trackerId) { console.error(c.red('Usage: neptune keyword-intel snapshot <trackerId>')); process.exit(1); }
      const r = await k.snapshotTracker(trackerId);
      console.log(c.green(`✓ ${r.count} snapshots`));
      return;
    }
    default:
      console.log(`Usage: neptune keyword-intel <reverse-asin|expand|create-tracker|get-tracker|list-terms|narrate|recompute|snapshot>`);
  }
}
