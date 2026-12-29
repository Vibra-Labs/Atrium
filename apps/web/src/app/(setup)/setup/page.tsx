"use client";

import { Suspense, useState, useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { ApiError, apiFetch } from "@/lib/api";
import { trackCheckoutCompleted } from "@/lib/checkout-return";
import { StepOrgProfile } from "./step-org-profile";
import { StepEmailConfig } from "./step-email-config";
import { StepFirstProject } from "./step-first-project";
import { StepInviteClient } from "./step-invite-client";
import { StepComplete } from "./step-complete";
import { WorkspaceMenu, type SwitchableOrg } from "@/components/workspace-menu";

const ALL_STEPS = [
  { key: "org", label: "Workspace" },
  { key: "email", label: "Email" },
  { key: "project", label: "First Project" },
  { key: "invite", label: "Invite Client" },
  { key: "complete", label: "Complete" },
] as const;

/** Servers that already send email skip the email step. */
function stepsFor(emailPreConfigured: boolean) {
  return ALL_STEPS.filter((s) => !(emailPreConfigured && s.key === "email"));
}

/** "<workspace id>:<step key>", so a reload returns to the step this workspace's setup had reached. */
const STEP_STORAGE_KEY = "atrium:setup-step";

function savedStep(orgId: string): string | null {
  try {
    const [savedOrgId, step] = (localStorage.getItem(STEP_STORAGE_KEY) ?? "").split(":");
    return savedOrgId === orgId ? step : null;
  } catch {
    // Storage can be blocked; setup then starts at the first step.
    return null;
  }
}

function saveStep(orgId: string, step: string): void {
  try {
    localStorage.setItem(STEP_STORAGE_KEY, `${orgId}:${step}`);
  } catch {
    // See savedStep.
  }
}

function SetupWizardContent() {
  const searchParams = useSearchParams();
  const [currentStep, setCurrentStep] = useState(0);
  const [orgName, setOrgName] = useState("");
  const [setupOrgId, setSetupOrgId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [emailPreConfigured, setEmailPreConfigured] = useState(false);
  // The wizard also runs for a second workspace created from settings, and
  // "Welcome to Atrium" is wrong the second time around. Held as null until
  // known so the first-run wording doesn't flash for a second-org user.
  const [isFirstOrg, setIsFirstOrg] = useState<boolean | null>(null);
  const [orgs, setOrgs] = useState<SwitchableOrg[]>([]);
  const [activeOrgId, setActiveOrgId] = useState<string | null>(null);
  const [checkoutBanner, setCheckoutBanner] = useState<"success" | "cancelled" | null>(null);
  // The query is cleared right after, but effects can run twice in development.
  const checkoutCounted = useRef<boolean>(false);

  useEffect(() => {
    // Show checkout status banner
    const checkout = searchParams.get("checkout");
    if (checkout === "success" || checkout === "cancelled") {
      if (checkout === "success" && !checkoutCounted.current) {
        checkoutCounted.current = true;
        trackCheckoutCompleted(searchParams.get("purchased"), "signup");
      }
      setCheckoutBanner(checkout);
      window.history.replaceState({}, "", "/setup");
    }
  }, [searchParams]);

  useEffect(() => {
    Promise.all([
      apiFetch<SwitchableOrg[]>("/auth/organization/list"),
      // No active workspace is a 401 here, not an error worth losing the org list over.
      apiFetch<{ id: string }>("/organization/current").catch((err: unknown) => {
        if (!(err instanceof ApiError && err.status === 401)) {
          console.error("Failed to load the active workspace", err);
        }
        return null;
      }),
    ])
      .then(([list, active]) => {
        const all = Array.isArray(list) ? list : [];
        setOrgs(all);
        setActiveOrgId(active?.id ?? null);
        setIsFirstOrg(all.length <= 1);
      })
      .catch((err) => {
        // Non-fatal: fall back to the first-run wording.
        console.error("Failed to load workspaces", err);
        setIsFirstOrg(true);
      });
  }, []);

  useEffect(() => {
    // The workspace being set up: its name pre-fills the first step, its id finds the saved step.
    const loadOrg: Promise<{ id: string; name: string } | null> = apiFetch<{ id: string; name: string }>(
      "/organization/current",
    ).catch((err: unknown) => {
      console.error("Failed to load the workspace being set up", err);
      return null;
    });

    // Check if setup is already complete
    Promise.all([apiFetch<{ completed: boolean; emailConfigured?: boolean }>("/setup/status"), loadOrg])
      .then(([res, org]) => {
        if (res.completed) {
          window.location.href = "/dashboard";
          return;
        }
        if (res.emailConfigured) setEmailPreConfigured(true);
        if (org) {
          setOrgName(org.name);
          setSetupOrgId(org.id);
          const saved: string | null = savedStep(org.id);
          setCurrentStep(Math.max(0, stepsFor(!!res.emailConfigured).findIndex((s) => s.key === saved)));
        }
        setLoading(false);
      })
      .catch(() => {
        setLoading(false);
      });
  }, []);

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="text-sm text-[var(--muted-foreground)]">Loading...</div>
      </div>
    );
  }

  const STEPS = stepsFor(emailPreConfigured);

  const goTo = (index: number) => {
    const next = Math.min(Math.max(index, 0), STEPS.length - 1);
    setCurrentStep(next);
    if (setupOrgId) saveStep(setupOrgId, STEPS[next].key);
  };
  const goNext = () => goTo(currentStep + 1);
  const goBack = () => goTo(currentStep - 1);

  return (
    <div className="max-w-2xl mx-auto py-8">
      {/* Checkout status banner */}
      {checkoutBanner && (
        <div
          className={`mb-6 px-4 py-3 rounded-lg flex items-center justify-between text-sm ${
            checkoutBanner === "success"
              ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30"
              : "bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30"
          }`}
        >
          <span>
            {checkoutBanner === "success"
              ? "Payment successful! Your plan has been upgraded."
              : "Checkout was cancelled. You\u2019re on the Free plan \u2014 you can upgrade anytime from Settings."}
          </span>
          <button
            onClick={() => setCheckoutBanner(null)}
            className="ml-4 shrink-0 hover:opacity-70"
            aria-label="Dismiss"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Header */}
      <div className="mb-8 flex items-start justify-between gap-4">
        <div className="min-h-[3.5rem]">
          {isFirstOrg !== null && (
            <>
              <h1 className="text-2xl font-bold">
                {isFirstOrg
                  ? "Welcome to Atrium"
                  : `Set up ${orgName || "your new workspace"}`}
              </h1>
              <p className="text-[var(--muted-foreground)] mt-1">
                {isFirstOrg
                  ? "Let's get your client portal set up in a few quick steps."
                  : "A few quick steps to get this workspace ready."}
              </p>
            </>
          )}
        </div>
        {/* A second org lands here with setupCompleted=false, and every
            dashboard route redirects back until the wizard is finished. The
            switcher is the way out: pick an org that is already set up. */}
        {orgs.length > 1 && (
          <div className="shrink-0 w-56">
            <WorkspaceMenu
              orgs={orgs}
              activeOrgId={activeOrgId}
              orgName={orgName || null}
              logoSrc={null}
              hideLogo
            />
          </div>
        )}
      </div>

      {/* Stepper */}
      <div className="mb-8">
        <div className="flex items-center">
          {STEPS.map((step, index) => (
            <div
              key={step.key}
              className="flex items-center flex-1 last:flex-none"
            >
              <div className="flex items-center gap-2">
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium transition-colors ${
                    index < currentStep
                      ? "bg-green-100 text-green-700"
                      : index === currentStep
                        ? "bg-[var(--primary)] text-white"
                        : "bg-[var(--muted)] text-[var(--muted-foreground)]"
                  }`}
                >
                  {index < currentStep ? (
                    <svg
                      className="w-4 h-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2.5}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                  ) : (
                    index + 1
                  )}
                </div>
                <span
                  className={`text-sm hidden sm:inline ${
                    index === currentStep
                      ? "font-medium"
                      : "text-[var(--muted-foreground)]"
                  }`}
                >
                  {step.label}
                </span>
              </div>
              {index < STEPS.length - 1 && (
                <div
                  className={`flex-1 h-px mx-3 transition-colors ${
                    index < currentStep ? "bg-green-300" : "bg-[var(--border)]"
                  }`}
                />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Step Content */}
      <div className="border border-[var(--border)] rounded-xl p-6 sm:p-8">
        {STEPS[currentStep]?.key === "org" && (
          <StepOrgProfile orgName={orgName} onNext={goNext} />
        )}
        {STEPS[currentStep]?.key === "email" && (
          <StepEmailConfig onNext={goNext} onBack={goBack} />
        )}
        {STEPS[currentStep]?.key === "project" && (
          <StepFirstProject onNext={goNext} onBack={goBack} />
        )}
        {STEPS[currentStep]?.key === "invite" && (
          <StepInviteClient
            onNext={goNext}
            onBack={goBack}
            onSetUpEmail={() => goTo(STEPS.findIndex((s) => s.key === "email"))}
          />
        )}
        {STEPS[currentStep]?.key === "complete" && (
          <StepComplete onBack={goBack} isFirstOrg={isFirstOrg} />
        )}
      </div>
    </div>
  );
}

export default function SetupWizardPage() {
  return (
    <Suspense>
      <SetupWizardContent />
    </Suspense>
  );
}
