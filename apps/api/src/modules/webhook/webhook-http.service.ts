import { Injectable } from '@nestjs/common';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { readResponsePreview, requestPublicHttp } from '../../common/public-http';

@Injectable()
export class WebhookHttpService {
  constructor(private readonly http: GatewayHttpService) {}

  async post(url: string, headers: Record<string, string>, body: string, timeoutMs: number): Promise<{ status: number; body: string }> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('Webhook request timed out')), timeoutMs);
    try {
      const response = await requestPublicHttp(this.http, url, {
        method: 'POST', headers, body, timeoutMs, signal: ctrl.signal,
      });
      // A 2xx receiver may already have applied the external side effect. A
      // broken/oversized response body is not grounds to send that effect again.
      let preview = '';
      try { preview = await readResponsePreview(response, 4_000, ctrl.signal); }
      catch { preview = '[response body unavailable]'; }
      return { status: response.status, body: preview };
    } finally { clearTimeout(timer); }
  }
}
