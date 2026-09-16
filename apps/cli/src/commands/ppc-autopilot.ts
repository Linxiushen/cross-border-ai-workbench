/**
 * `neptune ppc-autopilot` — Goals, decisions, negative-term harvester.
 *
 * Subcommands:
 *   create-goal     <campaignId> <objective:acos|tos|sales> <target>
 *   list-goals
 *   run-goal        <goalId>
 *   list-decisions  [--goal id] [--status pending|approved|applied|rejected] [--limit n] [--offset n]
 *   approve         <decisionId>
 *   reject          <decisionId>
 *   harvest         <campaignId> <lookbackDays>
 */
import { NeptuneClient } from '@neptune-ai/sdk';
import { PpcAutopilotNamespace, PpcObjective, DecisionStatus } from '@neptune-ai/sdk/namespaces/ppc-autopilot';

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

function ns(client: NeptuneClient): PpcAutopilotNamespace {
  const c = client as unknown as { ppcAutopilot?: PpcAutopilotNamespace };
  if (c.ppcAutopilot) return c.ppcAutopilot;
  const request = (client as unknown as { request: <T>(p: string, i?: RequestInit) => Promise<T> }).request.bind(client);
  return new PpcAutopilotNamespace(request);
}

export async function cmdPpcAutopilot(args: string[], client: NeptuneClient, c: Color): Promise<void> {
  const [sub, ...rest] = args;
  const p = ns(client);
  switch (sub) {
    case 'create-goal': {
      const [campaignId, objective, target] = rest;
      if (!campaignId || !objective || !target) {
        console.error(c.red('Usage: neptune ppc-autopilot create-goal <campaignId> <acos|tos|sales> <target>'));
        process.exit(1);
      }
      const g = await p.createGoal({
        campaignId,
        objective: objective as PpcObjective,
        target: Number(target),
      });
      console.log(c.green(`✓ goal ${g.id}  (${g.objective}→${g.target})`));
      return;
    }
    case 'list-goals': {
      const goals = await p.listGoals();
      for (const g of goals) {
        const cur = g.currentMetric != null ? c.orange(String(g.currentMetric)) : c.dim('—');
        console.log(`${c.dim(g.id.slice(0, 8))} ${g.campaignId.padEnd(20)} ${g.objective} target=${g.target} cur=${cur}`);
      }
      return;
    }
    case 'run-goal': {
      const [goalId] = rest;
      if (!goalId) { console.error(c.red('Usage: neptune ppc-autopilot run-goal <goalId>')); process.exit(1); }
      const r = await p.runGoal(goalId);
      console.log(`${c.bold('Decisions')} created=${r.decisionsCreated} applied=${c.green(String(r.decisionsApplied))} pending=${c.orange(String(r.decisionsPending))}`);
      for (const d of r.decisions.slice(0, 20)) {
        console.log(`  ${c.dim(d.id.slice(0, 8))} ${d.status.padEnd(8)} ${d.action}`);
      }
      return;
    }
    case 'list-decisions': {
      const out = await p.listDecisions({
        goalId: flag(rest, 'goal'),
        status: flag(rest, 'status') as DecisionStatus | undefined,
        limit: flag(rest, 'limit') ? Number(flag(rest, 'limit')) : undefined,
        offset: flag(rest, 'offset') ? Number(flag(rest, 'offset')) : undefined,
      });
      for (const d of out) {
        console.log(`${c.dim(d.id.slice(0, 8))} ${d.status.padEnd(8)} ${d.action}  ${c.dim(d.reason ?? '')}`);
      }
      return;
    }
    case 'approve': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune ppc-autopilot approve <decisionId>')); process.exit(1); }
      const r = await p.approveDecision(id);
      console.log(c.green(`✓ applied ${r.id} @ ${r.appliedAt}`));
      return;
    }
    case 'reject': {
      const [id] = rest;
      if (!id) { console.error(c.red('Usage: neptune ppc-autopilot reject <decisionId>')); process.exit(1); }
      const r = await p.rejectDecision(id);
      console.log(c.green(`✓ rejected ${r.id}`));
      return;
    }
    case 'harvest': {
      const [campaignId, days] = rest;
      if (!campaignId || !days) { console.error(c.red('Usage: neptune ppc-autopilot harvest <campaignId> <lookbackDays>')); process.exit(1); }
      const r = await p.harvestNegatives(campaignId, Number(days));
      console.log(`${c.bold(r.campaignId)} — ${r.proposals.length} proposals`);
      for (const n of r.proposals.slice(0, 30)) {
        console.log(`  ${c.red('−')} ${n.searchTerm.padEnd(30)} [${n.matchType}]  ${c.dim(n.rationale)}`);
      }
      return;
    }
    default:
      console.log(`Usage: neptune ppc-autopilot <create-goal|list-goals|run-goal|list-decisions|approve|reject|harvest>`);
  }
}
