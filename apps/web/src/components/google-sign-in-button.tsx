"use client";

import { useEffect, useState } from "react";
import { startGoogleSignIn } from "@/lib/google-sign-in";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

/** Google's "G" in its brand colors, inlined so nothing loads from Google. */
function GoogleLogo(): React.ReactElement {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5 shrink-0" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/**
 * "Continue with Google", shown only when the server has a Google client
 * configured. Nothing is fetched from Google until it's clicked.
 */
export function GoogleSignInButton({
  next,
  newUser,
  loginHint,
  onError,
  onAvailability,
  divider = true,
  primary = false,
}: {
  next: string;
  newUser: string;
  /** The invited address, preselected in Google's chooser. */
  loginHint?: string;
  onError: (message: string) => void;
  /** Told once whether the server offers Google, so a page can lay itself out around it. */
  onAvailability?: (available: boolean) => void;
  /** The "or" line below the button. */
  divider?: boolean;
  /** Filled, where Google is the page's main action. */
  primary?: boolean;
}): React.ReactElement | null {
  const [available, setAvailable] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);

  useEffect(() => {
    // A page may hold its form back for the answer, so don't wait long.
    fetch(`${API_URL}/api/sign-in-options`, { signal: AbortSignal.timeout(5000) })
      .then((res: Response) => (res.ok ? res.json() : { google: false }))
      .then((options: { google?: boolean }) => {
        const offered: boolean = options.google === true;
        setAvailable(offered);
        onAvailability?.(offered);
      })
      .catch((err: unknown) => {
        console.error("Could not load sign-in options", err);
        onAvailability?.(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once, on load
  }, []);

  if (!available) return null;

  const handleClick = async (): Promise<void> => {
    setBusy(true);
    const error: string = await startGoogleSignIn(next, newUser, loginHint);
    if (error) {
      onError(error);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={busy}
        className={`w-full py-2 flex items-center justify-center gap-3 border rounded-lg font-medium transition disabled:opacity-50 ${
          primary
            ? "border-transparent bg-[var(--primary)] text-white hover:opacity-90"
            : "border-[var(--border)] hover:bg-[var(--muted)]"
        }`}
      >
        {/* Google asks for its logo on white. */}
        <span className={primary ? "rounded bg-white p-0.5" : undefined}>
          <GoogleLogo />
        </span>
        {busy ? "Opening Google..." : "Continue with Google"}
      </button>
      {divider && (
        <div className="flex items-center gap-3 text-xs text-[var(--muted-foreground)]">
          <span className="h-px flex-1 bg-[var(--border)]" />
          or
          <span className="h-px flex-1 bg-[var(--border)]" />
        </div>
      )}
    </div>
  );
}
