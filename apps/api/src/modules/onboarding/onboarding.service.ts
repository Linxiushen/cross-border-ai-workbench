import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

export interface OnboardingStep {
  id: string;
  title: string;
  description: string;
  done: boolean;
  cta?: { label: string; href: string };
}

/**
 * OnboardingService — 检测 tenant 完成度。
 * 不用单独的表：每个 step 的 "done" 都从已有数据推导（事实即真相），
 * 这样新增/删除 step 不需要 migrate，删数据也能正确回退状态。
 */
@Injectable()
export class OnboardingService {
  constructor(private readonly prisma: PrismaService) {}

  async progress(tenantId: string, userId: string): Promise<{ percent: number; steps: OnboardingStep[] }> {
    const [memCount, msgCount, paidCount, sellerCount, brandSet] = await Promise.all([
      this.prisma.userMemory.count({ where: { tenantId } }),
      this.prisma.message.count({ where: { conversation: { tenantId }, role: 'user' } }),
      this.prisma.paymentOrder.count({ where: { tenantId, status: 'paid' } }),
      this.prisma.sellerAccount.count({ where: { tenantId } }),
      this.prisma.tenantTheme.count({ where: { tenantId } }),
    ]);

    const steps: OnboardingStep[] = [
      {
        id: 'first_chat',
        title: '发出第一条对话',
        description: '在 Chat 输入"做无线耳机选品"试试',
        done: msgCount > 0,
        cta: { label: '去 Chat', href: '/chat' },
      },
      {
        id: 'save_memory',
        title: '保存品牌名到长期记忆',
        description: '让 Neptune 跨对话记住你的品牌、市场偏好',
        done: memCount > 0,
        cta: { label: '管理记忆', href: '/settings/memory' },
      },
      {
        id: 'connect_seller',
        title: '绑定 Amazon / TikTok Shop 店铺',
        description: '让 Agent 读真实店铺数据',
        done: sellerCount > 0,
        cta: { label: '去集成', href: '/settings/integrations' },
      },
      {
        id: 'customize_brand',
        title: '自定义你的品牌',
        description: '白标功能：改 logo、配色、自定义域名',
        done: brandSet > 0,
        cta: { label: '品牌定制', href: '/settings/branding' },
      },
      {
        id: 'first_purchase',
        title: '完成首次充值',
        description: '获得更高积分上限和优先级队列',
        done: paidCount > 0,
        cta: { label: '查看套餐', href: '/settings/billing' },
      },
    ];

    const doneCount = steps.filter((s) => s.done).length;
    return { percent: Math.round((doneCount / steps.length) * 100), steps };
  }
}
