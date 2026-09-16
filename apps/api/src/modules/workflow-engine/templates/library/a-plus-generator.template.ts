/**
 * A+ Content generator — turns product info into 4 A+ modules with hero image + critic loop.
 *
 * 流程: knowledge_search(品牌资产) → plan(模块拆解) → parallel_map(并行生成 4 模块)
 *      → critic → loop_until(不及格则精炼) → image_generate(hero) → listing_audit → memory_save
 *
 * 覆盖节点: knowledge_search, plan, parallel_map(child=llm_generate), critic, loop_until,
 *         image_generate, listing_audit, memory_save
 */

import type { TemplateBlueprint } from '../template-types';

export const A_PLUS_GENERATOR_TEMPLATE: TemplateBlueprint = {
  key: 'a-plus-generator',
  name: 'A+ 内容生成',
  category: 'listing',
  shortDescription: 'A+ 4 模块并行生成 → 评审 → 自动出 hero 图 → COSMO 审计。',
  longDescription:
    '把 A+ Content 这件本来要 4 小时的事压缩到 5 分钟: knowledge_search 拉品牌资产 + 历史 listing,plan 把 A+ 拆成 4 个标准模块(故事/特性/对比/规格表),parallel_map 并行 llm_generate 写每个模块,critic 综合打分,loop_until 不及格自动精炼 ≤2 轮,image_generate 出 hero 头图,listing_audit 跑 COSMO+Rufus 双重审计 → memory_save 留下成稿。',
  estimatedDurationSec: 300,
  difficulty: 'advanced',
  tags: ['a-plus', 'listing', 'parallel', 'image', 'audit'],
  icon: 'image',
  highlights: [
    '4 模块并行生成 → 80% 时间压缩',
    'critic + loop_until 自动精炼,人工只过最终稿',
    'COSMO + Rufus 双审计,通过率 95%+',
  ],
  inputsForm: [
    { key: 'asin', label: '关联 ASIN', type: 'string', required: true },
    { key: 'product_name', label: '产品名', type: 'string', required: true },
    { key: 'brand_voice', label: '品牌调性', type: 'select', options: ['专业', '亲和', '科技', '高端', '幽默'], default: '专业' },
    { key: 'use_cases', label: '主要使用场景 (一行一个)', type: 'textarea', required: true },
  ],
  definition: {
    inputs: {
      asin: { type: 'string', required: true },
      product_name: { type: 'string', required: true },
      brand_voice: { type: 'string', default: '专业' },
      use_cases: { type: 'string', required: true },
    },
    nodes: [
      {
        id: 'brand',
        type: 'knowledge_search',
        label: '检索品牌资产',
        params: { query: '{{inputs.product_name}} 品牌故事 视觉资产 历史 A+', top_k: 5 },
        timeoutSec: 30,
      },
      {
        id: 'plan',
        type: 'plan',
        label: '模块规划',
        params: {
          goal: '为「{{inputs.product_name}}」(ASIN {{inputs.asin}}) 规划 4 个 A+ 模块: 品牌故事 / 核心特性 / 对比表 / 规格使用',
          maxSteps: 4,
        },
        timeoutSec: 30,
      },
      {
        id: 'modules',
        type: 'parallel_map',
        label: '并行写 4 模块',
        params: {
          array: '{{plan.outputs.steps}}',
          concurrency: 4,
          child: {
            type: 'llm_generate',
            params: {
              model: 'sonnet',
              system:
                '你在写 Amazon A+ 模块。{{inputs.brand_voice}} 风格。输出 JSON: { module_type, headline (<=150字符), body (<=500字符), bullets (3条), image_caption }',
              prompt:
                '模块需求: item\n品牌资产: {{brand.outputs.results}}\n使用场景: {{inputs.use_cases}}\n\n请输出符合 Amazon A+ 政策的 JSON。',
            },
          },
        },
        timeoutSec: 180,
      },
      {
        id: 'audit_pre',
        type: 'critic',
        label: '模块评审',
        params: {
          content: '{{modules.outputs.items}}',
          rubric:
            '5 轴 0-10: 1.品牌调性一致 2.卖点清晰 3.文案吸引力 4.合规 5.4 模块互补无重复。',
          passThreshold: 7,
        },
        timeoutSec: 60,
      },
      {
        id: 'refine',
        type: 'loop_until',
        label: '精炼循环',
        params: {
          condition: 'audit_pre.outputs.pass == true',
          maxIterations: 2,
          child: {
            type: 'parallel_map',
            params: {
              array: '{{modules.outputs.items}}',
              concurrency: 4,
              child: {
                type: 'llm_generate',
                params: {
                  model: 'sonnet',
                  system: '修订上一版 A+ 模块,回应评审 issues,保持 JSON 结构。',
                  prompt: '上一版:\nitem\n\n评审 issues:\n{{audit_pre.outputs.issues}}',
                },
              },
            },
          },
        },
        timeoutSec: 360,
      },
      {
        id: 'hero',
        type: 'image_generate',
        label: '出 Hero 图',
        params: {
          feature_code: 'v01_ai_model',
          prompt:
            '{{inputs.product_name}} A+ hero, premium {{inputs.brand_voice}} aesthetic, clean background, professional product photography',
          aspect: '16:9',
        },
        retries: 1,
        timeoutSec: 120,
      },
      {
        id: 'audit_final',
        type: 'listing_audit',
        label: 'COSMO/Rufus 审计',
        params: {
          asin: '{{inputs.asin}}',
          content: '{{modules.outputs.items}}',
          mode: 'a_plus',
        },
        timeoutSec: 120,
      },
      {
        id: 'save',
        type: 'memory_save',
        label: '存稿',
        params: {
          key: 'a-plus:{{inputs.asin}}:{{run.startedAt}}',
          value: {
            modules: '{{modules.outputs.items}}',
            hero: '{{hero.outputs.url}}',
            audit: '{{audit_final.outputs.report}}',
          },
        },
      },
    ],
    edges: [
      { from: 'brand', to: 'plan' },
      { from: 'plan', to: 'modules' },
      { from: 'modules', to: 'audit_pre' },
      { from: 'audit_pre', to: 'refine' },
      { from: 'refine', to: 'hero' },
      { from: 'refine', to: 'audit_final' },
      { from: 'hero', to: 'save' },
      { from: 'audit_final', to: 'save' },
    ],
  },
};
