import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

export class SaveSsoProviderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  issuer!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  clientId!: string;

  /** Left out to keep the saved secret. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  clientSecret?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(253)
  domain!: string;
}

export class SetSsoRequirementDto {
  @IsBoolean()
  required!: boolean;
}

export class SetSsoGroupRuleDto {
  /** Empty turns the rule off. */
  @IsString()
  @MaxLength(256)
  group!: string;

  @IsString()
  @MaxLength(128)
  claim!: string;
}
