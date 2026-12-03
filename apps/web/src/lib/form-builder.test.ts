import { describe, expect, it } from "bun:test";
import { EMPTY_QUESTION, canSave, toDraft, toPayload } from "./form-builder";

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
