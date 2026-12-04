import { describe, expect, it, mock, type Mock } from "bun:test";
import { formUploadPath, UploadTracker } from "./form-uploads";

type Discard = Mock<(fileId: string) => void>;

function tracker(initial?: string[]): { uploads: UploadTracker; discard: Discard } {
  const discard: Discard = mock((_id: string) => {});
  return { uploads: new UploadTracker(discard, initial), discard };
}

function discarded(discard: Discard): string[] {
  return discard.mock.calls.map((c: [string]) => c[0]).sort();
}

describe("UploadTracker", () => {
  it("discards a replaced upload made in this session", () => {
    const { uploads, discard } = tracker();
    uploads.add("a");
    uploads.replace("a");
    expect(discarded(discard)).toEqual(["a"]);
    expect(uploads.ids()).toEqual([]);
  });

  it("never discards a file from the saved answers", () => {
    const { uploads, discard } = tracker();
    uploads.replace("saved-file");
    expect(discard).not.toHaveBeenCalled();
  });

  it("discards every session upload on leaving", () => {
    const { uploads, discard } = tracker();
    uploads.add("a");
    uploads.add("b");
    uploads.leave();
    expect(discarded(discard)).toEqual(["a", "b"]);
    expect(uploads.ids()).toEqual([]);
  });

  it("keeps the uploads while answers are being sent, even if the client leaves", () => {
    const { uploads, discard } = tracker();
    uploads.add("a");
    uploads.beginSend();
    uploads.leave();
    expect(discard).not.toHaveBeenCalled();
  });

  it("discards them once a send the client left during fails", () => {
    const { uploads, discard } = tracker();
    uploads.add("a");
    uploads.beginSend();
    uploads.leave();
    uploads.sendFailed();
    expect(discarded(discard)).toEqual(["a"]);
  });

  it("keeps them after a failed send when the client is still there", () => {
    const { uploads, discard } = tracker();
    uploads.add("a");
    uploads.beginSend();
    uploads.sendFailed();
    expect(discard).not.toHaveBeenCalled();
    expect(uploads.sending).toBe(false);
    expect(uploads.ids()).toEqual(["a"]);
  });

  it("after a send, discards only the uploads that weren't sent", () => {
    const { uploads, discard } = tracker();
    uploads.add("a");
    uploads.add("b");
    uploads.beginSend();
    uploads.leave();
    uploads.sendSucceeded(["a"]);
    expect(discarded(discard)).toEqual(["b"]);
    expect(uploads.sending).toBe(false);
  });

  it("tidies up after a send the client stayed for", () => {
    const { uploads, discard } = tracker();
    uploads.add("a");
    uploads.add("b");
    uploads.beginSend();
    uploads.sendSucceeded(["a"]);
    expect(discarded(discard)).toEqual(["b"]);
    expect(uploads.ids()).toEqual([]);
  });

  it("discards an upload that finishes after the client left", () => {
    const { uploads, discard } = tracker();
    uploads.leave();
    uploads.add("late");
    expect(discarded(discard)).toEqual(["late"]);
    expect(uploads.ids()).toEqual([]);
  });

  it("picks up the uploads of a resumed draft", () => {
    const { uploads, discard } = tracker(["x"]);
    uploads.leave();
    expect(discarded(discard)).toEqual(["x"]);
  });
});

describe("formUploadPath", () => {
  it("marks the upload as made for a form", () => {
    expect(formUploadPath("proj-1")).toBe("/files/upload/mine?projectId=proj-1&forForm=true");
  });
});
