export type EmailCampaignStatus =
  | 'draft'
  | 'scheduled'
  | 'sending'
  | 'paused'
  | 'sent'
  | 'failed';

type StatusPresentation = {
  label: string;
  tone: string;
};

const STATUS_PRESENTATION: Record<EmailCampaignStatus, StatusPresentation> = {
  draft: { label: '草稿', tone: 'bg-cream-100 text-ink-600' },
  scheduled: { label: '待发送', tone: 'bg-sky-50 text-sky-700' },
  sending: { label: '发送中', tone: 'bg-blue-50 text-blue-700' },
  paused: { label: '已暂停', tone: 'bg-amber-50 text-amber-700' },
  sent: { label: '已发送', tone: 'bg-emerald-50 text-emerald-700' },
  failed: { label: '发送失败', tone: 'bg-red-50 text-red-700' },
};

export function emailCampaignStatus(status: string): StatusPresentation {
  return STATUS_PRESENTATION[status as EmailCampaignStatus]
    ?? { label: status || '未知', tone: 'bg-cream-100 text-ink-600' };
}

export function canLaunchEmailCampaign(status: string) {
  return status === 'draft' || status === 'scheduled' || status === 'paused';
}

export function shouldPollEmailCampaigns(campaigns: readonly { status: string }[]) {
  return campaigns.some((campaign) => campaign.status === 'sending');
}
