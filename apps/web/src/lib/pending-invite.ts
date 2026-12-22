import { apiFetch } from "@/lib/api";

export interface PendingInvite {
  email: string;
  role: string | null;
  expiresAt: string;
  inviteLink: string;
  expired: boolean;
}

/** The open portal invitation for this address, if there is one. */
export async function findPendingInvite(email: string): Promise<PendingInvite | null> {
  const invitations: PendingInvite[] = await apiFetch<PendingInvite[]>("/clients/invitations");
  const lower: string = email.toLowerCase();
  // Only portal (client) invites: a pending staff invite must never be offered here.
  return (
    invitations.find(
      (i: PendingInvite) => !i.expired && i.role === "member" && i.email.toLowerCase() === lower,
    ) ?? null
  );
}
