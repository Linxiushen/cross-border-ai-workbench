import { Module } from '@nestjs/common';
import { CampaignService } from './campaign.service';
import { SegmentService } from './segment.service';
import { ContactService } from './contact.service';
import { EmailCampaignController, EmailTrackingController } from './email-campaign.controller';

@Module({
  controllers: [EmailCampaignController, EmailTrackingController],
  providers: [CampaignService, SegmentService, ContactService],
  exports: [CampaignService, SegmentService, ContactService],
})
export class EmailCampaignModule {}
