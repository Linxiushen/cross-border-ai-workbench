/** Reproducible checks against a running LOCAL workbench. Never prints credentials.
 * Public checks: node ops/workstation/smoke-capabilities.mjs
 * Authenticated checks: set WORKSTATION_SMOKE_EMAIL and WORKSTATION_SMOKE_PASSWORD.
 * Optional setup: --provision-public-mcp adds three publicly documented no-key
 * services to the authenticated tenant, then performs real protocol discovery.
 * Add --include-keyless-search to include Exa and Firecrawl's documented
 * anonymous endpoints. Availability and quotas remain controlled by upstreams.
 * It never invokes a model or a remote write tool. */
async function main() {
const apiUrl = new URL(process.env.WORKSTATION_SMOKE_API || 'http://localhost:3001/api/v1/');
if (!['localhost', '127.0.0.1', '[::1]'].includes(apiUrl.hostname) || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) throw new Error('Smoke checks only accept a loopback API origin without embedded credentials');
if (!apiUrl.pathname.endsWith('/')) apiUrl.pathname += '/';
const checks = [];
let token;
async function call(path, options = {}) {
  const response = await fetch(new URL(path, apiUrl), {
    ...options, signal: AbortSignal.timeout(90_000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers },
  });
  if (!response.ok) throw new Error(`${path.split('?')[0]}: HTTP ${response.status}`);
  try { return await response.json(); }
  catch { throw new Error('Local API returned invalid JSON'); }
}
async function check(name, work) {
  const started = Date.now();
  try { const details = await work(); checks.push({ name, ok: true, durationMs: Date.now() - started, details }); }
  catch { checks.push({ name, ok: false, durationMs: Date.now() - started, error: 'Smoke check failed; verify local API status and configuration.' }); }
}
await check('api-ready', async () => {
  const ready = await call('health/ready');
  if (!ready.ready) throw new Error('Database or storage is not ready');
  return { ready: true };
});
if (process.env.WORKSTATION_SMOKE_EMAIL && process.env.WORKSTATION_SMOKE_PASSWORD) {
  await check('login', async () => {
    const login = await call('auth/login', { method: 'POST', body: JSON.stringify({ email: process.env.WORKSTATION_SMOKE_EMAIL, password: process.env.WORKSTATION_SMOKE_PASSWORD }) });
    if (!login.accessToken) throw new Error('No access token returned');
    token = login.accessToken;
    return { authenticated: true };
  });
  if (token) {
    await check('agent-capabilities', async () => {
      const result = await call('agent/capabilities');
      if (!result.profiles?.length || !result.skills?.some((skill) => skill.status === 'active')) throw new Error('No active profiles or skills');
      return { profiles: result.profiles.length, activeSkills: result.skills.filter((skill) => skill.status === 'active').length, registeredTools: result.tools.length };
    });
    await check('model-provider-recipes', async () => {
      const result = await call('model-gateway/providers');
      return { count: result.providers.length, protocols: [...new Set(result.providers.map((provider) => provider.protocol))] };
    });
    await check('mcp-catalog', async () => {
      const result = await call('mcp-client/catalog');
      return { count: result.length };
    });
    if (process.argv.includes('--provision-public-mcp')) {
      const presets = await call('mcp-client/catalog');
      let connections = await call('mcp-client/servers');
      const publicPresets = ['deepwiki', 'microsoft-learn', 'openai-docs'];
      if (process.argv.includes('--include-keyless-search')) publicPresets.push('exa', 'firecrawl');
      for (const id of publicPresets) {
        await check(`public-mcp:${id}`, async () => {
          const preset = presets.find((entry) => entry.id === id && !entry.auth?.required);
          if (!preset) throw new Error('No reviewed no-key recipe');
          let connection = connections.find((entry) => entry.url === preset.url);
          if (!connection) {
            connection = await call('mcp-client/servers', { method: 'POST', body: JSON.stringify({ name: preset.name, url: preset.url, transport: 'streamable_http' }) });
            connections.push(connection);
          }
          const result = await call(`mcp-client/servers/${encodeURIComponent(connection.id)}/test`, { method: 'POST', body: '{}' });
          if (!result.ok) throw new Error('MCP handshake or tool discovery failed; inspect the connection in the workbench');
          return { endpoint: preset.url, toolCount: result.toolCount, toolNames: (result.tools ?? []).map((tool) => tool.name) };
        });
      }
    }
    await check('mcp-connection-state', async () => {
      const result = await call('mcp-client/servers');
      return result.map((connection) => ({ name: connection.name, enabled: connection.enabled, status: connection.status, toolCount: connection.toolCount }));
    });
  }
}
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), apiOrigin: apiUrl.origin, checks }, null, 2));
if (checks.some((check) => !check.ok)) process.exitCode = 1;
}
try { await main(); }
catch {
  console.error('Smoke setup failed; verify the local API URL, environment and configuration. Response bodies and raw errors are omitted.');
  process.exitCode = 1;
}
