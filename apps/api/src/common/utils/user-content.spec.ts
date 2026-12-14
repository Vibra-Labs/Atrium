import { describe, test, expect } from "bun:test";
import type { Response } from "express";
import { resolveUserContentType, setUserContentHeaders, USER_CONTENT_CSP } from "./user-content";

describe("resolveUserContentType", () => {
  test("never echoes active types, whatever the filename claims", () => {
    for (const claimed of [
      "text/html",
      "application/javascript",
      "text/javascript",
      "image/svg+xml",
      "application/xml",
      "text/xml",
      "application/xhtml+xml",
      "text/html; charset=utf-8",
    ]) {
      const result = resolveUserContentType(claimed, "mockup.html", true);
      expect(result).toEqual({ contentType: "application/octet-stream", disposition: "attachment" });
    }
  });

  test("an active claimed type on a .png name is served as an image, never as the claim", () => {
    expect(resolveUserContentType("application/javascript", "chart.png", true)).toEqual({
      contentType: "image/png",
      disposition: "inline",
    });
    expect(resolveUserContentType("text/html", "mockup.png", false)).toEqual({
      contentType: "image/png",
      disposition: "attachment",
    });
  });

  test("allow-listed images, PDF, video and audio may be inline when asked", () => {
    expect(resolveUserContentType("image/png", "a.png", true)).toEqual({ contentType: "image/png", disposition: "inline" });
    expect(resolveUserContentType("application/pdf", "a.pdf", true)).toEqual({ contentType: "application/pdf", disposition: "inline" });
    expect(resolveUserContentType("video/mp4", "a.mp4", true).disposition).toBe("inline");
    expect(resolveUserContentType("audio/mpeg", "a.mp3", true).disposition).toBe("inline");
  });

  test("inline is not granted unless asked", () => {
    expect(resolveUserContentType("image/png", "a.png", false).disposition).toBe("attachment");
  });

  test("plain text and office files keep their type but are always attachments", () => {
    expect(resolveUserContentType("text/plain", "notes.txt", true)).toEqual({ contentType: "text/plain", disposition: "attachment" });
    const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    expect(resolveUserContentType(docx, "a.docx", true)).toEqual({ contentType: docx, disposition: "attachment" });
  });

  test("normalizes case and parameters of the claimed type", () => {
    expect(resolveUserContentType("IMAGE/PNG; foo=bar", "a", true).contentType).toBe("image/png");
  });

  test("falls back to the extension when the stored type is missing or generic", () => {
    expect(resolveUserContentType("application/octet-stream", "photo.JPG", true)).toEqual({ contentType: "image/jpeg", disposition: "inline" });
    expect(resolveUserContentType(null, "report.pdf", false).contentType).toBe("application/pdf");
    expect(resolveUserContentType(undefined, "page.svg", true).contentType).toBe("application/octet-stream");
    expect(resolveUserContentType(undefined, undefined, true).contentType).toBe("application/octet-stream");
  });
});

describe("setUserContentHeaders", () => {
  function fakeRes(): { res: Response; headers: Record<string, string> } {
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name.toLowerCase()] = value;
      },
    } as unknown as Response;
    return { res, headers };
  }

  test("sets nosniff, sandbox CSP, safe type and attachment for HTML", () => {
    const { res, headers } = fakeRes();
    setUserContentHeaders(res, "text/html", "mockup.html", true);
    expect(headers["content-type"]).toBe("application/octet-stream");
    expect(headers["content-disposition"]).toStartWith("attachment;");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["content-security-policy"]).toBe(USER_CONTENT_CSP);
    expect(USER_CONTENT_CSP).toContain("sandbox");
    expect(USER_CONTENT_CSP).toContain("default-src 'none'");
  });

  test("inline image keeps its filename", () => {
    const { res, headers } = fakeRes();
    setUserContentHeaders(res, "image/png", "chart.png", true);
    expect(headers["content-type"]).toBe("image/png");
    expect(headers["content-disposition"]).toStartWith('inline; filename="chart.png"');
  });

  test("PDF keeps default-src 'none' but drops sandbox, which stops Chrome rendering it", () => {
    const { res, headers } = fakeRes();
    setUserContentHeaders(res, "application/pdf", "contract.pdf", true);
    expect(headers["content-type"]).toBe("application/pdf");
    expect(headers["content-security-policy"]).toBe("default-src 'none'");
  });

  test("defaults to attachment and works without a filename", () => {
    const { res, headers } = fakeRes();
    setUserContentHeaders(res, "image/png", null);
    expect(headers["content-disposition"]).toBe("attachment");
  });
});
