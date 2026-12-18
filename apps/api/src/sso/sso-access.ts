import { ROLES } from "@atrium/shared";
import { isPrivilegedRole } from "../common/helpers/privileged-role";

/** Why an SSO sign-in was refused. Sent to the login page as `?error=`. */
export type SsoRejectCode =
  | "SSO_DOMAIN_NOT_VERIFIED"
  | "SSO_NOT_ON_PLAN"
  | "SSO_EMAIL_DOMAIN"
  | "SSO_NOT_STAFF"
  | "SSO_NOT_IN_GROUP"
  | "SSO_EMAIL_UNVERIFIED"
  | "SSO_ACCOUNT_MISMATCH"
  | "SSO_EMAIL_UNCONFIRMED";

export interface SsoGroupRule {
  /** The claim that lists the person's groups, e.g. "groups". */
  claim: string;
  /** The group whose members become admins. */
  group: string;
}

export interface SsoAccessInput {
  /** The address the identity provider asserted. */
  email: string;
  provider: { domain: string; domainVerified: boolean };
  planAllowsSso: boolean;
  /** Verified ID token claims, with UserInfo's on top. */
  claims: Record<string, unknown>;
  groupRule: SsoGroupRule | null;
  /** The Atrium user with that email, if any. */
  user: { id: string; emailVerified: boolean } | null;
  /** That user's membership of the provider's workspace, if any. */
  membership: { id: string; role: string; ssoProvisioned: boolean } | null;
  /** The identity provider's id for the person signing in (`sub`). */
  subject: string;
  /** The provider id already linked to that user through this provider, if any. */
  linkedSubject: string | null;
}

export type SsoAccessDecision =
  | { kind: "link"; userId: string }
  | { kind: "add-admin"; userId: string }
  | { kind: "create-admin" }
  | { kind: "reject"; code: SsoRejectCode; removeMembershipId?: string };

/** Whether `email` is an address on exactly `domain` (no subdomains). */
export function emailOnDomain(email: string, domain: string): boolean {
  const at: number = email.lastIndexOf("@");
  if (at < 1) return false;
  return email.slice(at + 1).trim().toLowerCase() === domain.trim().toLowerCase();
}

/** Whether the provider said outright that it hasn't verified the address. */
function emailUnverified(claims: Record<string, unknown>): boolean {
  return claims.email_verified === false || claims.email_verified === "false";
}

/** Whether the claim names the group. Accepts a list of strings or a single string. */
export function inGroup(claims: Record<string, unknown>, rule: SsoGroupRule): boolean {
  const value: unknown = claims[rule.claim];
  const values: unknown[] = Array.isArray(value) ? value : [value];
  const wanted: string = rule.group.trim().toLowerCase();
  return values.some((v: unknown) => typeof v === "string" && v.trim().toLowerCase() === wanted);
}

/**
 * Who an SSO sign-in lets in. Owners and admins of the provider's workspace
 * sign in; with a group rule, people in that group are added as admins, and
 * admins the rule added are removed once they leave the group. Everyone else,
 * portal clients included, is refused.
 */
export function decideSsoAccess(input: SsoAccessInput): SsoAccessDecision {
  if (!input.provider.domainVerified) return { kind: "reject", code: "SSO_DOMAIN_NOT_VERIFIED" };
  if (!input.planAllowsSso) return { kind: "reject", code: "SSO_NOT_ON_PLAN" };
  // Domain proof is what makes the provider's say-so about an address trustworthy.
  if (!emailOnDomain(input.email, input.provider.domain)) return { kind: "reject", code: "SSO_EMAIL_DOMAIN" };
  // Some providers let people edit their own address; an unverified one could name anyone.
  if (emailUnverified(input.claims)) return { kind: "reject", code: "SSO_EMAIL_UNVERIFIED" };
  // Once linked, an account answers only to that person at the provider, whatever address another claims.
  if (input.linkedSubject !== null && input.linkedSubject !== input.subject) {
    return { kind: "reject", code: "SSO_ACCOUNT_MISMATCH" };
  }

  const grouped: boolean = input.groupRule !== null && inGroup(input.claims, input.groupRule);
  const membership = input.membership;

  if (membership && isPrivilegedRole(membership.role) && input.user) {
    const leftGroup: boolean =
      input.groupRule !== null && !grouped && membership.ssoProvisioned && membership.role === ROLES.ADMIN;
    if (leftGroup) return { kind: "reject", code: "SSO_NOT_IN_GROUP", removeMembershipId: membership.id };
    return { kind: "link", userId: input.user.id };
  }
  // A portal client is never promoted by the identity provider.
  if (membership || !grouped) return { kind: "reject", code: "SSO_NOT_STAFF" };
  if (!input.user) return { kind: "create-admin" };
  // Someone else may have signed up with this address and still hold a password for it.
  if (!input.user.emailVerified) return { kind: "reject", code: "SSO_EMAIL_UNCONFIRMED" };
  return { kind: "add-admin", userId: input.user.id };
}
