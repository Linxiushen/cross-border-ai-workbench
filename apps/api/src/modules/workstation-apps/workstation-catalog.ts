export interface WorkstationApp {
  id: string; name: string; repoUrl: string; upstreamUrl?: string; license: string;
  category: 'gateway' | 'canvas' | 'desktop' | 'orchestration' | 'tools';
  description: string;
  integrationMode: 'api' | 'desktop-companion' | 'frontend-framework' | 'browser-tools' | 'licensed-external';
  capabilities: string[]; notes: string[]; defaultPort?: number; protocols: string[];
  sourceRevision: string; sourceStatus: 'verified-source'; runtimeStatus: 'not-configured' | 'external-client';
}

/** Public source provenance; runtime availability is checked through separate status APIs. */
export const WORKSTATION_APPS: WorkstationApp[] = [
  {
    id: 'magpie', name: 'Magpie', repoUrl: 'https://github.com/yetone/magpie', license: 'MIT', category: 'gateway', integrationMode: 'api',
    description: '让不同 Agent 共用一个模型目录，按任务选择供应商和模型。',
    capabilities: ['OpenAI Chat / Responses', 'Anthropic / Gemini', '模型路由与故障转移', 'MCP 工具聚合'],
    notes: ['默认本机端口 3425；通过服务连接配置后使用。', '订阅或供应商凭据由使用者自行配置；源码下载不会导入本机登录状态。'],
    defaultPort: 3425, protocols: ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini', 'mcp-streamable-http'],
    sourceRevision: 'c0d4f17a343c957a6e89aa365571f49fcb8237a4', sourceStatus: 'verified-source', runtimeStatus: 'not-configured',
  },
  {
    id: 'sub2api', name: 'Sub2API', repoUrl: 'https://github.com/Linxiushen/sub2api', upstreamUrl: 'https://github.com/Wei-Shaw/sub2api', license: 'LGPL-3.0', category: 'gateway', integrationMode: 'api',
    description: '统一模型访问、用量和配额的独立 API 网关。',
    capabilities: ['模型目录', 'Chat / Responses / Messages', '用量与配额', '图像与视频 API'],
    notes: ['需独立部署 PostgreSQL、Redis 与服务端，并配置可用上游。', '能力以实际账户和上游配置为准；工作台通过兼容 API 调用。'],
    defaultPort: 8080, protocols: ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini'],
    sourceRevision: 'efe9aab1e4ec89a42ba45e8dac20e882c5409a6a', sourceStatus: 'verified-source', runtimeStatus: 'not-configured',
  },
  {
    id: 'cc-switch', name: 'CC Switch', repoUrl: 'https://github.com/Linxiushen/cc-switch', upstreamUrl: 'https://github.com/farion1231/cc-switch', license: 'MIT', category: 'desktop', integrationMode: 'desktop-companion',
    description: '集中管理桌面 Agent 的供应商、MCP、Skills 和配置。',
    capabilities: ['供应商配置切换', '本地代理与故障转移', 'MCP / Skills', '深链接导入'],
    notes: ['桌面客户端需单独安装；代理默认 15721。', '可从工作台导出无密钥配置；不要让多个工具同时覆盖同一 CLI 配置。'],
    defaultPort: 15721, protocols: ['openai-chat', 'openai-responses', 'anthropic-messages', 'ccswitch-deeplink'],
    sourceRevision: '06082e189d65e6d6dbadc35dacdac1ce6c79d89a', sourceStatus: 'verified-source', runtimeStatus: 'external-client',
  },
  {
    id: 'codex-plus-plus', name: 'Codex++', repoUrl: 'https://github.com/Linxiushen/CodexPlusPlus', upstreamUrl: 'https://github.com/BigPizzaV3/CodexPlusPlus', license: 'AGPL-3.0-only', category: 'desktop', integrationMode: 'desktop-companion',
    description: '为 Codex 桌面端补充供应商管理、模型测试和会话工具。',
    capabilities: ['供应商管理', 'Chat → Responses 转换', '会话导出', '桌面界面增强'],
    notes: ['外部 Tauri / Rust 启动器，依赖官方 Codex 桌面应用。', '本工作台未修改官方应用或读取其认证文件；分发修改版本须遵守 AGPL。'],
    protocols: ['desktop-cdp', 'openai-responses', 'openai-chat'],
    sourceRevision: 'cd6f0e41bfd9793603c16f2fd3bdc1f0530dd925', sourceStatus: 'verified-source', runtimeStatus: 'external-client',
  },
  {
    id: 'chatgraph', name: 'ChatGraph', repoUrl: 'https://github.com/Linxiushen/chatgraph', license: 'MIT', category: 'canvas', integrationMode: 'api',
    description: '将 Agent 会话整理成可追溯原文的知识图谱。',
    capabilities: ['原文组织', 'AI 结构化', '节点与原文联动', '图谱 JSON 导出'],
    notes: ['已实现工作台会话适配器；运行状态在知识图谱页面实时检查。', '原文整理不调用模型；AI 结构化使用独立服务配置的模型并可能产生费用。', '当前结果为预览，可下载保存；不共用外部服务的单用户图谱库。'],
    defaultPort: 4317, protocols: ['chatgraph-http-v0.4.2', 'chatgraph-schema-v2'],
    sourceRevision: '0fbf0ce98ac474cf13442b2c7dff49610e5423c2', sourceStatus: 'verified-source', runtimeStatus: 'not-configured',
  },
  {
    id: 'genscape-webmcp', name: 'GenScape WebMCP', repoUrl: 'https://github.com/Linxiushen/genscape-webmcp-challenge', license: 'Apache-2.0', category: 'tools', integrationMode: 'browser-tools',
    description: '连接创作任务、人工选择和画布项目的六个类型化浏览器工具。',
    capabilities: ['Skill 发现', '任务状态与问答', '画布项目契约', 'WebMCP 生命周期'],
    notes: ['公开仓库包含 adapter 与 fixture reference runtime，不含生产创作引擎。', '真实生成与画布依赖另行部署且具备授权的宿主应用。'],
    defaultPort: 4173, protocols: ['webmcp', 'genscape-browser-tools-v1'],
    sourceRevision: '4550ea7b3bebcb322e8e0a775a8ffe89aed3f0cd', sourceStatus: 'verified-source', runtimeStatus: 'not-configured',
  },
];
