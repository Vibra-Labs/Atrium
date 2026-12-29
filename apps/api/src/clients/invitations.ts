import { createHmac, timingSafeEqual } from "node:crypto";
import type { ConfigService } from "@nestjs/config";
import type { Invitation, Prisma } from "@atrium/database";
import type { MailService, SendResult } from "../mail/mail.service";

/** Better Auth treats an invitation with no role as "member", i.e. a portal client invite. */
export function isPortalInviteRole(role: string | null | undefined): boolean {
  return (role ?? "member") === "member";
}

/** Where-clause matching portal invitations: role "member" or no role. Combine with `AND`. */
export const PORTAL_INVITATION_ROLE: Prisma.InvitationWhereInput = {
  OR: [{ role: "member" }, { role: null }],
};

/**
 * An invite link is a working credential, so it is logged (for testing invites without a mail
 * provider) only in development, never on staging or production deployments.
 */
export function logsInviteLinks(nodeEnv: string | undefined): boolean {
  return nodeEnv === "development";
}

/** How long an invitation link stays valid. */
export const INVITATION_EXPIRES_IN_SECONDS: number = 14 * 24 * 60 * 60;

/** Days after the latest send before an unanswered invite gets one reminder. */
export const REMINDER_AFTER_DAYS: number = 3;

/** "October 28", as shown in invitation emails. */
export function formatInvitationExpiry(expiresAt: Date): string {
  return expiresAt.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

/**
 * Proof that whoever holds it read the invite email, so opening the invite can sign them in without
 * a second email. Goes only in that email, never in the link staff can copy. Derived rather than
 * stored: it works while the invitation is open, and a reminder or resend carries the same one.
 */
export function inviteEmailToken(secret: string, invitationId: string): string {
  return createHmac("sha256", secret).update(`invite-email:${invitationId}`).digest("base64url");
}

export function isInviteEmailToken(token: unknown, secret: string, invitationId: string): boolean {
  if (typeof token !== "string") return false;
  const given: Buffer = Buffer.from(token);
  const expected: Buffer = Buffer.from(inviteEmailToken(secret, invitationId));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Sends an invitation email. A client's link carries the token above only when the email goes through
 * the trusted channel: a workspace's own mail server could be read by its admin (see MailService.authEmailChannel).
 */
export async function sendInviteEmail(
  deps: { mail: MailService; config: ConfigService },
  invitation: { id: string; email: string; role?: string | null; organizationId: string },
  subject: string,
  renderHtml: (inviteUrl: string) => Promise<string>,
): Promise<SendResult> {
  const { mail, config } = deps;
  const inviteUrl = `${config.get("WEB_URL", "http://localhost:3000")}/accept-invite?id=${invitation.id}`;
  if (isPortalInviteRole(invitation.role) && (await mail.sendsThroughAuthChannel(invitation.organizationId))) {
    const token: string = inviteEmailToken(config.getOrThrow("BETTER_AUTH_SECRET"), invitation.id);
    return mail.sendAuthEmail(invitation.email, subject, await renderHtml(`${inviteUrl}&token=${token}`));
  }
  return mail.send(invitation.email, subject, await renderHtml(inviteUrl), invitation.organizationId);
}

export interface PresentedInvitation extends Invitation {
  inviteLink: string;
  expired: boolean;
}

/**
 * Shapes pending invitations for the Clients page.
 *
 * Better Auth leaves an expired invite as "pending" and ignores it when the same
 * email is invited again, so a re-invite adds a second row. An expired row is shown
 * (so the owner can resend it) only while it is the newest invite for that email.
 * Rows are expected newest first.
 */
export function presentInvitations(rows: Invitation[], webUrl: string, now: Date): PresentedInvitation[] {
  const seen = new Set<string>();
  const result: PresentedInvitation[] = [];
  for (const inv of rows) {
    const key: string = inv.email.toLowerCase();
    const expired: boolean = inv.expiresAt.getTime() <= now.getTime();
    const superseded: boolean = seen.has(key);
    seen.add(key);
    if (expired && superseded) continue;
    result.push({ ...inv, inviteLink: `${webUrl}/accept-invite?id=${inv.id}`, expired });
  }
  return result;
}
