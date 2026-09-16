/**
 * Skills 库 —— 代码定义的技能目录（版本可控，便于"之后补内容"）。
 *
 * 一个 skill = 一段可复用的指令（instructions，作为 system prompt）+ 可选工具白名单。
 * 运行时：把 instructions 当 system、用户输入当 user message，跑一个有界的 agent 回合
 * （可调白名单内的 MCP 工具），返回最终结果。
 *
 * 现在先预留 20 个槽位（status='reserved'，instructions 为空）。等用户给具体 skill 时，
 * 只需在这里把对应槽位的 name/description/category/instructions/tools 填上、status 改 'active' 即可，
 * 全链路（列表/详情/运行/计费）立即生效，无需改其它代码、无需迁移。
 */

export type SkillStatus = 'reserved' | 'active';

export interface SkillDef {
  /** 稳定 id，用于 URL 与运行；填充真实技能时保持不变以免链接失效 */
  key: string;
  name: string;
  description: string;
  /** 展示用分类标签 */
  category: string;
  /** 分类机器 key（用于前端分组/筛选） */
  categoryKey: string;
  icon: string;
  status: SkillStatus;
  /** 技能正文（system prompt）。reserved 槽位为空。 */
  instructions: string;
  /** 输入框占位提示 */
  inputHint?: string;
  /** 允许调用的 MCP 工具名（空=纯文本技能，不调工具） */
  tools?: string[];
  /** 模型覆盖（默认走 env 的主模型） */
  model?: string;
  /** 估算积分（缺省按 token/工具数估） */
  estCredits?: number;
}

const CATEGORIES: Array<{ key: string; label: string; icon: string }> = [
  { key: 'research', label: '选品 & 调研', icon: '🔍' },
  { key: 'content', label: 'Listing & 内容', icon: '📝' },
  { key: 'ads', label: '广告 & 流量', icon: '📣' },
  { key: 'ops', label: '运营 & 客服', icon: '🎧' },
  { key: 'analytics', label: '数据 & 分析', icon: '📊' },
];

/** 20 个预留槽位 = 5 分类 × 4。填充真实技能时改这里即可。 */
export const SKILLS: SkillDef[] = (() => {
  const out: SkillDef[] = [];
  CATEGORIES.forEach((c, ci) => {
    for (let i = 1; i <= 4; i++) {
      const n = ci * 4 + i;
      const id = String(n).padStart(2, '0');
      out.push({
        key: `skill_${id}`,
        name: `预留技能 ${id}`,
        description: '（预留技能位，待配置内容）',
        category: c.label,
        categoryKey: c.key,
        icon: c.icon,
        status: 'reserved',
        instructions: '',
        inputHint: '输入要处理的内容…',
        tools: [],
      });
    }
  });
  return out;
})();

export function listSkills(): SkillDef[] {
  return SKILLS;
}

export function getSkill(key: string): SkillDef | undefined {
  return SKILLS.find((s) => s.key === key);
}

/** 对外公开的精简形状（不暴露 instructions 原文）。 */
export function toPublicSkill(s: SkillDef) {
  return {
    key: s.key,
    name: s.name,
    description: s.description,
    category: s.category,
    categoryKey: s.categoryKey,
    icon: s.icon,
    status: s.status,
    inputHint: s.inputHint ?? '',
    hasTools: !!(s.tools && s.tools.length),
  };
}
