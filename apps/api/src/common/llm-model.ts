/**
 * Resolve the model id to send to the (Anthropic-SDK) LLM endpoint.
 *
 * The backend talks to the LLM through the Anthropic SDK, but the endpoint is
 * often NOT Anthropic — it's an Anthropic-compatible gateway for another model:
 *   - DeepSeek  → ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic, model `deepseek-chat`
 *   - Qwen      → ANTHROPIC_BASE_URL=https://dashscope.aliyuncs.com/apps/anthropic, model `qwen-max`
 *
 * Those gateways REJECT `claude-*` model names (verified: DashScope returns
 * "model 'claude-sonnet-4-6' not found"). `LLM_MODEL_OVERRIDE` (preferred) or
 * `ANTHROPIC_MODEL` collapses every Claude tier to the endpoint's own model id.
 *
 * Services that call `messages.create` with a hardcoded Claude default pass that
 * default here so the override is applied centrally — keeping the app
 * provider-agnostic with no per-call-site env logic.
 *
 * When neither override is set (i.e. a real Anthropic endpoint), the Claude
 * default is used unchanged.
 */
export function resolveModel(claudeDefault: string): string {
  return process.env.LLM_MODEL_OVERRIDE?.trim() || process.env.ANTHROPIC_MODEL?.trim() || claudeDefault;
}
