import { Module } from "@nestjs/common";
import { SessionCacheModule } from "../auth/session-cache.module";
import { SessionsController } from "./sessions.controller";
import { SessionsService } from "./sessions.service";

@Module({
  imports: [SessionCacheModule],
  controllers: [SessionsController],
  providers: [SessionsService],
})
export class SessionsModule {}
