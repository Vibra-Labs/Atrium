import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Prisma, ProjectForm } from "@atrium/database";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { ActivityService } from "../activity/activity.service";
import { assertProjectAccess } from "../common/helpers/assert-project-access";
import { changedQuestions, fileAnswerIds, formTitle, normalizeFields, validateAnswers, type FormField } from "./form-answers";
import type { CreateFormDto } from "./forms.dto";

interface AnswerFile {
  id: string;
  filename: string;
}

/** A form with the files its file questions were answered with, so they can be listed and downloaded. */
export type FormWithFiles = ProjectForm & {
  files: AnswerFile[];
  /** How many versions of the answers were saved: more than one means the client changed them. */
  revisionCount: number;
};

export interface FormRevision {
  id: string;
  answers: Record<string, string>;
  savedAt: Date;
  /** Null once the person's account is gone. */
  savedBy: { id: string; name: string } | null;
}

/** Every set of answers a form was given, oldest first, for the team. */
export interface FormRevisions {
  revisions: FormRevision[];
  files: AnswerFile[];
}

/** How many versions the history shows: the newest ones. */
const MAX_REVISIONS: number = 100;
/** The timeline names changed questions; past this it's cut short. */
const MAX_DETAIL_LENGTH: number = 300;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

@Injectable()
export class FormsService {
  private readonly logger: Logger = new Logger(FormsService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private activity: ActivityService,
  ) {}

  async create(dto: CreateFormDto, orgId: string, userId: string): Promise<ProjectForm> {
    const project: { archivedAt: Date | null; pursuit: { outcome: string } | null } | null =
      await this.prisma.project.findFirst({
        where: { id: dto.projectId, organizationId: orgId },
        select: { archivedAt: true, pursuit: { select: { outcome: true } } },
      });
    if (!project) throw new NotFoundException("Project not found");
    // Either way the form would email clients about a project they can't act on.
    if (project.archivedAt) throw new BadRequestException("This project is archived");
    if (project.pursuit && project.pursuit.outcome !== "won") {
      throw new BadRequestException("This is a potential contract. Mark it won before sending forms");
    }

    const fields: FormField[] = normalizeFields(dto.fields);

    const form: ProjectForm = await this.prisma.projectForm.create({
      data: {
        title: formTitle(dto.title),
        description: dto.description?.trim() || null,
        projectId: dto.projectId,
        organizationId: orgId,
        createdById: userId,
        fields: fields as unknown as Prisma.InputJsonValue,
      },
    });
    this.notifications.notifyFormRequested(form.id);
    return form;
  }

