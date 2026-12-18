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
