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

/**
 * The clients who still have a field they can sign. A document without
 * signature fields keeps every client, since they respond to it as a whole.
 */
export function clientsWithFieldsToSign<T extends { id: string }>(
  fields: { id: string; assignedTo: string | null }[],
  signedFieldIds: Set<string>,
  clients: T[],
): T[] {
  if (fields.length === 0) return clients;
  const open = fields.filter((f) => !signedFieldIds.has(f.id));
  return clients.filter((c) =>
    open.some((f) => canSignField(f, { userId: c.id, isStaff: false, isProjectClient: true })),
  );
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
