import { Type } from "class-transformer";
import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ValidateNested,
  ValidateIf,
  IsIn,
  IsDateString,
  IsBoolean,
  MaxLength,
} from "class-validator";
import { PaginationQueryDto } from "../common";
import { RECURRENCES, type Recurrence } from "./recurrence";

export class LineItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  description!: string;

  @IsInt()
  @Min(1)
  quantity!: number;

  @IsInt()
  @Min(0)
  unitPrice!: number;
}

export class CreateInvoiceDto {
  @IsString()
  @IsOptional()
  projectId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => LineItemDto)
  lineItems!: LineItemDto[];

  @IsDateString()
  @IsOptional()
  dueDate?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  notes?: string;

  // Issue a new invoice with the same items every period until cleared.
  @IsIn(RECURRENCES)
  @IsOptional()
  recurrence?: Recurrence;

  // Day the next invoice is issued (YYYY-MM-DD), after today; default one period from today.
  @IsDateString()
  @IsOptional()
  nextIssueOn?: string;

  // Send each new invoice to the client instead of leaving it as a draft.
  @IsBoolean()
  @IsOptional()
  autoSend?: boolean;
}

export class UpdateInvoiceDto {
  @IsString()
  @IsOptional()
  @IsIn(["draft", "sent", "paid", "overdue", "cancelled"])
  status?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => LineItemDto)
  @IsOptional()
  lineItems?: LineItemDto[];

  @ValidateIf((o) => o.dueDate !== null)
  @IsDateString()
  @IsOptional()
  dueDate?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  notes?: string;

  // Only honoured when the invoice transitions to paid.
  @IsDateString()
  @IsOptional()
  paidAt?: string;

  // null stops the invoice repeating; omit to leave the schedule alone.
  @ValidateIf((o: UpdateInvoiceDto) => o.recurrence !== null)
  @IsIn(RECURRENCES)
  @IsOptional()
  recurrence?: Recurrence | null;

  // Day the next invoice is issued (YYYY-MM-DD), after today; default one period from today.
  @IsDateString()
  @IsOptional()
  nextIssueOn?: string;

  // Send each new invoice to the client instead of leaving it as a draft.
  @IsBoolean()
  @IsOptional()
  autoSend?: boolean;
}

export class CreateUploadedInvoiceDto {
  @IsString()
  @IsOptional()
  projectId?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  amount!: number;

  @IsDateString()
  @IsOptional()
  dueDate?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  notes?: string;
}

export class MineInvoiceQueryDto extends PaginationQueryDto {
  @IsString()
  @IsOptional()
  projectId?: string;
}

export class InvoiceListQueryDto extends PaginationQueryDto {
  @IsString()
  @IsOptional()
  projectId?: string;

  @IsString()
  @IsOptional()
  @IsIn(["draft", "sent", "paid", "overdue", "cancelled"])
  status?: string;
}
