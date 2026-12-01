#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as readline from 'node:readline/promises';
import { NeptuneClient } from '@neptune-ai/sdk';
import { cmdKeywordIntel } from './commands/keyword-intel.js';
import { cmdReviewMining } from './commands/review-mining.js';
import { cmdPpcAutopilot } from './commands/ppc-autopilot.js';
import { cmdOpportunityFinder } from './commands/opportunity-finder.js';
import { cmdProfitPulse } from './commands/profit-pulse.js';
import { cmdListingStudio } from './commands/listing-studio.js';

const CONFIG_DIR = path.join(os.homedir(), '.neptune');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

interface Config {
  apiUrl?: string;
  accessToken?: string;
  refreshToken?: string;
  email?: string;
}

function loadConfig(): Config {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; }
}

function saveConfig(c: Config) {
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
}

function client(): NeptuneClient {
  const cfg = loadConfig();
  return new NeptuneClient({
    apiUrl: cfg.apiUrl ?? process.env.NEPTUNE_API_URL ?? 'http://localhost:3001',
    accessToken: cfg.accessToken,
    refreshToken: cfg.refreshToken,
    onTokenRefresh: (access, refresh) => saveConfig({ ...cfg, accessToken: access, refreshToken: refresh }),
  });
}

// ANSI 颜色
const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  orange: (s: string) => `\x1b[38;5;208m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
};

async function cmdLogin(args: string[]) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const apiUrl = (args[0] ?? (await rl.question(`API URL (default http://localhost:3001): `))) || 'http://localhost:3001';
  const email = await rl.question('Email: ');
  const password = await rl.question('Password: ');
  rl.close();

  const tmp = new NeptuneClient({ apiUrl });
  const r = await tmp.login(email, password);
  saveConfig({ apiUrl, accessToken: r.accessToken, refreshToken: r.refreshToken, email: r.user.email });
  console.log(c.green(`✓ Logged in as ${r.user.email}`));
}

async function cmdLogout() {
  saveConfig({});
  console.log(c.green('✓ Logged out'));
}

async function cmdWhoami() {
  try {
    const me = await client().me();
    const bal = await client().balance();
    console.log(`${c.bold(me.email)}  ${c.dim('tenant=' + me.tenantId)}`);
    console.log(`Balance: ${c.orange(bal.credits.toLocaleString())} credits`);
  } catch (e: any) {
    console.error(c.red(`✗ Not logged in: ${e.message}`));
    process.exit(1);
  }
}

async function cmdChat(args: string[]) {
  const text = args.join(' ');
  if (!text) {
    console.error(c.red('Usage: neptune chat "<your message>"'));
    process.exit(1);
  }
  const cli = client();
  process.stdout.write(c.dim('Neptune: '));
  for await (const event of cli.chat(text)) {
    if (event.type === 'thinking_delta') process.stdout.write(c.dim(event.delta ?? ''));
    if (event.type === 'text_delta') process.stdout.write(event.delta ?? '');
    if (event.type === 'tool_use_start') process.stdout.write(c.orange(`\n→ ${event.name} `));
    if (event.type === 'tool_result') process.stdout.write(c.green(`✓ ${event.durationMs}ms\n`));
    if (event.type === 'tool_error') process.stdout.write(c.red(`✗ ${event.error}\n`));
  }
  console.log();
}

async function cmdImage(args: string[]) {
  const [feature, ...promptParts] = args;
  if (!feature) {
    console.error('Usage: neptune image <feature_code> [prompt...]');
    console.error('Features: v01_ai_model, v03_compose_white_bg, v03_compose_scene, v11_text_to_image, ...');
    process.exit(1);
  }
  const cli = client();
  const job = await cli.createImageJob({ featureCode: feature, inputs: { prompt: promptParts.join(' ') } });
  console.log(`Job ${job.jobId} queued (~${job.estimatedSeconds}s, ${job.estimatedCredits} credits)`);
  // poll
  while (true) {
    await new Promise((r) => setTimeout(r, 1000));
    const j = await cli.getImageJob(job.jobId);
    process.stdout.write('.');
    if (j.status === 'done') {
      console.log(c.green(`\n✓ Done`));
      for (const o of j.outputs ?? []) console.log(`  ${o.cdnUrl}`);
      break;
    }
    if (j.status === 'failed') {
      console.log(c.red(`\n✗ ${j.errorMsg}`));
      break;
    }
  }
}

async function cmdRoute(args: string[]) {
  const prompt = args.join(' ');
  if (!prompt) { console.error('Usage: neptune route "<prompt>"'); process.exit(1); }
  const r = await client().routeDecide(prompt);
  console.log(`Tier:   ${c.bold(r.tier)}  (${c.dim(r.model)})`);
  console.log(`Reason: ${r.reason}`);
  console.log(`Saves:  ~${r.estSavingsPct}% vs always-Opus`);
}

async function cmdHelp() {
  console.log(`
${c.bold(c.orange('Neptune.AI CLI'))}

Usage:
  neptune login [api-url]           Authenticate
  neptune logout                    Clear local credentials
  neptune whoami                    Show current user + balance
  neptune chat "<msg>"              Stream a chat with the agent
  neptune image <feat> [prompt]     Generate an image
  neptune route "<prompt>"          Show which model would be picked
  neptune keyword-intel <sub>        Reverse-ASIN / seed expand / trackers
  neptune review-mining <sub>        VOC ingest / cluster / pain-points
  neptune ppc-autopilot <sub>        PPC goals / decisions / negatives
  neptune opportunity-finder <sub>   Niche scans / briefs / watchlist
  neptune profit-pulse <sub>         COGS / rollups / anomalies
  neptune listing-studio <sub>       Listing drafts / generate / audit
  neptune help                      Show this help

Config: ${c.dim(CONFIG_FILE)}
Env:    NEPTUNE_API_URL  (overrides config)
`);
}

const COMMANDS: Record<string, (args: string[]) => Promise<void>> = {
  login: cmdLogin,
  logout: cmdLogout,
  whoami: cmdWhoami,
  chat: cmdChat,
  image: cmdImage,
  route: cmdRoute,
  help: cmdHelp,
  'keyword-intel':      (args) => cmdKeywordIntel(args, client(), c),
  'review-mining':      (args) => cmdReviewMining(args, client(), c),
  'ppc-autopilot':      (args) => cmdPpcAutopilot(args, client(), c),
  'opportunity-finder': (args) => cmdOpportunityFinder(args, client(), c),
  'profit-pulse':       (args) => cmdProfitPulse(args, client(), c),
  'listing-studio':     (args) => cmdListingStudio(args, client(), c),
};

const [, , cmd, ...rest] = process.argv;
const handler = COMMANDS[cmd ?? 'help'];
if (!handler) {
  console.error(c.red(`Unknown command: ${cmd}`));
  await cmdHelp();
  process.exit(1);
}
await handler(rest).catch((e) => {
  console.error(c.red(`✗ ${e.message}`));
  process.exit(1);
});
