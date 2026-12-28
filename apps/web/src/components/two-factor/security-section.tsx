"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { TwoFactorSetup } from "./two-factor-setup";
import { RecoveryCodes } from "./recovery-codes";
import { dangerOutlineButton, secondaryButton, sectionClass } from "@/components/settings-ui";
import { PasskeysSection } from "./passkeys-section";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

/** GET /api/two-factor/status. */
export interface TwoFactorStatus {
  /** Has any second factor (authenticator app or passkey). */
  enabled: boolean;
  totpEnabled: boolean;
  passkeyCount: number;
  passkeysOffered: boolean;
  canRemoveLastPasskey: boolean;
  pending: boolean;
  enrollmentRequired: boolean;
  workspaceRequires: boolean;
  isStaff: boolean;
  isOwner: boolean;
  recoveryCodesLeft: number | null;
  soloOwner: boolean;
  canTurnOff: boolean;
}

/** At or below this many codes left, the page warns. */
const LOW_CODES: number = 3;

type Action = "off" | "regenerate";

/**
 * Posts to a Better Auth 2FA endpoint that changes 2FA itself. The server checks
 * the code first, then the password, which only accounts that have one need.
 */
async function postWithCode(
  path: string,
  code: string,
  password: string,
): Promise<{ ok: boolean; message?: string; data: Record<string, unknown> }> {
  const res: Response = await fetch(`${API_URL}/api/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(password ? { code, password } : { code }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const message: string | undefined =
    data.code === "INVALID_PASSWORD" ? "Enter your password too." : typeof data.message === "string" ? data.message : undefined;
  return { ok: res.ok, message, data };
}

interface SecuritySectionProps {
  /** On the dashboard's settings page, which has no cards. */
  plain?: boolean;
}

/** The signed-in user's own two-factor. */
export function SecuritySection({ plain = false }: SecuritySectionProps): React.ReactElement {
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [settingUp, setSettingUp] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      const next: TwoFactorStatus = await apiFetch<TwoFactorStatus>("/two-factor/status");
      setStatus(next);
    } catch (err) {
      console.error("Failed to load two-factor status", err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reset = (): void => {
    setAction(null);
    setCode("");
    setPassword("");
    setError("");
  };

  const confirm = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!action) return;
    setBusy(true);
    setError("");
    try {
      const path: string = action === "off" ? "/two-factor/disable" : "/two-factor/generate-backup-codes";
      const result = await postWithCode(path, code.trim(), password);
      if (!result.ok) throw new Error(result.message || "Something went wrong");
      if (action === "regenerate") setNewCodes((result.data.backupCodes as string[]) ?? []);
      reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    const loading: React.ReactElement = <div className="h-24 animate-pulse rounded-lg bg-[var(--muted)]" />;
    return plain ? <section className={sectionClass}>{loading}</section> : loading;
  }

  return (
    <>
    <section className={plain ? sectionClass : "space-y-4 rounded-lg border border-[var(--border)] p-6"}>
      <div>
        <h2 className={`${plain ? "text-base" : "text-lg"} font-semibold`}>Two-factor authentication</h2>
        <p className={`text-sm text-[var(--muted-foreground)] ${plain ? "mt-1" : ""}`}>
          {status.totpEnabled
            ? "On. Signing in asks for a code from your authenticator app."
            : "Add a code from an authenticator app to every sign-in."}
        </p>
      </div>

      {newCodes && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Your new recovery codes. The old ones no longer work.</p>
          <RecoveryCodes codes={newCodes} />
          <button type="button" onClick={() => setNewCodes(null)} className="text-sm text-[var(--primary)] hover:underline">
            Done
          </button>
        </div>
      )}

      {!status.totpEnabled && !settingUp && (
        <button
          type="button"
          onClick={() => setSettingUp(true)}
          className="rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-white"
        >
          Turn on two-factor
        </button>
      )}
      {!status.totpEnabled && settingUp && (
        <TwoFactorSetup
          onDone={() => {
            setSettingUp(false);
            void load();
          }}
        />
      )}

      {status.totpEnabled && (
        <>
          {status.recoveryCodesLeft !== null && (
            <p className={`text-sm ${status.recoveryCodesLeft <= LOW_CODES ? "text-amber-600" : "text-[var(--muted-foreground)]"}`}>
              {status.recoveryCodesLeft} recovery code{status.recoveryCodesLeft === 1 ? "" : "s"} left.
              {status.recoveryCodesLeft <= LOW_CODES && " Make new ones so you don't run out."}
            </p>
          )}
          {status.isOwner && (
            <p className="text-sm text-[var(--muted-foreground)]">
              {status.soloOwner
                ? "You're the only owner. Add a second owner, or keep your recovery codes somewhere safe: if you lose both your phone and your codes, only support can let you back in."
                : "Keep your recovery codes somewhere safe, away from your phone."}
            </p>
          )}

          {action === null ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setAction("regenerate")}
                className={plain ? secondaryButton : "rounded-md border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-[var(--muted)]"}
              >
                New recovery codes
              </button>
              <button
                type="button"
                disabled={!status.canTurnOff}
                onClick={() => setAction("off")}
                className={
                  plain
                    ? dangerOutlineButton
                    : "rounded-md border border-[var(--border)] px-3 py-1.5 text-sm text-red-600 hover:bg-[var(--muted)] disabled:opacity-50"
                }
              >
                Turn off
              </button>
            </div>
          ) : (
            <form onSubmit={confirm} className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="sec-code" className="text-sm font-medium">
                  Code from your authenticator app, or a recovery code
                </label>
                <input
                  id="sec-code"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="w-48 rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 font-mono text-sm"
                  required
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="sec-password" className="text-sm font-medium">
                  Your password (leave empty if you sign in by email link)
                </label>
                <input
                  id="sec-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full max-w-xs rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
                />
              </div>
              {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {action === "off" ? "Turn off two-factor" : "Make new codes"}
                </button>
                <button type="button" onClick={reset} className="text-sm text-[var(--muted-foreground)] hover:underline">
                  Cancel
                </button>
              </div>
            </form>
          )}
          {!status.canTurnOff && (
            <p className="text-xs text-[var(--muted-foreground)]">
              A workspace you help run requires two-factor, so it can&apos;t be turned off.
            </p>
          )}
        </>
      )}
    </section>
    {(status.passkeysOffered || status.passkeyCount > 0) && <PasskeysSection plain={plain} status={status} onChange={() => void load()} />}
    </>
  );
}
