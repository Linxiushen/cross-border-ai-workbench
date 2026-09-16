import { Module } from '@nestjs/common';
import { AmazonSpApiController } from './amazon-sp-api.controller';
import { SpApiClient } from './sp-api-client.service';
import { AmazonOrdersSyncService } from './orders-sync.service';
import { AmazonInventorySyncService } from './inventory-sync.service';
import { AmazonAdsSyncService } from './ads-sync.service';
import { AmazonReportsService } from './reports.service';

@Module({
  controllers: [AmazonSpApiController],
  providers: [SpApiClient, AmazonOrdersSyncService, AmazonInventorySyncService, AmazonAdsSyncService, AmazonReportsService],
  exports: [SpApiClient, AmazonOrdersSyncService, AmazonInventorySyncService, AmazonAdsSyncService, AmazonReportsService],
})
export class AmazonSpApiModule {}
