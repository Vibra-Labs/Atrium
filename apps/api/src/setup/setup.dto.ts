import {
  IsString,
  IsOptional,
  IsEmail,
  IsEnum,
  IsBoolean,
  IsInt,
  IsIn,
  ValidateIf,
} from "class-validator";
import { SMTP_ALLOWED_PORTS, SMTP_PORT_MESSAGE, SMTP_SECURITY_VALUES } from "@atrium/shared";
import type { SmtpSecurity } from "@atrium/shared";

export class UpdateEmailSettingsDto {
  @IsEnum(["none", "resend", "smtp"])
  provider!: "none" | "resend" | "smtp";

  @ValidateIf((o) => o.provider === "resend")
  @IsString()
  resendApiKey?: string;

  @ValidateIf((o) => o.provider === "smtp")
  @IsString()
  smtpHost?: string;

  @ValidateIf((o) => o.provider === "smtp")
  @IsInt()
  @IsIn(SMTP_ALLOWED_PORTS, { message: SMTP_PORT_MESSAGE })
  smtpPort?: number;

  @ValidateIf((o) => o.provider === "smtp")
  @IsString()
  @IsOptional()
  smtpUser?: string;

  @ValidateIf((o) => o.provider === "smtp")
  @IsString()
  @IsOptional()
  smtpPass?: string;

  @ValidateIf((o) => o.provider === "smtp")
  @IsBoolean()
  @IsOptional()
  smtpSecure?: boolean;

  @ValidateIf((o) => o.provider === "smtp")
  @IsIn(SMTP_SECURITY_VALUES)
  @IsOptional()
  smtpSecurity?: SmtpSecurity;

  @IsEmail()
  @IsOptional()
  fromEmail?: string;
}

export class TestEmailDto {
  @IsEmail()
  to!: string;
}
