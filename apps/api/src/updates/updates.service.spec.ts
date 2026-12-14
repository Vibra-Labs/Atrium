import { describe, expect, it, mock, beforeEach } from "bun:test";
import { UpdatesService } from "./updates.service";
import {
  NotFoundException,
  ForbiddenException,
} from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { ActivityService } from "../activity/activity.service";
import type { StorageProvider } from "./../files/storage/storage.interface";
import type { Response } from "express";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ORG = "org-1";
const AUTHOR = "user-author";
const ADMIN = "user-admin";
const OTHER = "user-other";
const PROJECT_ID = "project-1";
const UPDATE_ID = "update-1";

interface PrismaArgs {
  where?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

function makeUpdate(overrides: Record<string, unknown> = {}) {
  return {
    id: UPDATE_ID,
    content: "Original content",
    authorId: AUTHOR,
    projectId: PROJECT_ID,
    organizationId: ORG,
    attachmentKey: null,
    attachmentMimeType: null,
    attachmentName: null,
    fileId: null,
    previewPrefs: null,
    createdAt: new Date("2024-01-01T00:00:00Z"),
    updatedAt: new Date("2024-01-01T00:00:00Z"),
    ...overrides,
  };
}

const mockStorage = {
  upload: mock(() => Promise.resolve()),
  download: mock(() => Promise.resolve({ body: null as never, contentType: "" })),
  getSignedUrl: mock(() => Promise.resolve("https://example.com/signed")),
  delete: mock(() => Promise.resolve()),
};

const mockPrisma = {
  projectUpdate: {
    findFirst: mock(() => Promise.resolve(null as unknown)),
    update: mock((args: PrismaArgs) =>
      Promise.resolve({ ...makeUpdate(), ...args.data, id: args.where?.id }),
    ),
  },
  projectClient: {
    findFirst: mock(() => Promise.resolve(null as unknown)),
  },
};

const mockNotifications = {
  notifyProjectUpdate: mock(() => Promise.resolve()),
} as unknown as NotificationsService;

const mockActivity = {} as unknown as ActivityService;

function clearAllMocks() {
  mockPrisma.projectUpdate.findFirst.mockClear();
  mockPrisma.projectUpdate.update.mockClear();
  mockPrisma.projectClient.findFirst.mockClear();
}

describe("UpdatesService.update", () => {
  let service: UpdatesService;

  beforeEach(() => {
    clearAllMocks();
    service = new UpdatesService(
      mockPrisma as unknown as PrismaService,
      mockNotifications,
      mockActivity,
      mockStorage as unknown as StorageProvider,
    );
  });

  it("allows the author to edit their own update", async () => {
    mockPrisma.projectUpdate.findFirst.mockReturnValue(
      Promise.resolve(makeUpdate({ authorId: AUTHOR })),
    );
    // author is a member and IS currently assigned to the project
    mockPrisma.projectClient.findFirst.mockReturnValue(
      Promise.resolve({ id: "pc-1", projectId: PROJECT_ID, userId: AUTHOR }),
    );

    const result = await service.update(
      UPDATE_ID,
      { content: "Updated by author" },
      ORG,
      AUTHOR,
      "member",
    );

    expect(mockPrisma.projectUpdate.update).toHaveBeenCalledWith({
      where: { id: UPDATE_ID },
      data: { content: "Updated by author" },
    });
    expect(result).toBeDefined();
  });

  it("allows an owner to edit another user's update", async () => {
    mockPrisma.projectUpdate.findFirst.mockReturnValue(
      Promise.resolve(makeUpdate({ authorId: OTHER })),
    );

    await service.update(
      UPDATE_ID,
      { content: "Edited by owner" },
      ORG,
      ADMIN,
      "owner",
    );

    expect(mockPrisma.projectUpdate.update).toHaveBeenCalled();
  });

  it("allows an admin to edit another user's update", async () => {
    mockPrisma.projectUpdate.findFirst.mockReturnValue(
      Promise.resolve(makeUpdate({ authorId: OTHER })),
    );

    await service.update(
      UPDATE_ID,
      { content: "Edited by admin" },
      ORG,
      ADMIN,
      "admin",
    );

    expect(mockPrisma.projectUpdate.update).toHaveBeenCalled();
  });

  it("throws ForbiddenException when a member tries to edit someone else's update", async () => {
    mockPrisma.projectUpdate.findFirst.mockReturnValue(
      Promise.resolve(makeUpdate({ authorId: OTHER })),
    );

    try {
      await service.update(
        UPDATE_ID,
        { content: "Hack" },
        ORG,
        AUTHOR,
        "member",
      );
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(ForbiddenException);
    }

    expect(mockPrisma.projectUpdate.update).not.toHaveBeenCalled();
  });

  it("throws NotFoundException when update does not exist", async () => {
    mockPrisma.projectUpdate.findFirst.mockReturnValue(Promise.resolve(null));

    try {
      await service.update(
        "nonexistent",
        { content: "x" },
        ORG,
        AUTHOR,
        "owner",
      );
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(NotFoundException);
    }

    expect(mockPrisma.projectUpdate.update).not.toHaveBeenCalled();
  });

  it("throws ForbiddenException when author is a client no longer assigned to the project", async () => {
    // Author matches, but assertProjectAccess will deny because the client
    // is no longer in projectClient.
    mockPrisma.projectUpdate.findFirst.mockReturnValue(
      Promise.resolve(makeUpdate({ authorId: AUTHOR })),
    );
    mockPrisma.projectClient.findFirst.mockReturnValue(Promise.resolve(null));

    try {
      await service.update(
        UPDATE_ID,
        { content: "x" },
        ORG,
        AUTHOR,
        "member",
      );
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(ForbiddenException);
    }

    expect(mockPrisma.projectUpdate.update).not.toHaveBeenCalled();
  });

  it("scopes the update lookup to the requesting org", async () => {
    mockPrisma.projectUpdate.findFirst.mockReturnValue(
      Promise.resolve(makeUpdate({ authorId: AUTHOR })),
    );

    await service.update(
      UPDATE_ID,
      { content: "scoped" },
      ORG,
      AUTHOR,
      "owner",
    );

    expect(mockPrisma.projectUpdate.findFirst).toHaveBeenCalledWith({
      where: { id: UPDATE_ID, organizationId: ORG },
    });
  });
});

describe("UpdatesService.findTimelineForClient", () => {
  let service: UpdatesService;

  beforeEach(() => {
    clearAllMocks();
    service = new UpdatesService(
      mockPrisma as unknown as PrismaService,
      mockNotifications,
      mockActivity,
      mockStorage as unknown as StorageProvider,
    );
    service.findTimeline = mock(() => Promise.resolve({ data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } })) as never;
  });

  it("refuses a client who isn't on the project", async () => {
    mockPrisma.projectClient.findFirst.mockReturnValue(Promise.resolve(null));
    await expect(service.findTimelineForClient("p1", "client-1", "org-1")).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.findTimeline).not.toHaveBeenCalled();
  });

