import * as Papa from 'papaparse';

export interface ParsedRow {
  externalId: string;
  title?: string;
  sku?: string;
  price?: number;
  currency?: string;
  inventory?: number;
  imageUrl?: string;
  raw: Record<string, any>;
}

export type CsvFormat =
  | 'shopify_products_csv'
  | 'shopify_orders_csv'
  | 'amazon_listings_csv'
  | 'amazon_business_report_csv'
  | 'generic_csv';

/** 自动判断 CSV 格式（看 header 行）。失败回退 generic */
export function detectFormat(headers: string[]): CsvFormat {
  const s = headers.map((h) => h.toLowerCase().trim());
  if (s.includes('handle') && s.includes('variant sku')) return 'shopify_products_csv';
  if (s.includes('name') && s.includes('email') && s.includes('financial status')) return 'shopify_orders_csv';
  if (s.includes('seller-sku') || s.includes('asin1')) return 'amazon_listings_csv';
  if (s.includes('(parent) asin') || s.includes('sessions – total')) return 'amazon_business_report_csv';
  return 'generic_csv';
}

const FIELD_MAPPERS: Record<CsvFormat, (row: any) => ParsedRow | null> = {
  shopify_products_csv: (row) => ({
    externalId: row['Handle'] || row['Variant SKU'] || `${Math.random()}`,
    title: row['Title'],
    sku: row['Variant SKU'],
    price: parseFloat(row['Variant Price'] ?? '') || undefined,
    currency: 'USD',
    inventory: parseInt(row['Variant Inventory Qty'] ?? '', 10) || undefined,
    imageUrl: row['Image Src'],
    raw: row,
  }),
  shopify_orders_csv: (row) => ({
    externalId: row['Name'] || row['Order ID'] || `${Math.random()}`,
    title: row['Lineitem name'],
    sku: row['Lineitem sku'],
    price: parseFloat(row['Total'] ?? '') || undefined,
    currency: row['Currency'] || 'USD',
    raw: row,
  }),
  amazon_listings_csv: (row) => ({
    externalId: row['seller-sku'] || row['asin1'] || `${Math.random()}`,
    title: row['item-name'],
    sku: row['seller-sku'],
    price: parseFloat(row['price'] ?? '') || undefined,
    currency: 'USD',
    inventory: parseInt(row['quantity'] ?? '', 10) || undefined,
    imageUrl: row['image-url'],
    raw: row,
  }),
  amazon_business_report_csv: (row) => ({
    externalId: row['(Parent) ASIN'] || row['(Child) ASIN'] || `${Math.random()}`,
    title: row['Title'],
    sku: row['SKU'],
    raw: row,
  }),
  generic_csv: (row) => {
    const externalId = row['id'] || row['ID'] || row['sku'] || row['SKU'] || row['Title'] || `${Math.random()}`;
    return {
      externalId,
      title: row['title'] || row['Title'] || row['name'] || row['Name'],
      sku: row['sku'] || row['SKU'],
      price: parseFloat(row['price'] ?? row['Price'] ?? '') || undefined,
      currency: row['currency'] || row['Currency'] || 'USD',
      raw: row,
    };
  },
};

export interface ParseResult {
  format: CsvFormat;
  totalRows: number;
  rows: ParsedRow[];
  errors: Array<{ row: number; message: string }>;
}

/** 解析 CSV 字符串/Buffer */
export function parseCsv(content: string): ParseResult {
  const parsed = Papa.parse(content, {
    header: true,
    skipEmptyLines: true,
    dynamicTyping: false,
  });
  const headers = parsed.meta.fields ?? [];
  const format = detectFormat(headers);
  const mapper = FIELD_MAPPERS[format];

  const rows: ParsedRow[] = [];
  const errors: ParseResult['errors'] = [];
  (parsed.data as any[]).forEach((row, idx) => {
    try {
      const mapped = mapper(row);
      if (mapped) rows.push(mapped);
    } catch (e: any) {
      errors.push({ row: idx + 2, message: e.message });
    }
  });

  parsed.errors.forEach((err) => errors.push({ row: (err.row ?? 0) + 2, message: err.message }));

  return { format, totalRows: parsed.data.length, rows, errors };
}
