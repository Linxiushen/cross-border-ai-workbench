/**
 * `neptune listing-studio` — Drafts, generate, audit, publish.
 *
 * Subcommands:
 *   create-draft <marketplace> --features "a,b,c" --keywords "k1,k2" [--asin x] [--brand x] [--category x]
 *   list-drafts  [--limit n] [--cursor c] [--status draft|generated|audited|published|archived]
 *   get-draft    <id>
 *   generate     <id> [--tier haiku|sonnet|opus] [--tone text]
 *   audit        <id> [--bank "k1,k2,k3"]
 *   publish      <id>
 */
import { NeptuneClient } from '@neptune-ai/sdk';
import {
  ListingStudioNamespace,
  ListingDraftStatus,
  ListingModelTier,
} from '@neptune-ai/sdk/namespaces/listing-studio';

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

function splitCsv(v: string | undefined): string[] | undefined {
  if (!v) return undefined;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

function ns(client: NeptuneClient): ListingStudioNamespace {
  const c = client as unknown as { listingStudio?: ListingStudioNamespace };
  if (c.listingStudio) return c.listingStudio;
  const request = (client as unknown as { request: <T>(p: string, i?: RequestInit) => Promise<T> }).request.bind(client);
  return new ListingStudioNamespace(request);
}

export async function cmdListingStudio(args: string[], client: NeptuneClient, c: Color): Promise<void> {
  const [sub, ...rest] = args;
  const l = ns(client);
  switch (sub) {
    case 'create-draft': {
      const [marketplace] = rest;
      const keywords = splitCsv(flag(rest, 'keywords'));
      const features = splitCsv(flag(rest, 'features'));
      if (!marketplace || !keywords || !features) {
        console.error(c.red('Usage: neptune listing-studio create-draft <marketplace> --keywords "k1,k2" --features "a,b" [--asin x] [--brand x]'));
        process.exit(1);
      }
      const draft = await l.createDraft({
        marketplace,
        seedKeywords: keywords,
        productFeatures: features,
        asin: flag(rest, 'asin'),
        brand: flag(rest, 'brand'),
        category: flag(rest, 'category'),
      });
      console.log(c.green(`✓ draft ${draft.id} (${draft.status})`));
      return;
    }
    case 'list-drafts': {
      const out = await l.listDrafts({
        limit: flag(rest, 'limit') ? Number(flag(rest, 'limit')) : undefined,
        cursor: flag(rest, 'cursor'),
        status: flag(rest, 'status') as ListingDraftStatus | undefined,
      });
      for (const d of out.items) {
        const title = d.latestVersion?.title ?? '(no version yet)';
        console.log(`${c.dim(d.id.slice(0, 8))} ${d.marketplace} ${c.orange(d.status.padEnd(10))} ${title.slice(0, 60)}`);
      }
      if (out.nextCursor) console.log(c.dim(`-- next: ${out.nextCursor}`));
      return;
    }
    case 'get-draft': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune listing-studio get-draft <id>')); process.exit(1); }
      const d = await l.getDraft(id);
      console.log(`${c.bold(d.id)} ${d.marketplace} ${c.orange(d.status)}`);
      if (d.latestVersion) {
        console.log(c.bold(`\nv${d.latestVersion.version}`));
        if (d.latestVersion.title) console.log(`  Title:   ${d.latestVersion.title}`);
        for (const b of d.latestVersion.bullets ?? []) console.log(`  • ${b}`);
      }
      if (d.latestAudit) {
        console.log(c.bold(`\nAudit  ${d.latestAudit.overallScore}/100`));
        for (const s of d.latestAudit.suggestions.slice(0, 10)) {
          const icon = s.severity === 'error' ? c.red('!') : s.severity === 'warn' ? c.orange('•') : c.dim('·');
          console.log(`  ${icon} [${s.field}] ${s.message}`);
        }
      }
      return;
    }
    case 'generate': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune listing-studio generate <id> [--tier haiku|sonnet|opus] [--tone text]')); process.exit(1); }
      const { version } = await l.generate(id, {
        modelTier: flag(rest, 'tier') as ListingModelTier | undefined,
        tone: flag(rest, 'tone'),
      });
      console.log(c.green(`✓ v${version.version} generated`));
      if (version.title) console.log(`  Title: ${version.title}`);
      return;
    }
    case 'audit': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune listing-studio audit <id> [--bank "k1,k2"]')); process.exit(1); }
      const { audit } = await l.audit(id, { keywordBank: splitCsv(flag(rest, 'bank')) });
      console.log(`${c.bold('Audit')} ${audit.overallScore}/100`);
      for (const [k, v] of Object.entries(audit.scores)) {
        console.log(`  ${k.padEnd(18)} ${c.orange(String(v))}`);
      }
      return;
    }
    case 'publish': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune listing-studio publish <id>')); process.exit(1); }
      const r = await l.publish(id);
      console.log(c.green(`✓ published ${r.draftId}/v${r.versionId} @ ${r.publishedAt}`));
      return;
    }
    default:
      console.log(`Usage: neptune listing-studio <create-draft|list-drafts|get-draft|generate|audit|publish>`);
  }
}
