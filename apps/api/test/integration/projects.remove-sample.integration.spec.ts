import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { Test } from "@nestjs/testing";
import { assertDisposableDatabase } from "./guard";
import { PrismaService } from "../../src/prisma/prisma.service";
import { PursuitStagesService } from "../../src/projects/pursuit-stages.service";
import { ProjectsService } from "../../src/projects/projects.service";
import { ContactSyncService } from "../../src/contact-sync/contact-sync.service";
import { SAMPLE_INVOICE_NUMBER } from "../../src/onboarding/sample-project";

let service: ProjectsService;
let prisma: PrismaService;
let orgId: string;

beforeAll(async () => {
  assertDisposableDatabase();
  const mod = await Test.createTestingModule({
    providers: [
      ProjectsService,
      PursuitStagesService,
      PrismaService,
      { provide: ContactSyncService, useValue: {} },
    ],
  }).compile();
  service = mod.get(ProjectsService);
  prisma = mod.get(PrismaService);
  const s: string = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  orgId = (await prisma.organization.create({ data: { id: `rs-org-${s}`, name: `rs-${s}`, slug: `rs-${s}` } })).id;
});

afterAll(async () => {
  await prisma?.invoice.deleteMany({ where: { organizationId: orgId } });
  await prisma?.organization.deleteMany({ where: { id: orgId } });
  await prisma?.$disconnect();
});

async function invoice(projectId: string, invoiceNumber: string, status: string): Promise<string> {
  const created: { id: string } = await prisma.invoice.create({
    data: { invoiceNumber, status, projectId, organizationId: orgId },
  });
  return created.id;
}

describe("ProjectsService.remove on the sample project", () => {
  it("deletes only the seeded draft and keeps invoices the owner made on it", async () => {
    const project: { id: string } = await prisma.project.create({
      data: { name: "Sample", organizationId: orgId, isSample: true },
    });
    const seeded: string = await invoice(project.id, SAMPLE_INVOICE_NUMBER, "draft");
    // Creating an invoice, or recording one paid without sending it, leaves the project a sample.
    const ownDraft: string = await invoice(project.id, "INV-0001", "draft");
    const ownPaid: string = await invoice(project.id, "INV-0002", "paid");

    await service.remove(project.id, orgId);

    const left = await prisma.invoice.findMany({
      where: { id: { in: [seeded, ownDraft, ownPaid] } },
      select: { id: true, projectId: true },
    });
    expect(left.map((i) => i.id).sort()).toEqual([ownDraft, ownPaid].sort());
    expect(left.every((i) => i.projectId === null)).toBe(true);
  });

  it("keeps every invoice of a real project", async () => {
    const project: { id: string } = await prisma.project.create({
      data: { name: "Real", organizationId: orgId, isSample: false },
    });
    const id: string = await invoice(project.id, "INV-0003", "draft");

    await service.remove(project.id, orgId);

    expect(await prisma.invoice.count({ where: { id } })).toBe(1);
  });
});
