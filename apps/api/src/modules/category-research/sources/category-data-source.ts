import { Injectable, Logger } from '@nestjs/common';

/**
 * 品类调研数据源抽象 —— **卖家精灵的数据获取方式(API 或 MCP)在此预留**。
 *
 * 上层(采集/合并/富化/分析)只依赖 `CategoryDataSource` 接口,不关心底层是
 * REST API 还是 MCP 工具。后续接卖家精灵时,只需在 SellerSpriteSource 里把
 * fetchTopAsins / fetchProductDetail 实现成真实调用,其余代码一行不改。
 */

/** 一条月度快照行(某 ASIN 在某月的销售切片) */
export interface CategorySnapshotRow {
  asin: string;
  yearMonth: string; // "2024-06"
  rank?: number;
  brand?: string;
  title?: string;
  detailUrl?: string;
  imageUrl?: string;
  price?: number;
  monthlyUnits?: number;
  monthlyRevenue?: number;
  listingDate?: string; // ISO date
  raw?: any; // 数据源原始行,便于回溯
  /**
   * 数据源若**直接返回物理属性**(材质/尺寸/风格…),放这里 →
   * 富化阶段 Round2 可直接用,**跳过打开亚马逊页**(省一大半工作量与反爬风险)。
   */
  attributes?: Record<string, any>;
}

export interface FetchTopAsinsParams {
  category: string;
  marketplace: string;
  yearMonth: string; // 拉哪个月
  topN: number; // e.g. 200
  minMonthlyRevenue?: number; // e.g. 50000($)
}

export interface CategoryDataSource {
  readonly name: string;
  /** 是否已配置(有 key / MCP 端点) */
  isConfigured(): boolean;
  /** 拉某品类某月的 TOP-N ASIN 快照 */
  fetchTopAsins(params: FetchTopAsinsParams): Promise<CategorySnapshotRow[]>;
  /**
   * (可选)拉单个 ASIN 的产品详情/物理属性。
   * 数据源若支持 → 富化 Round2 优先用它,不必爬亚马逊。不支持就返回 null。
   */
  fetchProductDetail?(asin: string, marketplace: string): Promise<Record<string, any> | null>;
}

/** DI token —— 切换数据源只改这一处 provider 绑定 */
export const CATEGORY_DATA_SOURCE = Symbol('CATEGORY_DATA_SOURCE');

/**
 * ⚠️ 预留实现:卖家精灵数据源(API 或 MCP 二选一)。
 *
 * Use the provider's API documentation and your own account credentials.
 * 接入时两条路任选:
 *   A) REST API  —— 在 fetchTopAsins 里 fetch 卖家精灵销量榜接口,映射成 CategorySnapshotRow[];
 *   B) MCP       —— 把卖家精灵 MCP 工具的返回映射成 CategorySnapshotRow[]。
 * 若接口还能返回产品属性 → 实现 fetchProductDetail,富化阶段自动走它、跳过爬虫。
 */
@Injectable()
export class SellerSpriteSource implements CategoryDataSource {
  readonly name = 'sellersprite';
  private readonly logger = new Logger(SellerSpriteSource.name);

  isConfigured(): boolean {
    return !!(process.env.SELLERSPRITE_API_KEY?.trim() || process.env.SELLERSPRITE_MCP_URL?.trim());
  }

  async fetchTopAsins(_params: FetchTopAsinsParams): Promise<CategorySnapshotRow[]> {
    // TODO(接入卖家精灵): API 或 MCP。在此 fetch + 映射成 CategorySnapshotRow[]。
    throw new Error(
      '卖家精灵数据源尚未接入。请在 SellerSpriteSource.fetchTopAsins 实现 API/MCP 调用,' +
        '或先用 POST /category-research/projects/:id/snapshots 手动灌入快照数据跑通后续流程。',
    );
  }

  async fetchProductDetail(_asin: string, _marketplace: string): Promise<Record<string, any> | null> {
    // 预留:卖家精灵若能返回物理属性,在此实现 → 富化阶段 Round2 跳过爬亚马逊。
    return null;
  }
}
