import { describe, expect, it } from "bun:test";
import {
  clearDraft,
  continueKey,
  loadDraft,
  saveDraft,
  type FormDraft,
  estimateMinutes,
  firstName,
  missingRequired,
  optionForKey,
  optionLetter,
  startingAnswers,
  type PortalForm,
} from "./guided-form";
import type { FormField } from "./form-builder";

const TEXT: FormField = { id: "f1", label: "Company name", type: "text", required: true };
const OPTIONAL: FormField = { id: "f3", label: "Notes", type: "text", required: false };
const BUDGET: FormField = { id: "f4", label: "Budget", type: "select", required: false, options: ["Small", "Large"] };

function form(files: { id: string; filename: string }[]): PortalForm {
  return {
    id: "form-1",
    title: "Kickoff",
    description: null,
    fields: [TEXT, { id: "f2", label: "Logo", type: "file", required: false }],
    answers: { f1: "Mojoh", f2: "file-1" },
    submittedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    revisionCount: 1,
    files,
  };
}

interface KeyInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { key: name, metaKey: false, ctrlKey: false, shiftKey: false, ...mods };
}

describe("guided form", () => {
  it("estimates 40 seconds a question, in whole minutes, at least one", () => {
    expect(estimateMinutes(0)).toBe(1);
    expect(estimateMinutes(1)).toBe(1);
    expect(estimateMinutes(8)).toBe(6);
    expect(estimateMinutes(50)).toBe(34);
  });

  it("starts an edit from the saved answers", () => {
    expect(startingAnswers(form([{ id: "file-1", filename: "logo.png" }]))).toEqual({ f1: "Mojoh", f2: "file-1" });
  });

  it("leaves out a file answer whose file was removed", () => {
    expect(startingAnswers(form([]))).toEqual({ f1: "Mojoh" });
  });

  it("says a required question still needs an answer, even if it's only spaces", () => {
    expect(missingRequired(TEXT, "  ")).toBe(true);
    expect(missingRequired(TEXT, undefined)).toBe(true);
    expect(missingRequired(TEXT, "Mojoh")).toBe(false);
    expect(missingRequired(OPTIONAL, "")).toBe(false);
  });

  it("letters choice options A to Z, and none after that", () => {
    expect(optionLetter(0)).toBe("A");
    expect(optionLetter(25)).toBe("Z");
    expect(optionLetter(26)).toBeNull();
  });

  it("picks a choice option by its letter, in either case", () => {
    expect(optionForKey(BUDGET, "b")).toBe("Large");
    expect(optionForKey(BUDGET, "A")).toBe("Small");
    expect(optionForKey(BUDGET, "c")).toBeNull();
    expect(optionForKey(BUDGET, "Enter")).toBeNull();
    expect(optionForKey(TEXT, "a")).toBeNull();
  });

  it("continues on Enter, except in a paragraph where Enter adds a line", () => {
    expect(continueKey("text", key("Enter"))).toBe("continue");
    expect(continueKey("textarea", key("Enter"))).toBeNull();
    expect(continueKey("textarea", key("Enter", { metaKey: true }))).toBe("continue");
    expect(continueKey("textarea", key("Enter", { ctrlKey: true }))).toBe("continue");
    // Shift+Enter is a new line too in a paragraph, not "go back".
    expect(continueKey("textarea", key("Enter", { shiftKey: true }))).toBeNull();
  });

  it("goes back on Shift+Enter, or the up arrow where the input doesn't use it", () => {
    expect(continueKey("text", key("Enter", { shiftKey: true }))).toBe("back");
    expect(continueKey("text", key("ArrowUp"))).toBe("back");
    expect(continueKey("file", key("ArrowUp"))).toBe("back");
    // These use the arrows themselves: the caret, the date's parts, the choice options.
    expect(continueKey("textarea", key("ArrowUp"))).toBeNull();
    expect(continueKey("date", key("ArrowUp"))).toBeNull();
    expect(continueKey("select", key("ArrowUp"))).toBeNull();
    expect(continueKey("text", key("a"))).toBeNull();
  });

  it("greets a client by their first name", () => {
    expect(firstName("Greg Stenson")).toBe("Greg");
    expect(firstName("  Greg ")).toBe("Greg");
    expect(firstName("")).toBe("");
  });
});

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function memoryStorage(): Store {
  const items: Map<string, string> = new Map();
  return {
    getItem: (k: string): string | null => items.get(k) ?? null,
    setItem: (k: string, v: string): void => void items.set(k, v),
    removeItem: (k: string): void => void items.delete(k),
  };
}

const DRAFT: FormDraft = {
  answers: { f1: "Mojoh" },
  step: { kind: "question", index: 2 },
  uploads: ["file-9"],
  picked: [{ id: "file-9", filename: "logo.png" }],
  basedOn: "2026-12-01T10:00:00.000Z",
};

describe("guided form drafts", () => {
  it("gives back the draft it saved, with the form version it started from", () => {
    const storage: Store = memoryStorage();
    saveDraft(storage, "form-1", DRAFT);
    expect(loadDraft(storage, "form-1")).toEqual(DRAFT);
  });

  it("keeps each form's draft apart", () => {
    const storage: Store = memoryStorage();
    saveDraft(storage, "form-1", DRAFT);
    expect(loadDraft(storage, "form-2")).toBeNull();
  });

  it("ignores a draft it can't read", () => {
    const storage: Store = memoryStorage();
    storage.setItem("atrium:form-draft:form-1", "{");
    expect(loadDraft(storage, "form-1")).toBeNull();
  });

  it("forgets a cleared draft", () => {
    const storage: Store = memoryStorage();
    saveDraft(storage, "form-1", DRAFT);
    clearDraft(storage, "form-1");
    expect(loadDraft(storage, "form-1")).toBeNull();
  });
});
