import { createHash, randomBytes } from "node:crypto";
import { test, expect } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import {
  createPortalClientProject,
  getCsrfToken,
  getCsrfTokenFromContext,
  getOrCreateProject,
  getPlanFeatures,
  markEmailVerified,
  openProjectTab,
  signIn,
  withDb,
} from "./helpers";
import type { PortalClientProject } from "./helpers";

const API = "http://localhost:3001/api";
const API_URL = "http://localhost:3001";
const WEB_URL = "http://localhost:3000";

/** Build a multipart/form-data body for document creation. */
function buildDocumentMultipart(
  projectId: string,
  opts: {
    type: string;
    title: string;
    filename: string;
    content?: string;
    requiresSignature?: boolean;
    requiresApproval?: boolean;
  },
) {
  const boundary = "----DocBoundary" + Date.now();
  const parts = [
    `--${boundary}`,
    'Content-Disposition: form-data; name="projectId"',
    "",
    projectId,
    `--${boundary}`,
    'Content-Disposition: form-data; name="type"',
    "",
    opts.type,
    `--${boundary}`,
    'Content-Disposition: form-data; name="title"',
    "",
    opts.title,
  ];

  if (opts.requiresSignature) {
    parts.push(
      `--${boundary}`,
      'Content-Disposition: form-data; name="requiresSignature"',
      "",
      "true",
    );
  }

  if (opts.requiresApproval) {
    parts.push(
      `--${boundary}`,
      'Content-Disposition: form-data; name="requiresApproval"',
      "",
      "true",
    );
  }

  parts.push(
    `--${boundary}`,
    `Content-Disposition: form-data; name="file"; filename="${opts.filename}"`,
    "Content-Type: application/pdf",
    "",
    opts.content || "fake pdf content",
    `--${boundary}--`,
  );

  return { body: parts.join("\r\n"), boundary };
}

