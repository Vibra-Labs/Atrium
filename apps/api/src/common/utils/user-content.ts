import { extname } from "path";
import type { Response } from "express";
import { contentDisposition } from "./sanitize";

/**
 * Headers for bytes a user uploaded. They are served from the app's own
 * origin, so the browser must never treat them as a page or a script: the
 * type comes from an allow-list of inert types (never the uploader's claim of
 * text/html, JavaScript, SVG, XML...), anything else is application/octet-stream,
 * and every response gets nosniff plus a CSP that blocks all loads and
 * sandboxes the document.
 */
export const USER_CONTENT_CSP = "default-src 'none'; sandbox";

/** Chrome refuses to render a PDF under a sandbox CSP; a PDF can't run page script anyway. */
const PDF_CSP = "default-src 'none'";

const FALLBACK_TYPE = "application/octet-stream";

/** Types a browser may show in place. None of them can run script. */
const INLINE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "application/pdf",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
]);

/** Inert types that are only ever downloaded. */
const ATTACHMENT_TYPES: ReadonlySet<string> = new Set([
  "text/plain",
  "text/csv",
  "application/zip",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

/** Used when the stored type is missing or generic (local storage has none). */
const EXTENSION_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".zip": "application/zip",
  ".doc": "application/msword",
  ".xls": "application/vnd.ms-excel",
  ".ppt": "application/vnd.ms-powerpoint",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export interface UserContentType {
  contentType: string;
  disposition: "inline" | "attachment";
}

function isAllowed(type: string): boolean {
  return INLINE_TYPES.has(type) || ATTACHMENT_TYPES.has(type);
}

/**
 * Pick the served type and disposition. `claimedType` is whatever the uploader
 * or the storage backend said; it is used only when it is on the allow-list.
 * Inline is granted only when asked for and the type is an inert media/PDF type.
 */
export function resolveUserContentType(
  claimedType: string | null | undefined,
  filename: string | null | undefined,
  preferInline: boolean,
): UserContentType {
  const claimed: string = (claimedType ?? "").split(";")[0].trim().toLowerCase();
  const byExtension: string | undefined = filename ? EXTENSION_TYPES[extname(filename).toLowerCase()] : undefined;
  const contentType: string = isAllowed(claimed) ? claimed : (byExtension ?? FALLBACK_TYPE);
  const disposition: "inline" | "attachment" =
    preferInline && INLINE_TYPES.has(contentType) ? "inline" : "attachment";
  return { contentType, disposition };
}

/** Set Content-Type, Content-Disposition, nosniff and the sandbox CSP for user-uploaded bytes. */
export function setUserContentHeaders(
  res: Response,
  claimedType: string | null | undefined,
  filename: string | null | undefined,
  preferInline: boolean = false,
): void {
  const { contentType, disposition } = resolveUserContentType(claimedType, filename, preferInline);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", filename ? contentDisposition(filename, disposition) : disposition);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", contentType === "application/pdf" ? PDF_CSP : USER_CONTENT_CSP);
}
