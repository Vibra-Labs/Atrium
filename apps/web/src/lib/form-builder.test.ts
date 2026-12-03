import { describe, expect, it } from "bun:test";
import { answeredLabel, revisionChanges, EMPTY_QUESTION, canSave, toDraft, toPayload, type FormField, type FormRevision } from "./form-builder";

describe("toDraft", () => {
  it("puts a form's content into the builder, choice options one per line", () => {
    expect(
      toDraft({
        title: "Kickoff",
        description: null,
        fields: [
          { id: "f1", label: "Budget", type: "select", required: true, options: ["Small", "Large"] },
          { id: "f2", label: "Name", type: "text", required: false },
        ],
      }),
    ).toEqual({
      title: "Kickoff",
      description: "",
      questions: [
        { label: "Budget", type: "select", required: true, options: "Small\nLarge" },
        { label: "Name", type: "text", required: false, options: "" },
      ],
    });
  });
});

describe("toPayload", () => {
  it("sends options only for choice questions, trimmed, and leaves out a blank note", () => {
    expect(
      toPayload("Kickoff", "", [
        { label: "Budget", type: "select", required: true, options: " Small \n\nLarge" },
        { label: "Name", type: "text", required: false, options: "stale" },
      ]),
    ).toEqual({
      title: "Kickoff",
      fields: [
        { label: "Budget", type: "select", required: true, options: ["Small", "Large"] },
        { label: "Name", type: "text", required: false },
      ],
    });
  });

  it("keeps a note", () => {
    expect(toPayload("T", "Hi", [{ ...EMPTY_QUESTION, label: "Q" }]).description).toBe("Hi");
  });
});

describe("canSave", () => {
  it("needs a title, a label on every question, and options on a choice", () => {
    expect(canSave("T", [{ ...EMPTY_QUESTION, label: "Q" }])).toBe(true);
    expect(canSave(" ", [{ ...EMPTY_QUESTION, label: "Q" }])).toBe(false);
    expect(canSave("T", [{ ...EMPTY_QUESTION, label: " " }])).toBe(false);
    expect(canSave("T", [{ ...EMPTY_QUESTION, label: "Q", type: "select" }])).toBe(false);
  });
});

describe("answeredLabel", () => {
  const day = (iso: string): string => new Date(iso).toLocaleDateString();
  const times = { submittedAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-03T09:00:00Z" };

  it("gives the day the answers came in", () => {
    expect(answeredLabel({ ...times, revisionCount: 1 })).toBe(`Answered ${day(times.submittedAt)}`);
  });

  it("adds when they were last changed, once there's more than one version", () => {
    expect(answeredLabel({ ...times, revisionCount: 3 })).toBe(
      `Answered ${day(times.submittedAt)} · updated ${day(times.updatedAt)}`,
    );
  });
});

describe("revisionChanges", () => {
  const fields: FormField[] = [
    { id: "f1", label: "Company", type: "text", required: true },
    { id: "f2", label: "Budget", type: "select", required: false, options: ["Small", "Large"] },
  ];
  const rev = (id: string, answers: Record<string, string>): FormRevision => ({
    id,
    answers,
    savedAt: "2026-12-01T10:00:00Z",
    savedBy: { id: "c1", name: "Greg" },
  });

  it("lists what each later version changed, newest first, leaving out the first answers", () => {
    const history = revisionChanges(fields, [
      rev("r1", { f1: "Mojoh", f2: "Small" }),
      rev("r2", { f1: "Mojoh", f2: "Large" }),
      rev("r3", { f1: "Mojoh Co" }),
    ]);
    expect(history.map((h) => h.revision.id)).toEqual(["r3", "r2"]);
    expect(history[0].changes).toEqual([
      { field: fields[0], before: "Mojoh", after: "Mojoh Co" },
      { field: fields[1], before: "Large", after: undefined },
    ]);
    expect(history[1].changes).toEqual([{ field: fields[1], before: "Small", after: "Large" }]);
  });

  it("is empty when the answers were never changed", () => {
    expect(revisionChanges(fields, [rev("r1", { f1: "Mojoh" })])).toEqual([]);
  });
});
