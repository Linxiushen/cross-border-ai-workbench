/**
 * `neptune profit-pulse` — COGS profiles, rollups, anomaly explanations.
 *
 * Subcommands:
 *   cogs        <sku> <unitCogsCents> [--inbound n] [--packaging n] [--other n] [--effective iso]
 *   rollup      <d|w|m> [--since iso]
 *   skus        <d|w|m> [--sort field] [--dir asc|desc] [--page n] [--page-size n]
 *   sku         <sku> [--period d|w|m]
 *   anomalies   [--severity low|med|high] [--since iso]
 *   explain     <anomalyId>
 */
import { NeptuneClient } from '@neptune-ai/sdk';
import {
  ProfitPulseNamespace,
  ProfitPeriod,
  AnomalySeverity,
} from '@neptune-ai/sdk/namespaces/profit-pulse';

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

function ns(client: NeptuneClient): ProfitPulseNamespace {
  const c = client as unknown as { profitPulse?: ProfitPulseNamespace };
  if (c.profitPulse) return c.profitPulse;
  const request = (client as unknown as { request: <T>(p: string, i?: RequestInit) => Promise<T> }).request.bind(client);
  return new ProfitPulseNamespace(request);
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export async function cmdProfitPulse(args: string[], client: NeptuneClient, c: Color): Promise<void> {
  const [sub, ...rest] = args;
  const p = ns(client);
  switch (sub) {
    case 'cogs': {
      const [sku, unit] = rest;
      if (!sku || !unit) {
        console.error(c.red('Usage: neptune profit-pulse cogs <sku> <unitCogsCents> [--inbound n] [--packaging n] [--other n] [--effective iso]'));
        process.exit(1);
      }
      const { profile } = await p.upsertCogs({
        sku,
        unitCogsCents: Number(unit),
        inboundCostCents: flag(rest, 'inbound') ? Number(flag(rest, 'inbound')) : undefined,
        packagingCostCents: flag(rest, 'packaging') ? Number(flag(rest, 'packaging')) : undefined,
        otherCostCents: flag(rest, 'other') ? Number(flag(rest, 'other')) : undefined,
        effectiveFrom: flag(rest, 'effective'),
      });
      console.log(c.green(`✓ ${profile.sku}  unit=${money(profile.unitCogsCents)}  in=${money(profile.inboundCostCents)}  pack=${money(profile.packagingCostCents)}  other=${money(profile.otherCostCents)}`));
      return;
    }
    case 'rollup': {
      const [period] = rest;
      if (!period) { console.error(c.red('Usage: neptune profit-pulse rollup <d|w|m> [--since iso]')); process.exit(1); }
      const r = await p.runRollup({ period: period as ProfitPeriod, since: flag(rest, 'since') });
      console.log(c.green(`✓ scanned=${r.rowsScanned} wrote=${r.rowsWritten} anomalies=${r.anomaliesCreated}`));
      return;
    }
    case 'skus': {
      const [period] = rest;
      if (!period) { console.error(c.red('Usage: neptune profit-pulse skus <d|w|m>')); process.exit(1); }
      const out = await p.listSkus({
        period: period as ProfitPeriod,
        sort: flag(rest, 'sort') as 'marginPct' | 'netProfitCents' | 'revenueCents' | 'adSpendCents' | 'unitsSold' | undefined,
        dir: flag(rest, 'dir') as 'asc' | 'desc' | undefined,
        page: flag(rest, 'page') ? Number(flag(rest, 'page')) : undefined,
        pageSize: flag(rest, 'page-size') ? Number(flag(rest, 'page-size')) : undefined,
      });
      for (const s of out.items) {
        const margin = `${(s.marginPct * 100).toFixed(1)}%`;
        const net = money(s.netProfitCents);
        console.log(`${s.sku.padEnd(16)} rev=${money(s.revenueCents).padEnd(10)} net=${c.orange(net.padEnd(10))} margin=${c.bold(margin)} units=${s.unitsSold}`);
      }
      console.log(c.dim(`-- page ${out.page} / total ${out.total}`));
      return;
    }
    case 'sku': {
      const [sku] = rest;
      if (!sku) { console.error(c.red('Usage: neptune profit-pulse sku <sku> [--period d|w|m]')); process.exit(1); }
      const out = await p.getSku(sku, (flag(rest, 'period') as ProfitPeriod | undefined) ?? 'd');
      console.log(`${c.bold(out.sku)} (${out.period}) — ${out.series.length} points`);
      if (out.latestAnomaly) {
        const a = out.latestAnomaly;
        console.log(c.red(`! anomaly ${a.dimension}/${a.severity} Δ=${(a.deltaPct * 100).toFixed(1)}%`));
        if (a.narrative) console.log(c.dim(`  ${a.narrative}`));
      }
      return;
    }
    case 'anomalies': {
      const out = await p.listAnomalies({
        severity: flag(rest, 'severity') as AnomalySeverity | undefined,
        since: flag(rest, 'since'),
      });
      for (const a of out.items) {
        const sev = a.severity === 'high' ? c.red(a.severity) : a.severity === 'med' ? c.orange(a.severity) : c.dim(a.severity);
        console.log(`${c.dim(a.id.slice(0, 8))} ${a.sku.padEnd(16)} ${a.dimension.padEnd(8)} ${sev}  Δ=${(a.deltaPct * 100).toFixed(1)}%`);
      }
      return;
    }
    case 'explain': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune profit-pulse explain <anomalyId>')); process.exit(1); }
      const r = await p.explainAnomaly(id);
      console.log(r.narrative);
      return;
    }
    default:
      console.log(`Usage: neptune profit-pulse <cogs|rollup|skus|sku|anomalies|explain>`);
  }
}
