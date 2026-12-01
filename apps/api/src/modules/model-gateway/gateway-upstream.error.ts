/** Only locally generated status information is exposed; never an upstream body. */
export class GatewayUpstreamHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    const safeStatus = Number.isSafeInteger(status) && status >= 100 && status <= 599 ? status : 502;
    const detail = safeStatus === 400
      ? '请求参数或接口协议不匹配，请检查模型名称和能力配置'
      : safeStatus === 401
        ? '上游鉴权失败，请检查 API 密钥及其所属账户'
        : safeStatus === 403
          ? '上游拒绝访问，请检查模型开通状态、业务空间与地区权限，或免费额度限制'
          : safeStatus === 429
            ? '上游触发限流或配额限制，请检查请求频率、可用配额和账单'
            : safeStatus >= 500
              ? '上游服务暂时故障，请查看服务商状态并稍后重试'
              : '请检查服务地址、接口协议、模型名称和访问权限';
    super(`模型网关返回 HTTP ${safeStatus}：${detail}`);
    this.name = 'GatewayUpstreamHttpError';
    this.status = safeStatus;
  }
}
