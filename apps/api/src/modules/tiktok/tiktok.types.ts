/** TikTok Shop Open Platform 区域常量 */

export const TIKTOK_REGIONS = {
  US: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'US' },
  GB: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'GB' },
  ID: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'ID' },
  MY: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'MY' },
  PH: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'PH' },
  SG: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'SG' },
  TH: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'TH' },
  VN: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'VN' },
  MX: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'MX' },
  BR: { endpoint: 'https://open-api.tiktokglobalshop.com', region: 'BR' },
} as const;

export type TikTokRegion = keyof typeof TIKTOK_REGIONS;

/** TikTok Shop Open Platform 接口路径常量 */
export const TIKTOK_PATHS = {
  authorize: 'https://services.tiktokshop.com/open/authorize',
  token: '/authorization/202309/token/get',
  refresh: '/authorization/202309/token/refresh',
  products: '/product/202309/products/search',
  orders: '/order/202309/orders/search',
  shop: '/authorization/202309/shops',
} as const;
