export type FeatureCode =
  | 'v01_ai_model'
  | 'v02_mannequin'
  | 'v03_compose_white_bg'
  | 'v03_compose_scene'
  | 'v03_compose_a_plus'
  | 'v04_product_swap'
  | 'v05_model_scene_swap'
  | 'v06_flat_tryon'
  | 'v07_kids_model'
  | 'v08_inpaint'
  | 'v09_scene_variant'
  | 'v10_pattern_gen'
  | 'v11_text_to_image'
  | 'v12_video_5s'
  | 'v12_video_15s';

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled';

export type Market = 'us' | 'eu' | 'east_asia' | 'sea' | 'sa' | 'africa';

export interface FeatureMeta {
  code: FeatureCode;
  label: string;
  category: 'product' | 'model' | 'video' | 'creative';
  defaultCount: number;
  acceptsSource: boolean;
}

export const FEATURES: FeatureMeta[] = [
  { code: 'v01_ai_model',           label: 'AI 模特换脸',     category: 'model',    defaultCount: 4, acceptsSource: true  },
  { code: 'v02_mannequin',          label: '人台模特生成',     category: 'model',    defaultCount: 1, acceptsSource: true  },
  { code: 'v03_compose_white_bg',   label: '白底商品图',       category: 'product',  defaultCount: 1, acceptsSource: true  },
  { code: 'v03_compose_scene',      label: '场景商品图',       category: 'product',  defaultCount: 1, acceptsSource: true  },
  { code: 'v03_compose_a_plus',     label: 'A+ 卖点图',        category: 'product',  defaultCount: 1, acceptsSource: true  },
  { code: 'v04_product_swap',       label: '商品替换',         category: 'product',  defaultCount: 1, acceptsSource: true  },
  { code: 'v05_model_scene_swap',   label: '真人换模特+场景',  category: 'model',    defaultCount: 1, acceptsSource: true  },
  { code: 'v06_flat_tryon',         label: '平铺试穿',         category: 'model',    defaultCount: 1, acceptsSource: true  },
  { code: 'v07_kids_model',         label: '童装模特换装',     category: 'model',    defaultCount: 1, acceptsSource: true  },
  { code: 'v08_inpaint',            label: '智能修图',         category: 'product',  defaultCount: 1, acceptsSource: true  },
  { code: 'v09_scene_variant',      label: '场景裂变',         category: 'product',  defaultCount: 4, acceptsSource: true  },
  { code: 'v10_pattern_gen',        label: '创意印花',         category: 'creative', defaultCount: 1, acceptsSource: false },
  { code: 'v11_text_to_image',      label: '文本生成图片',     category: 'creative', defaultCount: 1, acceptsSource: false },
  { code: 'v12_video_5s',           label: '5s 带货视频',      category: 'video',    defaultCount: 1, acceptsSource: true  },
  { code: 'v12_video_15s',          label: '15s 带货视频',     category: 'video',    defaultCount: 1, acceptsSource: true  },
];

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  user: { id: string; tenantId: string; email: string };
}

export interface CreateImageJobRequest {
  taskId?: string;
  featureCode: FeatureCode;
  templateId?: string;
  inputs: {
    sourceImageUrls?: string[];
    prompt?: string;
    market?: Market;
    count?: number;
    quality?: '1k' | '2k' | '4k';
  };
  count?: number;
}

export interface CreateImageJobResponse {
  jobId: string;
  estimatedCredits: number;
  estimatedSeconds: number;
  status: JobStatus;
}

export interface ImageJobDetail {
  id: string;
  featureCode: FeatureCode;
  status: JobStatus;
  inputs: Record<string, unknown>;
  outputs: Array<{ id: string; cdnUrl: string; width: number; height: number; mimeType: string }>;
  errorMsg?: string;
  queuedAt: string;
  startedAt?: string;
  finishedAt?: string;
}
