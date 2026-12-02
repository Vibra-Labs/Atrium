import { Module } from "@nestjs/common";
import { MailModule } from "../mail/mail.module";
import { MondayDigestService } from "./monday-digest.service";
import { MondayDigestTask } from "./monday-digest.task";
import { ScheduledEmailPauseTask } from "./scheduled-email-pause.task";
import { EmailPreferencesService } from "./email-preferences.service";
import { EmailPreferencesController } from "./email-preferences.controller";

@Module({
  imports: [MailModule],
  controllers: [EmailPreferencesController],
  providers: [MondayDigestService, MondayDigestTask, ScheduledEmailPauseTask, EmailPreferencesService],
})
export class DigestModule {}
