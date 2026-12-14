import { Module } from "@nestjs/common";
import { SessionCache } from "./session-cache";

/**
 * The one SessionCache instance, shared by the session middleware and by
 * everything that revokes access (API keys, connected apps, 2FA changes).
 * Its own module so ApiKeysModule and McpAuthModule can use it without
 * importing AuthModule, which imports them.
 */
@Module({
  providers: [SessionCache],
  exports: [SessionCache],
})
export class SessionCacheModule {}
