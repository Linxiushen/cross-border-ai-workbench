import { Controller, Get, Header, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { A2aService } from './a2a.service';

/**
 * A2A Discovery — publicly served agent card.
 *
 * Why public:
 *   The whole point of /.well-known/agent.json is that any A2A client can poll
 *   it BEFORE having credentials. If we gated this behind PAT or JWT, callers
 *   would have to guess our protocol shape — which defeats the spec.
 *
 * What we expose:
 *   Only metadata that's already public-by-policy: brand name, version,
 *   capabilities, declared skills, the authenticated-endpoint URL. No tenant
 *   info, no internal tool catalog, no health stats — all of that lives behind
 *   the PAT-guarded /a2a routes.
 *
 * Caching:
 *   We let the response cache aggressively (5 min) because the card barely
 *   changes between deploys. Crawlers like Vertex.ai re-fetch periodically.
 *
 * Route note:
 *   With the global prefix `api/v1` this is reachable at
 *   `/api/v1/.well-known/agent.json`. A reverse proxy may rewrite the
 *   canonical `/.well-known/...` upstream — that's a deployment concern, not
 *   ours. Both URLs are intended to be safe to advertise.
 */
@ApiTags('a2a-discovery')
@Controller('.well-known')
export class A2aDiscoveryController {
  constructor(private readonly a2a: A2aService) {}

  @Get('agent.json')
  @ApiOperation({
    summary: 'Google A2A protocol agent card (public discovery).',
    description:
      'Returns the JSON descriptor an A2A client needs in order to discover our endpoints, skills, and auth scheme. No authentication required.',
  })
  @Header('Cache-Control', 'public, max-age=300, s-maxage=300')
  @Header('Content-Type', 'application/json; charset=utf-8')
  @Header('Access-Control-Allow-Origin', '*')
  agentCard(@Req() req: Request) {
    const baseUrl = this.resolveBaseUrl(req);
    return this.a2a.buildAgentCard({ publicBaseUrl: baseUrl });
  }

  /**
   * Also serve at the legacy path some A2A clients (Vertex's early SDK) use:
   * /.well-known/a2a-agent. Same payload, same cache headers. Returning the
   * same card twice keeps the implementation honest — if we ever split, we'll
   * notice immediately.
   */
  @Get('a2a-agent')
  @Header('Cache-Control', 'public, max-age=300, s-maxage=300')
  @Header('Content-Type', 'application/json; charset=utf-8')
  @Header('Access-Control-Allow-Origin', '*')
  agentCardLegacy(@Req() req: Request) {
    return this.agentCard(req);
  }

  /**
   * Derive the public base URL from the request. We honour X-Forwarded-Proto /
   * X-Forwarded-Host when proxied (Nginx / Cloudfront), so the URL we hand to
   * agents is the one they should actually call, not the internal one Node
   * sees. Env override `A2A_PUBLIC_BASE_URL` wins — set it in prod when the
   * autodetect heuristic is too brittle.
   */
  private resolveBaseUrl(req: Request): string {
    if (process.env.A2A_PUBLIC_BASE_URL) {
      return process.env.A2A_PUBLIC_BASE_URL.replace(/\/+$/, '');
    }
    const proto =
      (req.headers['x-forwarded-proto'] as string)?.split(',')[0].trim() ||
      (req.protocol === 'https' ? 'https' : 'http');
    const host =
      (req.headers['x-forwarded-host'] as string)?.split(',')[0].trim() ||
      req.get('host') ||
      'localhost';
    return `${proto}://${host}`;
  }
}
