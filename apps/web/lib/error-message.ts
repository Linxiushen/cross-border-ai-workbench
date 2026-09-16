/**
 * 把 API 错误翻译成对用户友好的中文提示 —— 不再把 "HTTP 500" 这种原始码直接甩给用户。
 * ApiError（lib/api 抛出）带 status / detail；这里按状态码兜底，detail 有可读内容时优先用 detail。
 */

const STATUS_MESSAGE: Record<number, string> = {
  400: '请求有误，请检查填写的内容',
  401: '邮箱或密码错误',
  403: '没有权限执行此操作',
  404: '资源不存在或已被删除',
  409: '操作冲突，请刷新后重试',
  413: '内容过大，请精简后再试',
  422: '提交的信息不完整或格式有误',
  429: '操作太频繁，请稍后再试',
  500: '服务器开小差了，请稍后重试',
  502: '服务暂时不可用，请稍后重试',
  503: '服务暂时不可用，请稍后重试',
  504: '请求超时，请稍后重试',
};

export function friendlyError(err: unknown, fallback = '出错了，请稍后重试'): string {
  if (!err) return fallback;
  const e = err as { status?: number; detail?: string; message?: string; name?: string };

  // 动态 chunk 加载失败（多半是部署后旧 HTML 引用了不存在的 chunk）
  if (
    e.name === 'ChunkLoadError' ||
    /loading chunk \d+|failed to fetch dynamically imported module|importing a module script failed/i.test(e.message ?? '')
  ) {
    return '资源已更新，请刷新页面后重试';
  }

  // 网络层错误（fetch 失败 / 断网）
  if (e.name === 'TypeError' || /failed to fetch|networkerror|load failed/i.test(e.message ?? '')) {
    return '网络连接失败，请检查网络后重试';
  }

  // detail 通常是后端给的人类可读说明（非堆栈）—— 优先展示，但过滤掉纯技术串
  const detail = e.detail?.trim();
  if (detail && detail.length <= 120 && !/^[A-Z][a-z]+Error|stack|at\s/.test(detail)) {
    return detail;
  }

  if (typeof e.status === 'number' && STATUS_MESSAGE[e.status]) {
    return STATUS_MESSAGE[e.status];
  }

  // 已经是友好中文（含中文字符且不是 "HTTP xxx" 模板）就直接用
  const msg = e.message?.trim();
  if (msg && /[一-鿿]/.test(msg) && !/^HTTP\s\d/.test(msg)) return msg;

  return fallback;
}
