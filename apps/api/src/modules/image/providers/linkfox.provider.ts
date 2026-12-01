import { BadGatewayException, BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { GatewayHttpService } from '../../model-gateway/gateway-http.service';
import { FeatureCode, GenerateRequest, GenerateResult, ImageGenerationProvider, ProviderCapabilities, ImageProviderTerminalError } from './image-provider.interface';

const BASE = 'https://ai-api.linkfox.com';
const COUNTS: Partial<Record<FeatureCode, string>> = {
  v03_compose_white_bg: 'whiteBgTypeNum', v03_compose_scene: 'sceneTypeNum', v03_compose_a_plus: 'aPlusNum',
};

function waitForPoll(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(Object.assign(new Error('Canceled'), { name: 'AbortError' })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, 10_000);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

/** Official LinkFox product suite V4. Contract: wiki.linkfox.com/docs/linkfox-ai. */
@Injectable()
export class LinkFoxImageProvider implements ImageGenerationProvider {
  readonly name = 'linkfox';
  readonly capabilities: ProviderCapabilities = {
    features: Object.keys(COUNTS) as FeatureCode[], maxConcurrency: 2,
  };
  constructor(private readonly http: GatewayHttpService) {}

  estimateSeconds() { return 180; }
  async healthCheck() { return { ok: !!process.env.LINKFOX_API_KEY?.trim(), detail: '官方图片套图 API；需配置 LINKFOX_API_KEY，视频未接入' }; }
  validateRequest(req: GenerateRequest) {
    if (!process.env.LINKFOX_API_KEY?.trim()) throw new ServiceUnavailableException('LinkFox 尚未配置 API Key，未提交生成任务');
    if (!COUNTS[req.featureCode]) throw new BadRequestException('LinkFox 当前仅支持白底图、场景图和 A+ 套图');
    const count = req.inputs.count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 12) throw new BadRequestException('套图数量必须为 1–12');
    const sources = req.inputs.sourceImageUrls;
    if (!Array.isArray(sources) || sources.length < 1 || sources.length > 12) throw new BadRequestException('LinkFox 需要 1–12 张商品原图');
    for (const source of sources) {
      let url: URL;
      try { url = new URL(source); } catch { throw new BadRequestException('商品原图地址无效'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new BadRequestException('商品原图必须为可供供应商访问的 HTTPS 地址');
    }
    const prompt = req.inputs.prompt?.trim();
    if (!prompt || prompt.length > 2500) throw new BadRequestException('商品卖点/生成说明必须为 1–2500 字符');
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<any> {
    const response = await this.http.request(BASE + path, {
      method: 'POST', headers: { Authorization: `Bearer ${process.env.LINKFOX_API_KEY!.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal, timeoutMs: 30_000,
    });
    // Do not propagate vendor bodies, which may echo credentials and signed URLs.
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new BadGatewayException(`LinkFox 请求失败 (HTTP ${response.status})`);
    }
    const result = await response.json().catch(() => null);
    if (result?.code !== 200 || !result.data) throw new BadGatewayException('LinkFox 返回业务错误或无效响应');
    return result.data;
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    this.validateRequest(req);
    let id = req.providerTaskId;
    if (!id) {
      const data = await this.post('/image/v4/make/productMarketMaterial', {
        imageList: req.inputs.sourceImageUrls,
        sellerPoint: req.inputs.prompt!.trim(),
        [COUNTS[req.featureCode]!]: req.inputs.count ?? 1,
        autoResize: false,
      }, req.signal);
      // Int64 IDs must remain strings; never round an unsafe JS number.
      id = typeof data.id === 'string' ? data.id : Number.isSafeInteger(data.id) ? String(data.id) : undefined;
      if (!id || !/^\d{1,24}$/.test(id)) throw new BadGatewayException('LinkFox 任务 ID 无效（需字符串格式 int64）');
      await req.onSubmitted?.(id, this.name);
    }
    if (!/^\d{1,24}$/.test(id)) throw new BadRequestException('LinkFox 待查询任务 ID 无效');
    const configured = Number(process.env.LINKFOX_POLL_TIMEOUT_MS ?? 600_000);
    const timeout = Number.isFinite(configured) ? Math.max(10_000, Math.min(configured, 1_800_000)) : 600_000;
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      // Official API requires >=10 seconds between queries, including retries.
      await waitForPoll(req.signal);
      const data = await this.post('/image/v2/make/info', { id }, req.signal);
      if (data.status === 4) throw new ImageProviderTerminalError('LinkFox 生成失败，请检查商品资料后重新规划');
      if (data.status !== 3) {
        if (data.status !== 1 && data.status !== 2) throw new BadGatewayException('LinkFox 返回未知任务状态');
        continue;
      }
      const results = Array.isArray(data.resultList) ? data.resultList : [];
      const outputs = results.filter((item: any) => item.status === 1).map((item: any) => {
        let url: URL;
        try { url = new URL(item.url); } catch { throw new BadGatewayException('LinkFox 产物地址无效'); }
        if (url.protocol !== 'https:' || url.username || url.password) throw new BadGatewayException('LinkFox 产物地址必须为 HTTPS');
        if (!Number.isInteger(item.width) || item.width < 1 || !Number.isInteger(item.height) || item.height < 1) throw new BadGatewayException('LinkFox 产物尺寸无效');
        const format = String(item.format || '').toLowerCase().replace(/^image\//, '');
        const mimeType = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' } as Record<string, string>)[format];
        if (!mimeType) throw new BadGatewayException('LinkFox 返回不支持的图片格式');
        return { url: url.href, width: item.width, height: item.height, mimeType,
          metadata: { provider: this.name, providerTaskId: id, temporarySource: true, sourceExpiresInHours: 8, partial: results.some((r: any) => r.status !== 1) } };
      });
      if (!outputs.length) throw new ImageProviderTerminalError('LinkFox 任务完成但没有成功产物');
      return { outputs, modelInfo: { provider: this.name, model: 'productMarketMaterial-v4' } };
    }
    throw new ServiceUnavailableException('LinkFox 查询超时，任务 ID 已保留；请查询原任务，避免重复生成');
  }
}
