/**
 * Studio 节点目录 —— Coze 风的"意图驱动"节点库。
 *
 * 50+ 张预设节点,**每一项都映射到真实后端 featureCode** + 预填好的 prompt。
 * 这样调色板看起来非常丰富,但每个 preset 拖到画布都真能跑(没有占位节点)。
 *
 * 分类(7 个,比 FEATURES 自己的 category 更细):
 *   - product:  商品图(白底/纯色/渐变/反光/微距...)
 *   - scene:    场景化生活方式(北欧/日式/工业/海滩/咖啡馆...)
 *   - model:    模特(AI 换脸/人台/平铺/童装/年龄阶段...)
 *   - video:    视频(5s/15s/360°/开场...)
 *   - creative: 创意营销(A+/印花/海报/banner...)
 *   - edit:     图像编辑(去水印/去背/扩图/修复/高清化...)
 *   - style:    风格迁移(油画/水彩/3D/吉卜力/复古...)
 *
 * 增加新 preset 只在这里加一行;UI 调色板自动反映。
 */

import type { FeatureCode } from '@linkfox/shared';
import { FEATURES } from '@linkfox/shared';

export type NodeCategory =
  | 'product' | 'scene' | 'model' | 'video' | 'creative' | 'edit' | 'style';

export interface CategoryMeta {
  key: NodeCategory;
  label: string;
  emoji: string;
  color: string;   // 卡片描边色 / chip 色
  hint: string;
}

export const CATEGORY_META: Record<NodeCategory, CategoryMeta> = {
  product:  { key: 'product',  label: '商品图', emoji: '🛍', color: '#0F8F6F', hint: '白底 / 纯色 / 渐变 / 微距 / 多角度' },
  scene:    { key: 'scene',    label: '场景',   emoji: '🌍', color: '#0d9488', hint: '北欧 / 日式 / 工业 / 户外 / 室内' },
  model:    { key: 'model',    label: '模特',   emoji: '👤', color: '#7c3aed', hint: 'AI 换脸 / 人台 / 童装 / 试穿' },
  video:    { key: 'video',    label: '视频',   emoji: '🎬', color: '#d97706', hint: '5s/15s 短视频 · 360° 展示' },
  creative: { key: 'creative', label: '创意',   emoji: '🎨', color: '#2563eb', hint: 'A+ / 印花 / 海报 / Banner' },
  edit:     { key: 'edit',     label: '编辑',   emoji: '✏️', color: '#0891b2', hint: '修图 / 去背 / 去水印 / 扩图 / 高清化' },
  style:    { key: 'style',    label: '风格',   emoji: '🌈', color: '#db2777', hint: '油画 / 水彩 / 像素 / 3D / 吉卜力' },
};

export const CATEGORY_ORDER: NodeCategory[] = ['product', 'scene', 'model', 'video', 'creative', 'edit', 'style'];

export interface NodePreset {
  /** 调色板唯一 id;不一定等于 featureCode(一个 featureCode 可以衍生多个 preset) */
  id: string;
  /** 显示名(中文,简短) */
  label: string;
  /** 一行场景说明(hover tooltip / 卡片下方) */
  hint: string;
  /** 真实后端 featureCode(必须是 FeatureCode union 里的) */
  featureCode: FeatureCode;
  /** 默认预填的 prompt;创建节点时自动放进 node.data.prompt */
  prompt?: string;
  category: NodeCategory;
  /** 推荐出图数量(覆盖 FeatureMeta.defaultCount,某些 preset 一次多张更合理) */
  defaultCount?: number;
}

// 内部快查:featureCode → acceptsSource
const ACCEPTS_SOURCE: Record<FeatureCode, boolean> = FEATURES.reduce((m, f) => {
  m[f.code] = f.acceptsSource;
  return m;
}, {} as Record<FeatureCode, boolean>);

/**
 * 给一个 preset 取它最终对外的属性(替代直接读 FeatureMeta)
 */
