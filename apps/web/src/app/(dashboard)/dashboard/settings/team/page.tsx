"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { Copy, Check, Trash2, Sparkles, ExternalLink, KeyRound, ShieldCheck } from "lucide-react";
import { ResetTwoFactorButton } from "@/components/two-factor/reset-two-factor-button";
import { apiFetch } from "@/lib/api";
import { useSession } from "@/lib/session-context";
import { useConfirm } from "@/components/confirm-modal";
import { useToast } from "@/components/toast";
import {
  SectionHeading,
  SettingsLoading,
  SettingsSection,
  inputClass,
  listClass,
  primaryButton,
  rowAction,
  rowDelete,
  secondaryButton,
} from "@/components/settings-ui";
import { track } from "@/lib/track";
import { LabelBadge } from "@/components/label-badge";
import { LabelPicker } from "@/components/label-picker";
import { copyToClipboard } from "@/lib/clipboard";
import { useAppConfig } from "@/lib/app-config";
import { ResetLinkModal, usePasswordReset } from "@/components/password-reset-link";
import { PageHeading } from "../page-heading";
import { TwoFactorRequirement } from "./two-factor-requirement";
import { PendingInvitationRow, type Invitation } from "./pending-invitation-row";
import { loadSubscription, useCachedApi } from "@/lib/cached";

interface LabelRecord {
  id: string;
  name: string;
  color: string;
}

interface MemberRecord {
  id: string;
  userId: string;
  role: string;
  hourlyRateCents?: number | null;
  user: { id: string; name: string; email: string; twoFactorEnabled?: boolean };
  labels?: { label: LabelRecord }[];
}

