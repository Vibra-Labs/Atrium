import { describe, expect, it, mock, beforeEach } from "bun:test";
import { FilesService } from "./files.service";
import {
  NotFoundException,
  ForbiddenException,
  PayloadTooLargeException,
  BadRequestException,
} from "@nestjs/common";
import { Readable } from "stream";
import { writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import type { PrismaService } from "../prisma/prisma.service";
import type { ConfigService } from "@nestjs/config";
import type { StorageProvider } from "./storage/storage.interface";

import type { SettingsService } from "../settings/settings.service";

interface PrismaArgs {
  data?: Record<string, unknown>;
  where?: Record<string, unknown>;
}

/** A create call, where the spec knows `data` was supplied. */
interface PrismaCreateArgs {
  data: Record<string, unknown>;
  where?: Record<string, unknown>;
}

interface MockFile {
  originalname: string;
  path: string;
  mimetype: string;
  size: number;
}

/** Stands in for the temp file TempFileInterceptor writes. */
const TEMP_UPLOAD = join(tmpdir(), `atrium-files-spec-${process.pid}`);
writeFileSync(TEMP_UPLOAD, "pdf content");

const mockStorage = {
  upload: mock(async (_key: string, body: Readable): Promise<void> => {
    for await (const _chunk of body) {
      // drain, as a real provider would
    }
  }),
  download: mock((): Promise<unknown> => Promise.resolve({
      body: Readable.from(Buffer.from("data")),
      contentType: "text/plain",
    }),
  ),
  getSignedUrl: mock((): Promise<unknown> => Promise.resolve("https://example.com/signed")),
  delete: mock((_args: unknown): Promise<unknown> => Promise.resolve()),
};

const mockPrisma = {
  project: {
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
    ),
  },
  file: {
    create: mock((args: PrismaArgs): Promise<unknown> => Promise.resolve({ id: "file-1", ...args.data }),
    ),
    findMany: mock((): Promise<unknown[]> => Promise.resolve([])),
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
    update: mock((args: PrismaArgs): Promise<unknown> => Promise.resolve({ id: (args.where as Record<string, string>)?.id ?? "file-1", ...args.data }),
    ),
    delete: mock((_args: unknown): Promise<unknown> => Promise.resolve()),
    deleteMany: mock((): Promise<unknown> => Promise.resolve({ count: 1 })),
    count: mock((): Promise<unknown> => Promise.resolve(0)),
  },
  projectClient: {
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
  },
  invoice: {
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
  },
  document: {
    count: mock((): Promise<unknown> => Promise.resolve(0)),
  },
  documentVersion: {
    count: mock((): Promise<unknown> => Promise.resolve(0)),
  },
  $transaction: mock((fn: (prisma: typeof mockPrisma) => unknown) => fn(mockPrisma)),
};

const mockConfig = {
  get: (key: string, fallback?: string) => {
    if (key === "MAX_FILE_SIZE_MB") return "50";
    return fallback;
  },
};

// Default: max size = 50 MB
const mockSettingsService = {
  getEffectiveMaxFileSize: mock((): Promise<unknown> => Promise.resolve(50)),
};