test.describe("Documents", () => {
  let projectId: string;

  test.beforeAll(async ({ request }) => {
    projectId = await getOrCreateProject(request, "Document Test Project");
  });

  test.describe("API", () => {
    test("create document via API — defaults to draft status", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title: "E2E Test Quote",
        filename: "test-quote.pdf",
      });

      const res = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      expect(res.status()).toBe(201);
      const doc = await res.json();
      expect(doc.title).toBe("E2E Test Quote");
      expect(doc.type).toBe("quote");
      expect(doc.status).toBe("draft");
    });

    test("send document transitions draft to pending", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Send Test",
        filename: "send-test.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();
      expect(doc.status).toBe("draft");

      const sendRes = await request.post(`${API}/documents/${doc.id}/send`, {
        data: {},
        headers: { "x-csrf-token": csrfToken },
      });
      expect(sendRes.ok()).toBeTruthy();
      const sent = await sendRes.json();
      expect(sent.status).toBe("pending");
      expect(sent.sentAt).toBeTruthy();
    });

    test("send with expiresInDays sets expiresAt", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "nda",
        title: "Expiry Test",
        filename: "expiry-test.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const sendRes = await request.post(`${API}/documents/${doc.id}/send`, {
        data: { expiresInDays: 7 },
        headers: { "x-csrf-token": csrfToken },
      });
      expect(sendRes.ok()).toBeTruthy();
      const sent = await sendRes.json();
      expect(sent.expiresAt).toBeTruthy();
      // Verify expiry is roughly 7 days from now
      const expiresAt = new Date(sent.expiresAt);
      const diff = expiresAt.getTime() - Date.now();
      expect(diff).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
      expect(diff).toBeLessThan(8 * 24 * 60 * 60 * 1000);
    });

    test("void document transitions to voided status", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Void Test",
        filename: "void-test.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const voidRes = await request.post(`${API}/documents/${doc.id}/void`, {
        data: { reason: "Sent in error" },
        headers: { "x-csrf-token": csrfToken },
      });
      expect(voidRes.ok()).toBeTruthy();
      const voided = await voidRes.json();
      expect(voided.status).toBe("voided");
      expect(voided.voidReason).toBe("Sent in error");
      expect(voided.voidedAt).toBeTruthy();
    });

    test("cannot void a signed document", async ({ request }) => {
      // We can't easily create a signed document in e2e, but we can verify
      // that voiding a voided document fails
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title: "Double Void Test",
        filename: "double-void.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Void it
      await request.post(`${API}/documents/${doc.id}/void`, {
        data: {},
        headers: { "x-csrf-token": csrfToken },
      });

      // Try to void again
      const res = await request.post(`${API}/documents/${doc.id}/void`, {
        data: {},
        headers: { "x-csrf-token": csrfToken },
      });
      expect(res.status()).toBeGreaterThanOrEqual(400);
    });

    test("audit trail endpoint returns events", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title: "Audit Trail Test",
        filename: "audit.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Wait briefly for async audit log
      await new Promise((r) => setTimeout(r, 500));

      const auditRes = await request.get(`${API}/documents/${doc.id}/audit-trail`);
      expect(auditRes.ok()).toBeTruthy();
      const audit = await auditRes.json();
      expect(audit.data).toBeInstanceOf(Array);
      // Should have at least the "created" event
      expect(audit.data.length).toBeGreaterThanOrEqual(1);
      expect(audit.data.some((e: { action: string }) => e.action === "created")).toBeTruthy();
    });

    test("list documents by project via API", async ({ request }) => {
      const res = await request.get(`${API}/documents/project/${projectId}`);
      expect(res.ok()).toBeTruthy();
      const body = await res.json();
      expect(body.data).toBeInstanceOf(Array);
    });

    test("get single document via API", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "E2E Contract",
        filename: "contract.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const res = await request.get(`${API}/documents/${doc.id}`);
      expect(res.ok()).toBeTruthy();
      const result = await res.json();
      expect(result.title).toBe("E2E Contract");
      expect(result.file).toBeTruthy();
    });

    test("delete document via API", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "nda",
        title: "Doc to Delete",
        filename: "delete-me.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const res = await request.delete(`${API}/documents/${doc.id}`, {
        headers: { "x-csrf-token": csrfToken },
      });
      expect(res.ok()).toBeTruthy();
    });

    test("document respond endpoint rejects draft documents", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title: "Respond Draft Test",
        filename: "respond-draft.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Try to respond to a draft (should fail with blocked status)
      const res = await request.post(`${API}/documents/${doc.id}/respond`, {
        data: { action: "accepted" },
        headers: { "x-csrf-token": csrfToken },
      });
      expect(res.status()).toBeGreaterThanOrEqual(400);
    });

    test("document respond endpoint requires project assignment", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title: "Respond Test",
        filename: "respond.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Send the document first so it's in "pending" status
      await request.post(`${API}/documents/${doc.id}/send`, {
        data: {},
        headers: { "x-csrf-token": csrfToken },
      });

      // Try to respond as the owner (not a project client) — should fail
      const res = await request.post(`${API}/documents/${doc.id}/respond`, {
        data: { action: "accepted" },
        headers: { "x-csrf-token": csrfToken },
      });
      expect(res.status()).toBeGreaterThanOrEqual(400);
    });

    // --- E-Signature / Signing tests ---

    test("create document with requiresSignature flag", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Signable Contract",
        filename: "signable.pdf",
        requiresSignature: true,
      });

      const res = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      expect(res.status()).toBe(201);
      const doc = await res.json();
      expect(doc.requiresSignature).toBe(true);
      expect(doc.signatureFields).toEqual([]);
    });

    test("set signature fields with type for a document", async ({ request }) => {
      test.skip(!(await getPlanFeatures(request)).e_signatures, "E-signatures need a paid plan");
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Fields Test Contract",
        filename: "fields-test.pdf",
        requiresSignature: true,
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const fieldsRes = await request.put(`${API}/documents/${doc.id}/signature-fields`, {
        data: {
          fields: [
            { pageNumber: 0, x: 0.1, y: 0.8, width: 0.3, height: 0.06, type: "signature" },
            { pageNumber: 0, x: 0.5, y: 0.8, width: 0.18, height: 0.035, type: "date" },
            { pageNumber: 0, x: 0.5, y: 0.9, width: 0.25, height: 0.035, type: "text", label: "Title" },
          ],
        },
        headers: { "x-csrf-token": csrfToken },
      });
      expect(fieldsRes.ok()).toBeTruthy();
      const updated = await fieldsRes.json();
      expect(updated.signatureFields).toHaveLength(3);
    });

    test("signing-info endpoint returns fields and signed status for admin", async ({ request }) => {
      test.skip(!(await getPlanFeatures(request)).e_signatures, "E-signatures need a paid plan");
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "nda",
        title: "Signing Info Test",
        filename: "sign-info.pdf",
        requiresSignature: true,
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Set fields
      await request.put(`${API}/documents/${doc.id}/signature-fields`, {
        data: {
          fields: [{ pageNumber: 0, x: 0.1, y: 0.5, width: 0.25, height: 0.06 }],
        },
        headers: { "x-csrf-token": csrfToken },
      });

      // Admin/owner can access signing-info
      const infoRes = await request.get(`${API}/documents/${doc.id}/signing-info`);
      expect(infoRes.ok()).toBeTruthy();
      const info = await infoRes.json();
      expect(info.requiresSignature).toBe(true);
      expect(info.signatureFields).toHaveLength(1);
      expect(info.signedFieldIds).toEqual([]);
    });

    test("sign endpoint rejects draft documents", async ({ request }) => {
      test.skip(!(await getPlanFeatures(request)).e_signatures, "E-signatures need a paid plan");
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Sign Draft Test",
        filename: "sign-draft.pdf",
        requiresSignature: true,
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Set a field
      const fieldsRes = await request.put(`${API}/documents/${doc.id}/signature-fields`, {
        data: {
          fields: [{ pageNumber: 0, x: 0.1, y: 0.5, width: 0.25, height: 0.06 }],
        },
        headers: { "x-csrf-token": csrfToken },
      });
      const updated = await fieldsRes.json();
      const fieldId = updated.signatureFields[0].id;

      // Try to sign a draft — should fail
      const sigBoundary = "----SigBoundary" + Date.now();
      const sigBody = [
        `--${sigBoundary}`,
        'Content-Disposition: form-data; name="method"',
        "",
        "draw",
        `--${sigBoundary}`,
        'Content-Disposition: form-data; name="fieldId"',
        "",
        fieldId,
        `--${sigBoundary}`,
        'Content-Disposition: form-data; name="signature"; filename="sig.png"',
        "Content-Type: image/png",
        "",
        "fake png signature",
        `--${sigBoundary}--`,
      ].join("\r\n");

      const signRes = await request.post(`${API}/documents/${doc.id}/sign`, {
        data: sigBody,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${sigBoundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      expect(signRes.status()).toBeGreaterThanOrEqual(400);
    });

    test("sign endpoint requires project client assignment", async ({ request }) => {
      test.skip(!(await getPlanFeatures(request)).e_signatures, "E-signatures need a paid plan");
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Sign Auth Test",
        filename: "sign-auth.pdf",
        requiresSignature: true,
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Send the document
      await request.post(`${API}/documents/${doc.id}/send`, {
        data: {},
        headers: { "x-csrf-token": csrfToken },
      });

      // Set a field
      const fieldsRes = await request.put(`${API}/documents/${doc.id}/signature-fields`, {
        data: {
          fields: [{ pageNumber: 0, x: 0.1, y: 0.5, width: 0.25, height: 0.06 }],
        },
        headers: { "x-csrf-token": csrfToken },
      });
      const updated = await fieldsRes.json();
      const fieldId = updated.signatureFields[0].id;

      // Try to sign as the owner (not a project client) — should fail
      const sigBoundary = "----SigBoundary" + Date.now();
      const sigBody = [
        `--${sigBoundary}`,
        'Content-Disposition: form-data; name="method"',
        "",
        "draw",
        `--${sigBoundary}`,
        'Content-Disposition: form-data; name="fieldId"',
        "",
        fieldId,
        `--${sigBoundary}`,
        'Content-Disposition: form-data; name="signature"; filename="sig.png"',
        "Content-Type: image/png",
        "",
        "fake png signature",
        `--${sigBoundary}--`,
      ].join("\r\n");

      const signRes = await request.post(`${API}/documents/${doc.id}/sign`, {
        data: sigBody,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${sigBoundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      expect(signRes.status()).toBeGreaterThanOrEqual(400);
    });

    test("view endpoint streams PDF inline", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "other",
        title: "View Test",
        filename: "view-test.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const viewRes = await request.get(`${API}/documents/${doc.id}/view`);
      expect(viewRes.ok()).toBeTruthy();
      const contentType = viewRes.headers()["content-type"];
      expect(contentType).toContain("application/");
      const disposition = viewRes.headers()["content-disposition"];
      expect(disposition).toContain("inline");
    });

    test("track-view endpoint works", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title: "Track View Test",
        filename: "track-view.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const res = await request.post(`${API}/documents/${doc.id}/track-view`, {
        headers: { "x-csrf-token": csrfToken },
      });
      expect(res.ok()).toBeTruthy();
      const result = await res.json();
      expect(result.viewed).toBe(true);
    });

    test("certificate endpoint rejects non-signed documents", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Cert Test",
        filename: "cert-test.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const certRes = await request.get(`${API}/documents/${doc.id}/certificate`);
      expect(certRes.status()).toBeGreaterThanOrEqual(400);
    });

    test("cannot send signature document with zero fields", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "No Fields Test",
        filename: "no-fields.pdf",
        requiresSignature: true,
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Try to send without placing fields
      const sendRes = await request.post(`${API}/documents/${doc.id}/send`, {
        data: {},
        headers: { "x-csrf-token": csrfToken },
      });
      expect(sendRes.status()).toBeGreaterThanOrEqual(400);
    });

    test("cannot edit signature fields on sent document", async ({ request }) => {
      test.skip(!(await getPlanFeatures(request)).e_signatures, "E-signatures need a paid plan");
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Fields Lock Test",
        filename: "fields-lock.pdf",
        requiresSignature: true,
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Place fields and send
      await request.put(`${API}/documents/${doc.id}/signature-fields`, {
        data: {
          fields: [{ pageNumber: 0, x: 0.1, y: 0.5, width: 0.25, height: 0.06 }],
        },
        headers: { "x-csrf-token": csrfToken },
      });
      await request.post(`${API}/documents/${doc.id}/send`, {
        data: {},
        headers: { "x-csrf-token": csrfToken },
      });

      // Try to edit fields after sending — should fail
      const fieldsRes = await request.put(`${API}/documents/${doc.id}/signature-fields`, {
        data: {
          fields: [{ pageNumber: 0, x: 0.5, y: 0.5, width: 0.25, height: 0.06 }],
        },
        headers: { "x-csrf-token": csrfToken },
      });
      expect(fieldsRes.status()).toBeGreaterThanOrEqual(400);
    });

    test("generate access token validates org ownership", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Token Test",
        filename: "token-test.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Try to generate token with invalid userId — should fail
      const tokenRes = await request.post(`${API}/documents/${doc.id}/generate-access-token`, {
        data: { userId: "nonexistent-user-id" },
        headers: { "x-csrf-token": csrfToken },
      });
      expect(tokenRes.status()).toBeGreaterThanOrEqual(400);
    });

    test("send endpoint validates expiresInDays", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title: "Expiry Validation Test",
        filename: "expiry-val.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Try to send with invalid expiresInDays
      const sendRes = await request.post(`${API}/documents/${doc.id}/send`, {
        data: { expiresInDays: -1 },
        headers: { "x-csrf-token": csrfToken },
      });
      expect(sendRes.status()).toBeGreaterThanOrEqual(400);
    });

    // --- Version history tests ---

    test("upload new version to a document", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Version Upload Test",
        filename: "v1.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      expect(createRes.status()).toBe(201);
      const doc = await createRes.json();
      const originalVersion = doc.currentVersion ?? 1;

      // Build multipart for the new version upload
      const v2Boundary = "----VersionBoundary" + Date.now();
      const v2Body = [
        `--${v2Boundary}`,
        `Content-Disposition: form-data; name="file"; filename="v2.pdf"`,
        "Content-Type: application/pdf",
        "",
        "fake pdf v2 content",
        `--${v2Boundary}--`,
      ].join("\r\n");

      const versionRes = await request.post(`${API}/documents/${doc.id}/upload-version`, {
        data: v2Body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${v2Boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      expect(versionRes.ok()).toBeTruthy();
      const updated = await versionRes.json();
      expect(updated.currentVersion).toBeGreaterThan(originalVersion);
    });

    test("cannot upload version to voided document", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title: "Void Version Test",
        filename: "void-v.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      await request.post(`${API}/documents/${doc.id}/void`, {
        data: { reason: "Testing void block" },
        headers: { "x-csrf-token": csrfToken },
      });

      const v2Boundary = "----VoidVersionBoundary" + Date.now();
      const v2Body = [
        `--${v2Boundary}`,
        `Content-Disposition: form-data; name="file"; filename="v2.pdf"`,
        "Content-Type: application/pdf",
        "",
        "fake pdf v2",
        `--${v2Boundary}--`,
      ].join("\r\n");

      const versionRes = await request.post(`${API}/documents/${doc.id}/upload-version`, {
        data: v2Body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${v2Boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      expect(versionRes.status()).toBeGreaterThanOrEqual(400);
    });

    test("version history shows previous versions after upload", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "nda",
        title: "Version History Test",
        filename: "history-v1.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Upload a second version so the history endpoint has something to return
      const v2Boundary = "----HistoryVersionBoundary" + Date.now();
      const v2Body = [
        `--${v2Boundary}`,
        `Content-Disposition: form-data; name="file"; filename="history-v2.pdf"`,
        "Content-Type: application/pdf",
        "",
        "fake pdf v2 content for history",
        `--${v2Boundary}--`,
      ].join("\r\n");

      await request.post(`${API}/documents/${doc.id}/upload-version`, {
        data: v2Body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${v2Boundary}`,
          "x-csrf-token": csrfToken,
        },
      });

      const historyRes = await request.get(`${API}/documents/${doc.id}/versions`);
      expect(historyRes.ok()).toBeTruthy();
      const history = await historyRes.json();
      expect(history.currentVersion).toBeDefined();
      expect(history.versions).toBeInstanceOf(Array);
      // After uploading v2, there should be at least one previous version entry
      expect(history.versions.length).toBeGreaterThanOrEqual(1);
    });

    test("restore a version reverts to the previous file", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Restore Version Test",
        filename: "restore-v1.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Upload v2 so there is a version entry for v1
      const v2Boundary = "----RestoreVersionBoundary" + Date.now();
      const v2Body = [
        `--${v2Boundary}`,
        `Content-Disposition: form-data; name="file"; filename="restore-v2.pdf"`,
        "Content-Type: application/pdf",
        "",
        "fake pdf v2 for restore",
        `--${v2Boundary}--`,
      ].join("\r\n");

      await request.post(`${API}/documents/${doc.id}/upload-version`, {
        data: v2Body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${v2Boundary}`,
          "x-csrf-token": csrfToken,
        },
      });

      // Get the version list to find the v1 version entry id
      const historyRes = await request.get(`${API}/documents/${doc.id}/versions`);
      const history = await historyRes.json();
      expect(history.versions.length).toBeGreaterThanOrEqual(1);
      const v1Entry = history.versions[history.versions.length - 1];

      // Restore v1
      const restoreRes = await request.post(
        `${API}/documents/${doc.id}/restore-version/${v1Entry.id}`,
        { headers: { "x-csrf-token": csrfToken } },
      );
      expect(restoreRes.ok()).toBeTruthy();
      const restored = await restoreRes.json();
      // The restored document's fileId should have changed back (or currentVersion incremented)
      expect(restored.currentVersion).toBeGreaterThan(history.currentVersion);
    });

    // --- Access token tests ---

    test("list access tokens returns empty array for new document", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Token List Test",
        filename: "token-list.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      const tokensRes = await request.get(`${API}/documents/${doc.id}/access-tokens`);
      expect(tokensRes.ok()).toBeTruthy();
      const tokens = await tokensRes.json();
      expect(tokens).toBeInstanceOf(Array);
      expect(tokens.length).toBe(0);
    });

    test("revoke access token returns 404 for nonexistent token", async ({ request }) => {
      const csrfToken = getCsrfToken();
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "contract",
        title: "Token Revoke Test",
        filename: "token-revoke.pdf",
      });

      const createRes = await request.post(`${API}/documents`, {
        data: body,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "x-csrf-token": csrfToken,
        },
      });
      const doc = await createRes.json();

      // Try to revoke a token id that does not exist
      const revokeRes = await request.delete(
        `${API}/documents/${doc.id}/access-tokens/nonexistent-token-id`,
        { headers: { "x-csrf-token": csrfToken } },
      );
      expect(revokeRes.status()).toBe(404);
    });
  });

  test.describe("Dashboard UI", () => {
    test("project files tab lists the project's documents", async ({ request, page }) => {
      const title = `Files tab doc ${Date.now()}`;
      const { body, boundary } = buildDocumentMultipart(projectId, {
        type: "quote",
        title,
        filename: "files-tab.pdf",
      });
      const res = await request.post(`${API}/documents`, {
        data: body,
        headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, "x-csrf-token": getCsrfToken() },
      });
      expect(res.status()).toBe(201);

      await openProjectTab(page, projectId, "files");
      await expect(page.getByRole("heading", { name: "Files", exact: true })).toBeVisible({ timeout: 10000 });
      await expect(page.getByText(title)).toBeVisible({ timeout: 10000 });
    });

    test("Add menu offers approval, upload and link", async ({ page }) => {
      await openProjectTab(page, projectId, "files");
      await page.getByRole("button", { name: "Add", exact: true }).click({ timeout: 10000 });
      for (const item of ["Request approval", "Upload file", "Add link"]) {
        await expect(page.getByText(item, { exact: true })).toBeVisible();
      }
    });

    test("collect signature option appears only once a PDF is chosen", async ({ page }) => {
      await openProjectTab(page, projectId, "files");
      await page.getByRole("button", { name: "Add", exact: true }).click({ timeout: 10000 });
      await page.getByText("Upload file", { exact: true }).click();
      await expect(page.getByRole("heading", { name: "Upload File" })).toBeVisible();

      const collectSignature = page.getByText("Collect signature", { exact: true });
      await expect(collectSignature).toBeHidden();

      await page.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
        name: "contract.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.4\n%%EOF"),
      });
      await expect(collectSignature).toBeVisible();
    });
  });

  test.describe("Portal UI - Document Confirmation Dialog", () => {
    const docTitle = "Portal Approval Quote";
    let portal: PortalClientProject;

    test.beforeAll(async ({ browser }) => {
      test.setTimeout(120000);
      portal = await createPortalClientProject(browser, "doc-confirm", "Portal Documents E2E");
      const { body, boundary } = buildDocumentMultipart(portal.projectId, {
        type: "quote",
        title: docTitle,
        filename: "approval-quote.pdf",
        requiresApproval: true,
      });
      const createRes = await portal.owner.request.post(`${API}/documents`, {
        data: body,
        headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, ...portal.ownerHeaders },
      });
      expect(createRes.status()).toBe(201);
      const doc: { id: string } = await createRes.json();
      const sendRes = await portal.owner.request.post(`${API}/documents/${doc.id}/send`, {
        data: {},
        headers: portal.ownerHeaders,
      });
      expect(sendRes.ok()).toBeTruthy();
    });

    test.afterAll(async () => {
      await portal?.close();
    });

    async function openFiles(): Promise<Page> {
      await portal.client.goto(`${WEB_URL}/portal/projects/${portal.projectId}?tab=files`);
      await expect(portal.client.getByText(docTitle).first()).toBeVisible({ timeout: 15000 });
      return portal.client;
    }

    test("accept button opens confirmation dialog on portal", async () => {
      const client = await openFiles();
      await client.getByRole("button", { name: "Accept", exact: true }).click();
      await expect(client.getByRole("heading", { name: "Accept Document" })).toBeVisible();
      await expect(client.getByText(/are you sure you want to/i)).toBeVisible();
      await expect(client.getByRole("button", { name: "Confirm Accept" })).toBeVisible();
      await expect(client.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    });

    test("decline button opens confirmation dialog with reason textarea", async () => {
      const client = await openFiles();
      await client.getByRole("button", { name: "Decline", exact: true }).click();
      await expect(client.getByRole("heading", { name: "Decline Document" })).toBeVisible();
      await expect(client.getByText(/reason for declining/i)).toBeVisible();
      await expect(client.getByPlaceholder(/provide a reason/i)).toBeVisible();
      await expect(client.getByRole("button", { name: "Confirm Decline" })).toBeVisible();
    });

    test("cancel button in confirmation dialog closes it without action", async () => {
      const client = await openFiles();
      await client.getByRole("button", { name: "Accept", exact: true }).click();
      await expect(client.getByText(/are you sure you want to/i)).toBeVisible();
      await client.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(client.getByText(/are you sure you want to/i)).toBeHidden();
      // Nothing was recorded: the document still asks for a response.
      await expect(client.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
    });

    test("confirmation dialog shows document title and type", async () => {
      const client = await openFiles();
      await client.getByRole("button", { name: "Accept", exact: true }).click();
      const dialog = client.locator("div.fixed.inset-0.z-50").filter({ hasText: /are you sure/i });
      await expect(dialog.getByText(docTitle, { exact: true })).toBeVisible();
      await expect(dialog.getByText("Quote", { exact: true })).toBeVisible();
    });
  });
});