  it("lets an owner or admin through without being on the project", async () => {
    mockPrisma.projectClient.findFirst.mockReturnValue(Promise.resolve(null));
    await service.findTimelineForClient("p1", "owner-1", "org-1", 1, 20, true);
    expect(mockPrisma.projectClient.findFirst).not.toHaveBeenCalled();
    expect(service.findTimeline).toHaveBeenCalledWith("p1", "org-1", 1, 20, false);
  });
});

describe("UpdatesService.getAttachment", () => {
  let service: UpdatesService;

  function fakeRes(): { res: Response; headers: Record<string, string> } {
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string): void => {
        headers[name.toLowerCase()] = value;
      },
    } as unknown as Response;
    return { res, headers };
  }

  beforeEach(() => {
    clearAllMocks();
    service = new UpdatesService(
      mockPrisma as unknown as PrismaService,
      mockNotifications,
      mockActivity,
      mockStorage as unknown as StorageProvider,
    );
  });

  async function serve(mime: string, name: string, storedType: string): Promise<Record<string, string>> {
    mockPrisma.projectUpdate.findFirst.mockReturnValue(
      Promise.resolve(makeUpdate({ internal: false, attachmentKey: "k", attachmentMimeType: mime, attachmentName: name })),
    );
    const pipe = mock((): void => {});
    mockStorage.download.mockReturnValue(Promise.resolve({ body: { pipe } as never, contentType: storedType }));
    const { res, headers } = fakeRes();
    await service.getAttachment(UPDATE_ID, ORG, ADMIN, "owner", res);
    expect(pipe).toHaveBeenCalledWith(res);
    return headers;
  }

  it("never serves an uploader-claimed text/html as a page", async () => {
    const headers = await serve("text/html", "mockup.html", "text/html");
    expect(headers["content-type"]).toBe("application/octet-stream");
    expect(headers["content-disposition"]).toStartWith("attachment;");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
  });

  it("never echoes a claimed JavaScript type, even on a .png name", async () => {
    const headers = await serve("application/javascript", "chart.png", "application/javascript");
    expect(headers["content-type"]).toBe("image/png");
    expect(headers["x-content-type-options"]).toBe("nosniff");
  });

  it("keeps real images inline so previews still render", async () => {
    const headers = await serve("image/png", "photo.png", "image/png");
    expect(headers["content-type"]).toBe("image/png");
    expect(headers["content-disposition"]).toStartWith("inline;");
  });
});

describe("UpdatesService.findByProject", () => {
  it("points a legacy attachment at the API, never at a presigned bucket URL", async () => {
    const legacy = { ...makeUpdate({ internal: false, attachmentKey: "k", attachmentMimeType: "text/html" }), _count: { comments: 0 } };
    const prisma = {
      projectUpdate: {
        findMany: mock(() => Promise.resolve([legacy])),
        count: mock(() => Promise.resolve(1)),
      },
      user: { findMany: mock(() => Promise.resolve([])) },
    };
    const storage = { ...mockStorage, getSignedUrl: mock(() => Promise.resolve("https://bucket.example/signed")) };
    const service = new UpdatesService(
      prisma as unknown as PrismaService,
      mockNotifications,
      mockActivity,
      storage as unknown as StorageProvider,
    );

    const result = await service.findByProject(PROJECT_ID, ORG);

    expect(result.data[0].attachmentUrl).toBe(`/api/updates/${UPDATE_ID}/attachment`);
    expect(storage.getSignedUrl).not.toHaveBeenCalled();
  });
});
