/** How a session was signed in, when it matters: only SSO is recorded. */
export type SignInMethod = "sso";

const SSO_CALLBACK_PREFIX: string = "/sso/callback/";

/** Endpoints that replace the caller's own session; the replacement keeps how it was signed in. */
const CARRY_OVER_PATHS: ReadonlySet<string> = new Set<string>([
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/two-factor/enable",
  "/two-factor/disable",
  "/change-password",
]);

export interface SignInMethodInput {
  /** The Better Auth endpoint creating the session. */
  path: string;
  /** The `signInMethod` of the session this request already had, if any. */
  currentSignInMethod: string | null;
  /** The request's session belongs to the user the new session is for. Defaults to true. */
  sameUser?: boolean;
}

/** The `signInMethod` a new session gets. */
export function signInMethodFor(input: SignInMethodInput): SignInMethod | null {
  if (input.path.startsWith(SSO_CALLBACK_PREFIX)) return "sso";
  if (CARRY_OVER_PATHS.has(input.path) && input.sameUser !== false && input.currentSignInMethod === "sso") {
    return "sso";
  }
  return null;
}

const PROVIDER_ID_PREFIX: string = "ws-";

/** The SSO provider id of a workspace: one provider each. */
export function providerIdForWorkspace(organizationId: string): string {
  return `${PROVIDER_ID_PREFIX}${organizationId}`;
}

/** The workspace an Atrium provider id belongs to, or null for any other id. */
export function workspaceIdFromProviderId(providerId: string): string | null {
  if (!providerId.startsWith(PROVIDER_ID_PREFIX)) return null;
  const id: string = providerId.slice(PROVIDER_ID_PREFIX.length);
  return id.length > 0 ? id : null;
}
