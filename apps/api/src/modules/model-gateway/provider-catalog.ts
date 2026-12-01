import type { GatewayProtocol } from './model-gateway.dto';

export interface ModelProviderPreset {
  id: string;
  name: string;
  source: string;
  protocol: GatewayProtocol;
  baseUrl: string;
  description: string;
  docsUrl: string;
  auth: 'api-key' | 'deployment-specific';
  local: boolean;
}

/** Connection recipes, never evidence that credentials or inference are ready.
 * Model IDs are discovered from the user's deployment, rather than advertised
 * as permanently available in a static product catalogue. */
export const MODEL_PROVIDER_PRESETS: readonly ModelProviderPreset[] = [
  { id: 'openai-responses', name: 'OpenAI · Responses', source: 'openai', protocol: 'openai_responses', baseUrl: 'https://api.openai.com/v1', description: '原生 Responses 协议；按具体模型确认工具与图片能力。', docsUrl: 'https://developers.openai.com/api/docs/guides/responses', auth: 'api-key', local: false },
  { id: 'anthropic', name: 'Anthropic', source: 'anthropic', protocol: 'anthropic_messages', baseUrl: 'https://api.anthropic.com/v1', description: 'Messages 协议；逐模型配置并验证工具调用与图片输入。', docsUrl: 'https://platform.claude.com/docs/en/api/overview', auth: 'api-key', local: false },
  { id: 'deepseek', name: 'DeepSeek', source: 'deepseek', protocol: 'openai_chat_completions', baseUrl: 'https://api.deepseek.com/v1', description: '官方兼容接口。工具工作流使用普通模式，避免恢复对话时依赖未保存的思考内容。', docsUrl: 'https://api-docs.deepseek.com/', auth: 'api-key', local: false },
  { id: 'kimi', name: 'Kimi · Moonshot', source: 'moonshot', protocol: 'openai_chat_completions', baseUrl: 'https://api.moonshot.cn/v1', description: 'Moonshot 模型 API；Kimi Code 客户端的账号与订阅独立配置。', docsUrl: 'https://platform.moonshot.cn/docs', auth: 'api-key', local: false },
  { id: 'qwen', name: 'Qwen · 百炼', source: 'dashscope', protocol: 'openai_chat_completions', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', description: '百炼中国站兼容模式。国际站请修改为账户所在区域的地址。', docsUrl: 'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope', auth: 'api-key', local: false },
  { id: 'gemini', name: 'Gemini · 兼容接口', source: 'google', protocol: 'openai_chat_completions', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', description: 'Google 的 OpenAI 兼容入口，保留完整的 /v1beta/openai 前缀。', docsUrl: 'https://ai.google.dev/gemini-api/docs/openai', auth: 'api-key', local: false },
  { id: 'openrouter', name: 'OpenRouter', source: 'openrouter', protocol: 'openai_chat_completions', baseUrl: 'https://openrouter.ai/api/v1', description: '多模型路由；为 Agent 选择明确支持 tools 的模型。', docsUrl: 'https://openrouter.ai/docs/quickstart', auth: 'api-key', local: false },
  { id: 'ollama', name: 'Ollama · 本地模型', source: 'ollama', protocol: 'openai_chat_completions', baseUrl: 'http://127.0.0.1:11434/v1', description: '连接已启动的本地模型；需由部署方允许精确来源。', docsUrl: 'https://docs.ollama.com/api/openai-compatibility', auth: 'deployment-specific', local: true },
  { id: 'litellm', name: 'LiteLLM Proxy', source: 'litellm', protocol: 'openai_chat_completions', baseUrl: '', description: '连接已部署的多供应商代理，统一鉴权和模型别名。', docsUrl: 'https://docs.litellm.ai/docs/simple_proxy', auth: 'deployment-specific', local: false },
  { id: 'sub2api', name: 'Sub2API', source: 'sub2api', protocol: 'openai_chat_completions', baseUrl: '', description: '填写自己的 Sub2API 部署地址和网关密钥。', docsUrl: 'https://github.com/Wei-Shaw/sub2api', auth: 'deployment-specific', local: false },
  { id: 'magpie', name: 'Magpie', source: 'magpie', protocol: 'openai_chat_completions', baseUrl: 'http://127.0.0.1:3425/v1', description: '连接已经启动的 Magpie 本地网关。', docsUrl: 'https://github.com/yetone/magpie', auth: 'deployment-specific', local: true },
  { id: 'cc-switch', name: 'CC Switch', source: 'cc-switch', protocol: 'openai_chat_completions', baseUrl: 'http://127.0.0.1:15721/v1', description: '连接已启用的本地代理；具体支持协议以代理配置为准。', docsUrl: 'https://github.com/farion1231/cc-switch', auth: 'deployment-specific', local: true },
  { id: 'custom', name: '自定义兼容服务', source: 'custom', protocol: 'openai_chat_completions', baseUrl: '', description: '手动配置 Base URL、协议、密钥和模型 ID。', docsUrl: 'https://developers.openai.com/api/docs/guides/function-calling', auth: 'deployment-specific', local: false },
];
