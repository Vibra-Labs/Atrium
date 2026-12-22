const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

/** Marks /login?via=google&error=... as coming back from a failed Google sign-in. */
export const GOOGLE_ERROR_MARKER: string = "google";

/** Plain words for the error codes Better Auth puts on the error redirect. */
export function googleErrorMessage(code: string | null): string | null {
  if (!code) return null;
  code = code.toLowerCase();
  if (code === "account_not_linked") {
    // The account's email isn't confirmed yet, or Google can't vouch for it (googleVouchesForEmail).
    return (
      "That email already has an account, but we couldn't link it to Google. Sign in with your email instead. " +
      "If you haven't confirmed your address yet, confirm it first, then try Google again."
    );
  }
  if (code === "unable_to_create_user" || code === "signup_disabled") {
    return "Signups are closed on this server. Ask the workspace owner for an invitation.";
  }
  return "Google sign-in didn't work. Please try again.";
}

/** The "Name your workspace" page, passing on where to go once the workspace exists. */
export function createWorkspacePath(next: string | null): string {
  return next ? `/create-workspace?next=${encodeURIComponent(next)}` : "/create-workspace";
}

/**
 * Starts the redirect to Google. Paths are on this site: `next` for an existing
 * account, `newUser` for an account Google just created. Returns an error
 * message, or never returns because the browser is leaving.
 */
export async function startGoogleSignIn(next: string, newUser: string, loginHint?: string): Promise<string> {
  const origin: string = window.location.origin;
  try {
    const res: Response = await fetch(`${API_URL}/api/auth/sign-in/social`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "google",
        callbackURL: `${origin}${next}`,
        newUserCallbackURL: `${origin}${newUser}`,
        errorCallbackURL: `${origin}/login?via=${GOOGLE_ERROR_MARKER}`,
        // Preselects the invited address in Google's account chooser.
        ...(loginHint ? { loginHint } : {}),
      }),
    });
    const data: { url?: string; message?: string } = await res.json().catch(() => ({}));
    if (!res.ok || !data.url) return data.message || "Google sign-in isn't available right now.";
    window.location.href = data.url;
    return "";
  } catch (err) {
    console.error("Failed to start Google sign-in", err);
    return "Could not reach the server. Check your connection and try again.";
  }
}
