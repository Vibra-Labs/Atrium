"use client";

import { useEffect, useState } from "react";
import { startGoogleSignIn } from "@/lib/google-sign-in";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

/**
 * "Continue with Google", shown only when the server has a Google client
 * configured. Nothing is fetched from Google until it's clicked.
 */
export function GoogleSignInButton({
  next,
  newUser,
  loginHint,
  onError,
}: {
  next: string;
  newUser: string;
  /** The invited address, preselected in Google's chooser. */
  loginHint?: string;
  onError: (message: string) => void;
}): React.ReactElement | null {
  const [available, setAvailable] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);

  useEffect(() => {
    fetch(`${API_URL}/api/sign-in-options`)
      .then((res: Response) => (res.ok ? res.json() : { google: false }))
      .then((options: { google?: boolean }) => setAvailable(options.google === true))
      .catch((err: unknown) => console.error("Could not load sign-in options", err));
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
        className="w-full py-2 border border-[var(--border)] rounded-lg font-medium hover:bg-[var(--muted)] transition-colors disabled:opacity-50"
      >
        {busy ? "Opening Google..." : "Continue with Google"}
      </button>
      <div className="flex items-center gap-3 text-xs text-[var(--muted-foreground)]">
        <span className="h-px flex-1 bg-[var(--border)]" />
        or
        <span className="h-px flex-1 bg-[var(--border)]" />
      </div>
    </div>
  );
}
