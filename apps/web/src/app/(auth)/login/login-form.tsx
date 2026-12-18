"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { setActiveOrgAndRedirect } from "@/lib/api";
import { destinationAfterSignIn } from "@/lib/two-factor-redirect";
import { track } from "@/lib/track";
import { oauthResumeUrl } from "@/lib/oauth-resume";
import { postAuth } from "@/lib/auth-fetch";
import { signInWithPasskey, startPasskeyAutofill } from "@/lib/passkeys";
import { LAST_EMAIL_KEY, magicLinkErrorMessage, safeNextPath } from "@/lib/magic-link";
import { linkOpensOutsideApp } from "@/lib/web-app";
import { GOOGLE_ERROR_MARKER, createWorkspacePath, googleErrorMessage } from "@/lib/google-sign-in";
import { GoogleSignInButton } from "@/components/google-sign-in-button";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

interface LoginFormProps {
  orgName?: string;
  logoSrc?: string | null;
  hideLogo?: boolean;
  /** An agency's custom portal domain: passkeys belong to the main address only, so they're hidden here. */
  onCustomDomain?: boolean;
}

export function LoginForm({ orgName, logoSrc, hideLogo, onCustomDomain }: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  // Better Auth gives the same answer for a wrong password and an account with no
  // password at all (invited clients and link sign-ins never set one), so both get the hint.
  const [passwordRejected, setPasswordRejected] = useState<boolean>(false);
  const [loading, setLoading] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [sendingLink, setSendingLink] = useState(false);
  const [linkSentTo, setLinkSentTo] = useState<string | null>(null);
  const [inIosApp, setInIosApp] = useState<boolean>(false);
  const [next, setNext] = useState<string | null>(null);
  // Hidden until the server confirms it can send email, so it never offers a link that can't arrive.
  const [linksAvailable, setLinksAvailable] = useState(false);
  const [passkeysAvailable, setPasskeysAvailable] = useState(false);
  const [ssoAvailable, setSsoAvailable] = useState<boolean>(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  // Bumped to start passkey autofill again after the "Use a passkey" button replaced it.
  const [autofillRun, setAutofillRun] = useState<number>(0);

  // Every error goes through here so the no-password hint never outlives the error it explains.
  const showError = (message: string, rejectedPassword: boolean = false): void => {
    setError(message);
    setPasswordRejected(rejectedPassword);
  };

  useEffect(() => {
    fetch(`${API_URL}/api/sign-in-options`)
      .then((res: Response) => (res.ok ? res.json() : { magicLink: false, passkey: false }))
      .then((options: { magicLink: boolean; passkey?: boolean; sso?: boolean }) => {
        setLinksAvailable(options.magicLink);
        setPasskeysAvailable(options.passkey === true && !onCustomDomain);
        setSsoAvailable(options.sso === true && !onCustomDomain);
      })
      .catch((err: unknown) => console.error("Could not load sign-in options", err));
  }, [onCustomDomain]);

  const afterPasskey = async (): Promise<void> => {
    track("login_succeeded", { branded: Boolean(orgName), oauth: false });
    setRedirecting(true);
    const resumeUrl: string | null = oauthResumeUrl(window.location.search, API_URL);
    const nextPath: string | null = safeNextPath(new URLSearchParams(window.location.search).get("next"));
    window.location.href = resumeUrl ?? nextPath ?? (await destinationAfterSignIn(() => setActiveOrgAndRedirect("/portal/projects")));
  };

  // Saved passkeys show up in the email field's autofill: no button needed.
  useEffect(() => {
    if (!passkeysAvailable) return;
    let active: boolean = true;
    startPasskeyAutofill()
      .then(async (result) => {
        if (!active || !result) return;
        if (result.ok) await afterPasskey();
        else showError(result.message || "Passkey sign-in didn't work. Try another way.");
      })
      .catch((err: unknown) => console.error("Passkey autofill failed", err));
    return () => {
      active = false;
    };
    // afterPasskey reads the URL at call time; it only restarts when the button took over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passkeysAvailable, autofillRun]);

  // For a passkey on a phone, or a browser without autofill.
  const handlePasskey = async (): Promise<void> => {
    setPasskeyBusy(true);
    showError("");
    const result = await signInWithPasskey();
    if (!result.ok) {
      setPasskeyBusy(false);
      if (!("cancelled" in result)) showError(result.message || "Passkey sign-in didn't work. Try another way.");
      // The button's prompt cancelled the autofill one; bring passkeys back to the email field.
      setAutofillRun((n: number) => n + 1);
      return;
    }
    await afterPasskey();
  };

  // A notification link sends a signed-out client here with ?next=; a failed
  // magic link comes back with ?error=. The remembered address saves a client
  // whose session lapsed from typing it again.
  useEffect(() => {
    setInIosApp(
      linkOpensOutsideApp(
        navigator.userAgent,
        navigator.maxTouchPoints,
        window.matchMedia("(display-mode: standalone)").matches,
      ),
    );
    const params = new URLSearchParams(window.location.search);
    setNext(safeNextPath(params.get("next")));
    const linkError: string | null =
      params.get("via") === GOOGLE_ERROR_MARKER
        ? googleErrorMessage(params.get("error"))
        : magicLinkErrorMessage(params.get("error"));
    if (linkError) showError(linkError);
    try {
      const remembered: string | null = localStorage.getItem(LAST_EMAIL_KEY);
      if (remembered) setEmail((current) => current || remembered);
    } catch (err) {
      console.error("Could not read the remembered email", err);
    }
  }, []);

  const rememberEmail = (address: string): void => {
    try {
      localStorage.setItem(LAST_EMAIL_KEY, address);
    } catch (err) {
      console.error("Could not remember the email", err);
    }
  };

  const handleSendLink = async () => {
    if (!email) {
      showError("Enter your email and we'll send you a sign-in link.");
      return;
    }
    const afterFailedLogin: boolean = passwordRejected;
    // The error stays up until the link is sent: the hint's button lives in it and shows the progress.
    setSendingLink(true);
    const origin: string = window.location.origin;
    const back = new URL(window.location.pathname, origin);
    back.searchParams.set("error", "link");
    if (next) back.searchParams.set("next", next);
    try {
      const res: Response = await fetch(`${API_URL}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        redirect: "manual",
        body: JSON.stringify({
          email,
          // The dashboard sends clients on to the portal, so it suits everyone.
          callbackURL: `${origin}${next ?? "/dashboard"}`,
          errorCallbackURL: back.toString(),
        }),
      });
      if (!res.ok && res.type !== "opaqueredirect") {
        const data: { message?: string } = await res.json().catch(() => ({}));
        throw new Error(data.message || "Could not send a sign-in link");
      }
      rememberEmail(email);
      track("magic_link_requested", { branded: Boolean(orgName), after_failed_login: afterFailedLogin });
      showError("");
      setLinkSentTo(email);
    } catch (err) {
      console.error("Failed to request a sign-in link", err);
      showError(err instanceof Error ? err.message : "Could not send a sign-in link");
    } finally {
      setSendingLink(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    showError("");
    let rejectedPassword: boolean = false;

    try {
      const resumeUrl: string | null = oauthResumeUrl(window.location.search, API_URL);

      const result = await postAuth("/sign-in/email", { email, password });
      if (!result.ok) {
        rejectedPassword = result.code === "INVALID_EMAIL_OR_PASSWORD";
        throw new Error(result.message || "Invalid credentials");
      }
      if (result.twoFactorRedirect) {
        // Password was right; the code screen finishes the sign-in and redirects on.
        rememberEmail(email);
        setRedirecting(true);
        // Keeps ?next= and the MCP resume parameters; the code screen validates them the same way.
        window.location.href = `/login/2fa${window.location.search}`;
        return;
      }

      // Without a success counterpart, login_failed is uninterpretable: there
      // is no denominator to compute a success rate from.
      track("login_succeeded", { branded: Boolean(orgName), oauth: Boolean(resumeUrl) });
      rememberEmail(email);

      setRedirecting(true);
      window.location.href = resumeUrl ?? next ?? (await destinationAfterSignIn(() => setActiveOrgAndRedirect("/portal/projects")));
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Login failed";
      track("login_failed", { reason, branded: Boolean(orgName) });
      showError(reason, rejectedPassword);
      setLoading(false);
    }
  };

  if (redirecting) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="text-center space-y-3">
          <div className="w-6 h-6 border-2 border-[var(--primary)] border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm text-[var(--muted-foreground)]">Signing you in...</p>
        </div>
      </div>
    );
  }

  if (linkSentTo) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="w-full max-w-sm space-y-4 text-center">
          <h1 className="text-2xl font-bold">Check your email</h1>
          <p className="text-[var(--muted-foreground)]">
            If <strong>{linkSentTo}</strong> has an account, a sign-in link is on its way. It works
            once and expires in an hour.
          </p>
          {inIosApp && (
            <p className="text-sm text-[var(--muted-foreground)]" data-testid="link-opens-in-safari">
              The link opens in Safari, not this app. To sign in here, use your password
              {passkeysAvailable ? " or a passkey" : ""}. No password yet? Open the link, then set one
              in Settings.
            </p>
          )}
          <button
            type="button"
            onClick={() => setLinkSentTo(null)}
            className="text-sm text-[var(--primary)] hover:underline"
          >
            Use a different email
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center">
          {logoSrc && !hideLogo && (
            <div className="flex justify-center mb-4">
              <Image
                src={logoSrc}
                alt={orgName ?? "Logo"}
                width={120}
                height={48}
                className="h-12 w-auto object-contain"
              />
            </div>
          )}
          <h1 className="text-2xl font-bold">
            {orgName ? `Sign in to ${orgName}` : "Sign in to Atrium"}
          </h1>
          <p className="text-[var(--muted-foreground)] mt-2">
            Enter your credentials to continue
          </p>
        </div>

        {!onCustomDomain && (
          <GoogleSignInButton
            next={next ?? "/dashboard"}
            newUser={createWorkspacePath(next)}
            onError={(m: string) => showError(m)}
          />
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="p-3 text-sm text-red-600 bg-red-50 rounded-lg space-y-2">
              <p>{error}</p>
              {passwordRejected && (
                <p>
                  If you joined from an invite or usually sign in with an emailed link, your
                  account may not have a password.{" "}
                  {linksAvailable ? (
                    <button
                      type="button"
                      data-testid="send-link-hint"
                      onClick={handleSendLink}
                      disabled={sendingLink}
                      className="font-medium underline disabled:opacity-50"
                    >
                      {sendingLink ? "Sending..." : "Email me a sign-in link instead"}
                    </button>
                  ) : (
                    // No sign-in links means no reset email either, so only an admin can help.
                    "Ask your workspace admin to send you a new invite."
                  )}
                </p>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="email" className="text-sm font-medium">
                Email
              </label>
              {passkeysAvailable && (
                <button
                  type="button"
                  onClick={handlePasskey}
                  disabled={passkeyBusy}
                  className="text-xs text-[var(--primary)] hover:underline disabled:opacity-50"
                >
                  {passkeyBusy ? "Waiting for your passkey..." : "Use a passkey"}
                </button>
              )}
            </div>
            <input
              id="email"
              type="email"
              autoComplete="username webauthn"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
              placeholder="you@example.com"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="password" className="text-sm font-medium">
                Password
              </label>
              <Link
                href="/forgot-password"
                className="text-xs text-[var(--primary)] hover:underline"
              >
                Forgot password?
              </Link>
            </div>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2 bg-[var(--primary)] text-white rounded-lg font-medium hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {loading && (
              <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
            )}
            {loading ? "Signing in..." : "Sign In"}
          </button>
        </form>

        {linksAvailable && (
          <>
            <div className="flex items-center gap-3 text-xs text-[var(--muted-foreground)]">
              <span className="h-px flex-1 bg-[var(--border)]" />
              or
              <span className="h-px flex-1 bg-[var(--border)]" />
            </div>

            <button
              type="button"
              onClick={handleSendLink}
              disabled={sendingLink}
              className="w-full py-2 border border-[var(--border)] rounded-lg font-medium hover:bg-[var(--muted)] transition-colors disabled:opacity-50"
            >
              {sendingLink ? "Sending..." : "Email me a sign-in link"}
            </button>
          </>
        )}

        {ssoAvailable && (
          <p className="text-center text-sm">
            <Link
              href={next ? `/sso?next=${encodeURIComponent(next)}` : "/sso"}
              className="text-[var(--primary)] hover:underline"
              data-testid="sso-link"
            >
              Sign in with SSO
            </Link>
          </p>
        )}

        <p className="text-center text-sm text-[var(--muted-foreground)]">
          Don&apos;t have an account?{" "}
          <Link href="/signup" className="text-[var(--primary)] hover:underline">
            Sign up
          </Link>
        </p>
      </div>
    </div>
  );
}
