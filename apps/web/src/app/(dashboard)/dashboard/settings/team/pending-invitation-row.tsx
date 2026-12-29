"use client";

import { Copy, Check, Send, X } from "lucide-react";

export interface Invitation {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  inviteLink: string;
  expired: boolean;
}

interface PendingInvitationRowProps {
  invitation: Invitation;
  roleBadge?: React.ReactNode;
  copied: boolean;
  resending: boolean;
  onCopy: () => void;
  /** Left out when the viewer may not resend it: only an owner can resend an owner's invite. */
  onResend?: () => void;
  /** Left out under the same rule as `onResend`. */
  onCancel?: () => void;
}

/** One pending staff invite on the Team page: its expiry, and Resend / Copy link / Cancel actions. */
export function PendingInvitationRow({
  invitation,
  roleBadge,
  copied,
  resending,
  onCopy,
  onResend,
  onCancel,
}: PendingInvitationRowProps) {
  return (
    <div
      data-testid="pending-invitation"
      className="flex flex-wrap items-center justify-between gap-3 p-3"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <p className="text-sm font-medium truncate">{invitation.email}</p>
          {roleBadge}
          {invitation.expired && (
            <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/15 text-red-700 dark:text-red-300">Expired</span>
          )}
        </div>
        <p className="text-xs text-[var(--muted-foreground)]">
          {invitation.expired
            ? `This link no longer works. ${onResend ? "Resend to send a new one." : "Only the owner can send a new one."}`
            : `Expires ${new Date(invitation.expiresAt).toLocaleDateString()}`}
        </p>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        {onResend && (
          <button
            onClick={onResend}
            disabled={resending}
            className="flex items-center gap-1 text-sm text-[var(--primary)] hover:underline disabled:opacity-50"
          >
            <Send size={14} />
            {resending ? "Sending..." : "Resend"}
          </button>
        )}
        {!invitation.expired && (
          <button
            onClick={onCopy}
            className="flex items-center gap-1 text-sm text-[var(--primary)] hover:underline"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "Copied!" : "Copy link"}
          </button>
        )}
        {onCancel && (
          <button
            onClick={onCancel}
            className="flex items-center gap-1 text-sm text-red-600 dark:text-red-400 hover:underline"
          >
            <X size={14} />
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
