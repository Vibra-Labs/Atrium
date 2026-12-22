import { Module } from "@nestjs/common";
import { BillingController } from "./billing.controller";
import { BillingService } from "./billing.service";
import { StripeService } from "./stripe.service";
import { WebhookController } from "./webhook.controller";
import { RedditConversionsService } from "../onboarding/reddit-conversions";

@Module({
  controllers: [BillingController, WebhookController],
  providers: [BillingService, StripeService, RedditConversionsService],
  exports: [BillingService, StripeService],
})
export class BillingModule {}
