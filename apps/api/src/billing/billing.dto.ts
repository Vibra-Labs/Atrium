import { IsIn, IsOptional, IsString, IsUrl } from "class-validator";

export const BILLING_INTERVALS = ["month", "year"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

const urlOptions = { require_tld: false };

export class CreateCheckoutDto {
  @IsString()
  planSlug: string;

  /** Recurring plans only. Leaving it out means monthly. */
  @IsOptional()
  @IsIn(BILLING_INTERVALS)
  interval?: BillingInterval;

  @IsUrl(urlOptions)
  successUrl: string;

  @IsUrl(urlOptions)
  cancelUrl: string;
}

export class CreatePortalDto {
  @IsUrl(urlOptions)
  returnUrl: string;
}
