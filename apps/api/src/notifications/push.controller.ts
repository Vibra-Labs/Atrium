import {
  Controller,
  Get,
  Post,
  Body,
  Req,
  UseGuards,
} from "@nestjs/common";
import { IsString, IsNotEmpty, IsDefined, ValidateNested, IsUrl, MaxLength } from "class-validator";
import { Type } from "class-transformer";
import { PushService } from "./push.service";
import { MAX_PUSH_ENDPOINT_LENGTH } from "./push-endpoint-guard";
import { AuthGuard } from "../common";
import type { AuthenticatedRequest } from "../common/types/authenticated-request";

class PushKeys {
  @IsString()
  @IsNotEmpty()
  p256dh!: string;

  @IsString()
  @IsNotEmpty()
  auth!: string;
}

class SubscribeDto {
  @IsUrl({ require_tld: false })
  @MaxLength(MAX_PUSH_ENDPOINT_LENGTH)
  endpoint!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => PushKeys)
  keys!: PushKeys;
}

class UnsubscribeDto {
  @IsUrl({ require_tld: false })
  endpoint!: string;
}

@Controller("push")
@UseGuards(AuthGuard)
export class PushController {
  constructor(private readonly pushService: PushService) {}

  @Get("vapid-key")
  async getVapidKey(@Req() req: AuthenticatedRequest) {
    const publicKey = await this.pushService.getPublicKey(req.organization.id);
    return { publicKey };
  }

  @Post("subscribe")
  async subscribe(@Body() dto: SubscribeDto, @Req() req: AuthenticatedRequest) {
    await this.pushService.subscribe(req.user.id, req.organization.id, dto);
    return { ok: true };
  }

  @Post("unsubscribe")
  async unsubscribe(@Body() dto: UnsubscribeDto, @Req() req: AuthenticatedRequest) {
    await this.pushService.unsubscribe(req.user.id, req.organization.id, dto.endpoint);
    return { ok: true };
  }
}
