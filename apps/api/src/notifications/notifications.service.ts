import * as Sentry from "@sentry/nestjs";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { render } from "@react-email/render";
import {
  ProjectUpdateEmail,
  TaskAssignedEmail,
  InvoiceSentEmail,
  InvoicePaidEmail,
  RecurringInvoiceReadyEmail,
  DecisionClosedEmail,
  DocumentUploadedEmail,
  FormRequestEmail,
  DocumentRespondedEmail,
  DocumentReminderEmail,
  DocumentSigningTurnEmail,
  SigningLinkEmail,
} from "@atrium/email";
import { MailService } from "../mail/mail.service";
import { PrismaService } from "../prisma/prisma.service";
import { InAppNotificationsService } from "./in-app-notifications.service";
import { PushService } from "./push.service";
import { calculateInvoiceTotal } from "../payments/invoice-total";
import { IntegrationDispatcher } from "../integrations/integration-dispatcher.service";
import { invoiceCurrency } from "../common/helpers/currency";
import { formatMoney } from "@atrium/shared";
import { clientsWithFieldsToSign } from "../documents/signing-rules";

/**
 * Tab ids on the two project pages in apps/web. These mirror the `tabs` arrays
 * in `(portal)/portal/projects/[id]/page.tsx` and
 * `(dashboard)/dashboard/projects/[id]/page.tsx`; an id that no longer exists
 * there is ignored by the page and the visitor lands on Updates.
 */
type PortalTab = "updates" | "tasks" | "files" | "invoices";
type DashboardTab = PortalTab | "time" | "notes" | "forms";

const TASK_STATUS_LABELS: Record<string, string> = {
  open: "Open",
  in_progress: "In Progress",
  done: "Done",
  cancelled: "Cancelled",
};

/** The task an event is about and who acted; actorId is null when nobody did. */
export interface TaskRef {
  taskId: string;
  actorId: string | null;
}

/** The update an event is about and who posted it. */
export interface UpdateRef {
  updateId: string;
  authorId: string;
}

@Injectable()
export class NotificationsService {
  private webUrl: string;

  constructor(
    private mail: MailService,
    private prisma: PrismaService,
    private config: ConfigService,
    private inApp: InAppNotificationsService,
    private push: PushService,
    @InjectPinoLogger(NotificationsService.name)
    private readonly logger: PinoLogger,
    private integrations: IntegrationDispatcher,
  ) {
    // Every link here is built as `${webUrl}${path}`, so a configured trailing
    // slash would produce a double slash in every notification URL.
    this.webUrl = this.config
      .get("WEB_URL", "http://localhost:3000")
      .replace(/\/+$/, "");
  }

  /**
   * Build a portal project path, optionally deep-linking to a tab.
   *
   * The portal project page renders invoices, files/documents and tasks as
   * tabs, so a notification about one of those has to say which tab it means
   * or the recipient lands on Updates and has to go hunting.
   */
  private portalProjectPath(
    projectId: string,
    tab?: PortalTab,
    docId?: string,
  ): string {
    const params = new URLSearchParams();
    if (tab) params.set("tab", tab);
    if (docId) params.set("doc", docId);
    const qs: string = params.toString();
    return `/portal/projects/${projectId}${qs ? `?${qs}` : ""}`;
  }

  /** Dashboard equivalent of {@link portalProjectPath}, for agency recipients. */
  private dashboardProjectPath(projectId: string, tab?: DashboardTab): string {
    const path = `/dashboard/projects/${projectId}`;
    return tab ? `${path}?tab=${tab}` : path;
  }

  /**
   * Notify all clients assigned to a project about a new update.
   * Fire-and-forget: errors are logged but never thrown.
   */
  notifyProjectUpdate(projectId: string, updateContent: string, ref: UpdateRef): void {
    this.sendProjectUpdateEmails(projectId, updateContent, ref).catch((err) => {
      this.logger.error(
        { err, projectId },
        "Failed to send project update notifications",
      );
    });
  }

  /**
   * Notify all clients assigned to a project about a new task.
   * Fire-and-forget: errors are logged but never thrown.
   */
  notifyTaskCreated(
    projectId: string,
    taskTitle: string,
    ref: TaskRef,
    dueDate?: Date,
  ): void {
    this.sendTaskCreatedEmails(projectId, taskTitle, ref, dueDate).catch((err) => {
      this.logger.error(
        { err, projectId },
        "Failed to send task created notifications",
      );
    });
  }

  /** The team sent a project form: in-app, push and email to the project's clients. */
  notifyFormRequested(formId: string): void {
    this.sendFormRequestedNotifications(formId).catch((err: unknown) => {
      this.logger.error({ err, formId }, "Failed to send form requested notifications");
    });
  }

  private async sendFormRequestedNotifications(formId: string): Promise<void> {
    const form: { title: string; projectId: string; organizationId: string } | null =
      await this.prisma.projectForm.findUnique({
        where: { id: formId },
        select: { title: true, projectId: true, organizationId: true },
      });
    if (!form) return;
    const project: { name: string } | null = await this.prisma.project.findUnique({
      where: { id: form.projectId },
      select: { name: true },
    });
    if (!project) return;

    this.integrations.dispatch({
      event: "form.sent",
      organizationId: form.organizationId,
      projectId: form.projectId,
      title: `Form sent on ${project.name}`,
      detail: form.title,
      data: { formId, title: form.title },
      path: this.dashboardProjectPath(form.projectId, "forms"),
    });

    const clients: Array<{ id: string; name: string; email: string }> = await this.getProjectClients(form.projectId);
    if (clients.length === 0) return;

    // Straight to the form, which the client fills in full screen.
    const link: string = `${this.portalProjectPath(form.projectId)}/forms/${formId}`;
    const subject: string = `Please fill in: ${form.title}`;
    this.createInAppAndPush(
      clients.map((c: { id: string }) => c.id),
      form.organizationId,
      "form_requested",
      subject,
      project.name,
      link,
    );

    await Promise.allSettled(
      clients.map(async (client: { id: string; name: string; email: string }): Promise<void> => {
        try {
          const html: string = await render(
            FormRequestEmail({
              clientName: client.name,
              projectName: project.name,
              formTitle: form.title,
              portalUrl: `${this.webUrl}${link}`,
            }),
          );
          await this.mail.send(client.email, subject, html, form.organizationId);
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn({ err, email: client.email, formId }, "Failed to send form request email to client");
        }
      }),
    );
  }