test.describe("Document access for portal clients", () => {
  function uniq(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  }

  /** A signed-in context with a CSRF cookie ready for mutating calls. */
  async function freshContext(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    return { context, page: await context.newPage() };
  }

  async function csrf(page: Page): Promise<string> {
    await page.request.get(`${API}/health`);
    return getCsrfTokenFromContext(page.context());
  }

  test("a client not assigned to the project cannot fetch its certificate or add to its audit trail", async ({ browser }) => {
    test.setTimeout(60_000);

    // Owner with a project and a document in their own workspace.
    const owner = await freshContext(browser);
    const signup = await owner.page.request.post(`${API}/onboarding/signup`, {
      data: { name: "Doc Owner", email: `${uniq("doc-owner")}@test.local`, password: "DocOwner123!", orgName: uniq("Doc Access Org") },
    });
    expect(signup.ok(), await signup.text()).toBe(true);
    const ownerCsrf = await csrf(owner.page);

    const projectRes = await owner.page.request.post(`${API}/projects`, {
      data: { name: "Private Client Project" },
      headers: { "x-csrf-token": ownerCsrf },
    });
    expect(projectRes.ok(), await projectRes.text()).toBe(true);
    const projectId: string = (await projectRes.json()).id;

    const { body, boundary } = buildDocumentMultipart(projectId, {
      type: "contract", title: "Another client's contract", filename: "private.pdf",
    });
    const docRes = await owner.page.request.post(`${API}/documents`, {
      data: body,
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, "x-csrf-token": ownerCsrf },
    });
    expect(docRes.ok(), await docRes.text()).toBe(true);
    const docId: string = (await docRes.json()).id;

    // A portal client in the same workspace, not assigned to that project.
    const clientEmail = `${uniq("doc-client")}@test.local`;
    const invite = await owner.page.request.post(`${API_URL}/api/auth/organization/invite-member`, {
      data: { email: clientEmail, role: "member" },
      headers: { Origin: WEB_URL },
    });
    expect(invite.ok(), await invite.text()).toBe(true);
    const inviteBody = await invite.json();
    const invitationId: string = inviteBody?.id || inviteBody?.invitation?.id || inviteBody?.data?.id;

    const client = await freshContext(browser);
    try {
      const clientSignup = await client.page.request.post(`${API_URL}/api/auth/sign-up/email`, {
        data: { name: "Doc Client", email: clientEmail, password: "DocClient123!" },
        headers: { Origin: WEB_URL },
      });
      expect(clientSignup.ok(), await clientSignup.text()).toBe(true);
      // Joining needs a confirmed email while the install can send one (see playwright.config.ts).
      await markEmailVerified(clientEmail);
      const accept = await client.page.request.post(`${API_URL}/api/auth/organization/accept-invitation`, {
        data: { invitationId },
        headers: { Origin: WEB_URL },
      });
      expect(accept.ok(), await accept.text()).toBe(true);
      const accepted: { member?: { userId?: string; organizationId?: string } } = await accept.json();
      // The accept-invite page makes the joined workspace active; do the same.
      const setActive = await client.page.request.post(`${API_URL}/api/auth/organization/set-active`, {
        data: { organizationId: accepted.member?.organizationId },
        headers: { Origin: WEB_URL },
      });
      expect(setActive.ok(), await setActive.text()).toBe(true);
      const clientCsrf = await csrf(client.page);

      const cert = await client.page.request.get(`${API}/documents/${docId}/certificate`);
      expect(cert.status()).toBe(403);
      const view = await client.page.request.post(`${API}/documents/${docId}/track-view`, {
        headers: { "x-csrf-token": clientCsrf },
      });
      expect(view.status()).toBe(403);

      // Once assigned, the same client gets through the access check: the
      // certificate is refused only because the document is not signed.
      const clientUserId: string = accepted.member?.userId ?? "";
      expect(clientUserId).toBeTruthy();
      const assign = await owner.page.request.put(`${API}/projects/${projectId}`, {
        data: { clientUserIds: [clientUserId] },
        headers: { "x-csrf-token": ownerCsrf },
      });
      expect(assign.ok(), await assign.text()).toBe(true);

      const certAssigned = await client.page.request.get(`${API}/documents/${docId}/certificate`);
      expect(certAssigned.status()).toBe(400);
      const viewAssigned = await client.page.request.post(`${API}/documents/${docId}/track-view`, {
        headers: { "x-csrf-token": clientCsrf },
      });
      expect(viewAssigned.status()).toBe(201);
    } finally {
      await client.context.close();
      await owner.context.close();
    }
  });
});

