import { Module } from "@nestjs/common";
import { MailModule } from "../mail/mail.module";
import { GettingStartedController } from "./getting-started.controller";
import { InviteNudgeTask } from "./invite-nudge.task";

@Module({
  imports: [MailModule],
  controllers: [GettingStartedController],
  providers: [InviteNudgeTask],
})
export class GettingStartedModule {}
