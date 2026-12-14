import { test, expect, type APIRequestContext, type APIResponse } from "@playwright/test";
import { getCsrfToken, getOrCreateProject } from "./helpers";

// Runs against the API directly: uploaded bytes are served from the app's own
// origin, so they must never come back as a page or a script.
const API = "http://localhost:3001/api";

const PNG_1X1: Buffer = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

interface CreatedUpdate {
  id: string;
  fileId: string;
}

async function postUpdate(
  request: APIRequestContext,
  projectId: string,
  name: string,
  mimeType: string,
  buffer: Buffer,
): Promise<CreatedUpdate> {
  const res: APIResponse = await request.post(`${API}/updates?projectId=${projectId}`, {
    multipart: {
      content: `User content headers: ${name}`,
      attachment: { name, mimeType, buffer },
    },
    headers: { "x-csrf-token": getCsrfToken() },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as CreatedUpdate;
}

function expectLockedDown(res: APIResponse): void {
  expect(res.status()).toBe(200);
  const headers: Record<string, string> = res.headers();
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
  expect(headers["content-type"] ?? "").not.toMatch(/html|javascript|svg|xml/i);
}

test.describe("User-uploaded content headers", () => {
  test("an attachment claiming text/html is downloaded as an opaque file", async ({ request }) => {
    const projectId: string = await getOrCreateProject(request, "User Content Headers Project");
    const html: Buffer = Buffer.from('<script src="chart.png"></script>');
    const update: CreatedUpdate = await postUpdate(request, projectId, "mockup.txt", "text/html", html);

    for (const url of [`${API}/files/${update.fileId}/download`, `${API}/updates/${update.id}/attachment`]) {
      const res: APIResponse = await request.get(url);
      expectLockedDown(res);
      expect(res.headers()["content-type"]).toMatch(/^text\/plain/);
      expect(res.headers()["content-disposition"]).toMatch(/^attachment;/);
    }
  });

  test("a .png claiming application/javascript is never served as a script", async ({ request }) => {
    const projectId: string = await getOrCreateProject(request, "User Content Headers Project");
    const update: CreatedUpdate = await postUpdate(
      request,
      projectId,
      "chart.png",
      "application/javascript",
      Buffer.from("alert(document.domain)"),
    );

    const res: APIResponse = await request.get(`${API}/updates/${update.id}/attachment`);
    expectLockedDown(res);
    expect(res.headers()["content-type"]).toBe("image/png");
  });

  test("a real image stays inline so previews render", async ({ request }) => {
    const projectId: string = await getOrCreateProject(request, "User Content Headers Project");
    const update: CreatedUpdate = await postUpdate(request, projectId, "photo.png", "image/png", PNG_1X1);

    const res: APIResponse = await request.get(`${API}/updates/${update.id}/attachment`);
    expectLockedDown(res);
    expect(res.headers()["content-type"]).toBe("image/png");
    expect(res.headers()["content-disposition"]).toMatch(/^inline;/);

    const file: APIResponse = await request.get(`${API}/files/${update.fileId}/download`);
    expectLockedDown(file);
    expect(file.headers()["content-type"]).toBe("image/png");
  });

  test("the public logo endpoint sends the same locked-down headers", async ({ request }) => {
    const csrf: string = getCsrfToken();
    const upload: APIResponse = await request.post(`${API}/branding/logo`, {
      multipart: { logo: { name: "logo.png", mimeType: "image/png", buffer: PNG_1X1 } },
      headers: { "x-csrf-token": csrf },
    });
    expect(upload.ok()).toBe(true);
    const branding = (await upload.json()) as { organizationId: string };

    try {
      const res: APIResponse = await request.get(`${API}/branding/logo/${branding.organizationId}`);
      expectLockedDown(res);
      expect(res.headers()["content-type"]).toBe("image/png");
    } finally {
      await request.delete(`${API}/branding/logo`, { headers: { "x-csrf-token": csrf } });
    }
  });
});
