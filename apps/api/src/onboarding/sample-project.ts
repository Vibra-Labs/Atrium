import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { ConfigService } from "@nestjs/config";
import { workspaceCurrency } from "../common/helpers/currency";

/** Real invoices take the last number + 1, so this leaves INV-0001 for the first real one. */
export const SAMPLE_INVOICE_NUMBER = "INV-0000";

const DAY_MS = 24 * 60 * 60 * 1000;

function daysFrom(now: Date, days: number): Date {
  return new Date(now.getTime() + days * DAY_MS);
}

export interface SampleTask {
  title: string;
  description: string | null;
  status: "open" | "in_progress" | "done";
  type: "checkbox" | "decision";
  question: string | null;
  options: string[];
  dueOffsetDays: number | null;
}

export interface SampleProjectPlan {
  project: {
    name: string;
    description: string;
    status: string;
    startDate: Date;
    endDate: Date;
    isSample: true;
  };
  tasks: SampleTask[];
  file: { filename: string; type: "LINK"; url: string; description: string };
  update: { content: string };
  invoice: {
    invoiceNumber: string;
    status: "draft";
    dueDate: Date;
    notes: string;
    lineItems: { description: string; quantity: number; unitPrice: number }[];
  };
}

/**
 * The example project a workspace created at signup starts with, so an owner can see what a
 * client sees before setting anything up. Kept as plain data so its shape is
 * testable without a database.
 */
export function buildSampleProject(now: Date): SampleProjectPlan {
  const at = (days: number): Date => daysFrom(now, days);
  return {
    project: {
      name: "Website Redesign",
      description:
        "An example project to show what your clients see. Open it with \"View as client\", look around, then make it your own or delete it.",
      status: "in_progress",
      startDate: at(-7),
      endDate: at(21),
      isSample: true,
    },
    tasks: [
      {
        title: "Kickoff call",
        description: "Agree on goals, pages and timeline.",
        status: "done",
        type: "checkbox",
        question: null,
        options: [],
        dueOffsetDays: -5,
      },
      {
        title: "Send brand assets (logo, fonts, photos)",
        description: "Upload them here or share a link.",
        status: "open",
        type: "checkbox",
        question: null,
        options: [],
        dueOffsetDays: 3,
      },
      {
        title: "Choose a homepage direction",
        description: null,
        status: "open",
        type: "decision",
        question: "Which homepage direction should we build out?",
        options: ["A: Bold and photo-led", "B: Clean and minimal"],
        dueOffsetDays: 5,
      },
      {
        title: "Review the first design draft",
        description: null,
        status: "in_progress",
        type: "checkbox",
        question: null,
        options: [],
        dueOffsetDays: 10,
      },
    ],
    file: {
      filename: "Homepage wireframe",
      type: "LINK",
      url: "https://www.figma.com/community",
      description: "First pass at the homepage layout.",
    },
    update: {
      content:
        "Kickoff done, thanks for the great call! I've shared the first homepage wireframe below. Next up: pick a homepage direction in Tasks so I can start the full design.",
    },
    invoice: {
      invoiceNumber: SAMPLE_INVOICE_NUMBER,
      status: "draft",
      dueDate: at(14),
      notes: "Sample invoice. Clients can pay online once you connect Stripe.",
      lineItems: [
        { description: "Design deposit (50%)", quantity: 1, unitPrice: 150000 },
        { description: "Stock photography", quantity: 3, unitPrice: 2500 },
      ],
    },
  };
}

@Injectable()
export class SampleProjectService {
  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  async seed(organizationId: string, ownerId: string, now: Date = new Date()): Promise<void> {
    const existing: { id: string } | null = await this.prisma.project.findFirst({
      where: { organizationId, isSample: true },
      select: { id: true },
    });
    if (existing) return;

    const plan: SampleProjectPlan = buildSampleProject(now);
    await this.prisma.$transaction(async (tx) => {
      const project: { id: string } = await tx.project.create({
        data: { ...plan.project, organizationId },
        select: { id: true },
      });
      const projectId: string = project.id;

      for (const [order, t] of plan.tasks.entries()) {
        await tx.task.create({
          data: {
            title: t.title,
            description: t.description,
            status: t.status,
            type: t.type,
            question: t.question,
            order,
            dueDate: t.dueOffsetDays === null ? null : daysFrom(now, t.dueOffsetDays),
            requestedById: ownerId,
            projectId,
            organizationId,
            options: t.options.length
              ? { create: t.options.map((label, i) => ({ label, order: i })) }
              : undefined,
          },
          select: { id: true },
        });
      }

      const file: { id: string } = await tx.file.create({
        data: { ...plan.file, projectId, organizationId, uploadedById: ownerId },
        select: { id: true },
      });

      await tx.projectUpdate.create({
        data: { content: plan.update.content, fileId: file.id, projectId, organizationId, authorId: ownerId },
        select: { id: true },
      });

      const { lineItems, ...invoice }: SampleProjectPlan["invoice"] = plan.invoice;
      await tx.invoice.create({
        data: { ...invoice, projectId, organizationId, currency: await workspaceCurrency(tx, organizationId, this.config), lineItems: { create: lineItems } },
        select: { id: true },
      });
    });
  }
}