export function presetMeta(p: NodePreset): { featureCode: FeatureCode; acceptsSource: boolean; defaultCount: number } {
  const f = FEATURES.find((x) => x.code === p.featureCode);
  return {
    featureCode: p.featureCode,
    acceptsSource: ACCEPTS_SOURCE[p.featureCode] ?? f?.acceptsSource ?? true,
    defaultCount: p.defaultCount ?? f?.defaultCount ?? 1,
  };
}

// ─── 目录 ────────────────────────────────────────────────────
export const NODE_CATALOG: NodePreset[] = [
  // ── 🛍 商品图 ──────────────────────────────────────────────
  { id: 'prod_white_bg',         category: 'product', featureCode: 'v03_compose_white_bg',
    label: '白底商品图',          hint: '#FFFFFF 纯白底 + 柔光,Amazon 主图首选',
    prompt: 'product on pure white #FFFFFF seamless background, soft studio lighting from upper-left, subtle ground shadow, sharp focus, no reflections, hero shot composition' },
  { id: 'prod_light_grey',       category: 'product', featureCode: 'v03_compose_white_bg',
    label: '浅灰背景',            hint: '中性 #EAEAEA,质感不抢戏',
    prompt: 'product on neutral light grey #EAEAEA seamless background, even diffused soft box lighting, no shadow, centered composition, minimal aesthetic' },
  { id: 'prod_pastel_grad',      category: 'product', featureCode: 'v03_compose_white_bg',
    label: '渐变粉彩',            hint: '奶白 → 桃色软渐变,编辑感',
    prompt: 'product on smooth pastel gradient background (cream to peach), soft natural light, dreamy editorial mood, subtle reflection on glossy surface' },
  { id: 'prod_reflection',       category: 'product', featureCode: 'v03_compose_white_bg',
    label: '镜面反光',            hint: '玻璃/亚克力反射桌面',
    prompt: 'product on glossy reflective surface, mirror reflection underneath, soft top light, premium product display style' },
  { id: 'prod_shadow',           category: 'product', featureCode: 'v03_compose_white_bg',
    label: '自然投影',            hint: '柔和长投影,空间感',
    prompt: 'product on white background with realistic natural soft shadow falling to the bottom-right, gives volume and grounding' },
  { id: 'prod_color_block',      category: 'product', featureCode: 'v03_compose_white_bg',
    label: '撞色块背景',          hint: '橙+奶白几何块,bauhaus 感',
    prompt: 'product on bold color-block geometric background (claude-orange #0F8F6F + cream #FAF9F5), bauhaus poster aesthetic, sharp shadows' },
  { id: 'prod_macro',            category: 'product', featureCode: 'v03_compose_scene',
    label: '微距细节',            hint: '极近距离,材质细节满满',
    prompt: 'extreme close-up macro shot of the product, sharp detail on material texture, soft natural light, shallow depth of field' },
  { id: 'prod_hand_held',        category: 'product', featureCode: 'v03_compose_scene',
    label: '手持展示',            hint: '人手持物,生活化',
    prompt: 'a hand holding the product, natural lifestyle context, warm ambient light, the hand subtle, product clearly in focus' },
  { id: 'prod_360',              category: 'product', featureCode: 'v09_scene_variant',
    label: '360° 多角度',         hint: '一次出多个角度变体', defaultCount: 4,
    prompt: 'multiple angle views of the product (front, side, back, 3/4), consistent lighting and white background, lined up for catalogue' },
  { id: 'prod_group',            category: 'product', featureCode: 'v03_compose_scene',
    label: '商品组合',            hint: '套组排列,SKU 全家福',
    prompt: 'group composition of the product variants arranged neatly, consistent lighting, top-down or 3/4 view, catalogue style' },
  { id: 'prod_compare',          category: 'product', featureCode: 'v04_product_swap',
    label: '新旧款对比',          hint: 'before/after 左右对照',
    prompt: 'side-by-side comparison: old version on the left, new version on the right, with arrow or "vs", clean white background' },
  { id: 'prod_swap',             category: 'product', featureCode: 'v04_product_swap',
    label: '商品替换',            hint: '把场景里的旧产品换成新产品',
    prompt: 'replace the product in the source scene with the new product, keep lighting, shadow, and angle consistent' },

  // ── 🌍 场景生活方式(全部 v03_compose_scene + 不同 prompt) ───────
  { id: 'scene_nordic_living',   category: 'scene', featureCode: 'v03_compose_scene',
    label: '北欧客厅',            hint: '浅木地板 / 白墙 / 绿植',
    prompt: 'product placed in a Nordic-style living room, light oak floor, white walls, green plants, large window with diffused afternoon light, hygge mood, minimalist composition' },
  { id: 'scene_japanese',        category: 'scene', featureCode: 'v03_compose_scene',
    label: '日式禅意',            hint: 'wabi-sabi 木桌 / 榻榻米',
    prompt: 'product on a wabi-sabi wooden surface, tatami background, ikebana flowers nearby, soft side window light, muted earth tones, zen mood' },
  { id: 'scene_industrial',      category: 'scene', featureCode: 'v03_compose_scene',
    label: '工业 Loft',           hint: '砖墙 / 水泥 / 爱迪生灯泡',
    prompt: 'product in an industrial loft setting, exposed brick wall, raw concrete floor, edison bulbs, masculine warm-cool contrast, moody lighting' },
  { id: 'scene_french',          category: 'scene', featureCode: 'v03_compose_scene',
    label: '法式公寓',            hint: '人字纹地板 / 复古暖色',
    prompt: 'product in a Parisian apartment, herringbone wood floor, vintage moldings, soft golden afternoon light, romantic French aesthetic' },
  { id: 'scene_american_country',category: 'scene', featureCode: 'v03_compose_scene',
    label: '美式乡村',            hint: '原木 / 棉麻 / 自然质感',
    prompt: 'product in a rustic American farmhouse setting, raw wood beams, linen textiles, autumn warm light, cozy country mood' },
  { id: 'scene_kitchen',         category: 'scene', featureCode: 'v03_compose_scene',
    label: '清晨厨房',            hint: '大理石台面 / 早餐场景',
    prompt: 'product on a marble kitchen counter, fresh fruits and herbs around, morning sunlight through cafe curtains, breakfast vibe, warm tones' },
  { id: 'scene_outdoor_morning', category: 'scene', featureCode: 'v03_compose_scene',
    label: '户外清晨',            hint: '草地 / 露水 / 金色阳光',
    prompt: 'product on grass with morning dew, golden hour low-angle sunlight, outdoor lifestyle, fresh atmosphere' },
  { id: 'scene_urban_night',     category: 'scene', featureCode: 'v03_compose_scene',
    label: '城市夜景',            hint: '霓虹 / 玻璃幕墙 / 都市',
    prompt: 'product against urban night scene, neon reflections, glass facade bokeh, cyberpunk aesthetic but tasteful' },
  { id: 'scene_beach',           category: 'scene', featureCode: 'v03_compose_scene',
    label: '海滩日落',            hint: '沙滩 / 浪花 / 夕阳金边',
    prompt: 'product on white sand beach, sunset golden hour, soft waves blurred in background, vacation lifestyle' },
  { id: 'scene_cafe',            category: 'scene', featureCode: 'v03_compose_scene',
    label: '咖啡馆',              hint: '木桌 / 暖光 / 咖啡杯',
    prompt: 'product on a wooden cafe table, latte and notebook nearby, warm afternoon light through window, third place lifestyle mood' },
  { id: 'scene_office',          category: 'scene', featureCode: 'v03_compose_scene',
    label: '现代办公',            hint: '极简办公桌 / 笔电 / 绿植',
    prompt: 'product on a minimalist modern office desk, MacBook and a small plant beside, daylight from large window, professional lifestyle' },
  { id: 'scene_gym',             category: 'scene', featureCode: 'v03_compose_scene',
    label: '健身房',              hint: '深色器械 / 运动氛围',
    prompt: 'product in a modern gym setting, dark equipment background, dramatic side light, athletic energetic mood' },
  { id: 'scene_mountain',        category: 'scene', featureCode: 'v03_compose_scene',
    label: '户外山地',            hint: '山林 / 雾气 / 户外冒险',
    prompt: 'product in a mountain outdoor scene, pine forest backdrop, morning fog, adventure outdoor brand aesthetic' },

  // ── 👤 模特 ────────────────────────────────────────────────
  { id: 'model_ai_face',         category: 'model', featureCode: 'v01_ai_model',
    label: 'AI 模特换脸',         hint: '保留服装,替换模特面孔', defaultCount: 4,
    prompt: 'replace the model face with a diverse alternative while keeping the outfit and pose identical, natural skin texture' },
  { id: 'model_mannequin',       category: 'model', featureCode: 'v02_mannequin',
    label: '人台展示',            hint: '人台立体 + 透明背景',
    prompt: 'invisible mannequin effect, garment displayed standing as if worn but model invisible, clean studio background' },
  { id: 'model_scene_swap',      category: 'model', featureCode: 'v05_model_scene_swap',
    label: '换模特+场景',         hint: '同时替换人和环境',
    prompt: 'replace the model and the background scene while preserving the garment, natural lifestyle setting matching brand tone' },
  { id: 'model_flat_tryon',      category: 'model', featureCode: 'v06_flat_tryon',
    label: '平铺试穿',            hint: '把平铺衣物穿到模特身上',
    prompt: 'put this flat-laid garment onto a real model, natural fit and drape, studio lighting' },
  { id: 'model_kids',            category: 'model', featureCode: 'v07_kids_model',
    label: '童装模特换装',         hint: '换成儿童模特,合规',
    prompt: 'show the garment on a child model, age-appropriate, friendly composition, compliant with children\'s photography guidelines' },
  { id: 'model_young_female',    category: 'model', featureCode: 'v01_ai_model',
    label: '年轻女模特',          hint: '20-30 岁,自然光,亲和',
    prompt: 'asian female model in her late 20s, natural makeup, friendly approachable expression, soft natural lighting' },
  { id: 'model_business_male',   category: 'model', featureCode: 'v01_ai_model',
    label: '商务男模特',          hint: '30-40 岁,自信,专业',
    prompt: 'male model in his 30s, business casual, confident professional expression, clean office or neutral background' },
  { id: 'model_silver',          category: 'model', featureCode: 'v01_ai_model',
    label: '银发模特',             hint: '50+,优雅气质,银发市场',
    prompt: 'elegant silver-haired model in their 50s-60s, warm wise smile, premium lifestyle composition for silver market segment' },
  { id: 'model_athlete',         category: 'model', featureCode: 'v05_model_scene_swap',
    label: '运动模特',             hint: '健身房/户外动态姿势',
    prompt: 'athletic young model in dynamic action pose, gym or outdoor setting, energetic lifestyle photography' },

  // ── 🎬 视频 ────────────────────────────────────────────────
  { id: 'video_5s',              category: 'video', featureCode: 'v12_video_5s',
    label: '5s 带货视频',         hint: 'TikTok / Reels 黄金 5 秒',
    prompt: 'a 5-second product showcase video, dynamic camera motion, product hero shot at the end, vertical 9:16 aspect, social-ready' },
  { id: 'video_15s',             category: 'video', featureCode: 'v12_video_15s',
    label: '15s 带货视频',         hint: '完整卖点演绎',
    prompt: 'a 15-second product story video: hook → benefit demo → CTA, smooth transitions, brand-aligned music cue' },
  { id: 'video_360_rotate',      category: 'video', featureCode: 'v12_video_15s',
    label: '360° 旋转展示',       hint: '产品环绕展示',
    prompt: 'a 360-degree rotating product showcase video, white seamless background, even soft lighting, slow controlled rotation' },
  { id: 'video_unboxing',        category: 'video', featureCode: 'v12_video_5s',
    label: '开箱前 5 秒',         hint: 'hook 镜头 / 开箱钩子',
    prompt: 'first 5 seconds of an unboxing video, hands opening the package, ASMR-style sound implied, satisfying reveal moment' },

  // ── 🎨 创意 ────────────────────────────────────────────────
  { id: 'creative_aplus_hero',   category: 'creative', featureCode: 'v03_compose_a_plus',
    label: 'A+ 主视觉',           hint: 'Amazon A+ Content hero',
    prompt: 'Amazon A+ Content hero module: product hero shot + brand tagline + clear value proposition, brand colors, premium layout' },
  { id: 'creative_aplus_compare',category: 'creative', featureCode: 'v03_compose_a_plus',
    label: 'A+ 卖点对比',         hint: '我家 vs 别家,卖点矩阵',
    prompt: 'A+ Content comparison module: our product vs competitor, feature checklist with green checks and red Xs, clear winner messaging' },
  { id: 'creative_aplus_specs',  category: 'creative', featureCode: 'v03_compose_a_plus',
    label: 'A+ 规格参数',         hint: '尺寸 / 重量 / 材质 信息图',
    prompt: 'A+ Content specs module: product dimensions, weight, material, callouts with thin arrows, clean infographic layout' },
  { id: 'creative_pattern',      category: 'creative', featureCode: 'v10_pattern_gen',
    label: '创意印花图',          hint: '无缝循环图案,服装/家居',
    prompt: 'seamless repeating pattern suitable for textile printing, brand-aligned palette, balanced visual rhythm' },
  { id: 'creative_text2img',     category: 'creative', featureCode: 'v11_text_to_image',
    label: '文本生成图',          hint: '纯描述生成,无原图',
    prompt: 'generate an image purely from the prompt below, no source image needed' },
  { id: 'creative_promo_banner', category: 'creative', featureCode: 'v11_text_to_image',
    label: '促销 Banner',         hint: '横版促销头图 1500x600',
    prompt: 'horizontal e-commerce promo banner 1500×600, big bold sale percent, product image left, brand color background' },
  { id: 'creative_holiday',      category: 'creative', featureCode: 'v11_text_to_image',
    label: '节日海报',            hint: 'Christmas/Black Friday/CNY',
    prompt: 'festive holiday poster for the product, theme-appropriate decoration (snowflakes / red envelopes / pumpkins), warm celebratory tone' },
  { id: 'creative_social_1080',  category: 'creative', featureCode: 'v11_text_to_image',
    label: 'Social Ad 1080²',     hint: 'Instagram / FB 方形广告',
    prompt: '1080×1080 square social media ad, eye-catching first 3 seconds principle, bold hook copy, product hero shot' },

  // ── ✏️ 编辑(全部 v08_inpaint + diff prompt) ─────────────────
  { id: 'edit_local',            category: 'edit', featureCode: 'v08_inpaint',
    label: '智能修图(局部)',     hint: '画蒙版,局部重绘',
    prompt: 'inpaint the masked area with seamless continuation, preserve unmasked regions exactly' },
  { id: 'edit_remove_bg',        category: 'edit', featureCode: 'v08_inpaint',
    label: '去除背景',            hint: '保留主体,背景透明',
    prompt: 'remove the background completely, output the product on a clean transparent canvas, preserve edges and shadow as needed' },
  { id: 'edit_remove_watermark', category: 'edit', featureCode: 'v08_inpaint',
    label: '去水印',              hint: '抹掉 logo/署名/水印',
    prompt: 'remove the watermark / logo / text overlay from the image, reconstruct the underlying pixels seamlessly' },
  { id: 'edit_outpaint',         category: 'edit', featureCode: 'v08_inpaint',
    label: '智能扩图',            hint: 'outpaint 向外延展画面',
    prompt: 'outpaint the image outward by 30% on all sides, extend the scene naturally with consistent lighting and texture' },
  { id: 'edit_restore_old',      category: 'edit', featureCode: 'v08_inpaint',
    label: '老照片修复',          hint: '划痕/褪色/模糊修复',
    prompt: 'restore the old photo: remove scratches, fix faded colors, denoise, and gently upscale while keeping original character' },
  { id: 'edit_upscale_hd',       category: 'edit', featureCode: 'v08_inpaint',
    label: '高清化',              hint: '低清 → 高清,4K 友好',
    prompt: 'upscale the low-resolution image to high resolution, recover fine details without hallucinating false structures' },
  { id: 'edit_remove_defect',    category: 'edit', featureCode: 'v08_inpaint',
    label: '去除瑕疵',            hint: '抹掉痘痘/污渍/穿帮',
    prompt: 'remove blemishes / stains / unintended objects from the image while preserving everything else exactly' },
  { id: 'edit_color_grade',      category: 'edit', featureCode: 'v08_inpaint',
    label: '统一色调',            hint: '不同图调成同一调性',
    prompt: 're-grade the image to match brand color palette, consistent white balance and contrast across a product set' },

  // ── 🌈 风格迁移 ─────────────────────────────────────────────
  { id: 'style_oil',             category: 'style', featureCode: 'v11_text_to_image',
    label: '油画风',              hint: '厚涂油画,博物馆质感',
    prompt: 'oil painting rendition of the subject, thick visible brushstrokes, museum-grade composition, warm classical palette' },
  { id: 'style_watercolor',      category: 'style', featureCode: 'v11_text_to_image',
    label: '水彩风',              hint: '透明水彩,轻盈晕染',
    prompt: 'watercolor illustration, transparent pigment washes, light bleeding edges, soft pastel hues, hand-painted feel' },
  { id: 'style_pixel',           category: 'style', featureCode: 'v11_text_to_image',
    label: '像素风',              hint: '8/16-bit 复古像素',
    prompt: '16-bit pixel art style, limited palette, clean pixel edges, retro game aesthetic' },
  { id: 'style_3d_render',       category: 'style', featureCode: 'v11_text_to_image',
    label: '3D 渲染',             hint: 'Cinema 4D / Blender 风',
    prompt: '3D rendered with Cinema 4D / Blender, soft global illumination, brand-aligned color materials, clay/plasticine aesthetic' },
  { id: 'style_ghibli',          category: 'style', featureCode: 'v11_text_to_image',
    label: '吉卜力风',            hint: '宫崎骏温暖手绘',
    prompt: 'Studio Ghibli inspired hand-drawn animation style, warm watercolor backgrounds, soft cinematic lighting, nostalgic mood' },
  { id: 'style_film',            category: 'style', featureCode: 'v11_text_to_image',
    label: '复古胶片',            hint: '35mm 颗粒,90s 感',
    prompt: '35mm film photography aesthetic, visible grain, slight cyan-yellow shift, warm 90s lifestyle mood' },
  { id: 'style_line_art',        category: 'style', featureCode: 'v11_text_to_image',
    label: '线稿黑白',            hint: '极简线条 / 单色',
    prompt: 'minimal line art rendition, single-weight black lines on white background, no shading, editorial illustration' },
  { id: 'style_isometric',       category: 'style', featureCode: 'v11_text_to_image',
    label: '等距插画',            hint: '2.5D 等距 / Office 风',
    prompt: 'isometric 2.5D illustration, flat colors, clean geometric shapes, modern tech-product aesthetic' },
];

