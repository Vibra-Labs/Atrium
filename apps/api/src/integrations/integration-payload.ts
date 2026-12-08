import type { IntegrationEvent } from "@atrium/shared";

export type PayloadEvent = IntegrationEvent | "test.ping";

/** Portal clients are stored as `member`; the payload says `client` so nobody reads them as staff. */
export type ActorRole = "owner" | "admin" | "client";

/** A member's role as a payload reports it; null when they have no membership in the workspace. */
export function actorRole(memberRole: string | null | undefined): ActorRole | null {
  if (memberRole === "owner" || memberRole === "admin") return memberRole;
  if (memberRole === "member") return "client";
  return null;
}

/** What generic webhooks receive. Slack and Discord messages are rendered from it. */
export interface IntegrationPayload {
  id: string;
  event: PayloadEvent;
  createdAt: string;
  workspace: { id: string; name: string };
  project: { id: string; name: string } | null;
  /** null for system events. `role` is null when there is no user id or no membership. */
  actor: { id: string | null; name: string; role: ActorRole | null } | null;
  title: string;
  detail: string | null;
  data: Record<string, unknown>;
  url: string;
}
