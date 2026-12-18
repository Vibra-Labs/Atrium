"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { usePlanFeatures } from "@/lib/plan-features";
import { ProBadge, UpgradeLink } from "@/components/pro-badge";

/** GET /api/sso. The client secret is never sent back. */
export interface SsoState {
  redirectUri: string;
  provider: {
    issuer: string;
    clientId: string;
    domain: string;
    domainVerified: boolean;
    verification: { type: "TXT"; name: string; value: string } | null;
  } | null;
  requireSso: boolean;
  adminGroup: string | null;
  groupClaim: string;
}

const INPUT_CLASS: string =
  "w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]";
const BUTTON_CLASS: string =
  "px-3 py-1.5 text-sm rounded-lg bg-[var(--primary)] text-white font-medium hover:opacity-90 disabled:opacity-50";
const SECONDARY_BUTTON_CLASS: string =
  "px-3 py-1.5 text-sm rounded-lg border border-[var(--border)] font-medium hover:bg-[var(--muted)] disabled:opacity-50";

function CopyableValue({ label, value, testId }: { label: string; value: string; testId: string }): React.ReactElement {
  const [copied, setCopied] = useState<boolean>(false);
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-[var(--muted-foreground)]">{label}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 truncate rounded bg-[var(--muted)] px-2 py-1 text-xs" data-testid={testId}>
          {value}
        </code>
        <button
          type="button"
          className="text-xs text-[var(--primary)] hover:underline"
          onClick={() =>
            void copyToClipboard(value).then((ok: boolean) => {
              setCopied(ok);
              if (!ok) console.error("Could not copy to the clipboard");
            })
          }
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

/** Owner-only: the workspace's single sign-on provider, domain proof, requirement and admin group. */
export function SsoSection(): React.ReactElement | null {
  const planFeatures = usePlanFeatures();
  const allowed: boolean = planFeatures?.sso === true;
  const [state, setState] = useState<SsoState | null>(null);
  const [error, setError] = useState<string>("");
  const [notice, setNotice] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [editing, setEditing] = useState<boolean>(false);
  const [issuer, setIssuer] = useState<string>("");
  const [clientId, setClientId] = useState<string>("");
  const [clientSecret, setClientSecret] = useState<string>("");
  const [domain, setDomain] = useState<string>("");
  const [group, setGroup] = useState<string>("");
  const [claim, setClaim] = useState<string>("groups");

  const show = (next: SsoState): void => {
    setState(next);
    setIssuer(next.provider?.issuer ?? "");
    setClientId(next.provider?.clientId ?? "");
    setDomain(next.provider?.domain ?? "");
    setClientSecret("");
    setGroup(next.adminGroup ?? "");
    setClaim(next.groupClaim);
  };

  useEffect(() => {
    if (!allowed) return;
    apiFetch<SsoState>("/sso")
      .then(show)
      .catch((err: unknown) => {
        console.error("Could not load single sign-on settings", err);
        setError("Could not load single sign-on settings.");
      });
  }, [allowed]);

  const run = async (action: () => Promise<SsoState & { reason?: string }>, success: string): Promise<boolean> => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await action();
      show(next);
      if (next.reason) setError(next.reason);
      else setNotice(success);
      return true;
    } catch (err) {
      console.error("Single sign-on change failed", err);
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!planFeatures) return <div className="h-24 bg-[var(--muted)] rounded-lg animate-pulse" />;

  if (!allowed) {
    return (
      <section className="space-y-2 rounded-lg border border-[var(--border)] p-6" data-testid="sso-locked">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold">Single sign-on</h2>
          <ProBadge />
        </div>
        <p className="text-sm text-[var(--muted-foreground)]">
          Let owners and admins sign in with your company&apos;s identity provider (Okta, Microsoft Entra ID, Google
          Workspace, Authentik, Keycloak). Any setup you made earlier stops working until you upgrade.
        </p>
        <UpgradeLink reason="sso" />
      </section>
    );
  }

  if (!state) {
    return error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null;
  }

  const provider = state.provider;
  const showForm: boolean = !provider || editing;

  const save = (e: React.FormEvent): void => {
    e.preventDefault();
    void run(
      () =>
        apiFetch<SsoState>("/sso", {
          method: "PUT",
          body: JSON.stringify({ issuer, clientId, domain, ...(clientSecret ? { clientSecret } : {}) }),
        }),
      "Saved. Check the domain record below.",
    ).then((ok: boolean) => {
      if (ok) setEditing(false);
    });
  };

  return (
    <section className="space-y-5 rounded-lg border border-[var(--border)] p-6" data-testid="sso-section">
      <div>
        <h2 className="text-lg font-semibold">Single sign-on</h2>
        <p className="text-sm text-[var(--muted-foreground)]">
          Owners and admins sign in with your company&apos;s identity provider over OpenID Connect. Clients keep
          signing in as they do today.
        </p>
      </div>

      <CopyableValue
        label="Redirect URI: add it to the app you create at your identity provider"
        value={state.redirectUri}
        testId="sso-redirect-uri"
      />

      {showForm ? (
        <form onSubmit={save} className="space-y-3" data-testid="sso-form">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Issuer URL</span>
            <input
              className={INPUT_CLASS}
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder="https://your-company.okta.com"
              required
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Client ID</span>
            <input className={INPUT_CLASS} value={clientId} onChange={(e) => setClientId(e.target.value)} required />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Client secret</span>
            <input
              className={INPUT_CLASS}
              type="password"
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={provider ? "Leave empty to keep the saved secret" : ""}
              required={!provider}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Email domain</span>
            <input
              className={INPUT_CLASS}
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="yourcompany.com"
              required
            />
            <span className="block text-xs text-[var(--muted-foreground)]">
              People sign in with addresses on this domain. You&apos;ll prove you own it with a DNS record.
            </span>
          </label>
          <div className="flex gap-2">
            <button type="submit" className={BUTTON_CLASS} disabled={busy}>
              {busy ? "Checking the provider..." : "Save provider"}
            </button>
            {provider && (
              <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => {
                  show(state);
                  setEditing(false);
                }}>
                Cancel
              </button>
            )}
          </div>
        </form>
      ) : (
        provider && (
          <div className="space-y-1 text-sm" data-testid="sso-provider">
            <p>
              <span className="text-[var(--muted-foreground)]">Provider:</span> {provider.issuer}
            </p>
            <p>
              <span className="text-[var(--muted-foreground)]">Domain:</span> {provider.domain}{" "}
              {provider.domainVerified ? (
                <span className="text-green-700" data-testid="sso-domain-verified">Verified</span>
              ) : (
                <span className="text-amber-700">Not verified yet</span>
              )}
            </p>
            <div className="flex gap-2 pt-2">
              <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => setEditing(true)}>
                Edit
              </button>
              <button
                type="button"
                className={SECONDARY_BUTTON_CLASS}
                disabled={busy}
                onClick={() =>
                  void run(() => apiFetch<SsoState>("/sso", { method: "DELETE" }), "Single sign-on removed.")
                }
              >
                Remove
              </button>
            </div>
          </div>
        )
      )}

      {provider?.verification && (
        <div className="space-y-2 rounded-lg bg-[var(--muted)]/40 p-4" data-testid="sso-verification">
          <p className="text-sm">
            Add this TXT record at your DNS provider, then check it. Until then, nobody can sign in with SSO.
          </p>
          <CopyableValue label="Name" value={provider.verification.name} testId="sso-txt-name" />
          <CopyableValue label="Value" value={provider.verification.value} testId="sso-txt-value" />
          <button
            type="button"
            className={BUTTON_CLASS}
            disabled={busy}
            onClick={() =>
              void run(() => apiFetch<SsoState & { reason?: string }>("/sso/verify-domain", { method: "POST" }), "Domain verified.")
            }
          >
            Check record
          </button>
        </div>
      )}

      {provider?.domainVerified && (
        <>
          <div className="space-y-1">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={state.requireSso}
                disabled={busy}
                data-testid="sso-require"
                onChange={(e) =>
                  void run(
                    () =>
                      apiFetch<SsoState>("/sso/requirement", {
                        method: "PUT",
                        body: JSON.stringify({ required: e.target.checked }),
                      }),
                    e.target.checked ? "Admins must now sign in with SSO." : "Admins can sign in any way again.",
                  )
                }
              />
              Require admins to sign in with SSO
            </label>
            <p className="text-xs text-[var(--muted-foreground)]">
              Admins who signed in another way are asked to sign in again with SSO. Admins whose email isn&apos;t on{" "}
              {provider.domain} won&apos;t be able to get in. Owners can always sign in with their password, so you
              can&apos;t lock yourself out.
            </p>
          </div>

          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                () =>
                  apiFetch<SsoState>("/sso/group-rule", {
                    method: "PUT",
                    body: JSON.stringify({ group, claim }),
                  }),
                group.trim() ? "Group saved." : "Automatic access turned off.",
              );
            }}
          >
            <p className="text-sm font-medium">Add admins automatically from a group (optional)</p>
            <p className="text-xs text-[var(--muted-foreground)]">
              People in this group at your identity provider become admins the first time they sign in with SSO. If
              they leave the group, they&apos;re removed the next time they sign in with SSO; to cut someone off at
              once, also remove them from the team in Atrium. Your provider must include groups in the ID token. Microsoft Entra
              sends group IDs unless set up otherwise; Google Workspace doesn&apos;t send groups.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                className={INPUT_CLASS}
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder="Group name or ID"
                aria-label="Group name or ID"
              />
              <input
                className={INPUT_CLASS}
                value={claim}
                onChange={(e) => setClaim(e.target.value)}
                placeholder="groups"
                aria-label="Claim that lists groups"
              />
            </div>
            <button type="submit" className={SECONDARY_BUTTON_CLASS} disabled={busy}>
              Save group
            </button>
          </form>
        </>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-green-700">
          {notice}
        </p>
      )}
    </section>
  );
}