interface PaginatedResponse<T> {
  data: T[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

const roleColor = (role: string): string => {
  switch (role) {
    case "owner":
      return "bg-purple-500/15 text-purple-700 dark:text-purple-300";
    case "admin":
      return "bg-blue-500/15 text-blue-700 dark:text-blue-300";
    default:
      return "bg-[var(--muted)] text-[var(--foreground)]";
  }
};

/** Settings → Team: your staff (owners and admins). Clients are contacts with portal access. */
export default function TeamPage(): React.ReactElement {
  const config = useAppConfig();
  const confirm = useConfirm();
  const { success, error: showError } = useToast();
  const { resetLink, resettingMemberId, sendReset, closeReset } = usePasswordReset();
  const [memberLimit, setMemberLimit] = useState<{ max: number; used: number } | null>(null);

  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const { userId: currentUserId, role: currentRole } = useSession();
  const [copied, setCopied] = useState<string>("");

  const [email, setEmail] = useState<string>("");
  const [inviteRole, setInviteRole] = useState<"admin" | "owner">("admin");
  const [inviteError, setInviteError] = useState<string>("");
  const [inviteLink, setInviteLink] = useState<string>("");
  const [inviting, setInviting] = useState<boolean>(false);
  const [resendingId, setResendingId] = useState<string>("");
  const orgLabels: LabelRecord[] = useCachedApi<LabelRecord[]>("/labels") ?? [];

  const loadMembers = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      // Staff only, every page: clients never crowd staff out of the list.
      const staff: MemberRecord[] = [];
      for (let page = 1; ; page++) {
        const res = await apiFetch<PaginatedResponse<MemberRecord>>(`/clients?role=staff&page=${page}&limit=100`);
        staff.push(...res.data);
        if (page >= res.meta.totalPages) break;
      }
      setMembers(staff);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadInvitations = useCallback(async (): Promise<Invitation[]> => {
    try {
      const all = await apiFetch<Invitation[]>("/clients/invitations");
      // Portal (client) invitations live on their contacts.
      const staff = all.filter((inv) => inv.role !== "member");
      setInvitations(staff);
      return staff;
    } catch (err) {
      console.error(err);
      return [];
    }
  }, []);

  const loadLimit = useCallback((): void => {
    if (!config?.billingEnabled) return;
    loadSubscription().then((res) => {
      const plan = res?.subscription?.plan;
      if (res && plan) setMemberLimit({ max: plan.maxMembers, used: res.usage.members });
    });
  }, [config?.billingEnabled]);

  useEffect(() => {
    loadMembers();
    loadInvitations();
  }, [loadMembers, loadInvitations]);

  useEffect(() => {
    loadLimit();
  }, [loadLimit]);

  const atMemberLimit = memberLimit !== null && memberLimit.max !== -1 && memberLimit.used >= memberLimit.max;

  const copyLink = async (link: string): Promise<void> => {
    if (!(await copyToClipboard(link))) {
      showError("Could not copy link");
      return;
    }
    setCopied(link);
    setTimeout(() => setCopied(""), 2000);
  };

  // Staff labels live on the member (MemberLabel).
  const handleToggleMemberLabel = async (member: MemberRecord, labelId: string): Promise<void> => {
    const assigned = (member.labels ?? []).some((l) => l.label.id === labelId);
    try {
      await apiFetch(`/labels/${labelId}/assign`, {
        method: assigned ? "DELETE" : "POST",
        body: JSON.stringify({ entityType: "member", entityId: member.id }),
      });
      await loadMembers();
    } catch (err) {
      console.error(err);
      showError(err instanceof Error ? err.message : "Failed to update labels");
    }
  };

  const handleResendInvitation = async (inv: Invitation): Promise<void> => {
    setResendingId(inv.id);
    try {
      // Better Auth extends and re-sends a live invite. An expired one is invisible
      // to it, so the same call creates a fresh invite and the API hides the old row.
      await apiFetch("/auth/organization/invite-member", {
        method: "POST",
        body: JSON.stringify({ email: inv.email, role: inv.role, resend: true }),
      });
      track("invitation_resent", { role: inv.role, expired: inv.expired });
      await loadInvitations();
      loadLimit();
      success(`Invitation resent to ${inv.email}`);
    } catch (err) {
      console.error(err);
      showError(err instanceof Error ? err.message : "Failed to resend invitation");
    } finally {
      setResendingId("");
    }
  };

  const handleCancelInvitation = async (inv: Invitation): Promise<void> => {
    const ok = await confirm({
      title: "Cancel invitation",
      message: `Cancel the invitation for ${inv.email}? The link they were sent will stop working.`,
      confirmLabel: "Cancel invitation",
      cancelLabel: "Keep it",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch("/auth/organization/cancel-invitation", {
        method: "POST",
        body: JSON.stringify({ invitationId: inv.id }),
      });
      if (inviteLink === inv.inviteLink) setInviteLink("");
      success(`Invitation for ${inv.email} canceled`);
      await loadInvitations();
      loadLimit();
    } catch (err) {
      console.error(err);
      showError(err instanceof Error ? err.message : "Failed to cancel invitation");
    }
  };

  const handleRemoveMember = async (memberId: string, memberName: string): Promise<void> => {
    const ok = await confirm({
      title: "Remove team member",
      message: `Remove ${memberName}? They will lose access to all projects.`,
      confirmLabel: "Remove",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/clients/${memberId}`, { method: "DELETE" });
      success(`${memberName} removed`);
      loadMembers();
      loadLimit();
    } catch (err) {
      console.error(err);
      showError(err instanceof Error ? err.message : "Failed to remove");
    }
  };

  const handleSetRate = async (memberId: string, rawValue: string): Promise<void> => {
    const trimmed = rawValue.trim();
    let cents: number | null = null;
    if (trimmed !== "") {
      const dollars = Number(trimmed);
      if (!Number.isFinite(dollars) || dollars < 0) {
        showError("Enter a valid non-negative rate");
        return;
      }
      cents = Math.round(dollars * 100);
    }
    try {
      await apiFetch(`/clients/${memberId}/rate`, {
        method: "PUT",
        body: JSON.stringify({ hourlyRateCents: cents }),
      });
      success("Rate updated");
      setMembers((prev) => prev.map((m) => (m.id === memberId ? { ...m, hourlyRateCents: cents } : m)));
    } catch (err) {
      console.error(err);
      showError(err instanceof Error ? err.message : "Failed to update rate");
    }
  };

  const handleRoleChange = async (memberId: string, newRole: string): Promise<void> => {
    try {
      await apiFetch(`/clients/${memberId}/role`, {
        method: "PUT",
        body: JSON.stringify({ role: newRole }),
      });
      success("Role updated");
      loadMembers();
    } catch (err) {
      console.error(err);
      showError(err instanceof Error ? err.message : "Failed to change role");
    }
  };

  const handleInvite = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setInviteError("");
    setInviteLink("");
    setInviting(true);
    try {
      await apiFetch("/auth/organization/invite-member", {
        method: "POST",
        body: JSON.stringify({ email, role: inviteRole }),
      });
      track("team_member_invited", { role: inviteRole });
      const submittedEmail = email.toLowerCase();
      setEmail("");
      success("Invitation sent");
      loadLimit();
      const updated = await loadInvitations();
      const newest = [...updated]
        .filter((inv) => inv.email.toLowerCase() === submittedEmail)
        .sort((a, b) => new Date(b.expiresAt).getTime() - new Date(a.expiresAt).getTime())[0];
      if (newest) setInviteLink(newest.inviteLink);
    } catch (err) {
      console.error(err);
      setInviteError(err instanceof Error ? err.message : "Failed to send invite");
    } finally {
      setInviting(false);
    }
  };

  const isOwner = currentRole === "owner";
  const isStaff = isOwner || currentRole === "admin";

  return (
    <div>
      <PageHeading
        title="Team"
        intro={
          <>
            People who work in this workspace. Clients are managed on{" "}
            <Link href="/dashboard/contacts?access=portal" className="text-[var(--primary)] hover:underline">
              Contacts
            </Link>
            .
          </>
        }
      />
      {resetLink && <ResetLinkModal resetLink={resetLink} onClose={closeReset} />}

      <div className="space-y-8">
        {isStaff && (
          <SettingsSection>
            <div className="flex items-center justify-between gap-3">
              <SectionHeading title="Invite a team member" />
              {memberLimit && memberLimit.max !== -1 && (
                <span
                  className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                    atMemberLimit
                      ? "bg-rose-500/20 text-rose-700 dark:text-rose-300"
                      : "bg-[var(--muted)] text-[var(--muted-foreground)]"
                  }`}
                >
                  {memberLimit.used}/{memberLimit.max} members
                </span>
              )}
            </div>
            {!isOwner && (
              <p className="text-xs text-[var(--muted-foreground)]">
                Only the owner can invite another owner, change roles or set hourly rates.
              </p>
            )}
            {atMemberLimit ? (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--muted)] px-4 py-3.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--background)] border border-[var(--border)] shadow-sm">
                  <Sparkles size={15} className="text-amber-500" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold">Team member limit reached</p>
                  <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                    Upgrade to Pro or Lifetime for unlimited team members.
                  </p>
                </div>
                <Link
                  href="/dashboard/settings/billing?reason=members"
                  className={primaryButton}
                >
                  Upgrade
                  <ExternalLink size={14} />
                </Link>
              </div>
            ) : (
              <form onSubmit={handleInvite} className="space-y-3">
                {inviteError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{inviteError}</p>}
                <div className="flex flex-wrap gap-2">
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="team@example.com"
                    aria-label="Team member email"
                    required
                    className={`${inputClass} flex-1 basis-56`}
                  />
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as "admin" | "owner")}
                    aria-label="Role"
                    className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm"
                  >
                    <option value="admin">Admin</option>
                    {isOwner && <option value="owner">Owner</option>}
                  </select>
                  <button
                    type="submit"
                    disabled={inviting}
                    className={primaryButton}
                  >
                    {inviting ? "Inviting..." : "Invite"}
                  </button>
                </div>
              </form>
            )}

            {inviteLink && (
              <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
                <p className="text-sm font-medium">Invitation created. Share this link:</p>
                <div className="flex items-center gap-2">
                  <input
                    readOnly
                    value={inviteLink}
                    aria-label="Invitation link"
                    className={`${inputClass} flex-1 font-mono`}
                  />
                  <button
                    onClick={() => copyLink(inviteLink)}
                    type="button"
                    className={secondaryButton}
                  >
                    {copied === inviteLink ? <Check size={14} /> : <Copy size={14} />}
                    {copied === inviteLink ? "Copied!" : "Copy"}
                  </button>
                </div>
              </div>
            )}
          </SettingsSection>
        )}

        {invitations.length > 0 && (
          <SettingsSection title="Pending invitations">
            <div className={listClass}>
              {invitations.map((inv) => (
                <PendingInvitationRow
                  key={inv.id}
                  invitation={inv}
                  roleBadge={<span className={`text-xs px-2 py-0.5 rounded-full capitalize ${roleColor(inv.role)}`}>{inv.role}</span>}
                  copied={copied === inv.inviteLink}
                  resending={resendingId === inv.id}
                  onCopy={() => copyLink(inv.inviteLink)}
                  onResend={isOwner || inv.role !== "owner" ? () => handleResendInvitation(inv) : undefined}
                  onCancel={isOwner || inv.role !== "owner" ? () => handleCancelInvitation(inv) : undefined}
                />
              ))}
            </div>
          </SettingsSection>
        )}

        <SettingsSection title={`Members${members.length > 0 ? ` (${members.length})` : ""}`}>
          {loading && members.length === 0 ? (
            <SettingsLoading className="h-16" />
          ) : members.length > 0 ? (
            <div className={listClass}>
              {members.map((member) => {
                const isSelf = member.userId === currentUserId;
                const canChangeRole = isOwner && !isSelf;
                const canRemove = isOwner && !isSelf;
                const canResetPassword = !isSelf && (isOwner || (currentRole === "admin" && member.role !== "owner"));

                return (
                  <div
                    key={member.id}
                    data-testid="team-member-row"
                    className="flex items-center justify-between gap-3 flex-wrap p-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="text-sm font-medium">{member.user.name}</p>
                        {isSelf && <span className="text-xs text-[var(--muted-foreground)]">(you)</span>}
                        {member.user.twoFactorEnabled && (
                          <ShieldCheck size={14} className="text-green-600 dark:text-green-400" aria-label="Two-factor on" />
                        )}
                        {(member.labels ?? []).map((l) => (
                          <LabelBadge key={l.label.id} name={l.label.name} color={l.label.color} />
                        ))}
                        {isStaff && (
                          <LabelPicker
                            labels={orgLabels}
                            assigned={(member.labels ?? []).map((l) => l.label.id)}
                            onToggle={(labelId) => handleToggleMemberLabel(member, labelId)}
                          />
                        )}
                      </div>
                      <p className="text-xs text-[var(--muted-foreground)] break-all">{member.user.email}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {isOwner && (
                        <div className="flex items-center gap-1 text-xs text-[var(--muted-foreground)]">
                          <span>$</span>
                          <input
                            type="number"
                            min={0}
                            step={1}
                            placeholder="Rate"
                            aria-label={`Hourly rate for ${member.user.name}`}
                            defaultValue={member.hourlyRateCents != null ? (member.hourlyRateCents / 100).toString() : ""}
                            onBlur={(e) => {
                              const next = e.target.value;
                              const current =
                                member.hourlyRateCents != null ? (member.hourlyRateCents / 100).toString() : "";
                              if (next.trim() === current) return;
                              handleSetRate(member.id, next);
                            }}
                            title="Default hourly rate"
                            className="control-sm w-16 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-1 text-right text-xs"
                          />
                          <span>/hr</span>
                        </div>
                      )}
                      {canChangeRole ? (
                        <select
                          value={member.role}
                          onChange={(e) => handleRoleChange(member.id, e.target.value)}
                          aria-label={`Role of ${member.user.name}`}
                          className={`control-sm rounded-full border-0 px-2 capitalize cursor-pointer ${roleColor(member.role)}`}
                        >
                          <option value="owner">owner</option>
                          <option value="admin">admin</option>
                        </select>
                      ) : (
                        <span className={`text-xs px-2 py-1 rounded-full capitalize ${roleColor(member.role)}`}>{member.role}</span>
                      )}
                      {canResetPassword && (
                        <button
                          onClick={() => sendReset(member.id, member.user.email)}
                          disabled={resettingMemberId === member.id}
                          className={`${rowAction} disabled:opacity-50`}
                          title="Send password reset link"
                          aria-label={`Send password reset link to ${member.user.name}`}
                        >
                          <KeyRound size={14} aria-hidden />
                        </button>
                      )}
                      {canResetPassword && member.user.twoFactorEnabled && (
                        <ResetTwoFactorButton userId={member.userId} name={member.user.name} onDone={() => void loadMembers()} />
                      )}
                      {canRemove && (
                        <button
                          onClick={() => handleRemoveMember(member.id, member.user.name)}
                          className={rowDelete}
                          title="Remove member"
                          aria-label={`Remove ${member.user.name}`}
                        >
                          <Trash2 size={14} aria-hidden />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-[var(--muted-foreground)]">Couldn&apos;t load your team. Reload the page to try again.</p>
          )}
        </SettingsSection>

        <TwoFactorRequirement />
      </div>
    </div>
  );
}
