"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { ApiError, apiFetch } from "@/lib/api";
import { FormAnswer } from "@/components/form-answer";
import { discardFormUpload, UploadTracker } from "@/lib/form-uploads";
import { usePreviewMode } from "@/lib/preview-mode";
import { useSession } from "@/lib/session-context";
import { usePortalBrand } from "@/lib/portal-brand";
import type { AnswerFile, FormField } from "@/lib/form-builder";
import {
  clearDraft,
  continueKey,
  estimateMinutes,
  firstName,
  loadDraft,
  missingRequired,
  optionForKey,
  saveDraft,
  startingAnswers,
  type FormDraft,
  type PortalForm,
  type Step,
} from "@/lib/guided-form";
import { FormMessage, FormShell } from "./form-shell";
import { QuestionInput } from "./question-input";
import { ReviewScreen } from "./review-screen";
import styles from "./guided-form.module.css";

/** A choice shows as picked for a moment before the next question. */
const PICK_DELAY_MS: number = 250;

interface GuidedFormProps {
  form: PortalForm;
  projectId: string;
  /** Opened to change answers already sent: starts on the review screen. */
  editing: boolean;
}

/** A form, one question at a time: welcome, questions, review, thank you. */
export function GuidedForm({ form, projectId, editing: editRequested }: GuidedFormProps): React.ReactElement {
  const preview: boolean = !!usePreviewMode().preview;
  const { userName } = useSession();
  const { orgName } = usePortalBrand();
  // An answered form opened from an old link is an edit too, never an empty flow.
  const editing: boolean = editRequested || !!form.submittedAt;
  const fields: FormField[] = form.fields;

  const [draft] = useState<FormDraft | null>(() => loadDraft(window.sessionStorage, form.id));
  const [answers, setAnswers] = useState<Record<string, string>>(
    () => draft?.answers ?? (editing ? startingAnswers(form) : {}),
  );
  const [step, setStep] = useState<Step>(() => draft?.step ?? (editing ? { kind: "review" } : { kind: "welcome" }));
  const [basedOn, setBasedOn] = useState<string>(() => draft?.basedOn ?? form.updatedAt);
  const [picked, setPicked] = useState<AnswerFile[]>(() => draft?.picked ?? form.files);
  const [uploads] = useState<UploadTracker>(() => new UploadTracker(discardFormUpload, draft?.uploads));
  const [uploading, setUploading] = useState<number>(0);
  // Answers another client sent while this one was filling the form in.
  const [theirs, setTheirs] = useState<Pick<PortalForm, "answers" | "files"> | null>(null);
  const [showTheirs, setShowTheirs] = useState<boolean>(false);
  // The team deleted the form while the client had it open.
  const [removed, setRemoved] = useState<boolean>(false);
  // Once the client has seen the review, each changed answer goes back to it.
  const [reviewed, setReviewed] = useState<boolean>(() => step.kind === "review");
  // Counts tries at an empty required answer, so the shake replays each time.
  const [missing, setMissing] = useState<number>(0);
  const [sending, setSending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const pickTimer: React.MutableRefObject<ReturnType<typeof setTimeout> | null> = useRef(null);
  const leaveTimer: React.MutableRefObject<ReturnType<typeof setTimeout> | null> = useRef(null);

  // A refresh picks up here; the thank-you screen is the end, so it isn't kept.
  useEffect(() => {
    if (step.kind === "thanks") return;
    saveDraft(window.sessionStorage, form.id, { answers, step, uploads: uploads.ids(), picked, basedOn });
  }, [form.id, answers, step, picked, basedOn, uploads]);

  // Leaving (Close, Back, another page) keeps nothing: the draft goes, and uploads not sent are
  // discarded. Deferred a tick so React's development remount (mount, unmount, mount) doesn't count.
  useEffect(() => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    return () => {
      if (pickTimer.current) clearTimeout(pickTimer.current);
      leaveTimer.current = setTimeout(() => {
        uploads.leave();
        clearDraft(window.sessionStorage, form.id);
      }, 0);
    };
  }, [form.id, uploads]);

  const go = (next: Step): void => {
    setMissing(0);
    if (next.kind === "review") setReviewed(true);
    setStep(next);
  };

  const advance = (index: number, value?: string): void => {
    if (uploading > 0) return;
    const field: FormField = fields[index];
    if (!preview && missingRequired(field, value ?? answers[field.id])) {
      setMissing((n: number) => n + 1);
      return;
    }
    go(reviewed || index === fields.length - 1 ? { kind: "review" } : { kind: "question", index: index + 1 });
  };

  const back = (index: number): void => {
    // A file still uploading would land on a question the client already left.
    if (uploading > 0) return;
    if (index > 0) go({ kind: "question", index: index - 1 });
    else go(reviewed ? { kind: "review" } : { kind: "welcome" });
  };

  const setAnswer = (field: FormField, value: string): void => {
    setAnswers((prev: Record<string, string>) => ({ ...prev, [field.id]: value }));
  };

  const fileAnswered = (field: FormField, file: AnswerFile | null): void => {
    uploads.replace(answers[field.id]);
    if (file) {
      uploads.add(file.id);
      setPicked((prev: AnswerFile[]) => [...prev, file]);
    }
    setMissing(0);
    setAnswer(field, file?.id ?? "");
  };

  const pick = (index: number, option: string): void => {
    setAnswer(fields[index], option);
    if (pickTimer.current) clearTimeout(pickTimer.current);
    pickTimer.current = setTimeout(() => advance(index, option), PICK_DELAY_MS);
  };

  const skip = (index: number): void => {
    if (fields[index].type === "file") fileAnswered(fields[index], null);
    else setAnswer(fields[index], "");
    go(reviewed || index === fields.length - 1 ? { kind: "review" } : { kind: "question", index: index + 1 });
  };

  const onQuestionKey = (index: number, e: React.KeyboardEvent<HTMLDivElement>): void => {
    const target: HTMLElement = e.target as HTMLElement;
    // Enter on a button (OK, Skip, Back) does what that button says.
    if (target.tagName === "BUTTON" && target.getAttribute("role") !== "radio") return;
    const field: FormField = fields[index];
    // Enter on a focused choice picks that choice.
    const focusedOption: string | null = target.getAttribute("role") === "radio" ? target.dataset.option ?? null : null;
    if (focusedOption !== null && e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!preview) pick(index, focusedOption);
      return;
    }
    const option: string | null = e.metaKey || e.ctrlKey || e.altKey ? null : optionForKey(field, e.key);
    if (option !== null) {
      e.preventDefault();
      if (!preview) pick(index, option);
      return;
    }
    const action: "continue" | "back" | null = continueKey(field.type, e);
    if (action === null) return;
    e.preventDefault();
    if (action === "continue") advance(index);
    else back(index);
  };

  const send = async (): Promise<void> => {
    const firstMissing: number = fields.findIndex((f: FormField) => missingRequired(f, answers[f.id]));
    if (firstMissing !== -1) {
      setStep({ kind: "question", index: firstMissing });
      setMissing(1);
      return;
    }
    setSending(true);
    setError(null);
    uploads.beginSend();
    try {
      await apiFetch(`/forms/${form.id}/submit`, { method: "POST", body: JSON.stringify({ answers, basedOn }) });
      uploads.sendSucceeded(Object.values(answers));
      clearDraft(window.sessionStorage, form.id);
      go({ kind: "thanks" });
    } catch (err) {
      console.error("Failed to send form answers", err);
      uploads.sendFailed();
      if (err instanceof ApiError && err.status === 404) setRemoved(true);
      else if (err instanceof ApiError && err.status === 409) await showConflict();
      else setError(err instanceof Error ? err.message : "Couldn't send your answers. Please try again.");
    } finally {
      setSending(false);
    }
  };

  /** Someone else answered first: keep this client's answers, show theirs, and let a second send replace them. */
  const showConflict = async (): Promise<void> => {
    try {
      const forms: PortalForm[] = await apiFetch<PortalForm[]>(`/forms/mine/${projectId}`);
      const fresh: PortalForm | undefined = forms.find((f: PortalForm) => f.id === form.id);
      if (!fresh) {
        setRemoved(true);
        return;
      }
      setBasedOn(fresh.updatedAt);
      setTheirs({ answers: fresh.answers, files: fresh.files });
      setShowTheirs(false);
    } catch (err) {
      console.error("Failed to reload the form after a conflict", err);
      setError("Couldn't send your answers. Please try again.");
    }
  };

  if (removed) return <FormMessage projectId={projectId} message={`This form was removed by ${orgName}`} />;

  if (step.kind === "welcome") {
    const count: number = fields.length;
    return (
      <FormShell title={form.title} projectId={projectId} wash>
        <div className={`${styles.enter} space-y-6`}>
          <h1 className="font-serif text-4xl sm:text-6xl leading-[1.05]">{form.title}</h1>
          {form.description && (
            <p className="text-lg text-[var(--muted-foreground)] whitespace-pre-wrap">{form.description}</p>
          )}
          <p className="text-sm text-[var(--muted-foreground)]">
            {count} {count === 1 ? "question" : "questions"} · about {estimateMinutes(count)} min
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => go({ kind: "question", index: 0 })}
              className="px-6 py-3 rounded-xl bg-[var(--primary)] text-white font-semibold hover:opacity-90"
            >
              Start <span aria-hidden="true">→</span>
            </button>
            <span className={`${styles.keyHint} text-xs text-[var(--muted-foreground)]`}>
              press <b>Enter ↵</b>
            </span>
          </div>
        </div>
      </FormShell>
    );
  }

  if (step.kind === "thanks") {
    const first: string = firstName(userName);
    return (
      <FormShell title={form.title} projectId={projectId} wash>
        <div className={`${styles.enter} space-y-6`}>
          <CheckCircle2 size={56} className="text-[var(--primary)]" />
          <h1 className="font-serif text-4xl sm:text-5xl leading-tight">
            {editing ? "Your changes were sent" : `Thanks${first ? `, ${first}` : ""}. ${orgName} has your answers.`}
          </h1>
          <Link
            href={`/portal/projects/${projectId}`}
            className="inline-block px-6 py-3 rounded-xl border border-[var(--border)] font-semibold hover:bg-[var(--muted)]"
          >
            Back to the project
          </Link>
        </div>
      </FormShell>
    );
  }

  if (step.kind === "review") {
    return (
      <FormShell title={form.title} projectId={projectId} progress={1} announce="Check your answers before sending">
        <div className={styles.enter}>
          <ReviewScreen
            fields={fields}
            answers={answers}
            files={picked}
            editing={editing}
            sending={sending}
            disabled={preview}
            error={error}
            banner={
              theirs && (
                <div role="status" className="rounded-xl border border-amber-400/60 bg-amber-500/10 p-4 space-y-3 text-sm">
                  <p>Someone else on your project sent answers to this just now. Sending yours will replace them.</p>
                  <button
                    type="button"
                    aria-expanded={showTheirs}
                    onClick={() => setShowTheirs((open: boolean) => !open)}
                    className="font-semibold text-[var(--primary)] hover:underline"
                  >
                    See their answers
                  </button>
                  {showTheirs && (
                    <dl className="space-y-2">
                      {fields.map((f: FormField) => (
                        <div key={f.id}>
                          <dt className="text-xs text-[var(--muted-foreground)]">{f.label}</dt>
                          <FormAnswer field={f} value={theirs.answers?.[f.id]} files={theirs.files} emptyText="No answer" />
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              )
            }
            onEdit={(index: number) => go({ kind: "question", index })}
            onSend={() => void send()}
          />
        </div>
      </FormShell>
    );
  }

  const index: number = step.index;
  const field: FormField = fields[index];
  const inputId: string = `q-${field.id}`;
  const labelId: string = `q-${field.id}-label`;
  const Label: "h2" | "label" = field.type === "select" ? "h2" : "label";
  return (
    <FormShell
      title={form.title}
      projectId={projectId}
      progress={index / fields.length}
      announce={`${index + 1} of ${fields.length}: ${field.label}`}
    >
      <div key={field.id} className={`${styles.enter} space-y-8`} onKeyDown={(e) => onQuestionKey(index, e)}>
        <div className="space-y-3">
          <p className="text-xs font-bold tracking-widest uppercase text-[var(--primary)]">
            Question {index + 1} of {fields.length}
          </p>
          <Label
            id={labelId}
            {...(Label === "label" ? { htmlFor: inputId } : {})}
            className="block font-serif text-3xl sm:text-4xl leading-tight"
          >
            {field.label}
            {field.required && (
              <span aria-hidden="true" className="text-[var(--primary)]">
                {" "}*
              </span>
            )}
          </Label>
        </div>
        <QuestionInput
          field={field}
          inputId={inputId}
          labelId={labelId}
          value={answers[field.id] ?? ""}
          disabled={preview}
          onChange={(value: string) => {
            setMissing(0);
            setAnswer(field, value);
          }}
          onPicked={(option: string) => pick(index, option)}
          projectId={projectId}
          file={picked.find((f: AnswerFile) => f.id === answers[field.id]) ?? null}
          onUploaded={(file: AnswerFile) => fileAnswered(field, file)}
          onRemoved={() => fileAnswered(field, null)}
          onUploading={(on: boolean) => setUploading((n: number) => n + (on ? 1 : -1))}
        />
        {missing > 0 && (
          <p key={missing} role="alert" className={`${styles.shake} text-sm text-red-500`}>
            This one&apos;s required
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => advance(index)}
            disabled={uploading > 0}
            className="px-6 py-3 rounded-xl bg-[var(--primary)] text-white font-semibold hover:opacity-90 disabled:opacity-50"
          >
            OK
          </button>
          {!field.required && (
            <button
              type="button"
              onClick={() => skip(index)}
              disabled={uploading > 0}
              className="px-4 py-3 rounded-xl text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--muted)]"
            >
              Skip
            </button>
          )}
          <button
            type="button"
            onClick={() => back(index)}
            disabled={uploading > 0}
            className="px-4 py-3 rounded-xl text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--muted)]"
          >
            Back
          </button>
          <span className={`${styles.keyHint} text-xs text-[var(--muted-foreground)]`}>
            {field.type === "textarea" ? (
              <>
                press <b>Cmd/Ctrl + Enter ↵</b>
              </>
            ) : field.type === "select" ? (
              <>
                press a <b>letter</b> to pick
              </>
            ) : (
              <>
                press <b>Enter ↵</b>
              </>
            )}
          </span>
        </div>
      </div>
    </FormShell>
  );
}
