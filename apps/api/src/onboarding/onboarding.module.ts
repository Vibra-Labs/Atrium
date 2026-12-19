import { PlanOffersModule } from "../plan-offers/plan-offers.module";
import { Module } from "@nestjs/common";
import { OnboardingController } from "./onboarding.controller";
import { RedditConversionsService } from "./reddit-conversions";
import { SampleProjectService } from "./sample-project";
import { AuthModule } from "../auth/auth.module";
import { BillingModule } from "../billing/billing.module";
import { MailModule } from "../mail/mail.module";

@Module({
  imports: [AuthModule, BillingModule, MailModule, PlanOffersModule],
  controllers: [OnboardingController],
  providers: [RedditConversionsService, SampleProjectService],
})
export class OnboardingModule {}
