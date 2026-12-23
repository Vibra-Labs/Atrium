import { IsIn, IsString, IsEmail, IsOptional, IsUUID, MinLength, MaxLength, Matches, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { BILLING_INTERVALS, type BillingInterval } from "../billing/billing.dto";

/** Must match MAX_ATTRIBUTION_LENGTH in apps/web/src/lib/signup-attribution.ts. */
const MAX_ATTRIBUTION_LENGTH = 200;

/**
 * Where a signup came from, as the web app read it from the signup URL.
 * Every key is declared so the global whitelist pipe rejects anything else.
 */
export class SignupAttributionDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  utm_source?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  utm_medium?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  utm_campaign?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  utm_term?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  utm_content?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  ref?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  src?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  campaign?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  rdt_cid?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  plan?: string;

  /** The origin of the external site the visitor arrived from. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_ATTRIBUTION_LENGTH)
  referrer?: string;
}

export class SignupDto {
  @IsString()
  @MinLength(1)
  name: string;

  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8, { message: "Password must be at least 8 characters" })
  @MaxLength(128)
  @Matches(/[A-Z]/, { message: "Password must contain at least one uppercase letter" })
  @Matches(/[a-z]/, { message: "Password must contain at least one lowercase letter" })
  @Matches(/[0-9]/, { message: "Password must contain at least one number" })
  @Matches(/[^A-Za-z0-9]/, { message: "Password must contain at least one special character" })
  password: string;

  @IsString()
  @MinLength(1)
  orgName: string;

  @IsOptional()
  @IsString()
  planSlug?: string;

  /** With planSlug: how often to bill. Leaving it out means monthly. */
  @IsOptional()
  @IsIn(BILLING_INTERVALS)
  interval?: BillingInterval;

  @IsOptional()
  @ValidateNested()
  @Type(() => SignupAttributionDto)
  attribution?: SignupAttributionDto;

  /**
   * A random id the browser also gives the Reddit pixel, so Reddit counts a
   * signup reported by both once. A UUID only, so it can carry nothing else.
   */
  @IsOptional()
  @IsUUID()
  conversionId?: string;
}

/** "Name your workspace", for someone who signed in with Google and has none. */
export class CreateWorkspaceDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  orgName: string;

  @IsOptional()
  @IsString()
  planSlug?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SignupAttributionDto)
  attribution?: SignupAttributionDto;

  /** As on SignupDto: a random UUID the browser also gives the Reddit pixel. */
  @IsOptional()
  @IsUUID()
  conversionId?: string;
}