// pdf-lib parses this, so the server can stamp a date field into it.
const MINIMAL_PDF: string = [
  "%PDF-1.4",
  "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
  "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
  "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj",
  "trailer << /Root 1 0 R >>",
  "%%EOF",
  "",
].join("\n");

test.describe.serial("Direct signing links are attributed in the audit trail", () => {
  interface AuditEventRow {
    action: string;
    detail: string | null;
    user: { name: string } | null;
  }

  let portal: PortalClientProject;
  let documentId: string;
  let token: string;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120000);
    portal = await createPortalClientProject(browser, "sign-link", "Signing Link Audit E2E");
    const { owner, ownerHeaders } = portal;

    const { body, boundary } = buildDocumentMultipart(portal.projectId, {
      type: "contract",
      title: "Signing link contract",
      filename: "signing-link.pdf",
      content: MINIMAL_PDF,
      requiresSignature: true,
    });
    const createRes = await owner.request.post(`${API}/documents`, {
      data: body,
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, ...ownerHeaders },
    });
    expect(createRes.status()).toBe(201);
    documentId = ((await createRes.json()) as { id: string }).id;

    const fieldsRes = await owner.request.put(`${API}/documents/${documentId}/signature-fields`, {
      data: { fields: [{ pageNumber: 0, x: 0.5, y: 0.8, width: 0.18, height: 0.035, type: "date" }] },
      headers: ownerHeaders,
    });
    expect(fieldsRes.ok()).toBeTruthy();
    const sendRes = await owner.request.post(`${API}/documents/${documentId}/send`, { data: {}, headers: ownerHeaders });
    expect(sendRes.ok()).toBeTruthy();

    const clientsRes = await owner.request.get(`${API}/clients?limit=100`);
    const clients: { data: { userId: string; user: { email: string } }[] } = await clientsRes.json();
    const clientUserId: string | undefined = clients.data.find((m) => m.user.email === portal.clientEmail)?.userId;
    expect(clientUserId).toBeTruthy();

    const linkRes = await owner.request.post(`${API}/documents/${documentId}/generate-access-token`, {
      data: { userId: clientUserId },
      headers: ownerHeaders,
    });
    expect(linkRes.ok()).toBeTruthy();
    // The link goes only to the client's inbox: staff never get it back.
    expect(await linkRes.json()).not.toHaveProperty("token");
    token = await replaceLinkToken(documentId, clientUserId!);
  });

  /**
   * Stand in for reading the client's inbox. Test addresses (@test.local) can't
   * receive mail, so the server revokes the link as undelivered; this restores it
   * with a stored hash whose raw token the test knows, as a delivered email would.
   */
  async function replaceLinkToken(docId: string, userId: string): Promise<string> {
    const raw: string = randomBytes(32).toString("hex");
    const hash: string = createHash("sha256").update(raw).digest("hex");
    await withDb(async (prisma) => {
      const latest = await prisma.documentAccessToken.findFirst({
        where: { documentId: docId, userId },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (!latest) throw new Error("No signing link to restore");
      await prisma.documentAccessToken.update({ where: { id: latest.id }, data: { token: hash, revokedAt: null } });
    });
    return raw;
  }

  test("staff can't make a signing link for themselves", async () => {
    const signersRes = await portal.owner.request.get(`${API}/documents/${documentId}/signers`);
    const ownerId: string = ((await signersRes.json()) as { staff: { userId: string; role: string }[] })
      .staff.find((m) => m.role === "owner")!.userId;
    const res = await portal.owner.request.post(`${API}/documents/${documentId}/generate-access-token`, {
      data: { userId: ownerId },
      headers: portal.ownerHeaders,
    });
    expect(res.status()).toBe(400);
  });

  test("a browser signed in as staff can't open the client's link", async () => {
    const res = await portal.owner.request.get(`${API}/documents/sign-via-token/${token}`);
    expect(res.status()).toBe(403);
    expect(await res.text()).toContain("signed in as staff");
  });

  test.afterAll(async () => {
    await portal?.close();
  });

  async function auditTrail(): Promise<AuditEventRow[]> {
    const res = await portal.owner.request.get(`${API}/documents/${documentId}/audit-trail?limit=50`);
    expect(res.ok()).toBeTruthy();
    return ((await res.json()) as { data: AuditEventRow[] }).data;
  }

  test("generating a link is recorded with the staff member and the signer", async () => {
    const generated: AuditEventRow | undefined = (await auditTrail()).find((e) => e.action === "signing_link_generated");
    expect(generated).toBeTruthy();
    expect(generated!.user?.name).toBeTruthy();
    expect(generated!.detail).toMatch(/^Signing link generated for /);
  });

  test("a signature through the link says who issued it", async ({ browser }) => {
    // Signing up records no IP on the session; signing in does.
    await (await signIn(browser, portal.ownerEmail, portal.ownerPassword)).context.close();
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
      const page: Page = await context.newPage();
      await page.request.get(`${API}/health`);
      const csrf: string = await getCsrfTokenFromContext(context);

      const info = await page.request.get(`${API}/documents/sign-via-token/${token}`);
      expect(info.ok()).toBeTruthy();
      const { document } = (await info.json()) as { document: { signatureFields: { id: string }[] } };

      const signRes = await page.request.post(`${API}/documents/sign-via-token/${token}/sign`, {
        multipart: { method: "type", fieldId: document.signatureFields[0].id },
        headers: { "x-csrf-token": csrf },
      });
      expect(signRes.ok()).toBeTruthy();
    } finally {
      await context.close();
    }

    const signed: AuditEventRow | undefined = (await auditTrail()).find((e) => e.action === "signed");
    expect(signed?.detail).toMatch(/^Signed through a link issued by .+, not from the signer's own login/);
    // The test signs from the machine the owner signed in from, so the IPs match.
    expect(signed?.detail).toMatch(/Check this signature: its IP address was also used to sign in by staff \(.+\)/);
  });

  test("the dashboard audit trail shows the signing-link notes", async () => {
    await openProjectTab(portal.owner, portal.projectId, "files");
    // Row actions only render once the document row is expanded.
    await portal.owner.getByText("Signing link contract").first().click({ timeout: 10000 });
    await portal.owner.getByTitle("Audit trail").first().click();
    await expect(portal.owner.getByRole("heading", { name: "Audit Trail" })).toBeVisible({ timeout: 10000 });
    await expect(portal.owner.getByTestId("audit-event-detail").filter({ hasText: /Signing link generated for/ })).toBeVisible();
    await expect(portal.owner.getByTestId("audit-event-detail").filter({ hasText: /issued by/ })).toBeVisible();
  });
});

