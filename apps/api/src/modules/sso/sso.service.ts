import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { PrismaService } from '../../common/prisma.service';
import { openSecret, sealSecret } from '../ssh/secret-box';

/**
 * 真 ESM 动态导入 —— openid-client v6 是 ESM-only。api 用 tsconfig module=commonjs 编译，
 * tsc 会把普通 `import()` 降级成 `require()`(对 ESM 会 ERR_REQUIRE_ESM)。用 Function 构造
 * 真正的 import() 表达式，绕过 tsc 改写，让 Node 在运行时按 ESM 加载。
 */
const esmImport: (m: string) => Promise<any> = new Function('m', 'return import(m)') as any;

const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * SSO Service
 *
 * 流程（OIDC）:
 *   1. 用户输入企业邮箱 → /sso/discover?email=user@acme.com
 *   2. 后端按 email_domain 反查 IdpConfig
 *   3. 返回 authorize URL（含 state + nonce）
 *   4. IdP 回调 /sso/oidc/callback → 后端换 code 拿 id_token → 创建/查 user → 签自己的 JWT
 *
 * SAML 类似但走 POST binding
 *
 * 简化版（此实现）:
 *   - 不集成完整 openid-client / passport-saml 的复杂回调
 *   - 用 mock 流程：POST /sso/mock-callback 直接传 email + 企业 IdP 标识
 *   - 真正生产部署再补 OIDC discovery / SAML XML 解析
 */
