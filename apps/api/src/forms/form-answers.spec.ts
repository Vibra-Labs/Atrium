import { describe, expect, it } from "bun:test";
import { changedQuestions, fileAnswerIds, formTitle, normalizeFields, validateAnswers, type FormField } from "./form-answers";

const FIELDS: FormField[] = [
  { id: "f1", label: "Company name", type: "text", required: true },
  { id: "f2", label: "What do you need?", type: "textarea", required: false },
  { id: "f3", label: "Budget", type: "select", required: true, options: ["< $5k", "$5k-$20k", "> $20k"] },
  { id: "f4", label: "Launch date", type: "date", required: false },
];

describe("validateAnswers", () => {
  it("returns trimmed answers for valid input, dropping empty optional ones", () => {
    expect(validateAnswers(FIELDS, { f1: "  Mojoh  ", f2: "", f3: "$5k-$20k", f4: "2027-03-01" })).toEqual({
      f1: "Mojoh",
      f3: "$5k-$20k",
      f4: "2027-03-01",
    });
  });

  it("rejects a missing required answer, naming the question", () => {
    expect(() => validateAnswers(FIELDS, { f3: "< $5k" })).toThrow('"Company name" is required');
  });

  it("treats whitespace as missing", () => {
    expect(() => validateAnswers(FIELDS, { f1: "   ", f3: "< $5k" })).toThrow('"Company name" is required');
  });

  it("rejects an answer to a question the form doesn't have", () => {
    expect(() => validateAnswers(FIELDS, { f1: "A", f3: "< $5k", f9: "x" })).toThrow("Unknown question");
  });

  it("rejects a choice that isn't one of the options", () => {
    expect(() => validateAnswers(FIELDS, { f1: "A", f3: "a million" })).toThrow('"Budget" must be one of the options');
  });

  it("rejects a date that isn't YYYY-MM-DD", () => {
    expect(() => validateAnswers(FIELDS, { f1: "A", f3: "< $5k", f4: "next week" })).toThrow('"Launch date" must be a date');
  });

  it("rejects a date that doesn't exist", () => {
    expect(() => validateAnswers(FIELDS, { f1: "A", f3: "< $5k", f4: "2027-02-31" })).toThrow('"Launch date" must be a date');
  });

  it("caps short answers at 2,000 characters and long ones at 10,000", () => {
    expect(() => validateAnswers(FIELDS, { f1: "x".repeat(2001), f3: "< $5k" })).toThrow('"Company name" is too long');
    expect(validateAnswers(FIELDS, { f1: "A", f3: "< $5k", f2: "x".repeat(10000) }).f2).toHaveLength(10000);
    expect(() => validateAnswers(FIELDS, { f1: "A", f3: "< $5k", f2: "x".repeat(10001) })).toThrow('"What do you need?" is too long');
  });

  it("rejects non-string answers", () => {
    expect(() => validateAnswers(FIELDS, { f1: 42 as unknown as string, f3: "< $5k" })).toThrow('"Company name" must be text');
  });

  it("keeps a file answer as the id of the uploaded file", () => {
    const fields: FormField[] = [{ id: "f1", label: "Logo", type: "file", required: true }];
    expect(validateAnswers(fields, { f1: "file-123" })).toEqual({ f1: "file-123" });
  });

  it("refuses a required file question with nothing uploaded", () => {
    const fields: FormField[] = [{ id: "f1", label: "Logo", type: "file", required: true }];
    expect(() => validateAnswers(fields, {})).toThrow('"Logo" is required');
  });
});

describe("fileAnswerIds", () => {
  it("lists the file ids answered to file questions only", () => {
    const fields: FormField[] = [
      { id: "f1", label: "Name", type: "text", required: false },
      { id: "f2", label: "Logo", type: "file", required: false },
      { id: "f3", label: "Brief", type: "file", required: false },
    ];
    expect(fileAnswerIds(fields, { f1: "file-looking-text", f2: "file-1" })).toEqual(["file-1"]);
  });
});

describe("normalizeFields", () => {
  it("numbers the questions and trims labels", () => {
    expect(
      normalizeFields([
        { label: " Name ", type: "text", required: true },
        { label: "Start", type: "date", required: false, options: ["ignored"] },
      ]),
    ).toEqual([
      { id: "f1", label: "Name", type: "text", required: true },
      { id: "f2", label: "Start", type: "date", required: false },
    ]);
  });

  it("refuses a blank label", () => {
    expect(() => normalizeFields([{ label: "  ", type: "text", required: false }])).toThrow("Every question needs a label");
  });

  it("trims and de-duplicates choice options", () => {
    expect(normalizeFields([{ label: "Size", type: "select", required: false, options: [" S ", "S", "", "L"] }])).toEqual([
      { id: "f1", label: "Size", type: "select", required: false, options: ["S", "L"] },
    ]);
  });

  it("refuses a choice with no options left", () => {
    expect(() => normalizeFields([{ label: "Size", type: "select", required: false, options: [" "] }])).toThrow(
      '"Size" needs at least one option',
    );
  });
});

describe("formTitle", () => {
  it("trims the title", () => {
    expect(formTitle("  Kickoff ")).toBe("Kickoff");
  });

  it("refuses a title that's only spaces", () => {
    expect(() => formTitle("   ")).toThrow("The form needs a title");
  });
});

describe("changedQuestions", () => {
  it("names the questions whose answers differ, in form order", () => {
    expect(changedQuestions(FIELDS, { f1: "Mojoh", f3: "< $5k" }, { f1: "Mojoh Co", f3: "< $5k", f4: "2027-01-01" })).toEqual([
      "Company name",
      "Launch date",
    ]);
  });

  it("counts a cleared answer as a change", () => {
    expect(changedQuestions(FIELDS, { f2: "A site" }, {})).toEqual(["What do you need?"]);
  });

  it("is empty when nothing changed", () => {
    expect(changedQuestions(FIELDS, { f1: "Mojoh" }, { f1: "Mojoh" })).toEqual([]);
  });
});
