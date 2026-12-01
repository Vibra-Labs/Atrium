import { BadRequestException } from "@nestjs/common";
import { firstPeriodAfter, issueDateOn, nextIssueDate, type Recurrence } from "./recurrence";

interface RepeatSchedule {
  nextIssueAt: Date;
  recurrenceDay: number;
}

interface NotRepeating {
  recurrence: null;
  nextIssueAt: null;
  recurrenceDay: null;
  autoSend: false;
}

export const NOT_REPEATING: NotRepeating = { recurrence: null, nextIssueAt: null, recurrenceDay: null, autoSend: false };

export type RepeatFields = NotRepeating | ({ recurrence: Recurrence; autoSend: boolean } & RepeatSchedule);

/** The parts of a saved invoice that decide how its repeat can change. */
export interface RepeatingInvoice {
  type: string;
  projectId: string | null;
  status: string;
  recurrence: string | null;
  nextIssueAt: Date | null;
  recurrenceDay: number | null;
}

/** The repeat-related parts of a create or update request. */
export interface RepeatRequest {
  status?: string;
  projectId?: string;
  recurrence?: Recurrence | null;
  nextIssueOn?: string;
  autoSend?: boolean;
}

/** Today's date (YYYY-MM-DD) in the workspace's timezone, looked up only when needed. */
export type WorkspaceToday = () => Promise<string>;

const AUTO_SEND_NEEDS_PROJECT: string = "Only an invoice on a project can send itself";
const AUTO_SEND_NEEDS_REPEAT: string = "Only a repeating invoice can send itself";

/**
 * When the next invoice is issued, and the day of the month later ones keep to.
 * Without a chosen day it's one period after `today` (the workspace's date), keeping
 * today's day of the month so a schedule started on the 31st stays at month-end.
 * A chosen day must be after today: the invoice being saved already covers today,
 * so another one then would bill the client twice.
 */
function repeatSchedule(recurrence: Recurrence, nextIssueOn: string | undefined, today: string): RepeatSchedule {
  if (nextIssueOn === undefined) {
    const start: Date = issueDateOn(today);
    return { nextIssueAt: nextIssueDate(start, recurrence), recurrenceDay: start.getUTCDate() };
  }
  const nextIssueAt: Date = issueDateOn(nextIssueOn);
  if (Number.isNaN(nextIssueAt.getTime()) || nextIssueOn.slice(0, 10) <= today) {
    throw new BadRequestException("The next invoice has to be after today");
  }
  return { nextIssueAt, recurrenceDay: nextIssueAt.getUTCDate() };
}

function autoSendField(dto: RepeatRequest): { autoSend?: boolean } {
  return dto.autoSend === undefined ? {} : { autoSend: dto.autoSend };
}

/** The repeat fields for a new invoice. */
export async function newRepeat(dto: RepeatRequest, today: WorkspaceToday): Promise<RepeatFields> {
  if (dto.autoSend && !dto.recurrence) throw new BadRequestException(AUTO_SEND_NEEDS_REPEAT);
  if (dto.autoSend && !dto.projectId) throw new BadRequestException(AUTO_SEND_NEEDS_PROJECT);
  if (!dto.recurrence) return NOT_REPEATING;
  return {
    recurrence: dto.recurrence,
    ...repeatSchedule(dto.recurrence, dto.nextIssueOn, await today()),
    autoSend: dto.autoSend ?? false,
  };
}

/**
 * The repeat fields to save when an invoice is updated:
 * - removing the repeat or cancelling the invoice stops it;
 * - a new repeat or a chosen next day reschedules it (saving the same repeat again doesn't,
 *   so no period is skipped);
 * - sending a repeating draft after its next date has passed moves the schedule to the
 *   first period after now, rather than issuing the backlog;
 * - otherwise only automatic sending can change.
 */
export async function repeatChanges(
  invoice: RepeatingInvoice,
  dto: RepeatRequest,
  today: WorkspaceToday,
  now: Date,
): Promise<Partial<RepeatFields>> {
  if ((dto.recurrence || dto.nextIssueOn) && invoice.type !== "itemized") {
    throw new BadRequestException("Only itemized invoices can repeat");
  }
  if (dto.autoSend && !invoice.projectId) throw new BadRequestException(AUTO_SEND_NEEDS_PROJECT);

  if (dto.recurrence === null || dto.status === "cancelled") {
    if (dto.autoSend) throw new BadRequestException(AUTO_SEND_NEEDS_REPEAT);
    return NOT_REPEATING;
  }

  const recurrence: Recurrence | null = dto.recurrence ?? (invoice.recurrence as Recurrence | null);
  if (!recurrence) {
    if (dto.nextIssueOn) throw new BadRequestException("This invoice doesn't repeat");
    if (dto.autoSend) throw new BadRequestException(AUTO_SEND_NEEDS_REPEAT);
    return autoSendField(dto);
  }

  if ((dto.recurrence && dto.recurrence !== invoice.recurrence) || dto.nextIssueOn) {
    return { recurrence, ...repeatSchedule(recurrence, dto.nextIssueOn, await today()), ...autoSendField(dto) };
  }

  const sendingNow: boolean = dto.status === "sent" && invoice.status !== "sent";
  if (sendingNow && invoice.nextIssueAt && invoice.nextIssueAt <= now) {
    const day: number = invoice.recurrenceDay ?? invoice.nextIssueAt.getUTCDate();
    return { nextIssueAt: firstPeriodAfter(invoice.nextIssueAt, recurrence, day, now), ...autoSendField(dto) };
  }
  return autoSendField(dto);
}
