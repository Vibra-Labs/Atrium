"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { LAST_EMAIL_KEY, safeNextPath } from "@/lib/magic-link";
import { ssoErrorMessage, startSsoSignIn } from "@/lib/sso-sign-in";

/**
 * "Sign in with SSO": the work email picks the workspace whose identity
 * provider signs the person in. Also where admins land when their workspace
 * requires SSO and they signed in another way.
 */
export function SsoForm({ onCustomDomain, webUrl }: { onCustomDomain: boolean; webUrl: string }): React.ReactElement {
  const [email, setEmail] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [next, setNext] = useState<string>("/dashboard");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setNext(safeNextPath(params.get("next")) ?? "/dashboard");
    const message: string | null = ssoErrorMessage(params.get("error"));
    if (message) setError(message);
    try {
      const remembered: string | null = localStorage.getItem(LAST_EMAIL_KEY);
      if (remembered) setEmail((current: string) => current || remembered);
    } catch (err) {
      console.error("Could not read the remembered email", err);
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!email.includes("@")) {
      setError("Enter your work email.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      localStorage.setItem(LAST_EMAIL_KEY, email.trim());
    } catch (err) {
      console.error("Could not remember the email", err);
    }
    const message: string = await startSsoSignIn(email, next);
    if (message) {
      setError(message);
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center">
          <h1 className="text-2xl font-bold">Sign in with SSO</h1>
          <p className="text-[var(--muted-foreground)] mt-2">
            Use your company account. Workspace owners and admins only.
          </p>
        </div>

        {onCustomDomain ? (
          // The session cookie belongs to the main address, as for Google and passkeys.
          <p className="text-sm text-center" data-testid="sso-main-address">
            Single sign-on works on the main Atrium address.{" "}
            <a href={`${webUrl}/sso`} className="text-[var(--primary)] hover:underline">
              Continue there
            </a>
          </p>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {error && (
              <div role="alert" className="p-3 text-sm text-red-600 bg-red-50 rounded-lg">
                {error}
              </div>
            )}
            <div className="space-y-2">
              <label htmlFor="sso-email" className="text-sm font-medium">
                Work email
              </label>
              <input
                id="sso-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                placeholder="you@company.com"
                required
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2 bg-[var(--primary)] text-white rounded-lg font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {busy ? "Opening your company sign-in..." : "Continue with SSO"}
            </button>
          </form>
        )}

        <p className="text-center text-sm">
          <Link href="/login" className="text-[var(--primary)] hover:underline">
            Sign in another way
          </Link>
        </p>
      </div>
    </div>
  );
}
