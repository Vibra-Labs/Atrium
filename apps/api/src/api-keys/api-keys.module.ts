import { Module } from "@nestjs/common";
import { ApiKeysController } from "./api-keys.controller";
import { ApiKeysService } from "./api-keys.service";
import { MailModule } from "../mail/mail.module";
import { SessionCacheModule } from "../auth/session-cache.module";

@Module({
  imports: [MailModule, SessionCacheModule],
  controllers: [ApiKeysController],
  providers: [ApiKeysService],
  exports: [ApiKeysService],
})
export class ApiKeysModule {}
