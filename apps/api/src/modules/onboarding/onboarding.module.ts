import { Module } from '@nestjs/common';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { WizardController } from './wizard.controller';
import { WizardService } from './wizard.service';

@Module({
  controllers: [OnboardingController, WizardController],
  providers: [OnboardingService, WizardService],
  exports: [WizardService],
})
export class OnboardingModule {}