  /** The team's view of a project's forms, answers included. */
  async findForProject(projectId: string, orgId: string): Promise<FormWithFiles[]> {
    const rows: (ProjectForm & { _count?: { revisions: number } })[] = await this.prisma.projectForm.findMany({
      where: { projectId, organizationId: orgId },
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { revisions: true } } },
    });
    const forms: (ProjectForm & { revisionCount: number })[] = rows.map(({ _count, ...form }) => ({
      ...form,
      revisionCount: _count?.revisions ?? 0,
    }));
    const idsByForm: Map<string, string[]> = new Map(
      forms.map((f: ProjectForm) => [
        f.id,
        fileAnswerIds(f.fields as unknown as FormField[], (f.answers ?? {}) as Record<string, string>),
      ]),
    );
    const allIds: string[] = [...idsByForm.values()].flat();
    // A file deleted from the Files tab simply drops out; the form shows it as removed.
    const files: AnswerFile[] =
      allIds.length === 0
        ? []
        : await this.prisma.file.findMany({
            where: { id: { in: allIds }, projectId, organizationId: orgId },
            select: { id: true, filename: true },
          });
    return forms.map((f: ProjectForm & { revisionCount: number }) => {
      const ids: string[] = idsByForm.get(f.id) ?? [];
      return { ...f, files: files.filter((file: AnswerFile) => ids.includes(file.id)) };
    });
  }

  /** A client's view: only projects they're on. */
  async findMine(projectId: string, userId: string, role: string, orgId: string): Promise<FormWithFiles[]> {
    await assertProjectAccess(this.prisma, projectId, userId, role, orgId);
    return this.findForProject(projectId, orgId);
  }

  async submit(
    formId: string,
    answers: Record<string, unknown>,
    userId: string,
    role: string,
    orgId: string,
  ): Promise<{ submitted: true }> {
    const form: ProjectForm | null = await this.prisma.projectForm.findFirst({
      where: { id: formId, organizationId: orgId },
    });
    if (!form) throw new NotFoundException("Form not found");
    // The team can see a client's form in the portal preview; answering it would lock it.
    if (role !== "member") throw new ForbiddenException("Only clients can answer forms");
    await assertProjectAccess(this.prisma, form.projectId, userId, role, orgId);

    const fields: FormField[] = form.fields as unknown as FormField[];
    const cleaned: Record<string, string> = validateAnswers(fields, answers);
    const previous: Record<string, string> = (form.answers ?? {}) as Record<string, string>;
    await this.assertOwnUploads(fields, cleaned, previous, form.projectId, userId, orgId);

    // An archived project's answers are a closed record: no first answers, no edits.
    await this.assertNotArchived(form.projectId, orgId);
    const edited: boolean = form.submittedAt !== null;
    if (edited) {
      const changed: string[] = changedQuestions(fields, previous, cleaned);
      // Saving without changing anything would only add noise to the history and the timeline.
      if (changed.length === 0) return { submitted: true };
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient): Promise<void> => {
        const kept: number = await tx.formAnswerRevision.count({ where: { formId } });
        if (kept === 0) {
          // Answered before history was kept: record the original answers first, as they were sent.
          await tx.formAnswerRevision.create({
            data: {
              formId,
              organizationId: orgId,
              answers: previous,
              savedById: form.submittedById ?? userId,
              createdAt: form.submittedAt ?? undefined,
            },
          });
        }
        await this.saveAnswers(tx, formId, orgId, cleaned, userId);
        await this.recordRevision(tx, formId, orgId, cleaned, userId);
      });
      this.logActivity(form, userId, changed);
    } else {
      const claimed: boolean = await this.prisma.$transaction(async (tx: Prisma.TransactionClient): Promise<boolean> => {
        // Claim on submittedAt so only the first send tells the team "answered".
        const { count }: { count: number } = await tx.projectForm.updateMany({
          where: { id: formId, organizationId: orgId, submittedAt: null },
          data: { answers: cleaned, submittedAt: new Date(), submittedById: userId },
        });
        if (count === 0) {
          // Sent twice at once (a double click or a second tab). The team was already told.
          const stored: { answers: Prisma.JsonValue } | null = await tx.projectForm.findFirst({
            where: { id: formId, organizationId: orgId },
            select: { answers: true },
          });
          if (!stored) throw new NotFoundException("This form was deleted");
          const storedAnswers: Record<string, string> = (stored.answers ?? {}) as Record<string, string>;
          // The same answers again would add a version that looks like an edit.
          if (changedQuestions(fields, storedAnswers, cleaned).length === 0) return false;
          await this.saveAnswers(tx, formId, orgId, cleaned, userId);
        }
        await this.recordRevision(tx, formId, orgId, cleaned, userId);
        return count > 0;
      });
      if (!claimed) return { submitted: true };
      this.logActivity(form, userId, null);
    }

    // The answers are saved; a failed name lookup mustn't make the client think they weren't.
    const clientName: string = await this.prisma.user
      .findUnique({ where: { id: userId }, select: { name: true } })
      .then((user: { name: string } | null) => user?.name ?? "A client")
      .catch((err: unknown) => {
        this.logger.error(`Failed to look up the client who answered form ${formId}`, err);
        return "A client";
      });
    this.notifications.notifyFormSubmitted(form.projectId, orgId, form.title, clientName, edited);
    return { submitted: true };
  }

  /** Replaces a form's answers. The form may have been deleted since the client opened it. */
  private async saveAnswers(
    tx: Prisma.TransactionClient,
    formId: string,
    orgId: string,
    answers: Record<string, string>,
    userId: string,
  ): Promise<void> {
    const { count }: { count: number } = await tx.projectForm.updateMany({
      where: { id: formId, organizationId: orgId },
      data: { answers, submittedById: userId },
    });
    if (count === 0) throw new NotFoundException("This form was deleted");
  }

  private async recordRevision(
    tx: Prisma.TransactionClient,
    formId: string,
    orgId: string,
    answers: Record<string, string>,
    userId: string,
  ): Promise<void> {
    await tx.formAnswerRevision.create({ data: { formId, organizationId: orgId, answers, savedById: userId } });
  }

  /** Puts the answers on the project's timeline. `changed` is null for the first answers. */
  private logActivity(form: ProjectForm, userId: string, changed: string[] | null): void {
    const detail: string | undefined = changed ? truncate(changed.join(", "), MAX_DETAIL_LENGTH) : undefined;
    this.activity
      .create({
        type: changed ? "form_edited" : "form_answered",
        action: changed ? "changed_answers" : "answered",
        actorId: userId,
        targetId: form.id,
        targetTitle: form.title,
        ...(detail ? { detail } : {}),
        projectId: form.projectId,
        organizationId: form.organizationId,
      })
      .catch((err: unknown) => this.logger.error(`Failed to log form ${form.id} on the project timeline`, err));
  }

  /** Every set of answers the form was given, oldest first, with who saved each. */
  async revisions(formId: string, orgId: string): Promise<FormRevisions> {
    const form: { projectId: string; fields: Prisma.JsonValue } | null = await this.prisma.projectForm.findFirst({
      where: { id: formId, organizationId: orgId },
      select: { projectId: true, fields: true },
    });
    if (!form) throw new NotFoundException("Form not found");

    const rows: { id: string; answers: Prisma.JsonValue; savedById: string; createdAt: Date }[] =
      await this.prisma.formAnswerRevision.findMany({
        where: { formId, organizationId: orgId },
        orderBy: { createdAt: "desc" },
        take: MAX_REVISIONS,
        select: { id: true, answers: true, savedById: true, createdAt: true },
      });
    rows.reverse();

    const fields: FormField[] = form.fields as unknown as FormField[];
    const userIds: string[] = [...new Set(rows.map((r) => r.savedById))];
    const fileIds: string[] = [
      ...new Set(rows.flatMap((r) => fileAnswerIds(fields, r.answers as unknown as Record<string, string>))),
    ];
    const [users, files]: [{ id: string; name: string }[], AnswerFile[]] = await Promise.all([
      userIds.length === 0
        ? Promise.resolve([])
        : this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
      fileIds.length === 0
        ? Promise.resolve([])
        : this.prisma.file.findMany({
            where: { id: { in: fileIds }, projectId: form.projectId, organizationId: orgId },
            select: { id: true, filename: true },
          }),
    ]);
    const byId: Map<string, { id: string; name: string }> = new Map(users.map((u) => [u.id, u]));
    return {
      revisions: rows.map((r) => ({
        id: r.id,
        answers: r.answers as unknown as Record<string, string>,
        savedAt: r.createdAt,
        savedBy: byId.get(r.savedById) ?? null,
      })),
      files,
    };
  }

  private async assertNotArchived(projectId: string, orgId: string): Promise<void> {
    const project: { archivedAt: Date | null } | null = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId: orgId },
      select: { archivedAt: true },
    });
    if (project?.archivedAt) throw new BadRequestException("This project is archived");
  }

  /**
   * A new file answer must be a file this client uploaded to this project, not any id they know.
   * Files already in the saved answers are kept, whichever client on the project uploaded them.
   */
  private async assertOwnUploads(
    fields: FormField[],
    answers: Record<string, string>,
    previous: Record<string, string>,
    projectId: string,
    userId: string,
    orgId: string,
  ): Promise<void> {
    const kept: Set<string> = new Set(fileAnswerIds(fields, previous));
    const ids: string[] = fileAnswerIds(fields, answers).filter((id: string) => !kept.has(id));
    if (ids.length === 0) return;
    const found: { id: string }[] = await this.prisma.file.findMany({
      where: { id: { in: ids }, projectId, organizationId: orgId, uploadedById: userId },
      select: { id: true },
    });
    const foundIds: Set<string> = new Set(found.map((f: { id: string }) => f.id));
    const bad: FormField | undefined = fields.find(
      (f: FormField) => f.type === "file" && ids.includes(answers[f.id]) && !foundIds.has(answers[f.id]),
    );
    if (bad) throw new BadRequestException(`"${bad.label}" must be a file you uploaded`);
  }

  async remove(id: string, orgId: string): Promise<void> {
    const { count }: { count: number } = await this.prisma.projectForm.deleteMany({ where: { id, organizationId: orgId } });
    if (count === 0) throw new NotFoundException("Form not found");
  }
}
