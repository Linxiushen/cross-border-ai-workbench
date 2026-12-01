import { NextResponse } from 'next/server';
import { getGenscapeConfig } from '@/lib/genscape';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_HEALTH_BYTES = 16 * 1024;
const HEADERS = { 'Cache-Control': 'no-store' };

export async function GET() {
  let url: string;
  try {
    ({ url } = getGenscapeConfig());
  } catch {
    return NextResponse.json({
      status: 'offline',
      message: 'Genscape 服务地址配置无效，请检查部署配置。',
      url: '',
    }, { headers: HEADERS });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    response = await fetch(`${url}/api/health/live`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
      throw new Error();
    }
    reader = response.body?.getReader();
    if (!reader) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_HEALTH_BYTES) {
        controller.abort();
        throw new Error();
      }
      chunks.push(chunk.value);
    }
    const health = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (health?.code !== 0 || health?.data?.status !== 'live') throw new Error();
    // Liveness says only that the application is reachable, not that a model
    // provider, generation engine or user session has been configured.
    return NextResponse.json({ status: 'online', message: 'Genscape 服务在线。', url }, { headers: HEADERS });
  } catch {
    return NextResponse.json({
      status: 'offline',
      message: '暂时无法连接 Genscape，请确认独立服务已启动。',
      url,
    }, { headers: HEADERS });
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    } else {
      await response?.body?.cancel().catch(() => {});
    }
    clearTimeout(timeout);
  }
}
