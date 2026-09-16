import { Module } from '@nestjs/common';
import { BrandingController } from './branding.controller';
import { BrandingSelfController } from './branding-self.controller';

@Module({
  controllers: [BrandingController, BrandingSelfController],
})
export class BrandingModule {}
