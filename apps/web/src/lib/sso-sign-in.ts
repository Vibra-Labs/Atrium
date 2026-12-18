const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

const MESSAGES: Record<string, string> = {
  SSO_NOT_STAFF:
    "Single sign-on is only for the workspace's owners and admins. Ask an owner to invite you, or sign in another way.",
  SSO_NOT_IN_GROUP: "You're no longer in the group that gives you access to this workspace. Ask your IT team.",
  SSO_EMAIL_DOMAIN: "The address your company account uses doesn't match the workspace's single sign-on domain.",
  SSO_NOT_ON_PLAN: "Single sign-on isn't included in this workspace's plan. Ask the owner, or sign in another way.",
  SSO_SEAT_LIMIT: "The workspace has no free seats for another admin. Ask the owner to free one or upgrade.",
  SSO_DOMAIN_NOT_VERIFIED: "Single sign-on setup isn't finished for this workspace. Ask the owner to verify the domain.",
  SSO_EMAIL_UNVERIFIED: "Your company account hasn't verified its email address. Ask your IT team.",
  SSO_ACCOUNT_MISMATCH:
    "This Atrium account is linked to a different person at your company's sign-in. Ask your IT team or the workspace owner.",
  SSO_EMAIL_UNCONFIRMED:
    "An Atrium account with this address hasn't confirmed its email. Confirm your email from the Atrium login page first, or ask the owner to invite you.",
};

/** Plain words for the `error` Better Auth puts on the SSO error redirect. */
export function ssoErrorMessage(code: string | null): string | null {
  if (!code) return null;
  return MESSAGES[code] ?? "Single sign-on didn't work. Please try again, or contact your IT team.";
}

/**
 * Sends the browser to the identity provider for the workspace that owns the
 * email's domain. `next` is a path on this site. Returns an error message, or
 * never returns because the browser is leaving.
 */
export async function startSsoSignIn(email: string, next: string): Promise<string> {
  const origin: string = window.location.origin;
  try {
    const res: Response = await fetch(`${API_URL}/api/auth/sign-in/sso`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: email.trim(),
        callbackURL: `${origin}${next}`,
        errorCallbackURL: `${origin}/sso`,
      }),
    });
    const data: { url?: string; message?: string } = await res.json().catch((err: unknown) => {
      console.error("Unreadable SSO sign-in response", err);
      return {};
    });
    if (res.status === 404) return "No workspace uses single sign-on for that email domain.";
    if (res.status === 401) return MESSAGES.SSO_DOMAIN_NOT_VERIFIED;
    if (!res.ok || !data.url) return data.message || "Single sign-on isn't available right now.";
    window.location.href = data.url;
    return "";
  } catch (err) {
    console.error("Failed to start SSO sign-in", err);
    return "Could not reach the server. Check your connection and try again.";
  }
}
