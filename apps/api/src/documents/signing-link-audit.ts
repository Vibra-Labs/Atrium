/** Audit action recorded when staff generate a direct signing link for a client. */
export const SIGNING_LINK_GENERATED = "signing_link_generated";
/** Audit action recorded when staff revoke a direct signing link. */
export const SIGNING_LINK_REVOKED = "signing_link_revoked";
/** `via` on a "signed" event made through a direct signing link rather than the signer's own login. */
export const VIA_SIGNING_LINK = "signing_link";

/** How a signature made through a direct signing link is attributed. */
export interface SigningLinkContext {
  accessTokenId: string;
  /** The staff member who generated the link; null for links created before this was recorded. */
  issuedById: string | null;
  /** The signer's IP as logins record it (see loginIpOf), for comparing with staff sessions. */
  loginIp?: string | null;
}

export interface AuditMetadata {
  signerId?: string;
  via?: string;
  linkIssuedById?: string | null;
  /** Staff whose recent login came from the IP a link signature was made from. */
  staffIpMatchIds?: string[];
  [key: string]: unknown;
}

export function parseAuditMetadata(raw: string | null): AuditMetadata | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as AuditMetadata) : null;
  } catch {
    return null;
  }
}

/** Users named in an event's metadata (the signer a link was for, the staff member who issued it). */
export function auditMetadataUserIds(metadata: AuditMetadata | null): string[] {
  if (!metadata) return [];
  const ipMatches: unknown[] = Array.isArray(metadata.staffIpMatchIds) ? metadata.staffIpMatchIds : [];
  return [metadata.signerId, metadata.linkIssuedById, ...ipMatches].filter((id): id is string => typeof id === "string");
}

/**
 * A plain-language line for audit events about direct signing links, shown in the
 * audit trail and on the completion certificate. Null for other events.
 */
export function signingLinkDetail(
  action: string,
  metadata: AuditMetadata | null,
  nameOf: (userId: string) => string,
): string | null {
  if (action === SIGNING_LINK_GENERATED) {
    return metadata?.signerId ? `Signing link generated for ${nameOf(metadata.signerId)}` : "Signing link generated";
  }
  if (action === SIGNING_LINK_REVOKED) {
    return metadata?.signerId ? `Signing link for ${nameOf(metadata.signerId)} revoked` : "Signing link revoked";
  }
  if (action === "signed" && metadata?.via === VIA_SIGNING_LINK) {
    return metadata.linkIssuedById
      ? `Signed through a link issued by ${nameOf(metadata.linkIssuedById)}, not from the signer's own login`
      : "Signed through a direct signing link (issuer not recorded), not from the signer's own login";
  }
  return null;
}

/**
 * Staff-only note on a link signature whose IP was also on a recent staff login.
 * A weak signal (offices, VPNs and mobile carriers share addresses), so it is
 * worded as a fact to check, shown only in the staff audit trail and never on
 * the certificate the client can download. Null when there was no match.
 */
export function staffIpMatchNote(metadata: AuditMetadata | null, nameOf: (userId: string) => string): string | null {
  const ids: string[] = Array.isArray(metadata?.staffIpMatchIds)
    ? metadata.staffIpMatchIds.filter((id): id is string => typeof id === "string")
    : [];
  if (ids.length === 0) return null;
  return `Check this signature: its IP address was also used to sign in by staff (${ids.map(nameOf).join(", ")}). Shared networks such as an office, VPN or mobile carrier can also cause this.`;
}