  /** A client sent back a project form. In-app and push to the workspace's owners/admins. */
  notifyFormSubmitted(projectId: string, orgId: string, formTitle: string, clientName: string, edited: boolean): void {
    const title: string = edited
      ? `${clientName} updated their answers to "${formTitle}"`
      : `${clientName} answered "${formTitle}"`;
    const path: string = this.dashboardProjectPath(projectId, "forms");
    this.integrations.dispatch({
      event: "form.submitted",
      organizationId: orgId,
      projectId,
      actorName: clientName,
      title,
      detail: formTitle,
      data: { title: formTitle, edited },
      path,
    });
    this.getOrgAdmins(orgId)
      .then((admins: Array<{ userId: string }>) => {
        if (admins.length === 0) return;
        this.createInAppAndPush(
          admins.map((a: { userId: string }) => a.userId),
          orgId,
          "form_submitted",
          title,
          "Their answers are on the project's Forms tab.",
          path,
        );
      })
      .catch((err: unknown) => {
        this.logger.error({ err, projectId }, "Failed to send form submitted notifications");
      });
  }

  /**
   * Notify org owners/admins that a client submitted a new request.
   * Fire-and-forget.
   */
  notifyClientRequestCreated(
    projectId: string,
    orgId: string,
    taskTitle: string,
    clientName: string,
    ref: TaskRef,
  ): void {
    this.integrations.dispatch({
      event: "client_request.created",
      organizationId: orgId,
      projectId,
      actorId: ref.actorId,
      actorName: clientName,
      title: `New request from ${clientName}`,
      detail: taskTitle,
      data: { taskId: ref.taskId, taskTitle },
      path: this.dashboardProjectPath(projectId, "tasks"),
    });
    this.sendClientRequestCreatedNotifications(projectId, orgId, taskTitle, clientName).catch(
      (err) => {
        this.logger.error({ err, projectId }, "Failed to send client request notifications");
      },
    );
  }

  /**
   * Notify relevant users when a task's status changes.
   * Fire-and-forget.
   */
  notifyTaskStatusChanged(
    taskId: string,
    taskTitle: string,
    projectId: string,
    orgId: string,
    newStatus: string,
    requestedById: string | null,
    assigneeId: string | null,
    /** Whoever changed the status; null when nobody did (a system change). */
    actorId: string | null,
  ): void {
    this.integrations.dispatch({
      event: "task.status_changed",
      organizationId: orgId,
      projectId,
      actorId,
      title: `"${taskTitle}" is now ${TASK_STATUS_LABELS[newStatus] ?? newStatus}`,
      data: { taskId, taskTitle, status: newStatus },
      path: this.dashboardProjectPath(projectId, "tasks"),
    });
    this.sendTaskStatusChangedNotifications(
      taskId,
      taskTitle,
      projectId,
      orgId,
      newStatus,
      requestedById,
      assigneeId,
    ).catch((err) => {
      this.logger.error({ err, taskId }, "Failed to send task status changed notifications");
    });
  }

  /**
   * Notify an agency member that they have been assigned to a task.
   * Fire-and-forget.
   */
  notifyTaskAssigned(
    taskTitle: string,
    projectId: string,
    orgId: string,
    assigneeId: string,
    ref: TaskRef,
  ): void {
    this.sendTaskAssignedNotification(taskTitle, projectId, orgId, assigneeId, ref).catch((err) => {
      this.logger.error({ err, assigneeId }, "Failed to send task assigned notification");
    });
  }

  /**
   * Notify all clients assigned to the invoice's project about the invoice.
   * Fire-and-forget: errors are logged but never thrown.
   */
  notifyInvoiceSent(invoiceId: string): void {
    this.sendInvoiceSentEmails(invoiceId).catch((err) => {
      this.logger.error(
        { err, invoiceId },
        "Failed to send invoice sent notifications",
      );
    });
  }

  /**
   * Notify org owners/admins that an invoice was paid via Stripe.
   * Fire-and-forget: errors are logged but never thrown.
   */
  notifyInvoicePaid(invoiceId: string): void {
    this.sendInvoicePaidEmails(invoiceId).catch((err) => {
      this.logger.error(
        { err, invoiceId },
        "Failed to send invoice paid notifications",
      );
    });
  }

