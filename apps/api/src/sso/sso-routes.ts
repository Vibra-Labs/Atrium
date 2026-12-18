import { canonicalPath } from "../auth/staff-only-org-routes";

const AUTH_PREFIX: string = "/api/auth";

/**
 * Better Auth SSO routes the proxy refuses. Owners manage their provider
 * through SsoController, which checks the role and plan; the plugin's own
 * management routes would skip both. Only OIDC is offered, so SAML is closed.
 * Starting a sign-in (/sign-in/sso) and its callback (/sso/callback/:id) stay open.
 */
export function isBlockedSsoRoute(url: URL): boolean {
  const path: string = canonicalPath(url.pathname);
  if (!path.startsWith(`${AUTH_PREFIX}/sso`)) return false;
  const route: string = path.slice(AUTH_PREFIX.length);
  if (route !== "/sso" && !route.startsWith("/sso/")) return false;
  return !/^\/sso\/callback\/[^/]+$/.test(route);
}
