/** Presets describe official endpoints; only a real tenant probe may mark a connection connected. */
export const MCP_CATALOG = [
  { id: 'deepwiki', name: 'DeepWiki', description: '检索与理解公开 GitHub 仓库；官方说明免费、无需鉴权。',
    url: 'https://mcp.deepwiki.com/mcp', documentationUrl: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp', auth: { kind: 'none', required: false } },
  { id: 'microsoft-learn', name: 'Microsoft Learn', description: '微软官方开发文档检索；无需鉴权，按 Learn 服务条款使用。',
    url: 'https://learn.microsoft.com/api/mcp', documentationUrl: 'https://learn.microsoft.com/en-us/training/support/mcp', auth: { kind: 'none', required: false } },
  { id: 'openai-docs', name: 'OpenAI Docs', description: 'OpenAI 官方开发文档检索；无需 API key。',
    url: 'https://developers.openai.com/mcp', documentationUrl: 'https://developers.openai.com/learn/docs-mcp', auth: { kind: 'none', required: false } },
  { id: 'context7', name: 'Context7', description: '按版本检索代码库文档；官方建议 API key 以获得更高限额。匿名可用性以实际测试为准。',
    url: 'https://mcp.context7.com/mcp', documentationUrl: 'https://github.com/upstash/context7', auth: { kind: 'bearer', required: false } },
  { id: 'github-readonly', name: 'GitHub · Read only', description: 'GitHub 官方远程 MCP，只读端点；需要用户手动配置有相应权限的 Bearer token。',
    url: 'https://api.githubcopilot.com/mcp/readonly', documentationUrl: 'https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md', auth: { kind: 'bearer', required: true } },
  { id: 'firecrawl', name: 'Firecrawl', description: '网页抓取与搜索；keyless 仅有限工具，完整能力需要 Firecrawl key，调用可能产生用量。',
    url: 'https://mcp.firecrawl.dev/v2/mcp', documentationUrl: 'https://github.com/mendableai/firecrawl-mcp-server', auth: { kind: 'bearer', required: false } },
  { id: 'exa', name: 'Exa', description: '网络与代码搜索；额度及鉴权要求以 Exa 账号和实际测试为准，可配置 Bearer key。',
    url: 'https://mcp.exa.ai/mcp', documentationUrl: 'https://github.com/exa-labs/exa-mcp-server', auth: { kind: 'bearer', required: false } },
].map((preset) => ({ ...preset, transport: 'streamable_http' as const, verifiedAt: '2026-11-04', verification: 'documentation_only' as const,
  executionPolicy: 'approval_required' as const, note: '工具定义和只读提示来自远端，不作为安全保证；每次执行仍须 Agent 审批。' }));
