import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { FIELD_TYPES, type FieldType } from "./form-answers";

export class FormFieldDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  label!: string;

  @IsIn(FIELD_TYPES)
  type!: FieldType;

  @IsBoolean()
  required!: boolean;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(200, { each: true })
  @IsOptional()
  options?: string[];
}

/** A form's title, note and questions: shared by project forms and workspace templates. */
export class FormContentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => FormFieldDto)
  fields!: FormFieldDto[];
}

export class CreateFormDto extends FormContentDto {
  @IsString()
  @IsNotEmpty()
  projectId!: string;
}

export class SubmitFormDto {
  // Checked against the form's own questions in the service.
  @IsObject()
  answers!: Record<string, unknown>;

  /** The form's `updatedAt` when the client opened it. If the form changed since, the send is refused. */
  @IsISO8601()
  @IsOptional()
  basedOn?: string;
}
