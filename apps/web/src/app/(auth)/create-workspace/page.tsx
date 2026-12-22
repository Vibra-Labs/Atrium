"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ApiError, apiFetch } from "@/lib/api";
import { safeNextPath } from "@/lib/magic-link";
import { rememberSignupAttribution } from "@/lib/signup-attribution";
import type { SignupAttribution } from "@/lib/signup-attribution";
import { trackThenNavigate } from "@/lib/track";

interface WorkspaceStatus {
  hasWorkspace: boolean;
  canCreate: boolean;
  invitations: { id: string; organizationName: string }[];
}

function storedAttribution(): SignupAttribution {
  try {
    return rememberSignupAttribution("", window.localStorage);
  } catch (err) {
    console.error("Could not read the signup source", err);
    return {};
  }
}

/** Where to go once in a workspace: the ?next= the login page passed on, or the dashboard. */
function destination(): string {
  return safeNextPath(new URLSearchParams(window.location.search).get("next")) ?? "/dashboard";
}

const FIELD_CLASS: string =
  "w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]";

/** The one step a Google signup skips: naming the workspace. Invited users are sent to join instead. */
export default function CreateWorkspacePage(): React.ReactElement {
  const [status, setStatus] = useState<WorkspaceStatus | null>(null);
  const [orgName, setOrgName] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);

  useEffect(() => {
    apiFetch<WorkspaceStatus>("/onboarding/workspace")
      .then((s: WorkspaceStatus) => {
        if (s.hasWorkspace) window.location.href = destination();
        else setStatus(s);
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) {
          window.location.href = "/login";
          return;
        }
        console.error("Failed to load workspace status", err);
        setError("Something went wrong. Please reload the page.");
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setLoading(true);
    setError("");
    // Sent to the server and to the ad pixel, as on the signup page, so Reddit
    // counts a signup both report once. randomUUID needs HTTPS or localhost.
    const conversionId: string | undefined =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : undefined;
    try {
      const attribution: SignupAttribution = storedAttribution();
      await apiFetch("/onboarding/workspace", {
        method: "POST",
        body: JSON.stringify({
          orgName: orgName.trim(),
          ...(Object.keys(attribution).length > 0 ? { attribution } : {}),
          ...(conversionId ? { conversionId } : {}),
        }),
      });
      // Waits for the ad tags to fire: leaving at once would lose the conversion.
      trackThenNavigate(
        "signup_completed",
        { method: "google", ...(conversionId ? { conversion_id: conversionId } : {}) },
        destination(),
      );
    } catch (err) {
      // Already in a workspace (a second tab, or an invite accepted meanwhile): carry on there.
      if (err instanceof ApiError && err.status === 409) {
        window.location.href = destination();
        return;
      }
      console.error("Failed to create the workspace", err);
      setError(err instanceof Error ? err.message : "Something went wrong");
      setLoading(false);
    }
  };

  const invitations: WorkspaceStatus["invitations"] = status?.invitations ?? [];

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        {error && <div className="p-3 text-sm text-red-600 bg-red-50 rounded-lg">{error}</div>}

        {status && invitations.length > 0 && (
          <div className="space-y-3 text-center" data-testid="pending-invitations">
            <h1 className="text-2xl font-bold">You&apos;re invited</h1>
            {invitations.map((inv) => (
              <Link
                key={inv.id}
                href={`/accept-invite?id=${encodeURIComponent(inv.id)}`}
                className="block w-full py-2 bg-[var(--primary)] text-white rounded-lg font-medium hover:opacity-90"
              >
                Join {inv.organizationName}
              </Link>
            ))}
          </div>
        )}

        {status && !status.canCreate && invitations.length === 0 && (
          <div className="space-y-2 text-center" data-testid="no-workspace">
            <h1 className="text-2xl font-bold">No workspace yet</h1>
            <p className="text-[var(--muted-foreground)]">
              This account can&apos;t start a workspace here. Ask the workspace owner to invite this email address.
            </p>
          </div>
        )}

        {status?.canCreate && (
          <>
            <div className="text-center">
              <h1 className="text-2xl font-bold">{invitations.length > 0 ? "Or start your own" : "Name your workspace"}</h1>
              <p className="text-[var(--muted-foreground)] mt-2">
                Usually your agency or company name. You can change it later.
              </p>
            </div>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <label htmlFor="orgName" className="text-sm font-medium">
                  Agency / Company Name
                </label>
                <input
                  id="orgName"
                  type="text"
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  required
                  maxLength={100}
                  className={FIELD_CLASS}
                />
              </div>
              <button
                type="submit"
                disabled={loading || !orgName.trim()}
                className="w-full py-2 bg-[var(--primary)] text-white rounded-lg font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
              >
                {loading ? "Creating..." : "Create workspace"}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
