/** Amazon SP-API region & marketplace constants */

export const SPAPI_REGIONS = {
  NA: { endpoint: 'https://sellingpartnerapi-na.amazon.com', awsRegion: 'us-east-1' },
  EU: { endpoint: 'https://sellingpartnerapi-eu.amazon.com', awsRegion: 'eu-west-1' },
  FE: { endpoint: 'https://sellingpartnerapi-fe.amazon.com', awsRegion: 'us-west-2' },
} as const;

/** marketplaceId 常量 — SP-API 用的而非 URL slug */
export const MARKETPLACE_IDS = {
  US: 'ATVPDKIKX0DER',
  CA: 'A2EUQ1WTGCTBG2',
  MX: 'A1AM78C64UM0Y8',
  UK: 'A1F83G8C2ARO7P',
  DE: 'A1PA6795UKMFR9',
  FR: 'A13V1IB3VIYZZH',
  IT: 'APJ6JRA9NG5V4',
  ES: 'A1RKKUPIHCS9HS',
  JP: 'A1VC38T7YXB528',
  IN: 'A21TJRUUN4KGV',
  AU: 'A39IBJ37TRP1C6',
  SG: 'A19VAU5U5O7RUS',
} as const;

export type MarketplaceCode = keyof typeof MARKETPLACE_IDS;

export function regionFor(code: MarketplaceCode) {
  if (['US', 'CA', 'MX'].includes(code)) return SPAPI_REGIONS.NA;
  if (['UK', 'DE', 'FR', 'IT', 'ES', 'IN'].includes(code)) return SPAPI_REGIONS.EU;
  return SPAPI_REGIONS.FE;
}