@Injectable()
export class SsoService {
  private readonly logger = new Logger(SsoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  /** 列出所有 tenant 的 IdP（admin 用） */
  listIdps(tenantId: string) {
    return this.prisma.idpConfig.findMany({ where: { tenantId } });
  }

  /** 配置一个 IdP（admin 用） */
  async upsertIdp(opts: {
    tenantId: string;
    type: 'saml' | 'oidc';
    emailDomain: string;
    issuer?: string;
    clientId?: string;
    clientSecret?: string;
    entryPoint?: string;
    cert?: string;
  }) {
    return this.prisma.idpConfig.upsert({
      where: { emailDomain: opts.emailDomain },
      create: opts as any,
      update: opts as any,
    });
  }

  /** 用户输入企业邮箱，返回应该跳到哪个 IdP 的真实 authorize URL */
  async discover(email: string): Promise<{ idpType: string; authorizeUrl: string } | { fallback: true }> {
    // 缺 email 时直接 400(否则 email.split 会 TypeError → 500 + 泄漏堆栈)
    if (!email) throw new BadRequestException('缺少邮箱参数 (email)');
    const domain = email.split('@')[1]?.toLowerCase();
    if (!domain) throw new BadRequestException('invalid email');

    const idp = await this.prisma.idpConfig.findUnique({ where: { emailDomain: domain } });
    if (!idp || !idp.active) return { fallback: true };

    if (idp.type === 'oidc') {
      if (!idp.issuer || !idp.clientId) throw new BadRequestException('该 OIDC IdP 未配置 issuer / clientId');
      return this.beginOidc(idp);
    }

    if (idp.type === 'saml') {
      return { fallback: true };
    }

    return { fallback: true };
  }

  // ─────────────────────────── 真实 OIDC（openid-client v6）───────────────────────────

  private readonly discoveryCache = new Map<string, { config: any; at: number }>();

  /** OIDC discovery（带 10 分钟缓存，避免每次登录都打 .well-known）。 */
  private async oidcConfig(idp: { id: string; issuer: string | null; clientId: string | null; clientSecret: string | null }): Promise<any> {
    const key = `${idp.issuer}|${idp.clientId}`;
    const hit = this.discoveryCache.get(key);
    if (hit && Date.now() - hit.at < STATE_TTL_MS) return hit.config;
    const client = await esmImport('openid-client');
    const config = await client.discovery(new URL(idp.issuer!), idp.clientId!, idp.clientSecret ?? undefined);
    this.discoveryCache.set(key, { config, at: Date.now() });
    return config;
  }

  /** 第 1 步：discovery + PKCE + nonce → 真实 authorize URL（state 用 AES-GCM 加密承载 verifier/nonce/idpId）。 */
  private async beginOidc(idp: any): Promise<{ idpType: 'oidc'; authorizeUrl: string }> {
    const client = await esmImport('openid-client');
    const config = await this.oidcConfig(idp);
    const codeVerifier: string = client.randomPKCECodeVerifier();
    const codeChallenge: string = await client.calculatePKCECodeChallenge(codeVerifier);
    const nonce: string = client.randomNonce();
    const state = sealSecret(JSON.stringify({ v: codeVerifier, n: nonce, i: idp.id, t: Date.now() }));
    const url: URL = client.buildAuthorizationUrl(config, {
      redirect_uri: this.oidcRedirectUri(),
      scope: 'openid email profile',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return { idpType: 'oidc', authorizeUrl: url.href };
  }

  /** 第 2 步：IdP 回调 → 校验 state/nonce + PKCE 换 token → 取 email/name → 签发本平台 JWT。 */
  async completeOidc(query: Record<string, string>): Promise<{ redirectTo: string }> {
    const state = query.state;
    if (query.error) throw new BadRequestException(`IdP 返回错误: ${query.error_description || query.error}`);
    if (!state || !query.code) throw new BadRequestException('回调缺少 state / code');
    let payload: any;
    try {
      payload = JSON.parse(openSecret(state));
    } catch {
      throw new BadRequestException('state 非法或被篡改');
    }
    if (!payload || Date.now() - (payload.t || 0) > STATE_TTL_MS) throw new BadRequestException('登录会话已过期，请重试');

    const idp = await this.prisma.idpConfig.findUnique({ where: { id: payload.i } });
    if (!idp || idp.type !== 'oidc') throw new NotFoundException('IdP 不存在');

    const client = await esmImport('openid-client');
    const config = await this.oidcConfig(idp);
    // 用注册的 redirect_uri 作为 base，拼上 IdP 回传的全部参数，交给库做 state/code 校验 + 换 token。
    const currentUrl = new URL(this.oidcRedirectUri());
    for (const [k, v] of Object.entries(query)) currentUrl.searchParams.set(k, v);

    const tokens = await client.authorizationCodeGrant(config, currentUrl, {
      pkceCodeVerifier: payload.v,
      expectedNonce: payload.n,
      expectedState: state,
      idTokenExpected: true,
    });
    const claims = (typeof tokens.claims === 'function' ? tokens.claims() : null) || {};
    const email: string = (claims.email as string) || '';
    if (!email) throw new BadRequestException('IdP 未返回 email claim（请在 IdP 侧放开 email scope）');
    const name = (claims.name as string) || (claims.preferred_username as string) || undefined;

    const issued = await this.issueForSso(email, name);
    const frag = new URLSearchParams({ accessToken: issued.accessToken, refreshToken: issued.refreshToken }).toString();
    this.logger.log(`[SSO OIDC] login ok email=${email} idp=${idp.id}`);
    return { redirectTo: `${this.webBase()}/sso/callback#${frag}` };
  }

  /** IdP 处注册的回调地址（必须与此完全一致）。 */
  oidcRedirectUri(): string {
    const explicit = process.env.OIDC_REDIRECT_URI;
    if (explicit) return explicit.replace(/\/+$/, '');
    const apiBase = (process.env.SSO_API_BASE || process.env.PUBLIC_API_BASE || 'http://localhost:3001').replace(/\/+$/, '');
    return `${apiBase}/api/v1/sso/oidc/callback`;
  }

  private webBase(): string {
    return (process.env.WEB_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  }

  /**
   * Dev/Mock callback — 跳过真实 IdP 验证，直接拿邮箱 → 颁发 JWT
   * 生产请实现完整 OIDC/SAML 验签后调用本方法 issueForSso()
   */
  async devMockCallback(email: string, displayName?: string) {
    if (process.env.NODE_ENV === 'production') {
      throw new BadRequestException('mock callback disabled in production');
    }
    return this.issueForSso(email, displayName);
  }

  /** 实际签发：找/建 user → 颁本平台 JWT */
  async issueForSso(email: string, displayName?: string) {
    const domain = email.split('@')[1]?.toLowerCase();
    if (!domain) throw new BadRequestException();

    const idp = await this.prisma.idpConfig.findUnique({ where: { emailDomain: domain } });
    if (!idp) throw new NotFoundException(`no IdP for domain ${domain}`);

    let user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      // JIT provisioning：第一次 SSO 登录自动建租户 + 用户
      const tenant = await this.prisma.tenant.create({
        data: { name: domain, plan: 'free', region: 'cn' },
      });
      user = await this.prisma.user.create({
        data: {
          tenantId: tenant.id,
          email,
          displayName,
          // SSO 用户没本地密码
          passwordHash: await argon2.hash(crypto.randomUUID()),
        },
      });
      await this.prisma.membership.create({
        data: { tenantId: tenant.id, userId: user.id, role: 'owner' },
      });
      this.logger.log(`[SSO JIT] provisioned: ${email} → tenant=${tenant.id}`);
    }

    const payload = { sub: user.id, tenant_id: user.tenantId, email: user.email };
    return {
      accessToken: await this.jwt.signAsync(payload, { expiresIn: '15m' }),
      refreshToken: await this.jwt.signAsync({ ...payload, type: 'refresh' }, { expiresIn: '30d' }),
      user: { id: user.id, tenantId: user.tenantId, email: user.email },
      sso: { idp: idp.id, domain: idp.emailDomain, type: idp.type },
    };
  }

  private callbackUrl(kind: 'oidc' | 'saml'): string {
    const base = process.env.WEB_BASE_URL ?? 'http://localhost:3000';
    return `${base.replace(/:\d+$/, ':3001')}/api/v1/sso/${kind}/callback`;
  }
}
