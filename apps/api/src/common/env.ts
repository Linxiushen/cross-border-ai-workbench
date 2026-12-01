import { z } from 'zod';

const AGENT_RUNTIME_CHOICES = ['mock', 'anthropic'] as const;
const AGENT_RUNTIME_ERROR = 'AGENT_RUNTIME must be mock or anthropic. For OpenAI and other compatible providers, configure a model gateway connection and select it in Agent; AGENT_RUNTIME=openai is not implemented.';

/** Also used by the runtime factory, so bypassing loadEnv cannot silently select mock. */
export function agentRuntimeChoice(raw = process.env.AGENT_RUNTIME): (typeof AGENT_RUNTIME_CHOICES)[number] {
  if (raw === undefined || raw === '') return 'mock';
  if (raw === 'mock' || raw === 'anthropic') return raw;
  throw new Error(AGENT_RUNTIME_ERROR);
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  DATABASE_URL: z.string().url(),

  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be ≥ 16 characters'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),

  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),

  S3_ENDPOINT: z.string().url(),
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),

  IMAGE_PROVIDER: z.enum(['mock', 'flux', 'comfyui', 'kie-ai', 'kie', 'routing', 'dashscope', 'wanx', 'linkfox']).default('mock'),
  // Kie.ai 聚合中转(图 + 视频通吃) —— 切 IMAGE_PROVIDER=kie-ai 时必填 key
  KIE_AI_API_KEY: z.string().optional(),
  KIE_AI_BASE_URL: z.string().url().default('https://api.kie.ai/api/v1'),
  KIE_AI_POLL_MS: z.coerce.number().min(500).default(2500),
  KIE_AI_MAX_WAIT_MS: z.coerce.number().min(10_000).default(300_000),

  AGENT_RUNTIME: z.enum(AGENT_RUNTIME_CHOICES, { error: AGENT_RUNTIME_ERROR }).default('mock'),
  ANTHROPIC_API_KEY: z.string().optional(),

  RATE_LIMIT_TTL_MS: z.coerce.number().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().default(100),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  // 运维告警（可选）：webhook 死信/异常时 push。两个都空 = 只 log
  ALERT_SLACK_WEBHOOK_URL: z.string().url().optional(),
  ALERT_EMAIL_TO: z.string().email().optional(),
  ALERT_EMAIL_FROM: z.string().email().default('alerts@neptune.ai'),
  // 邮件 provider：resend（纯 HTTPS，无 SDK 依赖） / log（仅记录）
  // SES/SMTP 留待后续加 nodemailer 时支持
  ALERT_EMAIL_PROVIDER: z.enum(['resend', 'log']).default('log'),
  ALERT_RESEND_API_KEY: z.string().optional(),
  // 连续 N 条 dead 触发一次告警；同一类告警 24h 去重
  ALERT_DEAD_THRESHOLD: z.coerce.number().int().min(1).default(3),
});

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | null = null;

export function loadEnv(): Env {
  if (cached) return cached;
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    const flat = result.error.flatten();
    const lines: string[] = ['Environment validation failed:'];
    for (const [key, errs] of Object.entries(flat.fieldErrors)) {
      lines.push(`  - ${key}: ${(errs as string[]).join('; ')}`);
    }
    console.error('\n' + lines.join('\n') + '\n');
    process.exit(1);
  }
  cached = result.data;
  return cached;
}

export function env(): Env {
  if (!cached) return loadEnv();
  return cached;
}
