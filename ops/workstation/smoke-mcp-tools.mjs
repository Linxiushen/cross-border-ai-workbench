/** Real read-only tools/call through the product service, including tenant,
 * connection state, cached tool and input validation. Build the API first.
 * node --env-file=apps/api/.env ops/workstation/smoke-mcp-tools.mjs
 * Set WORKSTATION_SMOKE_EMAIL / WORKSTATION_SMOKE_PASSWORD; no secrets printed.
 * This administrative local check deliberately does not test Agent approval.
 */
import { createRequire } from 'node:module';
async function main() {
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
require('reflect-metadata');
const { PrismaService } = require('./dist/src/common/prisma.service.js');
const { GatewayHttpService } = require('./dist/src/modules/model-gateway/gateway-http.service.js');
const { GatewaySecretsService } = require('./dist/src/modules/model-gateway/gateway-secrets.service.js');
const { McpClientService } = require('./dist/src/modules/mcp-client/mcp-client.service.js');

const apiUrl = new URL(process.env.WORKSTATION_SMOKE_API || 'http://localhost:3001/api/v1/');
if (!['localhost', '127.0.0.1', '[::1]'].includes(apiUrl.hostname) || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) throw new Error('Only a loopback API without embedded credentials is accepted');
if (!apiUrl.pathname.endsWith('/')) apiUrl.pathname += '/';
if (!process.env.WORKSTATION_SMOKE_EMAIL || !process.env.WORKSTATION_SMOKE_PASSWORD) throw new Error('Set WORKSTATION_SMOKE_EMAIL and WORKSTATION_SMOKE_PASSWORD');
const response = await fetch(new URL('auth/login', apiUrl), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
  body: JSON.stringify({ email: process.env.WORKSTATION_SMOKE_EMAIL, password: process.env.WORKSTATION_SMOKE_PASSWORD }),
});
if (!response.ok) throw new Error(`Local login failed: HTTP ${response.status}`);
let login;
try { login = await response.json(); }
catch { throw new Error('Local login returned invalid JSON'); }
if (!login.user?.tenantId || !login.accessToken) throw new Error('Local login returned no tenant identity');
const prisma = new PrismaService();
const service = new McpClientService(prisma, new GatewayHttpService(), new GatewaySecretsService());
const checks = [];
try {
  const connections = await service.list(login.user.tenantId);
  // These reviewed endpoints and generic public queries never receive task data.
  const requests = [
    { name: 'DeepWiki', url: 'https://mcp.deepwiki.com/mcp', tool: 'read_wiki_structure', args: { repoName: 'modelcontextprotocol/typescript-sdk' } },
    { name: 'Microsoft Learn', url: 'https://learn.microsoft.com/api/mcp', tool: 'microsoft_docs_search', args: { query: 'Azure Model Context Protocol' } },
    { name: 'OpenAI Docs', url: 'https://developers.openai.com/mcp', tool: 'search_openai_docs', args: { query: 'Responses API tools', limit: 2 } },
  ];
  if (process.argv.includes('--include-keyless-search')) requests.push(
    { name: 'Exa', url: 'https://mcp.exa.ai/mcp', tool: 'web_search_exa', args: { query: 'official Model Context Protocol specification', objective: 'Find the official public specification for Model Context Protocol.', numResults: 1 } },
    { name: 'Firecrawl', url: 'https://mcp.firecrawl.dev/v2/mcp', tool: 'firecrawl_search', args: { query: 'Model Context Protocol specification', objective: 'Find the official public Model Context Protocol specification.', limit: 1 } },
  );
  for (const request of requests) {
    const started = Date.now();
    try {
      const connection = connections.find((item) => item.url === request.url && item.enabled && item.status === 'connected' && !item.hasAuthHeader);
      if (!connection) throw new Error('Reviewed no-key connection is absent or not connected; provision it with smoke-capabilities first');
      const result = await service.callTool(login.user.tenantId, connection.id, request.tool, request.args);
      if (result.isError || !result.text.trim()) throw new Error('Remote tool did not return a successful nonempty text result');
      checks.push({ name: request.name, tool: request.tool, ok: true, durationMs: Date.now() - started, textCharacters: result.text.length, contentTypes: [...new Set(result.content.map((item) => item.type))] });
    } catch {
      checks.push({ name: request.name, tool: request.tool, ok: false, durationMs: Date.now() - started, error: 'Service validation or connection failed; check API build and connection state. Raw errors are omitted.' });
    }
  }
} finally { await prisma.$disconnect(); }
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), checks }, null, 2));
if (checks.some((check) => !check.ok)) process.exitCode = 1;
}
try { await main(); }
catch {
  console.error('MCP smoke failed; verify the local API, database environment and connection configuration. Response bodies and raw errors are omitted.');
  process.exitCode = 1;
}