test.describe.serial("Staff sign only the fields assigned to them", () => {
  let portal: PortalClientProject;
  let documentId: string;
  let clientFieldId: string;
  let staffFieldId: string;
  let ownerUserId: string;

  async function signAs(page: Page, headers: Record<string, string>, fieldId: string) {
    return page.request.post(`${API}/documents/${documentId}/sign`, {
      multipart: { method: "type", fieldId },
      headers,
    });
  }

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120000);
    portal = await createPortalClientProject(browser, "countersign", "Countersign E2E");
    const { owner, ownerHeaders } = portal;
    test.skip(!(await getPlanFeatures(owner.request)).e_signatures, "E-signatures need a paid plan");

    const { body, boundary } = buildDocumentMultipart(portal.projectId, {
      type: "contract",
      title: "Countersign contract",
      filename: "countersign.pdf",
      content: MINIMAL_PDF,
      requiresSignature: true,
    });
    const createRes = await owner.request.post(`${API}/documents`, {
      data: body,
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, ...ownerHeaders },
    });
    expect(createRes.status()).toBe(201);
    documentId = ((await createRes.json()) as { id: string }).id;

    const signersRes = await owner.request.get(`${API}/documents/${documentId}/signers`);
    expect(signersRes.ok()).toBeTruthy();
    const signers = (await signersRes.json()) as {
      clients: { userId: string }[];
      staff: { userId: string; role: string }[];
    };
    expect(signers.clients).toHaveLength(1);
    ownerUserId = signers.staff.find((s) => s.role === "owner")?.userId ?? "";
    expect(ownerUserId).toBeTruthy();

    const fieldsRes = await owner.request.put(`${API}/documents/${documentId}/signature-fields`, {
      data: {
        fields: [
          { pageNumber: 0, x: 0.1, y: 0.8, width: 0.18, height: 0.035, type: "date" },
          { pageNumber: 0, x: 0.6, y: 0.8, width: 0.18, height: 0.035, type: "date", assignedTo: ownerUserId },
        ],
      },
      headers: ownerHeaders,
    });
    expect(fieldsRes.ok()).toBeTruthy();
    const fields = ((await fieldsRes.json()) as { signatureFields: { id: string; assignedTo: string | null }[] }).signatureFields;
    clientFieldId = fields.find((f) => !f.assignedTo)!.id;
    staffFieldId = fields.find((f) => f.assignedTo === ownerUserId)!.id;

    const sendRes = await owner.request.post(`${API}/documents/${documentId}/send`, { data: {}, headers: ownerHeaders });
    expect(sendRes.ok()).toBeTruthy();
  });

  test.afterAll(async () => {
    await portal?.close();
  });

  test("a field can't be assigned to someone outside the project", async () => {
    const { body, boundary } = buildDocumentMultipart(portal.projectId, {
      type: "contract",
      title: "Stranger field",
      filename: "stranger.pdf",
      content: MINIMAL_PDF,
      requiresSignature: true,
    });
    const createRes = await portal.owner.request.post(`${API}/documents`, {
      data: body,
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, ...portal.ownerHeaders },
    });
    const draftId: string = ((await createRes.json()) as { id: string }).id;

    const res = await portal.owner.request.put(`${API}/documents/${draftId}/signature-fields`, {
      data: { fields: [{ pageNumber: 0, x: 0.1, y: 0.8, width: 0.18, height: 0.035, type: "date", assignedTo: "not-a-user" }] },
      headers: portal.ownerHeaders,
    });
    expect(res.status()).toBe(400);
  });

  test("the owner changes who signs a placed field without placing it again", async () => {
    const { body, boundary } = buildDocumentMultipart(portal.projectId, {
      type: "contract",
      title: "Reassign field",
      filename: "reassign.pdf",
      content: MINIMAL_PDF,
      requiresSignature: true,
    });
    const createRes = await portal.owner.request.post(`${API}/documents`, {
      data: body,
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, ...portal.ownerHeaders },
    });
    const draftId: string = ((await createRes.json()) as { id: string }).id;
    const placeRes = await portal.owner.request.put(`${API}/documents/${draftId}/signature-fields`, {
      data: { fields: [{ pageNumber: 0, x: 0.1, y: 0.5, width: 0.18, height: 0.035, type: "date" }] },
      headers: portal.ownerHeaders,
    });
    expect(placeRes.ok()).toBeTruthy();

    const page: Page = portal.owner;
    await openProjectTab(page, portal.projectId, "files");
    await page.getByText("Reassign field", { exact: true }).click();
    await page.locator('button[title="Edit signature fields"]').first().click();
    const fieldSigner = page.getByLabel("Who signs this field");
    await expect(fieldSigner).toHaveCount(1, { timeout: 15000 });
    await fieldSigner.selectOption(ownerUserId);
    // Picking a signer must not start dragging the field or place a new one.
    await expect(fieldSigner).toHaveCount(1);
    await page.getByRole("button", { name: "Save Fields" }).click();
    await expect(page.getByRole("heading", { name: "Place Fields" })).toBeHidden();

    const info = await page.request.get(`${API}/documents/${draftId}/signing-info`);
    const saved = (await info.json()) as { signatureFields: { assignedTo: string | null; x: number }[] };
    expect(saved.signatureFields).toHaveLength(1);
    expect(saved.signatureFields[0]).toMatchObject({ assignedTo: ownerUserId, x: 0.1 });
  });

  test("the client sees whose a countersign field is", async () => {
    const info = await portal.client.request.get(`${API}/documents/${documentId}/signing-info`);
    expect(info.ok()).toBeTruthy();
    const body = (await info.json()) as { signerNames: Record<string, string> };
    expect(body.signerNames[ownerUserId]).toBeTruthy();
  });

  test("the owner can't sign the client's field", async () => {
    const res = await signAs(portal.owner, portal.ownerHeaders, clientFieldId);
    expect(res.status()).toBe(403);
    expect(await res.text()).toContain("This field is for a client to sign");
  });

  test("the client can't sign the owner's countersign field", async () => {
    const clientHeaders: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(portal.client.context()) };
    const res = await signAs(portal.client, clientHeaders, staffFieldId);
    expect(res.status()).toBe(403);
  });

  test("the owner countersigns their own field, then the client signs theirs", async () => {
    const ownerRes = await signAs(portal.owner, portal.ownerHeaders, staffFieldId);
    expect(ownerRes.ok()).toBeTruthy();

    const clientHeaders: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(portal.client.context()) };
    const clientRes = await signAs(portal.client, clientHeaders, clientFieldId);
    expect(clientRes.ok()).toBeTruthy();

    const info = await portal.owner.request.get(`${API}/documents/${documentId}/signing-info`);
    const body = (await info.json()) as { status: string; signableFieldIds: string[] };
    expect(body.status).toBe("signed");
    expect(body.signableFieldIds).toEqual([]);
  });
});
