import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Prisma, ProjectForm } from "@atrium/database";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { ActivityService } from "../activity/activity.service";
import { FilesService } from "../files/files.service";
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
  /** True when older versions were left out: the first revision is then only there to compare against. */
  truncated: boolean;
}

/** What a save did: `changed` names the edited questions, or is null for the first answers. */
interface SavedAnswers {
  changed: string[] | null;
}

/** How many edits the history shows: the newest ones. */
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
    private files: FilesService,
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
    /** The form's `updatedAt` the client started from. Older portal tabs don't send it. */
    basedOn?: string,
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
    // An archived project's answers are a closed record: no first answers, no edits.
    await this.assertNotArchived(form.projectId, orgId);

    const saved: SavedAnswers | null = await this.prisma.$transaction(
      async (tx: Prisma.TransactionClient): Promise<SavedAnswers | null> => {
        // Lock the form so answers sent at the same moment (a double click, two clients, a stale
        // tab) are saved one after the other, each compared against what the last one left.
        const locked: { id: string }[] = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "project_form" WHERE "id" = ${formId} AND "organizationId" = ${orgId} FOR UPDATE`;
        if (locked.length === 0) throw new NotFoundException("This form was deleted");
        const current: {
          answers: Prisma.JsonValue;
          submittedAt: Date | null;
          submittedById: string | null;
          updatedAt: Date;
        } | null = await tx.projectForm.findFirst({
          where: { id: formId, organizationId: orgId },
          select: { answers: true, submittedAt: true, submittedById: true, updatedAt: true },
        });
        if (!current) throw new NotFoundException("This form was deleted");
        // Another client on the project saved answers since this one opened the form: saving now
        // would overwrite theirs without either knowing. The portal reloads and shows them.
        if (basedOn !== undefined && current.updatedAt.toISOString() !== new Date(basedOn).toISOString()) {
          throw new ConflictException(
            "These answers were changed by someone else on your project. Check them and try again",
          );
        }
        const before: Record<string, string> = (current.answers ?? {}) as Record<string, string>;
        // Checked against the locked answers, so a file another client just dropped isn't "kept".
        await this.assertFileAnswers(tx, fields, cleaned, before, form.projectId, userId, orgId);

        if (!current.submittedAt) {
          await this.saveAnswers(tx, formId, orgId, { answers: cleaned, submittedAt: new Date(), submittedById: userId });
          await this.recordRevision(tx, formId, orgId, cleaned, userId);
          return { changed: null };
        }

        const changed: string[] = changedQuestions(fields, before, cleaned);
        // The same answers again would only add noise to the history and the timeline.
        if (changed.length === 0) return null;
        const kept: number = await tx.formAnswerRevision.count({ where: { formId } });
        if (kept === 0) {
          // Answered before history was kept: record the original answers first, as they were sent.
          await tx.formAnswerRevision.create({
            data: {
              formId,
              organizationId: orgId,
              answers: before,
              savedById: current.submittedById ?? userId,
              createdAt: current.submittedAt,
            },
          });
        }
        await this.saveAnswers(tx, formId, orgId, { answers: cleaned, submittedById: userId });
        await this.recordRevision(tx, formId, orgId, cleaned, userId);
        return { changed };
      },
    );
    if (!saved) return { submitted: true };
    const edited: boolean = saved.changed !== null;
    this.logActivity(form, userId, saved.changed);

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

  /** Writes the answers. The form is locked, so it can only be missing if it was deleted. */
  private async saveAnswers(
    tx: Prisma.TransactionClient,
    formId: string,
    orgId: string,
    data: { answers: Record<string, string>; submittedById: string; submittedAt?: Date },
  ): Promise<void> {
    const { count }: { count: number } = await tx.projectForm.updateMany({
      where: { id: formId, organizationId: orgId },
      data,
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
        // One more than shown, so the oldest edit shown still has the answers before it.
        take: MAX_REVISIONS + 1,
        select: { id: true, answers: true, savedById: true, createdAt: true },
      });
    rows.reverse();

    const fields: FormField[] = form.fields as unknown as FormField[];
    type RevisionRow = (typeof rows)[number];
    const userIds: string[] = [...new Set(rows.map((r: RevisionRow) => r.savedById))];
    const fileIds: string[] = [
      ...new Set(rows.flatMap((r: RevisionRow) => fileAnswerIds(fields, r.answers as unknown as Record<string, string>))),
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
    const byId: Map<string, { id: string; name: string }> = new Map(
      users.map((u: { id: string; name: string }) => [u.id, u]),
    );
    return {
      revisions: rows.map((r: RevisionRow) => ({
        id: r.id,
        answers: r.answers as unknown as Record<string, string>,
        savedAt: r.createdAt,
        savedBy: byId.get(r.savedById) ?? null,
      })),
      files,
      truncated: rows.length > MAX_REVISIONS,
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
   * File answers must point at files still on the project. A new one must be this client's own
   * upload; one kept from the saved answers may be another client's on the same project.
   */
  private async assertFileAnswers(
    tx: Prisma.TransactionClient,
    fields: FormField[],
    answers: Record<string, string>,
    previous: Record<string, string>,
    projectId: string,
    userId: string,
    orgId: string,
  ): Promise<void> {
    const ids: string[] = fileAnswerIds(fields, answers);
    if (ids.length === 0) return;
    const kept: Set<string> = new Set(fileAnswerIds(fields, previous));
    const found: { id: string; uploadedById: string }[] = await tx.file.findMany({
      where: { id: { in: ids }, projectId, organizationId: orgId },
      select: { id: true, uploadedById: true },
    });
    const byId: Map<string, { id: string; uploadedById: string }> = new Map(
      found.map((f: { id: string; uploadedById: string }) => [f.id, f]),
    );
    for (const field of fields) {
      const id: string | undefined = field.type === "file" ? answers[field.id] : undefined;
      if (!id) continue;
      const file: { id: string; uploadedById: string } | undefined = byId.get(id);
      if (kept.has(id)) {
        if (!file) throw new BadRequestException(`The file for "${field.label}" was removed. Upload it again`);
      } else if (!file || file.uploadedById !== userId) {
        throw new BadRequestException(`"${field.label}" must be a file you uploaded`);
      }
    }
  }

  /**
   * Deletes a file a client uploaded for a form but didn't keep: replaced, removed, or the edit
   * was cancelled. Only their own form upload, on a project they're still on and that isn't
   * archived, and only while no answers (current or earlier) use it.
   */
  async discardUpload(fileId: string, userId: string, role: string, orgId: string): Promise<void> {
    if (role !== "member") throw new ForbiddenException("Only clients can discard their form uploads");
    const file: { id: string; projectId: string } | null = await this.prisma.file.findFirst({
      where: { id: fileId, organizationId: orgId, uploadedById: userId, formUpload: true },
      select: { id: true, projectId: true },
    });
    if (!file) throw new NotFoundException("File not found");
    await assertProjectAccess(this.prisma, file.projectId, userId, role, orgId);
    await this.assertNotArchived(file.projectId, orgId);

    await this.prisma.$transaction(async (tx: Prisma.TransactionClient): Promise<void> => {
      // The same row lock a submit takes: answers being saved right now commit first and are seen
      // below, and a submit that waits on this one finds the file gone and asks for a new upload.
      await tx.$queryRaw`
        SELECT "id" FROM "project_form"
        WHERE "projectId" = ${file.projectId} AND "organizationId" = ${orgId}
        ORDER BY "id" FOR UPDATE`;
      const forms: { answers: Prisma.JsonValue }[] = await tx.projectForm.findMany({
        where: { projectId: file.projectId, organizationId: orgId },
        select: { answers: true },
      });
      const revisions: { answers: Prisma.JsonValue }[] = await tx.formAnswerRevision.findMany({
        where: { organizationId: orgId, form: { projectId: file.projectId } },
        select: { answers: true },
      });
      const used: boolean = [...forms, ...revisions].some((row: { answers: Prisma.JsonValue }) =>
        Object.values((row.answers ?? {}) as Record<string, string>).includes(fileId),
      );
      if (used) throw new BadRequestException("This file is an answer to a form");
      await this.files.remove(fileId, orgId);
    });
  }

  async remove(id: string, orgId: string): Promise<void> {
    const { count }: { count: number } = await this.prisma.projectForm.deleteMany({ where: { id, organizationId: orgId } });
    if (count === 0) throw new NotFoundException("Form not found");
  }
}
