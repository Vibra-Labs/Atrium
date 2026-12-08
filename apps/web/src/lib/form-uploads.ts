import { apiFetch } from "./api";

/** Where a client uploads a file for a form question; marked so they can discard it later. */
export function formUploadPath(projectId: string): string {
  return `/files/upload/mine?projectId=${projectId}&forForm=true`;
}

/** Deletes an upload the client didn't keep as an answer, so it doesn't linger in the project's files. */
export function discardFormUpload(fileId: string): void {
  apiFetch(`/forms/uploads/${fileId}`, { method: "DELETE" }).catch((err: unknown) =>
    console.error("Failed to discard an unused form upload", err),
  );
}

/**
 * The files a client uploaded while filling in a form. Any not sent as an answer are discarded:
 * replaced, or left behind. While answers are on their way they may be saved with them, so
 * leaving then waits for the send to finish.
 */
export class UploadTracker {
  private uploads: Set<string>;
  private inFlight: boolean = false;
  private left: boolean = false;

  constructor(
    private readonly discard: (fileId: string) => void,
    initial: string[] = [],
  ) {
    this.uploads = new Set(initial);
  }

  get sending(): boolean {
    return this.inFlight;
  }

  ids(): string[] {
    return [...this.uploads];
  }

  add(fileId: string): void {
    // An upload that lands after the client left (and no send is waiting on it) isn't kept.
    if (this.left && !this.inFlight) {
      this.discard(fileId);
      return;
    }
    this.uploads.add(fileId);
  }

  /** An answer's file was replaced or removed. Only this session's uploads are discarded. */
  replace(previous: string | undefined): void {
    if (!previous || !this.uploads.has(previous)) return;
    this.uploads.delete(previous);
    this.discard(previous);
  }

  beginSend(): void {
    this.inFlight = true;
  }

  sendSucceeded(keep: string[]): void {
    this.inFlight = false;
    this.discardAllBut(keep);
  }

  sendFailed(): void {
    this.inFlight = false;
    if (this.left) this.discardAllBut([]);
  }

  leave(): void {
    this.left = true;
    if (!this.inFlight) this.discardAllBut([]);
  }

  private discardAllBut(keep: string[]): void {
    for (const id of this.uploads) if (!keep.includes(id)) this.discard(id);
    this.uploads = new Set();
  }
}