  private async sendInvoicePaidEmails(invoiceId: string): Promise<void> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        lineItems: { select: { quantity: true, unitPrice: true } },
        project: { select: { id: true, name: true } },
      },
    });
    if (!invoice) return;

    const totalCents = calculateInvoiceTotal(invoice);
    const amount = formatMoney(totalCents, invoiceCurrency(invoice, this.config));
    const projectName = invoice.project?.name ?? "Unknown project";

    this.integrations.dispatch({
      event: "invoice.paid",
      organizationId: invoice.organizationId,
      projectId: invoice.project?.id ?? null,
      title: `Invoice ${invoice.invoiceNumber} paid`,
      detail: `${amount} received`,
      data: { invoiceId, invoiceNumber: invoice.invoiceNumber, amountCents: totalCents },
      path: invoice.project ? this.dashboardProjectPath(invoice.project.id, "invoices") : "/dashboard",
    });

    const admins = await this.getOrgAdmins(invoice.organizationId, true);
    if (admins.length === 0) return;

    const link = invoice.project
      ? this.dashboardProjectPath(invoice.project.id, "invoices")
      : `/dashboard`;
    const dashboardUrl = `${this.webUrl}${link}`;

    // In-app + push
    this.createInAppAndPush(
      admins.map((a) => a.userId),
      invoice.organizationId,
      "invoice_paid",
      `Invoice ${invoice.invoiceNumber} paid`,
      `${amount} received for ${projectName}`,
      link,
    );

    await Promise.allSettled(
      admins.map(async (admin) => {
        try {
          const html = await render(
            InvoicePaidEmail({
              recipientName: admin.user.name,
              invoiceNumber: invoice.invoiceNumber,
              amount,
              projectName,
              dashboardUrl,
            }),
          );
          await this.mail.send(
            admin.user.email,
            `Invoice ${invoice.invoiceNumber} paid — ${amount}`,
            html,
            invoice.organizationId,
          );
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn(
            { err, email: admin.user.email, invoiceId },
            "Failed to send invoice paid email to admin",
          );
        }
      }),
    );
  }

  /**
   * A repeating invoice issued this period's invoice as a draft. Owners/admins get an
   * in-app notice, push and email, so it isn't left unsent. Fire-and-forget.
   */
  notifyRecurringInvoiceReady(invoiceId: string, couldNotSend: boolean = false): void {
    this.sendRecurringInvoiceReady(invoiceId, couldNotSend).catch((err: unknown) => {
      this.logger.error({ err, invoiceId }, "Failed to send invoice ready notifications");
    });
  }

  /**
   * A repeating invoice stopped because this period's invoice couldn't be created.
   * In-app and push to owners/admins, with the reason. Fire-and-forget.
   */
  notifyRecurringInvoiceStopped(invoiceId: string, reason: string): void {
    this.sendRecurringInvoiceStopped(invoiceId, reason).catch((err: unknown) => {
      this.logger.error({ err, invoiceId }, "Failed to send invoice stopped repeating notifications");
    });
  }

  private async sendRecurringInvoiceStopped(invoiceId: string, reason: string): Promise<void> {
    const invoice: { invoiceNumber: string; organizationId: string; projectId: string | null } | null =
      await this.prisma.invoice.findUnique({
        where: { id: invoiceId },
        select: { invoiceNumber: true, organizationId: true, projectId: true },
      });
    if (!invoice) return;
    const admins: Array<{ userId: string }> = await this.getOrgAdmins(invoice.organizationId);
    if (admins.length === 0) return;
    this.createInAppAndPush(
      admins.map((a) => a.userId),
      invoice.organizationId,
      "invoice_repeat_stopped",
      `Invoice ${invoice.invoiceNumber} stopped repeating`,
      `This period's invoice couldn't be created: ${reason}. Create a new repeating invoice once that's fixed.`,
      invoice.projectId ? this.dashboardProjectPath(invoice.projectId, "invoices") : "/dashboard",
    );
  }

  private async sendRecurringInvoiceReady(invoiceId: string, couldNotSend: boolean): Promise<void> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        lineItems: { select: { quantity: true, unitPrice: true } },
        project: { select: { id: true, name: true } },
      },
    });
    if (!invoice) return;

    const amount: string = formatMoney(calculateInvoiceTotal(invoice), invoiceCurrency(invoice, this.config));
    const projectName: string = invoice.project?.name ?? "a client";
    const link: string = invoice.project ? this.dashboardProjectPath(invoice.project.id, "invoices") : "/dashboard";
    const title: string = couldNotSend
      ? `Invoice ${invoice.invoiceNumber} couldn't be sent automatically`
      : `Invoice ${invoice.invoiceNumber} is ready to send`;

    const admins: Array<{ userId: string; user: { name: string; email: string } }> = await this.getOrgAdmins(
      invoice.organizationId,
      true,
    );
    if (admins.length === 0) return;

    this.createInAppAndPush(
      admins.map((a) => a.userId),
      invoice.organizationId,
      "invoice_ready",
      title,
      `This period's invoice for ${projectName} (${amount}) is saved as a draft.`,
      link,
    );

    await Promise.allSettled(
      admins.map(async (admin) => {
        try {
          const html: string = await render(
            RecurringInvoiceReadyEmail({
              recipientName: admin.user.name,
              invoiceNumber: invoice.invoiceNumber,
              amount,
              projectName,
              dashboardUrl: `${this.webUrl}${link}`,
              couldNotSend,
            }),
          );
          await this.mail.send(admin.user.email, title, html, invoice.organizationId);
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn({ err, email: admin.user.email, invoiceId }, "Failed to send invoice ready email");
        }
      }),
    );
  }

  /**
   * Notify org owners that their Stripe account was disconnected externally.
   * Fire-and-forget.
   */
  notifyStripeDisconnected(organizationId: string): void {
    this.integrations.dispatch({
      event: "payments.stripe_disconnected",
      organizationId,
      projectId: null,
      title: "Stripe account disconnected",
      detail: "Clients can no longer pay invoices online until Stripe is reconnected.",
      path: "/dashboard/settings/payments",
    });
    this.sendStripeDisconnectedNotifications(organizationId).catch((err) => {
      this.logger.error(
        { err, organizationId },
        "Failed to send Stripe disconnected notifications",
      );
    });
  }

  private async sendStripeDisconnectedNotifications(
    organizationId: string,
  ): Promise<void> {
    const admins = await this.getOrgAdmins(organizationId);
    if (admins.length === 0) return;

    this.createInAppAndPush(
      admins.map((a) => a.userId),
      organizationId,
      "stripe_disconnected",
      "Stripe account disconnected",
      "Your Stripe account was disconnected. Clients can no longer pay invoices online. Reconnect from Settings.",
      "/dashboard/settings/payments",
    );
  }

  private async sendProjectUpdateEmails(
    projectId: string,
    updateContent: string,
    ref: UpdateRef,
  ): Promise<void> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true, organizationId: true },
    });
    if (!project) return;

    this.integrations.dispatch({
      event: "project.update_posted",
      organizationId: project.organizationId,
      projectId,
      actorId: ref.authorId,
      title: `New update on ${project.name}`,
      detail: updateContent,
      data: { updateId: ref.updateId },
      path: this.dashboardProjectPath(projectId),
    });

    const clients = await this.getProjectClients(projectId);
    if (clients.length === 0) return;

    const link = this.portalProjectPath(projectId);
    const portalUrl = `${this.webUrl}${link}`;

    // In-app + push (fire-and-forget)
    this.createInAppAndPush(
      clients.map((c) => c.id),
      project.organizationId,
      "project_update",
      `New update on ${project.name}`,
      updateContent.length > 100 ? updateContent.slice(0, 100) + "…" : updateContent,
      link,
    );

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const html = await render(
            ProjectUpdateEmail({
              clientName: client.name,
              projectName: project.name,
              updateContent,
              portalUrl,
            }),
          );
          await this.mail.send(
            client.email,
            `New update on ${project.name}`,
            html,
            project.organizationId,
          );
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn(
            { err, email: client.email, projectId },
            "Failed to send project update email to client",
          );
        }
      }),
    );
  }

  private async sendTaskCreatedEmails(
    projectId: string,
    taskTitle: string,
    ref: TaskRef,
    dueDate?: Date,
  ): Promise<void> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true, organizationId: true },
    });
    if (!project) return;

    this.integrations.dispatch({
      event: "task.created",
      organizationId: project.organizationId,
      projectId,
      actorId: ref.actorId,
      title: `New task on ${project.name}`,
      detail: taskTitle,
      data: { taskId: ref.taskId, taskTitle, dueDate: dueDate?.toISOString() ?? null },
      path: this.dashboardProjectPath(projectId, "tasks"),
    });

    const clients = await this.getProjectClients(projectId);
    if (clients.length === 0) return;

    const link = this.portalProjectPath(projectId, "tasks");
    const portalUrl = `${this.webUrl}${link}`;
    const formattedDueDate = dueDate
      ? dueDate.toLocaleDateString("en-US", {
          year: "numeric",
          month: "long",
          day: "numeric",
        })
      : undefined;

    // In-app + push
    this.createInAppAndPush(
      clients.map((c) => c.id),
      project.organizationId,
      "task_created",
      `New task on ${project.name}`,
      taskTitle,
      link,
    );

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const html = await render(
            TaskAssignedEmail({
              clientName: client.name,
              projectName: project.name,
              taskTitle,
              dueDate: formattedDueDate,
              portalUrl,
            }),
          );
          await this.mail.send(
            client.email,
            `New task on ${project.name}: ${taskTitle}`,
            html,
            project.organizationId,
          );
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn(
            { err, email: client.email, projectId },
            "Failed to send task created email to client",
          );
        }
      }),
    );
  }

  /**
   * Notify all clients assigned to a decision task's project that voting is closed.
   * Fire-and-forget: errors are logged but never thrown.
   */
  notifyDecisionClosed(taskId: string): void {
    this.sendDecisionClosedEmails(taskId).catch((err) => {
      this.logger.error(
        { err, taskId },
        "Failed to send decision closed notifications",
      );
    });
  }

  private async sendDecisionClosedEmails(taskId: string): Promise<void> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: {
        question: true,
        projectId: true,
        project: { select: { name: true, organizationId: true } },
        options: {
          select: {
            label: true,
            votes: { select: { id: true } },
          },
        },
      },
    });
    if (!task || !task.question) return;

    const optionsWithCounts = task.options.map((opt) => ({
      label: opt.label,
      voteCount: opt.votes.length,
      isWinner: false,
    }));

    const maxVotes = optionsWithCounts.length > 0
      ? Math.max(...optionsWithCounts.map((o) => o.voteCount))
      : 0;
    if (maxVotes > 0) {
      for (const opt of optionsWithCounts) {
        if (opt.voteCount === maxVotes) opt.isWinner = true;
      }
    }

    const winners: string[] = optionsWithCounts.filter((o) => o.isWinner).map((o) => o.label);
    this.integrations.dispatch({
      event: "decision.closed",
      organizationId: task.project.organizationId,
      projectId: task.projectId,
      title: `Decision closed on ${task.project.name}`,
      detail: winners.length > 0 ? `${task.question}\nResult: ${winners.join(", ")}` : task.question,
      data: { taskId, question: task.question, options: optionsWithCounts },
      path: this.dashboardProjectPath(task.projectId, "tasks"),
    });

    const clients = await this.getProjectClients(task.projectId);
    if (clients.length === 0) return;

    const link = this.portalProjectPath(task.projectId, "tasks");
    const portalUrl = `${this.webUrl}${link}`;

    // In-app + push
    this.createInAppAndPush(
      clients.map((c) => c.id),
      task.project.organizationId,
      "decision_closed",
      `Decision closed on ${task.project.name}`,
      task.question,
      link,
    );

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const html = await render(
            DecisionClosedEmail({
              clientName: client.name,
              projectName: task.project.name,
              question: task.question!,
              options: optionsWithCounts,
              portalUrl,
            }),
          );
          await this.mail.send(
            client.email,
            `Decision closed on ${task.project.name}: ${task.question}`,
            html,
            task.project.organizationId,
          );
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn(
            { err, email: client.email, taskId },
            "Failed to send decision closed email to client",
          );
        }
      }),
    );
  }

  private async sendInvoiceSentEmails(invoiceId: string): Promise<void> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        lineItems: { select: { quantity: true, unitPrice: true } },
      },
    });
    if (!invoice) return;

    const totalCents = calculateInvoiceTotal(invoice);
    const amount = formatMoney(totalCents, invoiceCurrency(invoice, this.config));

    this.integrations.dispatch({
      event: "invoice.sent",
      organizationId: invoice.organizationId,
      projectId: invoice.projectId,
      title: `Invoice ${invoice.invoiceNumber} sent`,
      detail: amount,
      data: {
        invoiceId,
        invoiceNumber: invoice.invoiceNumber,
        amountCents: totalCents,
        dueDate: invoice.dueDate?.toISOString() ?? null,
      },
      path: invoice.projectId ? this.dashboardProjectPath(invoice.projectId, "invoices") : "/dashboard",
    });

    if (!invoice.projectId) return;
    const clients = await this.getProjectClients(invoice.projectId);
    if (clients.length === 0) return;

    const dueDate = invoice.dueDate
      ? invoice.dueDate.toLocaleDateString("en-US", {
          year: "numeric",
          month: "long",
          day: "numeric",
        })
      : "upon receipt";
    const link = this.portalProjectPath(invoice.projectId, "invoices");
    const portalUrl = `${this.webUrl}${link}`;

    // In-app + push
    this.createInAppAndPush(
      clients.map((c) => c.id),
      invoice.organizationId,
      "invoice_sent",
      `Invoice ${invoice.invoiceNumber}`,
      `${amount} due ${dueDate}`,
      link,
    );

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const html = await render(
            InvoiceSentEmail({
              clientName: client.name,
              invoiceNumber: invoice.invoiceNumber,
              amount,
              dueDate,
              portalUrl,
            }),
          );
          await this.mail.send(
            client.email,
            `Invoice ${invoice.invoiceNumber} — ${amount}`,
            html,
            invoice.organizationId,
          );
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn(
            { err, email: client.email, invoiceId },
            "Failed to send invoice email to client",
          );
        }
      }),
    );
  }

  /**
   * Notify all clients assigned to a document's project that a new document was uploaded.
   * Fire-and-forget: errors are logged but never thrown.
   */
  notifyDocumentUploaded(documentId: string): void {
    this.sendDocumentUploadedEmails(documentId).catch((err) => {
      this.logger.error(
        { err, documentId },
        "Failed to send document uploaded notifications",
      );
    });
  }

  /**
   * Notify org owners/admins that a client responded to a document.
   * Fire-and-forget: errors are logged but never thrown.
   */
  notifyDocumentResponded(
    documentId: string,
    userId: string,
    action: string,
  ): void {
    this.sendDocumentRespondedEmails(documentId, userId, action).catch(
      (err) => {
        this.logger.error(
          { err, documentId, userId, action },
          "Failed to send document responded notifications",
        );
      },
    );
  }

  private async sendDocumentUploadedEmails(
    documentId: string,
  ): Promise<void> {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        title: true,
        type: true,
        projectId: true,
        organizationId: true,
        requestNote: true,
      },
    });
    if (!doc) return;

    const project = await this.prisma.project.findUnique({
      where: { id: doc.projectId },
      select: { name: true },
    });
    if (!project) return;

    this.integrations.dispatch({
      event: "document.uploaded",
      organizationId: doc.organizationId,
      projectId: doc.projectId,
      title: `New ${doc.type} on ${project.name}`,
      detail: doc.title,
      data: { documentId, title: doc.title, type: doc.type },
      path: this.dashboardProjectPath(doc.projectId, "files"),
    });

    const clients = await this.getProjectClients(doc.projectId);
    if (clients.length === 0) return;

    const isDeliverable: boolean = doc.type === "deliverable";
    const link: string = this.portalProjectPath(
      doc.projectId,
      "files",
      isDeliverable ? documentId : undefined,
    );
    const portalUrl = `${this.webUrl}${link}`;

    // In-app + push
    this.createInAppAndPush(
      clients.map((c) => c.id),
      doc.organizationId,
      "document_uploaded",
      isDeliverable
        ? `${doc.title} needs your approval`
        : `New ${doc.type} on ${project.name}`,
      isDeliverable ? project.name : doc.title,
      link,
    );

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const html = await render(
            DocumentUploadedEmail({
              clientName: client.name,
              projectName: project.name,
              documentTitle: doc.title,
              documentType: doc.type,
              portalUrl,
              variant: isDeliverable ? "approval" : "document",
              note: doc.requestNote,
            }),
          );
          await this.mail.send(
            client.email,
            isDeliverable
              ? `${doc.title} needs your approval — ${project.name}`
              : `New ${doc.type} on ${project.name}: ${doc.title}`,
            html,
            doc.organizationId,
          );
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn(
            { err, email: client.email, documentId },
            "Failed to send document uploaded email to client",
          );
        }
      }),
    );
  }

  private async sendDocumentRespondedEmails(
    documentId: string,
    userId: string,
    action: string,
  ): Promise<void> {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        title: true,
        type: true,
        projectId: true,
        organizationId: true,
      },
    });
    if (!doc) return;

    const [project, respondent] = await Promise.all([
      this.prisma.project.findUnique({
        where: { id: doc.projectId },
        select: { name: true },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true },
      }),
    ]);
    if (!project) return;

    const clientName = respondent?.name || "A client";
    const isDeliverable: boolean = doc.type === "deliverable";
    const reason: string | null = isDeliverable
      ? ((
          await this.prisma.documentResponse.findFirst({
            where: { documentId, userId, fieldId: null },
            select: { reason: true },
          })
        )?.reason ?? null)
      : null;
    const verb: string = isDeliverable
      ? action === "accepted"
        ? "approved"
        : "requested changes on"
      : action;
    const subject: string = isDeliverable
      ? `${clientName} ${verb} ${doc.title}`
      : `${clientName} ${action} ${doc.type}: ${doc.title}`;

    this.integrations.dispatch({
      event: "document.responded",
      organizationId: doc.organizationId,
      projectId: doc.projectId,
      actorId: userId,
      actorName: clientName,
      title: `${clientName} ${action} ${doc.type}`,
      detail: doc.title,
      data: { documentId, title: doc.title, type: doc.type, action },
      path: this.dashboardProjectPath(doc.projectId, "files"),
    });

    const admins = await this.getOrgAdmins(doc.organizationId, true);
    if (admins.length === 0) return;

    const link = this.dashboardProjectPath(doc.projectId, "files");
    const dashboardUrl = `${this.webUrl}${link}`;

    // In-app + push
    this.createInAppAndPush(
      admins.map((a) => a.userId),
      doc.organizationId,
      "document_responded",
      isDeliverable ? subject : `${clientName} ${action} ${doc.type}`,
      isDeliverable ? project.name : doc.title,
      link,
    );

    await Promise.allSettled(
      admins.map(async (admin) => {
        try {
          const html = await render(
            DocumentRespondedEmail({
              recipientName: admin.user.name,
              clientName,
              projectName: project.name,
              documentTitle: doc.title,
              documentType: doc.type,
              action: verb,
              reason,
              dashboardUrl,
            }),
          );
          await this.mail.send(
            admin.user.email,
            subject,
            html,
            doc.organizationId,
          );
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn(
            { err, email: admin.user.email, documentId },
            "Failed to send document responded email to admin",
          );
        }
      }),
    );
  }

  /**
   * Notify all clients assigned to a document's project about a reminder.
   * Fire-and-forget: errors are logged but never thrown.
   */
  notifyDocumentReminder(documentId: string): void {
    this.sendDocumentReminderEmails(documentId).catch((err) => {
      this.logger.error(
        { err, documentId },
        "Failed to send document reminder notifications",
      );
    });
  }

  private async sendDocumentReminderEmails(
    documentId: string,
  ): Promise<void> {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        title: true,
        type: true,
        projectId: true,
        organizationId: true,
        expiresAt: true,
        responses: { select: { userId: true, action: true, fieldId: true } },
        signatureFields: { select: { id: true, assignedTo: true } },
      },
    });
    if (!doc) return;

    const project = await this.prisma.project.findUnique({
      where: { id: doc.projectId },
      select: { name: true },
    });
    if (!project) return;

    // Remind only clients with something left to do: a field they can still
    // sign, or, on a document without fields, no response yet.
    const clients = await this.getProjectClients(doc.projectId);
    const signedFieldIds = new Set(
      doc.responses.flatMap((r) => (r.action === "signed" && r.fieldId ? [r.fieldId] : [])),
    );
    const respondedUserIds = new Set(doc.responses.map((r) => r.userId));
    const unrespondedClients = doc.signatureFields.length > 0
      ? clientsWithFieldsToSign(doc.signatureFields, signedFieldIds, clients)
      : clients.filter((c) => !respondedUserIds.has(c.id));
    if (unrespondedClients.length === 0) return;

    this.integrations.dispatch({
      event: "document.reminder_sent",
      organizationId: doc.organizationId,
      projectId: doc.projectId,
      title: `Reminder sent: ${doc.type} awaiting response`,
      detail: `${doc.title}\nWaiting on ${unrespondedClients.map((c) => c.name).join(", ")}`,
      data: {
        documentId,
        title: doc.title,
        type: doc.type,
        pending: unrespondedClients.map((c) => ({ id: c.id, name: c.name })),
      },
      path: this.dashboardProjectPath(doc.projectId, "files"),
    });

    const isDeliverable: boolean = doc.type === "deliverable";
    const link: string = this.portalProjectPath(
      doc.projectId,
      "files",
      isDeliverable ? documentId : undefined,
    );
    const portalUrl = `${this.webUrl}${link}`;
    const expiresAt = doc.expiresAt
      ? doc.expiresAt.toLocaleDateString("en-US", {
          year: "numeric",
          month: "long",
          day: "numeric",
        })
      : undefined;

    // In-app + push
    this.createInAppAndPush(
      unrespondedClients.map((c) => c.id),
      doc.organizationId,
      "document_reminder",
      `Reminder: ${doc.type} awaiting response`,
      doc.title,
      link,
    );

    await Promise.allSettled(
      unrespondedClients.map(async (client) => {
        try {
          const html = await render(
            DocumentReminderEmail({
              clientName: client.name,
              projectName: project.name,
              documentTitle: doc.title,
              documentType: doc.type,
              portalUrl,
              expiresAt,
              variant: isDeliverable ? "approval" : "document",
            }),
          );
          await this.mail.send(
            client.email,
            isDeliverable
              ? `Reminder: ${doc.title} is waiting for your approval`
              : `Reminder: ${doc.type} awaiting your response — ${doc.title}`,
            html,
            doc.organizationId,
          );
        } catch (err) {
          Sentry.captureException(err);
          this.logger.warn(
            { err, email: client.email, documentId },
            "Failed to send document reminder email to client",
          );
        }
      }),
    );
  }

  /**
   * Email a direct signing link to the client it was made for. The link only
   * ever goes to the client's inbox, so staff never see it.
   * @returns whether the email was handed to the mail provider.
   */
  async sendSigningLinkEmail(documentId: string, userId: string, rawToken: string, expiresAt: Date): Promise<boolean> {
    try {
      const doc = await this.prisma.document.findUnique({
        where: { id: documentId },
        select: { title: true, type: true, organizationId: true, project: { select: { name: true } } },
      });
      const [user, org] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }),
        doc ? this.prisma.organization.findUnique({ where: { id: doc.organizationId }, select: { name: true } }) : null,
      ]);
      if (!doc || !user) return false;

      const html = await render(
        SigningLinkEmail({
          clientName: user.name,
          senderName: org?.name ?? "Your service provider",
          projectName: doc.project.name,
          documentTitle: doc.title,
          documentType: doc.type === "other" ? "document" : doc.type,
          signUrl: `${this.webUrl}/portal/sign/${rawToken}`,
          expiresOn: expiresAt.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }),
        }),
      );
      // The link signs as the client, so it goes like a magic link: never through a
      // workspace's own mail settings, whose provider or server its admins can read.
      const result = await this.mail.sendAuthEmail(user.email, `Please review: ${doc.title}`, html);
      return result.sent;
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error({ err, documentId, userId }, "Failed to send signing link email");
      return false;
    }
  }

  /**
   * Notify a specific user that it's their turn to sign a document.
   * Fire-and-forget.
   */
  notifyDocumentSigningTurn(documentId: string, userId: string): void {
    this.sendDocumentSigningTurnEmail(documentId, userId).catch((err) => {
      this.logger.error(
        { err, documentId, userId },
        "Failed to send signing turn notification",
      );
    });
  }

  private async sendDocumentSigningTurnEmail(
    documentId: string,
    userId: string,
  ): Promise<void> {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        title: true,
        type: true,
        projectId: true,
        organizationId: true,
      },
    });
    if (!doc) return;

    const [project, user] = await Promise.all([
      this.prisma.project.findUnique({
        where: { id: doc.projectId },
        select: { name: true },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      }),
    ]);
    if (!project || !user) return;

    this.integrations.dispatch({
      event: "document.signing_turn",
      organizationId: doc.organizationId,
      projectId: doc.projectId,
      title: `${user.name}'s turn to sign`,
      detail: doc.title,
      data: { documentId, title: doc.title, type: doc.type, signer: { id: userId, name: user.name } },
      path: this.dashboardProjectPath(doc.projectId, "files"),
    });

    const link = this.portalProjectPath(doc.projectId, "files");
    const portalUrl = `${this.webUrl}${link}`;

    // In-app + push
    this.createInAppAndPush(
      [userId],
      doc.organizationId,
      "signing_turn",
      `Your turn to sign: ${doc.title}`,
      `${doc.type} on ${project.name}`,
      link,
    );

    try {
      const html = await render(
        DocumentSigningTurnEmail({
          clientName: user.name,
          projectName: project.name,
          documentTitle: doc.title,
          documentType: doc.type,
          portalUrl,
        }),
      );
      await this.mail.send(
        user.email,
        `Your turn to sign: ${doc.title}`,
        html,
        doc.organizationId,
      );
    } catch (err) {
      Sentry.captureException(err);
      this.logger.warn(
        { err, email: user.email, documentId },
        "Failed to send signing turn email",
      );
    }
  }

  /**
   * Create in-app notifications and send push notifications for a set of users.
   * Fire-and-forget — errors are swallowed.
   */
  private createInAppAndPush(
    userIds: string[],
    organizationId: string,
    type: string,
    title: string,
    message: string,
    link?: string,
  ): void {
    const notifications = userIds.map((userId) => ({
      userId,
      organizationId,
      type,
      title,
      message,
      link,
    }));

    this.inApp.createMany(notifications).catch((err) => {
      this.logger.warn({ err }, "Failed to create in-app notifications");
    });

    this.push
      .sendToMany(userIds, organizationId, { title, message, link })
      .catch((err) => {
        this.logger.warn({ err }, "Failed to send push notifications");
      });
  }

  /**
   * Send comment notification to relevant users.
   * Called from CommentsService.
   */
  async notifyComment(
    projectId: string,
    organizationId: string,
    authorId: string,
    authorRole: string,
    content: string,
    targetType: "update" | "task",
    ref: { commentId: string; targetId: string },
    taskContext?: { requestedById: string | null; assigneeId: string | null },
    /** The update or task is internal (from before a potential contract was won): clients aren't told. */
    parentInternal = false,
  ): Promise<void> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true },
    });
    if (!project) return;

    const truncatedContent =
      content.length > 100 ? content.slice(0, 100) + "…" : content;

    this.integrations.dispatch({
      event: "comment.created",
      organizationId,
      projectId,
      actorId: authorId,
      title: `New comment on ${project.name}`,
      detail: content,
      data: { targetType, fromClient: authorRole === "member", commentId: ref.commentId, targetId: ref.targetId },
      path: this.dashboardProjectPath(projectId, targetType === "task" ? "tasks" : undefined),
    });

    const isClientComment = authorRole === "member";
    const isTask = targetType === "task";

    if (isTask && taskContext) {
      const title = `New comment on ${project.name}`;

      if (isClientComment) {
        // Client commented: notify agency admins + assignee (all dashboard)
        const admins = await this.getOrgAdmins(organizationId);
        const targets = new Set<string>(admins.map((a) => a.userId));
        if (taskContext.assigneeId) targets.add(taskContext.assigneeId);
        targets.delete(authorId);
        if (targets.size === 0) return;

        this.createInAppAndPush(
          Array.from(targets),
          organizationId,
          "comment",
          title,
          truncatedContent,
          `/dashboard/projects/${projectId}`,
        );
        return;
      }

      // Agency member commented: split recipients by audience.
      // Dashboard: assignee + agency-member requesters.
      // Portal: client requesters, or fallback to project clients when no requester.
      const dashboardTargets = new Set<string>();
      const portalTargets = new Set<string>();

      if (taskContext.assigneeId && taskContext.assigneeId !== authorId) {
        dashboardTargets.add(taskContext.assigneeId);
      }

      const requesterId = taskContext.requestedById;
      if (requesterId && requesterId !== authorId) {
        const member = await this.prisma.member.findFirst({
          where: { userId: requesterId, organizationId },
          select: { role: true },
        });
        const isRequesterClient = !member || member.role === "member";
        if (isRequesterClient) {
          portalTargets.add(requesterId);
        } else {
          dashboardTargets.add(requesterId);
        }
      } else if (!requesterId) {
        // Agency-created task — broadcast to all project clients
        const clients = await this.getProjectClients(projectId);
        for (const c of clients) {
          if (c.id !== authorId) portalTargets.add(c.id);
        }
      }

      // Dedup across audiences: dashboard takes precedence (agency members)
      for (const id of dashboardTargets) portalTargets.delete(id);
      if (parentInternal) portalTargets.clear();

      if (dashboardTargets.size > 0) {
        this.createInAppAndPush(
          Array.from(dashboardTargets),
          organizationId,
          "comment",
          title,
          truncatedContent,
          `/dashboard/projects/${projectId}`,
        );
      }
      if (portalTargets.size > 0) {
        this.createInAppAndPush(
          Array.from(portalTargets),
          organizationId,
          "comment",
          title,
          truncatedContent,
          `/portal/projects/${projectId}`,
        );
      }
      return;
    }

    if (isClientComment) {
      const admins = await this.getOrgAdmins(organizationId);
      const adminIds = admins.map((a) => a.userId);
      if (adminIds.length === 0) return;

      this.createInAppAndPush(
        adminIds,
        organizationId,
        "comment",
        `New comment on ${project.name}`,
        truncatedContent,
        `/dashboard/projects/${projectId}`,
      );
    } else if (!parentInternal) {
      // Notify project clients
      const clients = await this.getProjectClients(projectId);
      const clientIds = clients
        .filter((c) => c.id !== authorId)
        .map((c) => c.id);
      if (clientIds.length === 0) return;

      this.createInAppAndPush(
        clientIds,
        organizationId,
        "comment",
        `New comment on ${project.name}`,
        truncatedContent,
        `/portal/projects/${projectId}`,
      );
    }
  }

  private async getOrgAdmins(
    organizationId: string,
    includeDetails?: false,
  ): Promise<Array<{ userId: string }>>;
  private async getOrgAdmins(
    organizationId: string,
    includeDetails: true,
  ): Promise<Array<{ userId: string; user: { name: string; email: string } }>>;
  private async getOrgAdmins(organizationId: string, includeDetails = false) {
    return this.prisma.member.findMany({
      where: {
        organizationId,
        role: { in: ["owner", "admin"] },
      },
      select: {
        userId: true,
        ...(includeDetails && { user: { select: { name: true, email: true } } }),
      },
    });
  }

  private async getProjectClients(
    projectId: string,
  ): Promise<Array<{ id: string; name: string; email: string }>> {
    const assignments = await this.prisma.projectClient.findMany({
      where: { projectId },
      select: {
        user: { select: { id: true, name: true, email: true } },
      },
    });
    return assignments.map(
      (a: { user: { id: string; name: string; email: string } }) => a.user,
    );
  }

  private async sendClientRequestCreatedNotifications(
    projectId: string,
    orgId: string,
    taskTitle: string,
    clientName: string,
  ): Promise<void> {
    const admins = await this.getOrgAdmins(orgId);
    if (admins.length === 0) return;
    const link = this.dashboardProjectPath(projectId, "tasks");
    this.createInAppAndPush(
      admins.map((a) => a.userId),
      orgId,
      "client_request_created",
      `New request from ${clientName}`,
      taskTitle,
      link,
    );
  }

  private async sendTaskStatusChangedNotifications(
    taskId: string,
    taskTitle: string,
    projectId: string,
    orgId: string,
    newStatus: string,
    requestedById: string | null,
    assigneeId: string | null,
  ): Promise<void> {
    // Deduplicate: if requester and assignee are the same person, notify once
    const userIds = [...new Set(
      [requestedById, assigneeId].filter((id): id is string => id !== null && id !== undefined),
    )];
    if (userIds.length === 0) return;

    // Single DB query instead of one per user
    const members = await this.prisma.member.findMany({
      where: { userId: { in: userIds }, organizationId: orgId },
      select: { userId: true },
    });
    const memberUserIds = new Set(members.map((m) => m.userId));

    for (const userId of userIds) {
      const isClient = !memberUserIds.has(userId);
      const link = isClient
        ? this.portalProjectPath(projectId, "tasks")
        : this.dashboardProjectPath(projectId, "tasks");
      this.createInAppAndPush(
        [userId],
        orgId,
        "task_status_changed",
        `"${taskTitle}" is now ${TASK_STATUS_LABELS[newStatus] ?? newStatus}`,
        taskTitle,
        link,
      );
    }
  }

  private async sendTaskAssignedNotification(
    taskTitle: string,
    projectId: string,
    orgId: string,
    assigneeId: string,
    ref: TaskRef,
  ): Promise<void> {
    const link = this.dashboardProjectPath(projectId, "tasks");
    const assignee = await this.prisma.user.findUnique({
      where: { id: assigneeId },
      select: { name: true },
    });
    this.integrations.dispatch({
      event: "task.assigned",
      organizationId: orgId,
      projectId,
      actorId: ref.actorId,
      title: `${assignee?.name ?? "Someone"} was assigned: ${taskTitle}`,
      data: { taskId: ref.taskId, taskTitle, assignee: { id: assigneeId, name: assignee?.name ?? null } },
      path: link,
    });
    this.createInAppAndPush(
      [assigneeId],
      orgId,
      "task_assigned",
      `You've been assigned: ${taskTitle}`,
      taskTitle,
      link,
    );
  }
}
