import { describe, test, expect, mock } from "bun:test";
import { DocumentAuditService } from "./document-audit.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { PinoLogger } from "nestjs-pino";

const events = [
  {
    id: "a2", documentId: "doc-1", action: "signed", userId: "client", createdAt: new Date(),
    ipAddress: null, userAgent: null,
    metadata: JSON.stringify({ fieldId: "f1", via: "signing_link", linkIssuedById: "staff" }),
  },
  {
    id: "a1", documentId: "doc-1", action: "signing_link_generated", userId: "staff", createdAt: new Date(),
    ipAddress: null, userAgent: null, metadata: JSON.stringify({ signerId: "client" }),
  },
  {
    id: "a0", documentId: "doc-1", action: "created", userId: "staff", createdAt: new Date(),
    ipAddress: null, userAgent: null, metadata: null,
  },
];

describe("DocumentAuditService.getAuditTrail", () => {
  test("describes signing-link events with the names of the signer and the issuing staff member", async () => {
    const prisma = {
      documentAuditEvent: {
        findMany: mock(async (): Promise<typeof events> => events),
        count: mock(async (): Promise<number> => events.length),
      },
      user: {
        findMany: mock(async () => [
          { id: "staff", name: "Sam Staff", email: "s@test.com" },
          { id: "client", name: "Cara Client", email: "c@test.com" },
        ]),
      },
    };
    const service = new DocumentAuditService(prisma as unknown as PrismaService, { warn: mock() } as unknown as PinoLogger);

    const result = await service.getAuditTrail("doc-1");

    expect(result.data.map((e) => e.detail)).toEqual([
      "Signed through a link issued by Sam Staff, not from the signer's own login",
      "Signing link generated for Cara Client",
      null,
    ]);
    expect(result.data[1].user?.name).toBe("Sam Staff");
  });
});
