import { isIPv4, isIPv6 } from "node:net";

/** Who is trying to sign, as far as the signing rule cares. */
export interface Signer {
  userId: string;
  /** Owner or admin of the organization. */
  isStaff: boolean;
  /** Has a ProjectClient row on the document's project. */
  isProjectClient: boolean;
}

/**
 * Whether a signer may sign a field.
 *
 * A field assigned to someone can be signed only by that person. An unassigned
 * field is a client's field: only a client on the project can sign it, never
 * staff, even staff who were also added to the project as a client. Staff
 * countersign by assigning a field to themselves.
 */
export function canSignField(field: { assignedTo: string | null }, signer: Signer): boolean {
  if (field.assignedTo) return field.assignedTo === signer.userId;
  return !signer.isStaff && signer.isProjectClient;
}

/** Someone a signature field can be assigned to. */
export interface AssignableSigner {
  userId: string;
  name: string;
  email: string;
  /** "member" for a client; "owner" or "admin" for staff. */
  role: string;
}

export interface AssignableSigners {
  clients: AssignableSigner[];
  staff: AssignableSigner[];
}

/** How a signer is recorded on the "signed" audit event, as of signing. */
export type AuditSignerRole = "client" | "owner" | "admin";

export function auditSignerRole(role: string): AuditSignerRole {
  return role === "owner" || role === "admin" ? role : "client";
}

const STAFF_ROLE_NAMES: Record<string, string> = { owner: "Owner", admin: "Admin" };

/** The certificate's role label for a recorded signer role; null for signatures made before roles were recorded. */
export function signerRoleLabel(role: string | undefined): string | null {
  if (role === "client") return "Client";
  const staffRole: string | undefined = role ? STAFF_ROLE_NAMES[role] : undefined;
  return staffRole ? `Staff (${staffRole})` : null;
}

/** The caption drawn under a signature or initials on the PDF. Staff signatures say so. */
export function signatureCaption(fieldType: string, signerName: string, role: string, formattedDate: string): string {
  const verb: string = fieldType === "initials" ? "Initialed" : "Signed";
  const staffRole: string | undefined = STAFF_ROLE_NAMES[role];
  const who: string = staffRole ? `${signerName} (staff, ${staffRole})` : signerName;
  return `${verb} by ${who} on ${formattedDate}`;
}

/**
 * An IP in the form logins store it (Better Auth's normalization): IPv4 as is,
 * IPv4-mapped IPv6 as IPv4, IPv6 expanded and cut to its /64 network. Loopback
 * becomes 127.0.0.1, which is what local logins record. Null for anything else.
 */
export function loginIpForm(ip: string): string | null {
  const trimmed: string = ip.trim().toLowerCase();
  if (isIPv4(trimmed)) return trimmed;
  if (!isIPv6(trimmed)) return null;
  if (trimmed === "::1") return "127.0.0.1";
  const mapped: RegExpMatchArray | null = trimmed.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped && isIPv4(mapped[1]!)) return mapped[1]!;
  const [left, right] = trimmed.includes("::") ? trimmed.split("::") : [trimmed, undefined];
  const head: string[] = left ? left.split(":") : [];
  const tail: string[] = right !== undefined && right !== "" ? right.split(":") : [];
  const groups: string[] = [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail];
  const full: string[] = groups.map((g) => g.padStart(4, "0"));
  // IPv4-mapped written in hex, such as ::ffff:c000:201.
  if (full.slice(0, 5).every((g) => g === "0000") && full[5] === "ffff") {
    const bytes: number[] = [full[6]!, full[7]!].flatMap((g) => [parseInt(g.slice(0, 2), 16), parseInt(g.slice(2), 16)]);
    return bytes.join(".");
  }
  return full.map((g, i) => (i < 4 ? g : "0000")).join(":");
}