/** 按类别拆分 */
export function groupCatalog(catalog: NodePreset[] = NODE_CATALOG): Array<{ cat: CategoryMeta; items: NodePreset[] }> {
  const map = new Map<NodeCategory, NodePreset[]>();
  for (const p of catalog) {
    if (!map.has(p.category)) map.set(p.category, []);
    map.get(p.category)!.push(p);
  }
  return CATEGORY_ORDER
    .filter((k) => map.has(k))
    .map((k) => ({ cat: CATEGORY_META[k], items: map.get(k)! }));
}

/** 模糊搜索 */
export function searchCatalog(query: string, catalog: NodePreset[] = NODE_CATALOG): NodePreset[] {
  const q = query.trim().toLowerCase();
  if (!q) return catalog;
  return catalog.filter(
    (p) =>
      p.label.toLowerCase().includes(q) ||
      p.hint.toLowerCase().includes(q) ||
      p.featureCode.toLowerCase().includes(q) ||
      p.id.toLowerCase().includes(q) ||
      (p.prompt ?? '').toLowerCase().includes(q),
  );
}

/** id → preset 快查 */
export const PRESET_BY_ID: Map<string, NodePreset> = new Map(NODE_CATALOG.map((p) => [p.id, p]));

/** 总条数(给 UI 显示) */
export const TOTAL_PRESETS = NODE_CATALOG.length;