describe("FilesService", () => {
  let service: FilesService;

  beforeEach(() => {
    service = new FilesService(
      mockPrisma as unknown as PrismaService,
      mockConfig as unknown as ConfigService,
      mockSettingsService as unknown as SettingsService,
      mockStorage as unknown as StorageProvider,
    );
    // Reset the max file size to the default between tests
    mockSettingsService.getEffectiveMaxFileSize.mockImplementation(() =>
      Promise.resolve(50),
    );
  });

  // --- Size validation ---

  it("upload rejects files over size limit with PayloadTooLargeException", async () => {
    const file = {
      originalname: "big.zip",
      path: TEMP_UPLOAD,
      mimetype: "application/zip",
      size: 100 * 1024 * 1024, // 100 MB — exceeds default 50 MB
    } as MockFile;

    try {
      await service.upload(file, "proj-1", "org-1", "user-1");
      expect(true).toBe(false); // must not reach
    } catch (e) {
      expect(e).toBeInstanceOf(PayloadTooLargeException);
    }
  });

  it("error message from PayloadTooLargeException includes actual size and max size", async () => {
    // Set org max to 10 MB so the message is predictable
    mockSettingsService.getEffectiveMaxFileSize.mockImplementation(() =>
      Promise.resolve(10),
    );

    const file = {
      originalname: "large.zip",
      path: TEMP_UPLOAD,
      mimetype: "application/zip",
      size: 25 * 1024 * 1024, // 25 MB
    } as MockFile;

    try {
      await service.upload(file, "proj-1", "org-1", "user-1");
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(PayloadTooLargeException);
      const err = e as PayloadTooLargeException;
      const response = err.getResponse() as Record<string, unknown>;
      const message = String(response.message ?? response);
      // Both the actual size (25MB) and max (10MB) must appear in the message
      expect(message).toContain("25");
      expect(message).toContain("10");
    }
  });

  it("upload does not throw when file is exactly at the size limit", async () => {
    mockSettingsService.getEffectiveMaxFileSize.mockImplementation(() =>
      Promise.resolve(10),
    );
    mockPrisma.project.findFirst.mockReturnValue(
      Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
    );

    const file = {
      originalname: "exact.pdf",
      path: TEMP_UPLOAD,
      mimetype: "application/pdf",
      size: 10 * 1024 * 1024, // exactly 10 MB
    } as MockFile;

    // Should NOT throw — exactly at the limit is allowed
    const result = await service.upload(file, "proj-1", "org-1", "user-1");
    expect(result).toBeDefined();
  });

  it("upload rejects blocked file extensions with BadRequestException", async () => {
    const file = {
      originalname: "malware.exe",
      path: TEMP_UPLOAD,
      mimetype: "application/octet-stream",
      size: 1024,
    } as MockFile;

    try {
      await service.upload(file, "proj-1", "org-1", "user-1");
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
    }
  });

  it("upload creates file record", async () => {
    mockPrisma.project.findFirst.mockReturnValue(
      Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
    );

    const file = {
      originalname: "doc.pdf",
      path: TEMP_UPLOAD,
      mimetype: "application/pdf",
      size: 1024,
    } as MockFile;

    const result = await service.upload(file, "proj-1", "org-1", "user-1");
    expect(result.filename).toBe("doc.pdf");
    expect(mockStorage.upload).toHaveBeenCalled();
  });

  it("upload streams the temp file to storage with its size and mime type", async () => {
    mockPrisma.project.findFirst.mockReturnValue(
      Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
    );
    let streamed = "";
    mockStorage.upload.mockImplementationOnce(async (_key: string, body: Readable): Promise<void> => {
      for await (const chunk of body) streamed += String(chunk);
    });

    await service.upload(
      { originalname: "doc.pdf", path: TEMP_UPLOAD, mimetype: "application/pdf", size: 11 },
      "proj-1", "org-1", "user-1",
    );

    expect(streamed).toBe("pdf content");
    const args = mockStorage.upload.mock.lastCall as unknown as [string, Readable, number, string];
    expect(args[0]).toMatch(/^org-1\/proj-1\/.+-doc\.pdf$/);
    expect(args[2]).toBe(11);
    expect(args[3]).toBe("application/pdf");
  });

  // --- Download authorization ---

  it("download throws when file not found", async () => {
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(null));

    try {
      await service.download("nonexistent", "org-1", "user-1", "owner");
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(NotFoundException);
    }
  });

  it("download allows owner to access any file", async () => {
    const file = {
      id: "file-1",
      filename: "doc.pdf",
      storageKey: "org/proj/doc.pdf",
      projectId: "proj-1",
      organizationId: "org-1",
    };
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(file));

    const result = await service.download("file-1", "org-1", "user-1", "owner");
    expect(result.filename).toBe("doc.pdf");
  });

  it("download prefers the stored row's type over the backend's, falling back when it is unset", async () => {
    const file = { id: "file-1", filename: "a.png", storageKey: "k", projectId: "proj-1", organizationId: "org-1" };
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve({ ...file, mimeType: "image/png" }));
    expect((await service.download("file-1", "org-1", "user-1", "owner")).contentType).toBe("image/png");

    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve({ ...file, mimeType: null }));
    expect((await service.download("file-1", "org-1", "user-1", "owner")).contentType).toBe("text/plain");
  });

  it("download allows admin to access any file", async () => {
    const file = {
      id: "file-1",
      filename: "doc.pdf",
      storageKey: "org/proj/doc.pdf",
      projectId: "proj-1",
      organizationId: "org-1",
    };
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(file));

    const result = await service.download("file-1", "org-1", "user-1", "admin");
    expect(result.filename).toBe("doc.pdf");
  });

  it("download allows member assigned to project", async () => {
    const file = {
      id: "file-1",
      filename: "doc.pdf",
      storageKey: "org/proj/doc.pdf",
      projectId: "proj-1",
      organizationId: "org-1",
    };
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(file));
    mockPrisma.projectClient.findFirst.mockReturnValue(
      Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-1" }),
    );

    const result = await service.download("file-1", "org-1", "user-1", "member");
    expect(result.filename).toBe("doc.pdf");
  });

  it("download rejects member not assigned to project", async () => {
    const file = {
      id: "file-1",
      filename: "doc.pdf",
      storageKey: "org/proj/doc.pdf",
      projectId: "proj-1",
      organizationId: "org-1",
    };
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(file));
    mockPrisma.projectClient.findFirst.mockReturnValue(Promise.resolve(null));

    try {
      await service.download("file-1", "org-1", "user-1", "member");
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(ForbiddenException);
    }
  });

  // --- Download URL ---

  it("getDownloadUrl rejects member not assigned to project", async () => {
    const file = {
      id: "file-1",
      filename: "doc.pdf",
      storageKey: "org/proj/doc.pdf",
      projectId: "proj-1",
      organizationId: "org-1",
    };
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(file));
    mockPrisma.projectClient.findFirst.mockReturnValue(Promise.resolve(null));

    try {
      await service.getDownloadUrl("file-1", "org-1", "user-1", "member");
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(ForbiddenException);
    }
  });

  it("getDownloadUrl allows admin to access any file", async () => {
    const file = {
      id: "file-1",
      filename: "doc.pdf",
      storageKey: "org/proj/doc.pdf",
      projectId: "proj-1",
      organizationId: "org-1",
    };
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(file));

    const result = await service.getDownloadUrl("file-1", "org-1", "user-1", "admin");
    expect(result.url).toBe("/api/files/file-1/download");
  });

  // --- Remove ---

  it("remove deletes from storage and db", async () => {
    const file = {
      id: "file-1",
      type: "UPLOAD",
      storageKey: "org/proj/file.pdf",
      organizationId: "org-1",
    };
    mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(file));
    mockPrisma.invoice.findFirst.mockReturnValue(Promise.resolve(null));

    await service.remove("file-1", "org-1");
    expect(mockPrisma.file.delete).toHaveBeenCalled();
    expect(mockStorage.delete).toHaveBeenCalled();
  });

  // --- createLink ---

  describe("createLink", () => {
    it("rejects an invalid URL", async () => {
      await expect(
        service.createLink("proj-1", "org-1", "user-1", {
          url: "not a url",
          title: "Notes",
        }),
      ).rejects.toThrow();
    });

    it("rejects non-http(s) URLs", async () => {
      await expect(
        service.createLink("proj-1", "org-1", "user-1", {
          url: "ftp://example.com/x",
          title: "Notes",
        }),
      ).rejects.toThrow();
    });

    it("throws NotFoundException when project is not in the org", async () => {
      mockPrisma.project.findFirst.mockReturnValue(Promise.resolve(null));
      await expect(
        service.createLink("proj-1", "org-1", "user-1", {
          url: "https://nextcloud.example.com/s/abc",
          title: "Design brief",
        }),
      ).rejects.toThrow();
    });

    it("persists a LINK-type file entry", async () => {
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );
      const result = await service.createLink("proj-1", "org-1", "user-1", {
        url: "https://nextcloud.example.com/s/abc",
        title: "  Design brief  ",
        description: "  A doc  ",
      });

      expect(result).toBeDefined();
      expect(mockPrisma.file.create).toHaveBeenCalledWith({
        data: {
          filename: "Design brief",
          type: "LINK",
          url: "https://nextcloud.example.com/s/abc",
          description: "A doc",
          projectId: "proj-1",
          organizationId: "org-1",
          uploadedById: "user-1",
        },
      });
    });
  });

  // --- LINK-type guards in download/remove ---

  it("download rejects LINK-type files", async () => {
    mockPrisma.file.findFirst.mockReturnValue(
      Promise.resolve({
        id: "file-1",
        type: "LINK",
        storageKey: null,
        url: "https://example.com",
        projectId: "proj-1",
        organizationId: "org-1",
      }),
    );
    await expect(
      service.download("file-1", "org-1", "user-1", "admin"),
    ).rejects.toThrow();
  });

  it("getDownloadUrl rejects LINK-type files", async () => {
    mockPrisma.file.findFirst.mockReturnValue(
      Promise.resolve({
        id: "file-1",
        type: "LINK",
        storageKey: null,
        projectId: "proj-1",
        organizationId: "org-1",
      }),
    );
    await expect(
      service.getDownloadUrl("file-1", "org-1", "user-1", "admin"),
    ).rejects.toThrow();
  });

  it("remove succeeds for LINK-type files without touching storage keys", async () => {
    const deleteCountBefore = mockStorage.delete.mock.calls.length;
    mockPrisma.file.findFirst.mockReturnValue(
      Promise.resolve({
        id: "file-link-remove",
        type: "LINK",
        storageKey: null,
        organizationId: "org-1",
      }),
    );
    mockPrisma.invoice.findFirst.mockReturnValue(Promise.resolve(null));

    await service.remove("file-link-remove", "org-1");
    expect(mockPrisma.file.delete).toHaveBeenCalled();
    expect(mockStorage.delete.mock.calls.length).toBe(deleteCountBefore);
  });

  // --- uploadAsClient ---

  describe("uploadAsClient", () => {
    const clientFile = {
      originalname: "report.pdf",
      path: TEMP_UPLOAD,
      mimetype: "application/pdf",
      size: 1024,
    } as MockFile;

    it("throws ForbiddenException when client is not assigned to the project", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(Promise.resolve(null));

      try {
        await service.uploadAsClient(clientFile, "proj-1", "org-1", "user-client");
        expect(true).toBe(false); // must not reach
      } catch (e) {
        expect(e).toBeInstanceOf(ForbiddenException);
        expect((e as ForbiddenException).message).toBe(
          "You are not assigned to this project",
        );
      }
    });

    it("throws NotFoundException when the project does not exist in the org", async () => {
      // Client is assigned, but the project is missing (or belongs to another org)
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(Promise.resolve(null));

      try {
        await service.uploadAsClient(clientFile, "proj-1", "org-1", "user-client");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(NotFoundException);
      }
    });

    it("throws NotFoundException when the project is archived", async () => {
      // uploadAsClient queries with archivedAt: null — an archived project is invisible.
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      // Prisma returns null because the archivedAt filter excludes the project
      mockPrisma.project.findFirst.mockReturnValue(Promise.resolve(null));

      try {
        await service.uploadAsClient(clientFile, "proj-1", "org-1", "user-client");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(NotFoundException);
        expect((e as NotFoundException).message).toBe("Project not found");
      }
    });

    it("verifies the project query enforces archivedAt: null", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );

      await service.uploadAsClient(clientFile, "proj-1", "org-1", "user-client");

      // Second findFirst call is the project lookup inside uploadAsClient
      const projectFindCalls = mockPrisma.project.findFirst.mock.calls;
      const uploadAsClientCall = projectFindCalls.find(
        (c: unknown[]) => (c[0] as Record<string, Record<string, unknown>> | undefined)?.where?.archivedAt === null,
      );
      expect(uploadAsClientCall).toBeDefined();
    });

    it("marks an upload made for a form question, so the client can discard it later", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );

      const result: { formUpload?: boolean } = await service.uploadAsClient(clientFile, "proj-1", "org-1", "user-client", true);
      expect(result.formUpload).toBe(true);
    });

    it("leaves a Files tab upload unmarked", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );

      const result: { formUpload?: boolean } = await service.uploadAsClient(clientFile, "proj-1", "org-1", "user-client");
      expect(result.formUpload).toBe(false);
    });

    it("verifies the project client assignment lookup uses the correct userId and projectId", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );

      await service.uploadAsClient(clientFile, "proj-1", "org-1", "user-client");

      expect(mockPrisma.projectClient.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            projectId: "proj-1",
            userId: "user-client",
          }),
        }),
      );
    });

    it("successfully uploads a file for an assigned client on an active project", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );

      const result = await service.uploadAsClient(
        clientFile,
        "proj-1",
        "org-1",
        "user-client",
      );

      expect(result).toBeDefined();
      expect(result.filename).toBe("report.pdf");
      expect(mockStorage.upload).toHaveBeenCalled();
      expect(mockPrisma.file.create).toHaveBeenCalled();
    });

    it("stores the file under the correct organizationId and projectId", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-2", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-2", organizationId: "org-2" }),
      );

      await service.uploadAsClient(clientFile, "proj-2", "org-2", "user-client");

      const createCall = mockPrisma.file.create.mock.calls.at(-1)![0] as PrismaCreateArgs;
      expect(createCall.data.projectId).toBe("proj-2");
      expect(createCall.data.organizationId).toBe("org-2");
    });

    it("records the uploading client as uploadedById", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );

      await service.uploadAsClient(clientFile, "proj-1", "org-1", "user-client");

      const createCall = mockPrisma.file.create.mock.calls.at(-1)![0] as PrismaCreateArgs;
      expect(createCall.data.uploadedById).toBe("user-client");
    });

    it("rejects blocked file extensions even for assigned clients", async () => {
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );

      const exeFile = {
        originalname: "virus.exe",
        path: TEMP_UPLOAD,
        mimetype: "application/octet-stream",
        size: 512,
      } as MockFile;

      try {
        await service.uploadAsClient(exeFile, "proj-1", "org-1", "user-client");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
      }
    });

    it("rejects files over the org size limit even for assigned clients", async () => {
      mockSettingsService.getEffectiveMaxFileSize.mockImplementation(() =>
        Promise.resolve(5),
      );
      mockPrisma.projectClient.findFirst.mockReturnValue(
        Promise.resolve({ id: "pc-1", projectId: "proj-1", userId: "user-client" }),
      );
      mockPrisma.project.findFirst.mockReturnValue(
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      );

      const bigFile = {
        originalname: "huge.pdf",
        path: TEMP_UPLOAD,
        mimetype: "application/pdf",
        size: 20 * 1024 * 1024, // 20 MB > 5 MB limit
      } as MockFile;

      try {
        await service.uploadAsClient(bigFile, "proj-1", "org-1", "user-client");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(PayloadTooLargeException);
      }
    });
  });

  // --- update ---

  describe("update", () => {
    it("refuses to change the URL of a link kept only as a document version", async () => {
      mockPrisma.file.findFirst.mockReturnValue(
        Promise.resolve({ id: "f1", type: "LINK", projectId: "p1", organizationId: "org-1" }),
      );
      mockPrisma.document.count.mockReturnValueOnce(Promise.resolve(0));
      mockPrisma.documentVersion.count.mockReturnValueOnce(Promise.resolve(1));
      await expect(
        service.update("f1", { url: "https://evil.example" }, "org-1", "u1", "owner"),
      ).rejects.toThrow("Upload a new version instead");
    });

    it("refuses to change the URL of a link that belongs to a document", async () => {
      mockPrisma.file.findFirst.mockReturnValue(
        Promise.resolve({ id: "f1", type: "LINK", projectId: "p1", organizationId: "org-1" }),
      );
      mockPrisma.document.count.mockReturnValueOnce(Promise.resolve(1));
      await expect(
        service.update("f1", { url: "https://evil.example" }, "org-1", "u1", "owner"),
      ).rejects.toThrow("Upload a new version instead");
    });

    it("updates filename on an UPLOAD-type file", async () => {
      mockPrisma.file.findFirst.mockReturnValue(
        Promise.resolve({
          id: "file-1",
          type: "UPLOAD",
          filename: "old.pdf",
          storageKey: "org/proj/old.pdf",
          projectId: "proj-1",
          organizationId: "org-1",
        }),
      );

      const result = await service.update(
        "file-1",
        { filename: "new.pdf" },
        "org-1",
        "user-1",
        "owner",
      );

      expect(mockPrisma.file.update).toHaveBeenCalledWith({
        where: { id: "file-1" },
        data: { filename: "new.pdf" },
      });
      expect(result).toBeDefined();
    });

    it("updates filename, description, and url on a LINK-type file", async () => {
      mockPrisma.file.findFirst.mockReturnValue(
        Promise.resolve({
          id: "file-link-1",
          type: "LINK",
          filename: "Old title",
          url: "https://example.com/old",
          description: "Old desc",
          projectId: "proj-1",
          organizationId: "org-1",
        }),
      );

      await service.update(
        "file-link-1",
        {
          filename: "New title",
          description: "New desc",
          url: "https://example.com/new",
        },
        "org-1",
        "user-1",
        "owner",
      );

      expect(mockPrisma.file.update).toHaveBeenCalledWith({
        where: { id: "file-link-1" },
        data: {
          filename: "New title",
          description: "New desc",
          url: "https://example.com/new",
        },
      });
    });

    it("rejects url edits on UPLOAD-type files with BadRequestException", async () => {
      mockPrisma.file.findFirst.mockReturnValue(
        Promise.resolve({
          id: "file-1",
          type: "UPLOAD",
          filename: "doc.pdf",
          storageKey: "org/proj/doc.pdf",
          projectId: "proj-1",
          organizationId: "org-1",
        }),
      );
      const callsBefore = mockPrisma.file.update.mock.calls.length;

      try {
        await service.update(
          "file-1",
          { url: "https://example.com/bad" },
          "org-1",
          "user-1",
          "owner",
        );
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
      }

      // Should not have invoked prisma.file.update during this test
      expect(mockPrisma.file.update.mock.calls.length).toBe(callsBefore);
    });

    it("throws NotFoundException when file does not exist", async () => {
      mockPrisma.file.findFirst.mockReturnValue(Promise.resolve(null));

      try {
        await service.update("missing", { filename: "x" }, "org-1", "user-1", "owner");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(NotFoundException);
      }
    });

    it("rejects updates with no fields provided", async () => {
      mockPrisma.file.findFirst.mockReturnValue(
        Promise.resolve({
          id: "file-1",
          type: "UPLOAD",
          filename: "doc.pdf",
          storageKey: "org/proj/doc.pdf",
          projectId: "proj-1",
          organizationId: "org-1",
        }),
      );

      try {
        await service.update("file-1", {}, "org-1", "user-1", "owner");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
      }
    });

    it("rejects non-http(s) URLs on LINK-type files", async () => {
      mockPrisma.file.findFirst.mockReturnValue(
        Promise.resolve({
          id: "file-link-1",
          type: "LINK",
          filename: "Old",
          url: "https://example.com/old",
          projectId: "proj-1",
          organizationId: "org-1",
        }),
      );

      try {
        await service.update(
          "file-link-1",
          { url: "ftp://example.com/bad" },
          "org-1",
          "user-1",
          "owner",
        );
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
      }
    });

    it("rejects malformed URL strings on LINK-type files", async () => {
      mockPrisma.file.findFirst.mockReturnValue(
        Promise.resolve({
          id: "file-link-1",
          type: "LINK",
          filename: "Old",
          url: "https://example.com/old",
          projectId: "proj-1",
          organizationId: "org-1",
        }),
      );

      try {
        await service.update(
          "file-link-1",
          { url: "not a url" },
          "org-1",
          "user-1",
          "owner",
        );
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
      }
    });
  });

});
