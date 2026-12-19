import { IsString, IsOptional, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, MaxLength, Min } from "class-validator";
import { Transform } from "class-transformer";
import { PaginationQueryDto } from "../common";

const trim = ({ value }: { value: unknown }): unknown => (typeof value === "string" ? value.trim() : value);

export class CreateProjectDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  status?: string;

  @IsDateString()
  @IsOptional()
  startDate?: string;

  @IsDateString()
  @IsOptional()
  endDate?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  clientUserIds?: string[];

  /** Creates it as a potential contract: work that isn't signed yet. */
  @IsBoolean()
  @IsOptional()
  potential?: boolean;

  /** With `potential`: the pipeline to start in. Defaults to the workspace's first one. */
  @IsString()
  @MaxLength(64)
  @IsOptional()
  pipelineId?: string;
}

export class ClientProjectListQueryDto extends PaginationQueryDto {
  @IsString()
  @IsOptional()
  @MaxLength(200)
  search?: string;
}

export class ProjectListQueryDto extends ClientProjectListQueryDto {
  @IsString()
  @IsOptional()
  @MaxLength(100)
  status?: string;

  @IsString()
  @IsOptional()
  archived?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  labels?: string;

  /** "only": open potential contracts. "exclude": signed work only. */
  @IsOptional()
  @IsIn(["only", "exclude"])
  pursuit?: "only" | "exclude";
}

export class DuplicateProjectDto {
  @IsString()
  @MaxLength(255)
  name!: string;

  @IsBoolean()
  @IsOptional()
  includeTasks?: boolean;

  @IsBoolean()
  @IsOptional()
  includeClients?: boolean;
}

export class UpdateProjectDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(255)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  status?: string;

  @IsDateString()
  @IsOptional()
  startDate?: string | null;

  @IsDateString()
  @IsOptional()
  endDate?: string | null;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  clientUserIds?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  hourlyRateCents?: number | null;
}
