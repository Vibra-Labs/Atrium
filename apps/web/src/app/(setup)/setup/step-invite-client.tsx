"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { UserPlus, Copy, Check } from "lucide-react";
import { track } from "@/lib/track";
import { copyToClipboard } from "@/lib/clipboard";
import { useConfirm } from "@/components/confirm-modal";
import { confirmInviteOptions } from "@/lib/confirm-invite";

interface StepInviteClientProps {
  onNext: () => void;
  onBack: () => void;
  onSetUpEmail: () => void;
}

export function StepInviteClient({ onNext, onBack, onSetUpEmail }: StepInviteClientProps) {
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [inviteLink, setInviteLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [invited, setInvited] = useState(false);
  // False only when we know no email is set up, so nothing was sent.
  const [canEmail, setCanEmail] = useState(true);
  const confirm = useConfirm();

  useEffect(() => {
    apiFetch<{ emailProvider: string | null; serverEmailConfigured: boolean }>("/settings")
      .then((settings) => setCanEmail(!!settings.emailProvider || settings.serverEmailConfigured))
      .catch((err: unknown) => console.error("Failed to check whether email is set up", err));
  }, []);

  const handleInvite = async () => {
    if (!email.trim()) {
      setError("Email is required");
      return;
    }
    if (!(await confirm(confirmInviteOptions(email.trim())))) return;
    setSaving(true);
    setError("");
    try {
      await apiFetch("/auth/organization/invite-member", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), role: "member" }),
      });
      // The contact page and winning a deal send this too, but only to Umami: setup's is the ad conversion.
      track("client_invited", { source: "setup" });
      setInvited(true);

      // Try to get the invite link
      try {
        const invitations = await apiFetch<
          Array<{ email: string; inviteLink: string }>
        >("/clients/invitations");
        const newest = invitations.find(
          (inv) =>
            inv.email === email.trim().toLowerCase() ||
            inv.email === email.trim(),
        );
        if (newest) {
          setInviteLink(newest.inviteLink);
        }
      } catch {
        // Invite link retrieval is best-effort
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to send invitation",
      );
    } finally {
      setSaving(false);
    }
  };

  const copyLink = async () => {
    setError("");
    if (!(await copyToClipboard(inviteLink))) {
      setError("Could not copy link");
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">Invite a Client</h2>
        <p className="text-sm text-[var(--muted-foreground)] mt-1">
          Send an invitation to your first client. They will get access to the
          client portal where they can view project progress and download files.
          Not ready yet? You can invite clients later from Contacts.
        </p>
      </div>

      {error && (
        <div className="p-3 text-sm text-red-600 bg-red-50 rounded-lg">
          {error}
        </div>
      )}

      {!invited ? (
        <div className="p-6 border border-[var(--border)] rounded-lg space-y-4">
          <div className="flex items-center gap-2 text-[var(--muted-foreground)]">
            <UserPlus size={18} />
            <span className="text-sm font-medium">Client Invitation</span>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="setup-client-email"
              className="text-sm font-medium"
            >
              Client Email
            </label>
            <input
              id="setup-client-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="client@example.com"
              className="w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
            />
          </div>

          <button
            onClick={handleInvite}
            disabled={saving}
            className="flex items-center gap-2 px-4 py-2 bg-[var(--primary)] text-white rounded-lg text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            <UserPlus size={16} />
            {saving ? "Sending..." : "Send Invitation"}
          </button>
        </div>
      ) : (
        <div
          className={`p-6 border rounded-lg space-y-4 ${
            canEmail ? "border-green-200 bg-green-50/50" : "border-amber-500/30 bg-amber-500/10"
          }`}
        >
          <div
            className={`flex items-center gap-2 ${canEmail ? "text-green-700" : "text-amber-800 dark:text-amber-300"}`}
          >
            {canEmail ? <Check size={18} /> : <Copy size={18} />}
            <span className="text-sm font-medium">
              {canEmail ? `Invitation sent to ${email}` : `Copy this link and send it to ${email}`}
            </span>
          </div>

          {inviteLink && (
            <div className="space-y-2">
              <p className="text-sm text-[var(--muted-foreground)]">
                {canEmail
                  ? "Share this invite link with your client:"
                  : "Atrium can't send email yet, so your client hasn't been contacted."}
              </p>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={inviteLink}
                  className="flex-1 px-2 py-1 text-sm bg-[var(--background)] border border-[var(--border)] rounded font-mono"
                />
                <button
                  onClick={copyLink}
                  className="flex items-center gap-1 px-3 py-1 text-sm bg-[var(--primary)] text-white rounded hover:opacity-90"
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? "Copied!" : "Copy"}
                </button>
              </div>
            </div>
          )}
          {!canEmail && (
            <p className="text-sm">
              <button type="button" onClick={onSetUpEmail} className="text-[var(--primary)] underline">
                Set up email
              </button>{" "}
              so the next invite sends itself.
            </p>
          )}
        </div>
      )}

      <div className="flex justify-between">
        <button
          onClick={onBack}
          className="px-6 py-2 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)] transition-colors"
        >
          Back
        </button>
        {/* Before an invite there's only Skip: a Continue there skipped too, without being counted. */}
        {invited ? (
          <button
            onClick={onNext}
            className="px-6 py-2 bg-[var(--primary)] text-white rounded-lg text-sm font-medium hover:opacity-90 transition-opacity"
          >
            Continue
          </button>
        ) : (
          <button
            onClick={() => {
              track("setup_step_skipped", { step: "invite" });
              onNext();
            }}
            className="px-6 py-2 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)] transition-colors"
          >
            Skip for now
          </button>
        )}
      </div>
    </div>
  );
}
